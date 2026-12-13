'use strict';
const fs=require('fs'),assert=require('assert');
const _assets=JSON.parse(fs.readFileSync(__dirname+'/../webapp/ASSETS.json','utf8'));const app=fs.readFileSync(__dirname+'/../webapp/'+_assets.files['app.js'],'utf8');
const page=require('./page.js').adminPageHtml();
for(const [n,s] of [['webapp',app],['ext-page',page]]){
  assert(s.includes('/api/forum/admin/queue'),n+' queue');
  assert(s.includes('/api/forum/admin/mute'),n+' mute');
  assert(s.includes('解除禁言'),n+' label');
  assert(s.includes('rejects30d'),n+' rejects30d');
  assert(s.includes('permanent'),n+' permanent');
}
assert(page.includes('data-nav="forum"')&&page.includes('data-view="forum"'));
for(const a of ['appeals','rebind','devices','orders','api']) assert(app.includes("'__admin', '"+a+"'"),'row '+a);
console.log('admin-forum-mute-entry PASS');
