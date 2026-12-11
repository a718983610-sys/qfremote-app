export const routes = Object.freeze({
  login:{title:'登录'}, register:{title:'注册',unavailable:'本轮只读控制台保留注册入口说明，尚未接入注册提交。'},
  gate:{title:'账号资格',path:'/license/api/me'},home:{title:'首页',path:'/home/api/stats'},
  devices:{title:'我的设备',path:'/home/api/stats',select:'devices'},device:{title:'设备详情',path:'/home/api/stats',select:'devices'},
  friends:{title:'好友',path:'/api/friends/me'},chat:{title:'聊天联系人',path:'/chat/api/friends'},
  forum:{title:'论坛',path:'/api/forum/boards'},post:{title:'帖子详情',path:'/api/forum/posts/'},
  support:{title:'客服',unavailable:'仅查看客服入口说明；本轮不创建客服会话、不发送消息、不启动 AI。'},
  purchase:{title:'会员权益',path:'/license/api/me'},orders:{title:'我的订单',path:'/license/api/pay/orders'},
  points:{title:'我的积分',path:'/points/api/me'},profile:{title:'个人资料',path:'/profile/api/me'},
  appeal:{title:'申诉进度',unavailable:'受限账号保持受限状态。现有申诉需要单独核验，本轮不提交或裁定工单。'}
});
const readPaths = new Set(Object.values(routes).map(r=>r.path).filter(Boolean));
export function permitted(method,path){
  if (method !== 'GET') return method === 'POST' && path === '/qf-login';
  return readPaths.has(path) || /^\/api\/forum\/posts\/p\d+$/.test(path);
}
export class Stage2Client {
  constructor(fetcher=globalThis.fetch.bind(globalThis)){ this.fetcher=fetcher;this.generation=0;this.identity=null;this.pending=null; }
  reset(){this.generation++;this.identity=null;if(this.pending)this.pending.abort();}
  async request(method,path,body,signal){
    if(!permitted(method,path))throw Object.assign(new Error('本轮未开放此操作'),{code:'OUT_OF_SCOPE'});
    const response=await this.fetcher(path,{method,credentials:'same-origin',cache:'no-store',redirect:'follow',signal,headers:body?{'Content-Type':'application/x-www-form-urlencoded'}:{},body:body?new URLSearchParams(body).toString():undefined});
    const loginResult=response.headers.get('x-qf-login-result');
    if(method==='POST' && ['frozen','banned','locked'].includes(loginResult))throw Object.assign(new Error('账号当前受限'),{status:403,code:'ACCOUNT_RESTRICTED'});
    const type=response.headers.get('content-type')||'';
    const data=type.includes('json')?await response.json():null;
    if(!response.ok || (data && (data.ok===false || data.forceLogout || data.activeBan))){

      throw Object.assign(new Error(response.status===401?'登录已失效':response.status===403||data?.forceLogout||data?.activeBan?'账号当前受限':data?.msg||'服务暂时不可用'),{status:data?.forceLogout||data?.activeBan?403:response.status,code:data?.code||'BACKEND_FAILED'});
    }
    if(method==='GET' && (!data||typeof data!=='object'))throw Object.assign(new Error('服务返回格式无效'),{code:'INVALID_RESPONSE'});
    return data;
  }
  async login(username,password){
    this.reset();const generation=this.generation;const ctl=new AbortController();this.pending=ctl;const timer=setTimeout(()=>ctl.abort(),15000);
    try {
      await this.request('POST','/qf-login',{username,password,action:'login'},ctl.signal);
      const me=await this.request('GET','/license/api/me',null,ctl.signal);
      if(generation!==this.generation)throw Object.assign(new Error('登录状态已变化'),{code:'STALE'});
      if(!me.username||me.ok!==true||me.username.toLowerCase()!==username.trim().toLowerCase())throw new Error('登录未通过权威校验');
      this.identity=me.username;return me;
    } finally {clearTimeout(timer);if(this.pending===ctl)this.pending=null;}
  }
  async read(name,param){
    const route=routes[name];if(!route)throw Object.assign(new Error('页面不存在'),{code:'UNKNOWN_ROUTE'});
    if(!route.path)throw Object.assign(new Error(route.unavailable||'请先登录'),{code:'NOT_WIRED'});
    if(this.pending)this.pending.abort();const ctl=new AbortController();this.pending=ctl;const generation=++this.generation;const timer=setTimeout(()=>ctl.abort(),10000);
    try {
      const me=await this.request('GET','/license/api/me',null,ctl.signal);
      if(generation!==this.generation)throw Object.assign(new Error('旧响应已丢弃'),{code:'STALE'});
      if(!me.username||me.ok!==true)throw new Error('会话校验失败');
      if(this.identity&&this.identity!==me.username){this.identity=null;throw Object.assign(new Error('账号已变化，请重新登录'),{code:'IDENTITY_CHANGED'});}
      this.identity=me.username;
      let path=route.path;
      if(name==='post'){if(!/^p\d+$/.test(param||''))throw new Error('请提供有效帖子编号');path+=param;}
      let data=path==='/license/api/me'?me:await this.request('GET',path,null,ctl.signal);
      if(generation!==this.generation)throw Object.assign(new Error('旧响应已丢弃'),{code:'STALE'});
      if(route.select){if(!Array.isArray(data[route.select]))throw Object.assign(new Error('设备列表响应格式无效'),{code:'INVALID_RESPONSE'});data=data[route.select];}
      if(name==='device'){
        const matches=Array.isArray(data)?data.filter(d=>String(d.nodeid||d.id||d.name)===param):[];
        if(matches.length!==1)throw new Error('设备不存在、不可见或名称不唯一');data=matches[0];
      }
      return {name,title:route.title,identity:me.username,data};
    } catch(e){if(generation===this.generation && ([401,403].includes(e.status)||e.code==='ACCOUNT_RESTRICTED'))this.identity=null;throw e;} finally {clearTimeout(timer);if(this.pending===ctl)this.pending=null;}
  }
}
