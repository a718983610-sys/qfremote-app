'use strict';
// Gate-8 M3 Tokyo: after agent kill+restart (disconnect/reconnect),
// verify via assistbridge qfcore-channel that dev-1 is online again and
// a fresh 30-frame session works. Mock agent disclosed in run log.
const fs = require('fs');
const path = require('path');
const RUN = __dirname;
const APP = process.env.ASSISTBRIDGE_SRC;
if (!APP) { console.error('ASSISTBRIDGE_SRC unset'); process.exit(2); }
const { loadConfig } = require(path.join(APP, 'config.js'));
const { QfcoreChannel } = require(path.join(APP, 'qfcore-channel.js'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
    const cfg = loadConfig();
    const channel = QfcoreChannel.fromConfig(cfg, process.env);
    const results = [];
    let devices = null, attempts = 0;
    for (attempts = 1; attempts <= 6; attempts++) {
        try {
            devices = await channel.listDevices({ timeoutMs: 12000 });
            if (devices.some((d) => d.id === 'dev-1' && d.online)) break;
        } catch (e) { devices = [{ error: e.code + ': ' + e.message }]; }
        await sleep(2000);
    }
    const listOk = !!(devices && devices.some((d) => d.id === 'dev-1' && d.online));
    results.push({ step: 'agent-reconnect-listDevices', result: listOk ? 'PASS' : 'FAIL',
        detail: { attempts: Math.min(attempts, 6), devices } });
    console.log(JSON.stringify(results[results.length - 1]));
    let framesOk = false, framesDetail = null;
    for (let i = 1; i <= 4 && !framesOk; i++) {
        try {
            const r = await channel.connectFrames('dev-1', 30, { timeoutMs: 12000 });
            framesOk = r.frames === 30 && r.framesDecoded === 30 && r.gaps === 0;
            framesDetail = { attempts: i, ...r };
        } catch (e) {
            framesDetail = { attempts: i, error: e.code + ': ' + e.message };
            await sleep(5000);
        }
    }
    results.push({ step: 'agent-reconnect-connectFrames',
        result: framesOk ? 'PASS' : 'FAIL', detail: framesDetail });
    console.log(JSON.stringify(results[results.length - 1]));
    const pass = results.filter((r) => r.result === 'PASS').length;
    fs.writeFileSync(path.join(RUN, 'results-reconnect.json'),
        JSON.stringify({ total: results.length, pass, fail: results.length - pass, results }, null, 2) + '\n');
    console.log('RECONNECT_SUMMARY pass=' + pass + '/' + results.length);
    process.exit(pass === results.length ? 0 : 1);
}
main().catch((e) => { console.error('probe fatal', e); process.exit(2); });
