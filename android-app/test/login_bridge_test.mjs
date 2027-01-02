import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const src=readFileSync(new URL('../lib/core/login_bridge.dart',import.meta.url),'utf8');
const js=name=>new vm.Script(src.split("const String "+name+" = r'''")[1].split("'''")[0]);
const probe=js('kLoginProbeJs'), submit=js('kSubmitLoginJs');

function page(){
  let clicks=0;
  const storage={},ids={},auth={auth:'unknown',user:null,route:'devices'};
  const add=(id,parent,props={})=>ids[id]={
    id,hidden:false,value:'',checked:false,parent,
    contains(child){return !!child && (child===this || this.contains(child.parent));},
    click(){clicks++;},getBoundingClientRect(){return {width:this.hidden?0:120,height:24};}, ...props
  };
  const window={__qf:{state:()=>auth},getComputedStyle:el=>({display:el.hidden?'none':'block'})};
  const document={getElementById:id=>ids[id]||null,querySelector:q=>q.includes('type="password"')?
    Object.values(ids).find(el=>el.type==='password'):ids.logoutControl||null};
  const ctx=vm.createContext({window,document,localStorage:{getItem:k=>storage[k]??null}});
  return {add,auth,ids,storage,read:()=>JSON.parse(probe.runInContext(ctx)),submit:()=>submit.runInContext(ctx),clicks:()=>clicks};
}
test('an authenticated shell stays signed in while changing a password, never exposing the field',()=>{
  const p=page();p.add('shellRoot');p.add('authRoot',null,{hidden:true});
  p.add('change-pass',null,{type:'password',value:'never-read'});
  Object.assign(p.auth,{auth:'in',user:' alice '});
  p.storage['qf-console-login-prefs']='{"rem":true,"saveCred":true}';
  const state=p.read();
  assert.equal(state.state,'console');assert.equal(state.username,'alice');
  assert.equal(state.version,1);assert.equal(state.template,'spa');
  assert.equal(state.rememberDevice,true);
  assert.notEqual(state.rememberPassword,true);
  assert.equal(JSON.stringify(state).includes('never-read'),false);
});
test('an unresolved shell and the registration and restricted panels are not login targets',()=>{
  const p=page(),root=p.add('authRoot');
  p.add('shellRoot',null,{hidden:true});
  assert.equal(p.read().state,'loading');
  const form=p.add('regForm',root);
  p.add('rg-pass',form,{type:'password'});p.add('loginButton',form);
  assert.equal(p.read().state,'registration');assert.equal(p.submit(),false);
  form.hidden=true;
  p.add('gt-logout',root);
  assert.equal(p.read().state,'restricted');assert.equal(p.submit(),false);
  assert.equal(p.clicks(),0);
});
test('the SPA owns sign-in and remembers the account without treating it as a saved password',()=>{
  const p=page(),root=p.add('authRoot'),form=p.add('loginForm',root);
  p.auth.auth='out';p.add('li-user',form,{value:'alice'});p.add('li-pass',form,{type:'password',value:'never-read'});
  p.add('li-rem',form,{checked:true});p.add('li-save',form,{checked:true});p.add('li-btn',form);
  const login=p.read();
  assert.equal(login.state,'login');assert.equal(login.manualLogout,false);
  assert.equal(login.rememberDevice,true);assert.notEqual(login.rememberPassword,true);
  assert.equal(p.submit(),false);assert.equal(p.clicks(),0);
  p.storage['qf-console-manual-logout']='1';
  assert.equal(p.read().manualLogout,true);
});
test('stale shell, empty user and hidden registration do not establish an authenticated account',()=>{
  const p=page();
  p.add('shellRoot');p.add('regForm',null,{hidden:true});
  p.auth.auth='out';p.auth.user='old';
  assert.notEqual(p.read().state,'console');
  p.auth.auth='in';p.auth.user='';assert.notEqual(p.read().state,'console');
});
test('legacy submits use only the current visible login panel with nonempty fields',()=>{
  const p=page(),panel=p.add('loginpanel');
  p.add('username',panel,{value:'alice'});const pw=p.add('password',panel,{type:'password'});
  p.add('loginButton',panel);
  assert.equal(p.read().state,'login');
  assert.equal(p.submit(),false);pw.value='fixture';
  assert.equal(p.submit(),true);panel.hidden=true;
  assert.equal(p.submit(),false);assert.equal(p.clicks(),1);
});
