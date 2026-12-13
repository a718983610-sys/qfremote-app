// Exercise actual Forum routes; all submissions and cookies are inert fixtures.
import {test,expect} from '@playwright/test';
import {statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const origin='https://forum.invalid';
const post={id:'p1',board:'general',title:'示例帖子',body:'本地正文',author:'op',views:0,createdAt:100};
const replies=[{id:'r1',author:'one',body:'第一条',createdAt:100},{id:'r2',author:'two',body:'第二条',createdAt:120}];
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {resolve,promise};}
async function setup(page,o={}){
  const f={user:'fixture-a',writes:[],reads:[]};
  await page.routeWebSocket('**/*',s=>s.close());
  await page.addInitScript(()=>{
    localStorage.setItem('qf-console-cache',JSON.stringify({user:'fixture-a',displayName:'fixture-a'}));
    sessionStorage.setItem('qf-forum-draft',JSON.stringify({title:'旧账号私有标题',body:'旧账号私有正文'}));
    sessionStorage.setItem('qf-reply-draft:p1','旧账号私有回复');
  });
  await page.route('**/*',async r=>{
    const u=new URL(r.request().url());
    if(u.origin!==origin)return r.abort();
    const p=u.pathname;
    if(p==='/license/api/me')return r.fulfill({json:{ok:true,username:f.user,hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
    if(p==='/home/api/stats')return r.fulfill({json:{ok:true,displayName:f.user,devices:[]}});
    if(p==='/lock/devices')return r.fulfill({json:{ok:true,devices:[]}});
    if(p==='/api/forum/boards')return r.fulfill({json:{ok:true,boards:[{id:'general',name:'综合讨论'},{id:'feedback',name:'建议反馈'}]}});
    if(p==='/api/forum/sso-token')return o.token?.(r)??r.fulfill({json:{ok:true,loginPath:'/api/forum/sso-login?token=fixture'}});
    if(p==='/api/forum/sso-login')return r.fulfill({status:200,body:'fixture'});
    if(p==='/api/forum/me')return r.fulfill({json:{ok:true,user:o.forumUser??f.user}});
    if(p==='/api/forum/posts'&&r.request().method()==='GET')return r.fulfill({json:{ok:true,posts:[post]}});
    if(p==='/api/forum/posts/p1'&&r.request().method()==='GET'){
      f.reads.push(await r.request().headerValue('cookie'));
      return r.fulfill({json:{ok:true,post,replies}});
    }
    if(p==='/api/forum/posts'||p==='/api/forum/posts/p1/replies'){
      f.writes.push([p,r.request().postDataJSON()]);
      return o.write?.(r)??r.fulfill({json:{ok:true,pending:true,id:p.endsWith('/replies')?'r3':'p2'}});
    }
    const x=path.resolve(root,p==='/'?'index.html':'.'+p);
    if(x.startsWith(root)&&statSync(x,{throwIfNoEntry:false})?.isFile())return r.fulfill({path:x});
    return r.fulfill({status:404,json:{ok:false}});
  });
  f.boot=async route=>{
    await page.goto(origin+'/#home');
    // A second hash navigation stays in-document; explicitly run the product's
    // session refresh so the fixture's account switch is not mistaken for a reload.
    await page.evaluate(()=>checkSession(true));
    await page.waitForFunction(user=>!waitingForColdIdentity&&_lastSessionOkAt>0&&S.license?.username===user,f.user,{timeout:5000});
    await page.evaluate(route=>{const [name,id]=route.split('/');navigate(name,id);},route);
    if(route==='forum')await expect(page.locator('#foPosts')).toContainText('示例帖子');
    else await expect(page.locator('#pfPost')).toContainText('示例帖子');
  };
  if(o.cookie)await page.context().addCookies([{name:'fixture-forum-session',value:'old',url:origin}]);
  await f.boot(o.route??'forum');
  return f;
}
async function fill(page,title='示例新标题',body='示例新正文'){
  await page.locator('#fo-title').fill(title);
  await page.locator('#fo-body').fill(body);
}

test('未归属旧论坛草稿不显示, 同账号可恢复, 切账号不串',async({page})=>{
  const f=await setup(page);
  await expect(page.locator('#fo-title')).toHaveValue('');
  await expect(page.locator('#fo-body')).toHaveValue('');
  await fill(page);
  await f.boot('forum');
  await expect(page.locator('#fo-title')).toHaveValue('示例新标题');
  await expect(page.locator('#fo-body')).toHaveValue('示例新正文');
  f.user='fixture-b';
  await f.boot('forum');
  await expect(page.locator('#fo-title')).toHaveValue('');
  await expect(page.locator('#fo-body')).toHaveValue('');
  expect(f.writes).toEqual([]);
});
test('发帖等待期间点击两次只写一次，成功回执不清掉新编辑',async({page})=>{
  const posted=deferred(),reply=deferred();
  const f=await setup(page,{write:async r=>{posted.resolve();await reply.promise;return r.fulfill({json:{ok:true,id:'p2',pending:true}});}});
  await fill(page);
  const pub=page.locator('#fo-pub');
  await pub.click();
  await posted.promise;
  await expect(pub).toBeDisabled();
  await pub.evaluate(b=>b.click());
  await page.locator('#fo-body').fill('保留这份更新正文');
  reply.resolve();
  await expect(page.locator('#fo-msg')).toContainText('已提交');
  await expect(page.locator('#fo-body')).toHaveValue('保留这份更新正文');
  expect(f.writes).toEqual([['/api/forum/posts',{board:'general',title:'示例新标题',body:'示例新正文'}]]);
});
for (const [title,status,reply] of [
  ['非成功 HTTP',503,{ok:true,id:'p2',msg:'发布成功。'}],
  ['缺少已确认帖号',200,{ok:true,msg:'发布成功。'}],
]) {
  test(title+'不清发帖草稿',async({page})=>{
    const f=await setup(page,{write:r=>r.fulfill({status,json:reply})});
    await fill(page);
    await page.locator('#fo-pub').click();
    await expect(page.locator('#fo-msg')).toContainText('发布未确认');
    await expect(page.locator('#fo-body')).toHaveValue('示例新正文');
    expect(f.writes).toHaveLength(1);
  });
}
test('换身份后迟到的论坛换票不得发帖',async({page})=>{
  const requested=deferred(),ready=deferred();
  const f=await setup(page,{token:async r=>{requested.resolve();await ready.promise;return r.fulfill({json:{ok:true}});}});
  await fill(page);
  await page.locator('#fo-pub').click();
  await requested.promise;
  await page.evaluate(()=>{S.sessGen++;});
  const tokenResponse=page.waitForResponse(r=>r.url().endsWith('/api/forum/sso-token'));
  ready.resolve();
  await (await tokenResponse).finished();
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  await expect(page.locator('#fo-pub')).toBeEnabled();
  expect(f.writes).toEqual([]);
});
test('旧论坛账号不用于提交，也不附带其 Cookie 读取详情',async({page})=>{
  const f=await setup(page,{forumUser:'fixture-b',cookie:true});
  await fill(page);
  await page.locator('#fo-pub').click();
  await expect(page.locator('#fo-msg')).toContainText('无法确认论坛登录身份');
  expect(f.writes).toEqual([]);
  await f.boot('post/p1');
  expect(f.reads).toEqual([null]);
  await expect(page.locator('#pfComposer')).toContainText('无法确认论坛登录身份');
  await expect(page.locator('#pf-text')).toHaveCount(0);
});
test('旧回复草稿不串号，401 不自动重发且原稿留下',async({page})=>{
  const f=await setup(page,{route:'post/p1',write:r=>r.fulfill({status:401,json:{ok:false}})});
  const reply=page.locator('#pf-text');
  await expect(reply).toHaveValue('');
  await reply.fill('本账号的回复草稿');
  await page.locator('#pf-send').click();
  await expect(page.locator('#pf-msg')).toContainText('回复未确认');
  await expect(reply).toHaveValue('本账号的回复草稿');
  expect(f.writes).toHaveLength(1);
  f.user='fixture-b';
  await f.boot('post/p1');
  await expect(reply).toHaveValue('');
});
test('同一回复目标提交一次，迟到成功不清除较新的回复',async({page})=>{
  const posted=deferred(),ready=deferred();
  const f=await setup(page,{route:'post/p1',write:async r=>{posted.resolve();await ready.promise;return r.fulfill({json:{ok:true,id:'r3'}});}});
  await page.locator('[data-reply-to="r1"]').click();
  await page.locator('#pf-text').fill('第一份草稿');
  await page.locator('#pf-send').click();
  await posted.promise;
  await expect(page.locator('#pf-send')).toBeDisabled();
  await page.locator('#pf-text').fill('第二份更新草稿');
  ready.resolve();
  await expect(page.locator('#pf-msg')).toContainText('已提交');
  await expect(page.locator('#pf-text')).toHaveValue('第二份更新草稿');
  expect(f.writes).toEqual([['/api/forum/posts/p1/replies',{body:'第一份草稿',parentId:'r1'}]]);
});
