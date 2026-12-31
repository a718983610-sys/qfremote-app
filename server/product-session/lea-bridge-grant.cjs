'use strict';

// One local gateway writes a private, short-lived list of capabilities for
// active controls. No public grant endpoint, no bearer secret on disk, and
// no access to the bridge's owner, shell or administrative methods.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const ttl=5000;
const prefix='qfr-local-control-v1\0';
const idPattern=/^lea_[a-f0-9]{32}$/;
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
const equal=(a,b)=>a.length===b.length && crypto.timingSafeEqual(a,b);
function createGrantFile(file,secret) {
    if (!file || !path.isAbsolute(file) || typeof secret!=='string' || secret.length<32) {
        throw Error('Invalid local control grant configuration');
    }
    const sign=b=>crypto.createHmac('sha256',secret).update(prefix).update(b).digest();
    function publish(bindings,now=Date.now()) {
        const rows=bindings.map(b=>({id:b.tokenId,hash:digest(b.token),nodeId:b.nodeId,
            account:b.account,keyId:b.keyId,deviceId:b.deviceId}));
        if (rows.length>1000) throw Error('Too many pending local controls');
        const payload=Buffer.from(JSON.stringify({issued:now,rows})).toString('base64url');
        const temp=file+'.'+crypto.randomUUID();
        try {
            fs.writeFileSync(temp,payload+'.'+sign(payload).toString('hex'),{mode:0o600,flag:'wx'});
            fs.renameSync(temp,file);
        } finally { try { fs.unlinkSync(temp); } catch {} }
    }
    let cached=null;
    function find(id,now=Date.now()) {
        if (!idPattern.test(id)) return null;
        try {
            const st=fs.lstatSync(file,{bigint:true});
            if (!st.isFile() || st.size>1048576n || (st.mode&0o077n) ||
                (st.uid!==0n && st.uid!==BigInt(process.geteuid()))) return null;
            const stamp=[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/');
            if (!cached || cached.stamp!==stamp) {
                const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
                try {
                    const current=fs.fstatSync(fd,{bigint:true});
                    if (current.dev!==st.dev || current.ino!==st.ino || current.ctimeNs!==st.ctimeNs) return null;
                    const parts=fs.readFileSync(fd,'utf8').split('.');
                    if (parts.length!==2 || !/^[0-9a-f]{64}$/.test(parts[1]) ||
                        !equal(sign(parts[0]),Buffer.from(parts[1],'hex'))) return null;
                    const {issued,rows}=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
                    if (!Number.isSafeInteger(issued) || !Array.isArray(rows) || rows.length>1000) return null;
                    cached={stamp,issued,rows};
                } finally {fs.closeSync(fd);}
            }
            if (now<cached.issued || now>=cached.issued+ttl) return null;
            const rows=cached.rows.filter(r=>r && r.id===id);
            if (rows.length!==1) return null;
            const r=rows[0];
            if (!/^[a-f0-9]{64}$/.test(r.hash) || !/^[a-f0-9]{64}$/.test(r.deviceId) ||
                ![r.account,r.keyId,r.nodeId].every(x=>typeof x==='string' && x.length>0 && x.length<=256)) return null;
            return {id,role:'assistant',plaintextHash:r.hash,boundNodeId:r.nodeId,
                expiresAt:cached.issued+ttl,account:r.account,keyId:r.keyId,deviceId:r.deviceId,localOnly:true};
        } catch {return null;}
    }
    function verify(req,token) {
        if (typeof token!=='string' || !/^lea_[a-f0-9]{32}\.[a-f0-9]{64}$/.test(token) ||
            req?.headers?.authorization!=='Bearer '+token ||
            !req.socket || req.socket.remoteAddress!=null || req.socket.remoteFamily!=null) return null;
        const method=req.method;
        const endpoint=String(req.url).split('?')[0];
        const allowed=method==='POST' ? (endpoint==='/session/open' ||
            /^\/session\/sess_[a-f0-9]{16}\/(lease|close|clipboard|ai\/op|fast\/(open|input))$/.test(endpoint)) :
            method==='GET' && /^\/session\/sess_[a-f0-9]{16}\/(clipboard|frame\/latest|fast\/(stream|receipt))$/.test(endpoint);
        if (!allowed) return null;
        const grant=find(token.split('.')[0]);
        return grant && equal(Buffer.from(grant.plaintextHash),Buffer.from(digest(token))) ? grant : null;
    }
    return {publish,find,verify};
}
module.exports={createGrantFile};
