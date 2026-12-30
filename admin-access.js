(function() {
  'use strict';
  async function request(action,body) {
    const response=await fetch('/api/admin-access/'+action,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'요청에 실패했습니다. 서버 연결을 확인해주세요.');
    return result;
  }
  window.AdminAccess={request};
  const login=document.getElementById('adminAccessLogin');
  if(login) {
    async function resumeLogin() {
      try { if ((await request('status')).authorized) location.reload(); } catch {}
    }
    window.addEventListener('care-visible',resumeLogin);
    window.addEventListener('preparation-visible',resumeLogin);
    window.addEventListener('focus',resumeLogin);
    login.elements.password.focus();
    login.addEventListener('submit',async event=>{
      event.preventDefault();const input=login.elements.password,confirm=login.elements.confirm,button=login.querySelector('button'),status=document.getElementById('adminAccessLoginStatus');
      if(confirm && confirm.value!==input.value){status.textContent='비밀번호 확인이 일치하지 않습니다.';return;}
      button.disabled=true;status.textContent='확인 중…';
      try {await request(login.dataset.action||'login',{password:input.value});input.value='';location.reload();}
      catch(error){status.textContent=error.message;input.value='';input.focus();button.disabled=false;}
    });
    return;
  }
  const logout=document.getElementById('adminLogout');
  if(logout)logout.addEventListener('click',async()=>{
    logout.disabled=true;
    try{
      await request('logout',{});
      try{localStorage.setItem('clinic.admin.logout',String(Date.now()));}catch{}
      const care=document.getElementById('carePanel');
      if(care?.hasAttribute('src'))care.removeAttribute('src');
      const herb=document.getElementById('preparationPanel');
      if(herb?.getAttribute('src')==='admin-herb.html')herb.removeAttribute('src');
      window.showToast('이 브라우저에서 관리 로그아웃했습니다.');
    }catch(error){window.showToast(error.message);}
    finally{logout.disabled=false;}
  });
  const form=document.getElementById('adminPasswordSettingsForm');
  if(form)form.addEventListener('submit',async event=>{
    event.preventDefault();const current=document.getElementById('adminCurrentPassword'),password=document.getElementById('adminNewPassword'),confirm=document.getElementById('adminConfirmPassword');
    const status=document.getElementById('adminPasswordSettingsStatus'),button=form.querySelector('button');
    if(password.value!==confirm.value){status.textContent='새 비밀번호 확인이 일치하지 않습니다.';return;}
    button.disabled=true;status.textContent='저장 중…';
    try {await request('password',{currentPassword:current.value,password:password.value});form.reset();status.textContent='관리 비밀번호가 변경됐습니다. 다른 브라우저에서는 새 비밀번호로 다시 접속해주세요.';}
    catch(error){status.textContent=error.message;}
    finally{button.disabled=false;}
  });
  if(['/util.html','/stats.html','/db-viewer.html','/care.html','/admin-herb.html'].includes(location.pathname)) {
    async function check(){if(document.hidden)return;try{if(!(await request('status')).authorized)location.reload();}catch{}}
    window.addEventListener('storage',e=>{if(e.key==='clinic.admin.logout')location.reload();});
    window.addEventListener('pageshow',e=>{if(e.persisted)check();});
    window.addEventListener('preparation-visible',check);
    window.addEventListener('care-visible',check);
    setInterval(check,30000);window.addEventListener('focus',check);
  }
})();
