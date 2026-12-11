import {Stage2Client,routes} from './stage2-client.mjs';
const client=new Stage2Client();const $=id=>document.getElementById(id);let viewGeneration=0;
const labels={username:'账号',displayName:'显示名称',nickname:'昵称',name:'名称',title:'标题',status:'状态',displayStatus:'账号状态',online:'在线',os:'系统',group:'分组',id:'编号',nodeid:'设备标识',body:'正文',amount:'金额',planName:'方案',createdAt:'创建时间',balance:'余额',totalPoints:'总积分',points:'积分',totalDays:'使用天数',count:'数量',webEnabled:'网页资格',message:'说明'};
function render(data){
  const root=$('content');root.textContent='';let rows=Array.isArray(data)?data:Array.isArray(data?.orders)?data.orders:Array.isArray(data?.friends)?data.friends:Array.isArray(data?.boards)?data.boards:[data];
  if(!rows.length){root.textContent='暂无记录';return;}
  for(const value of rows){const card=document.createElement('article');card.className='card';let fields=0;
    if(value&&typeof value==='object')for(const [key,label] of Object.entries(labels)){const v=value[key];if(['string','number','boolean'].includes(typeof v)){const line=document.createElement('p');line.textContent=label+'：'+String(v);card.append(line);fields++;}}
    if(!fields){const line=document.createElement('p');line.textContent='数据已返回；此字段尚未完成展示映射。';card.append(line);}root.append(card);
  }
}
async function open(){const seq=++viewGeneration;$('content').textContent='';const [name='home',raw='']=(location.hash.slice(1)||'home').split('/');let param;try{param=decodeURIComponent(raw)||$('reference').value;}catch{param='';}$('status').textContent='正在查询…';
  try{const result=await client.read(name,param);if(seq!==viewGeneration)return;$('status').textContent=result.title+' · '+result.identity;render(result.data);}catch(e){if(seq===viewGeneration)$('status').textContent=e.name==='AbortError'?'查询已取消或超时':e.message;}
}
for(const [name,route] of Object.entries(routes)){const button=document.createElement('button');button.type='button';button.textContent=route.title;button.style.minHeight='44px';button.onclick=()=>{const target='#'+name;if(location.hash===target)open();else location.hash=target;};$('navigation').append(button);}
$('login').onsubmit=async event=>{event.preventDefault();++viewGeneration;$('content').textContent='';const form=new FormData(event.target);const button=event.target.querySelector('button');button.disabled=true;$('status').textContent='正在登录…';try{await client.login(String(form.get('username')),String(form.get('password')));$('status').textContent='登录成功';location.hash='#home';await open();}catch(e){$('status').textContent=e.message;}finally{event.target.elements.password.value='';button.disabled=false;}};
$('refresh').onclick=open;window.addEventListener('hashchange',open);window.addEventListener('pagehide',()=>client.reset());open();
