import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import {Stage2Client} from '../../stage2-client.mjs';
test('real product forum: public boards count only visible synthetic rows; absent post returns real error',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'b1-forum-'));let child,closed;
 try{
 const probe=net.createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
 await writeFile(path.join(dir,'config.json'),JSON.stringify({bind:'127.0.0.1',port,dataDir:dir,logFile:path.join(dir,'local.log'),mcUrl:'ws://127.0.0.1:1/',svcUser:'synthetic',svcPass:'not-an-account'}));
 const base={board:'help',author:'b1-synthetic',status:'published'};
 await writeFile(path.join(dir,'posts.json'),JSON.stringify({seq:2,items:{p1:{...base,id:'p1'},p2:{...base,id:'p2',status:'pending'}}}));
 await writeFile(path.join(dir,'replies.json'),'{"seq":0,"items":{}}');
 child=spawn(process.execPath,[fileURLToPath(new URL('../../../forum/server.js',import.meta.url))],{env:{PATH:process.env.PATH,QFFORUM_CONFIG:path.join(dir,'config.json'),QFLIC_SECRET_FILE:path.join(dir,'absent-secret'),QFLIC_MIRROR_FILE:path.join(dir,'absent-mirror'),QFEXT_PORT:'1'},stdio:['ignore','pipe','pipe']});
 closed=once(child,'exit');child.stderr.on('data',b=>process.stderr.write(b));child.stdout.on('data',b=>process.stdout.write(b));
 const url='http://127.0.0.1:'+port;let ready=false;for(let i=0;i<80;i++){if(child.exitCode!==null)break;try{if((await fetch(url+'/health')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,25));}assert.ok(ready,'product service listening');
 const client=new Stage2Client((p,o)=>fetch(url+p,o));
 const got=await client.request('GET','/api/forum/boards');console.log('GET /api/forum/boards',JSON.stringify(got));assert.equal(got.boards.find(b=>b.key==='help').count,1);assert.equal(got.boards.length,4);
 await assert.rejects(client.request('GET','/api/forum/posts/p9999'),e=>{console.log('GET /api/forum/posts/p9999',e.status,e.code);return e.status===404;});
 }finally{if(child&&child.exitCode===null){child.kill();await closed;}await rm(dir,{recursive:true,force:true});}
});
