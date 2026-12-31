'use strict';
/*
 * QFRemote 申诉改密写库（root 运行，由 qfremote-appeal-setpass 包装脚本在
 * meshcentral 停服窗口内调用）。入参：spool 文件路径，内容
 * {username, salt, hash}（哈希由垫片用 MeshCentral 官方 pass.js 算好，
 * 明文密码不经过本脚本、不落盘）。
 * 写库方式与 account-kit/mcdb.js 同口径：整份用户文档追加一行（NeDB 后写者胜），
 * 写前整库备份到 /var/backups/qfremote/manual/。
 * 注意：mcdb 的 resetpass 对站长/服务账号有硬拒绝，那是「后台代改密」的防手滑闸；
 * 本通道是用户亲定的冻结申诉恢复链（冻结规则站长账号同样适用、无豁免），
 * 闸门在人工审核批准 + 一次性凭证上，故此处不复制那道账号拒绝。
 */
const fs = require('fs');
const net = require('net');
const path = require('path');

const DB_FILE = '/opt/meshcentral/meshcentral-data/meshcentral.db';
const BACKUP_DIR = '/var/backups/qfremote/manual';

function serviceRunning() {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: 8443, timeout: 1200 }, () => { sock.destroy(); resolve(true); });
    sock.on('error', () => resolve(false));
    sock.on('timeout', () => { sock.destroy(); resolve(false); });
  });
}

const { spawnSync } = require('child_process');
const { randomUUID } = require('crypto');
const { parseDocuments, revisionOf, validOperationId } = require('./credential-reset-receipt.cjs');

(async () => {
  const spoolFile = process.argv[2];
  if (!spoolFile) { console.error('缺 spool 路径'); process.exit(2); }
  let spool;
  try { spool = JSON.parse(fs.readFileSync(spoolFile, 'utf8')); }
  catch (e) { console.error('spool 读不了：' + e.message); process.exit(2); }
  const username = typeof spool?.username === 'string' ? spool.username.trim().toLowerCase() : '';
  if (!username || username.length > 128 || /[\u0000-\u001f\u007f]/.test(username) ||
      typeof spool.salt !== 'string' || !spool.salt || spool.salt.length > 4096 ||
      typeof spool.hash !== 'string' || !spool.hash || spool.hash.length > 4096) {
    console.error('spool 内容不全或字段类型不正确'); process.exit(2);
  }
  const versioned = Object.hasOwn(spool, 'operationId') || Object.hasOwn(spool, 'expectedRevision');
  if (versioned && (!validOperationId(spool.operationId) ||
      typeof spool.expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(spool.expectedRevision))) {
    console.error('改密操作号或预期凭据版本不正确'); process.exit(2);
  }
  const lock = fs.openSync(DB_FILE + '.reset.lock', fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
  try {
    const acquired = spawnSync('/usr/bin/flock', ['-x', '-w', '5', '3'],
      { stdio: ['ignore', 'ignore', 'pipe', lock], timeout: 6500 });
    if (acquired.status !== 0) throw new Error('改密写库锁暂不可用');
    if (await serviceRunning()) { console.error('拒绝执行：meshcentral 还在运行，必须停服窗口内写库。'); process.exit(3); }
    const bytes = fs.readFileSync(DB_FILE, 'utf8'), docs = parseDocuments(bytes);
    const user = docs.get('user//' + username);
    if (!user) { console.error('账号不存在：' + username); process.exit(6); }
    const current = revisionOf(user);
    if (versioned && user.qfrCredentialResetReceipt?.operationId === spool.operationId) {
      const prior = user.qfrCredentialResetReceipt;
      if (prior.revision !== current || prior.previousRevision !== spool.expectedRevision ||
          user.salt !== spool.salt || user.hash !== spool.hash) throw new Error('同一操作号的凭据内容不一致');
      console.log('OK user//' + username + ' operation=' + spool.operationId + ' replay=true');
      return;
    }
    if (versioned && current !== spool.expectedRevision) throw new Error('凭据版本已变化，拒绝覆盖后续密码');
    if (!versioned && user.salt === spool.salt && user.hash === spool.hash) {
      console.log('OK user//' + username + ' unchanged=true');
      return;
    }
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    const bak = BACKUP_DIR + '/meshcentral.db.bak-appeal-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID();
    fs.copyFileSync(DB_FILE, bak, fs.constants.COPYFILE_EXCL);
    user.salt = spool.salt; user.hash = spool.hash;
    user.passchange = Math.floor(Date.now() / 1000);
    if (versioned) user.qfrCredentialResetReceipt = {
      operationId: spool.operationId, previousRevision: current, revision: revisionOf(user), at: Date.now(),
    };
    else delete user.qfrCredentialResetReceipt;
    // MC is stopped. Publish the appended NeDB record atomically so a killed
    // writer cannot leave a torn final line in the original database.
    const tmp = DB_FILE + '.reset-tmp-' + randomUUID();
    const owner = fs.statSync(DB_FILE);
    const fd = fs.openSync(tmp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, owner.mode & 0o777);
    try {
      fs.writeFileSync(fd, bytes + (bytes && !bytes.endsWith('\n') ? '\n' : '') + JSON.stringify(user) + '\n');
      const actual = fs.fstatSync(fd);
      if (actual.uid !== owner.uid || actual.gid !== owner.gid) fs.fchownSync(fd, owner.uid, owner.gid);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, DB_FILE);
    const dir = fs.openSync(path.dirname(DB_FILE), 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
    console.log('OK user//' + username + (versioned ? ' operation=' + spool.operationId : '') + ' backup=' + bak);
  } finally { fs.closeSync(lock); }
})().catch((e) => { console.error('写库失败：' + (e && e.message)); process.exit(1); });
