(() => {
  'use strict';
  const dialog = document.querySelector('#feedback-window');
  if (!dialog) return;
  const form = dialog.querySelector('form');
  const send = form.querySelector('[type=submit]');
  const status = form.querySelector('[role=status]');
  const path = '/api/qfr-feedback/v1';
  let enabled = false, pending = false, previous = '';
  let id;
  const show = async () => {
    if (!dialog.open) dialog.showModal();
    if (pending || enabled) return;
    try {
      const r = await fetch(path + '/status', {cache:'no-store', redirect:'error', credentials:'omit'});
      enabled = r.ok && (await r.json()).inboxVerified === true;
    } catch { enabled = false; }
    if (enabled) {
      send.disabled = false;
      status.textContent = '请勿填写密码、密钥或验证码。';
    }
  };
  document.querySelectorAll('a[href="#feedback"]').forEach(a=>a.addEventListener('click',e=>{
    e.preventDefault();
    show();
  }));
  if (location.hash === '#feedback') show();
  window.addEventListener('hashchange',()=>{ if(location.hash==='#feedback')show(); });
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  form.onsubmit = async e => {
    e.preventDefault();
    if (!enabled || pending || !form.reportValidity()) return;
    const input = Object.fromEntries(new FormData(form));
    const draft = JSON.stringify(input);
    if (previous !== draft) {id=crypto.randomUUID();previous=draft;}
    pending = send.disabled = true;
    form.querySelector('fieldset').disabled = true;
    status.textContent = '正在确认送达…';
    try {
      const r = await fetch(path, {method:'POST',headers:{'Content-Type':'application/json'},
        redirect:'error',credentials:'omit',signal:AbortSignal.timeout(15000),
        body:JSON.stringify({...input,id,attachment:null})});
      const result = await r.json();
      if (!r.ok || result.code!=='DELIVERED' || result.id!==id) throw Error();
      form.reset();
      previous='';
      status.textContent = '反馈已送达。回执编号 '+id;
    } catch {
      status.textContent = '暂未确认送达，草稿还在。请稍后重试。';
    } finally {
      form.querySelector('fieldset').disabled=false;
      pending=send.disabled=false;
    }
  };
})();
