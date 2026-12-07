(function(root) {
  'use strict';
  function createLockState(fixed) {
    let config = null, unlockedRevision = null;
    return {
      get config() { return config; },
      get locked() { return fixed && (!config || (config.enabled && unlockedRevision !== config.revision)); },
      apply(value) { config = {enabled:value?.enabled === true,revision:value?.revision || '',hasPassword:value?.hasPassword === true}; },
      unlock(revision) { if (config?.enabled && config.revision === revision) unlockedRevision = revision; },
      relock() { unlockedRevision = null; }
    };
  }
  if (typeof module === 'object' && module.exports) {module.exports={createLockState};return;}
  const params = new URLSearchParams(location.search), bed = Number(params.get('bed'));
  const fixed = params.get('view') === 'bed' && Number.isInteger(bed)
    && ((bed >= 1 && bed <= 15 && bed !== 7) || (bed >= 101 && bed <= 110));
  const state = createLockState(fixed);
  let configVersion = 0;
  const style=document.createElement('style');
  style.textContent=`
    #fixedBedLockOverlay{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:#07111f;color:#eaf3ff;padding:24px;font-family:system-ui,sans-serif}
    #fixedBedLockOverlay[hidden],#fixedBedRelock[hidden]{display:none!important}
    #fixedBedLockOverlay form{width:min(360px,100%);display:grid;gap:16px;text-align:center}
    #fixedBedLockOverlay h1{font-size:24px;margin:0}
    #fixedBedLockOverlay p{margin:0;line-height:1.5;font-size:14px}
    #fixedBedLockOverlay input{width:100%;box-sizing:border-box;padding:14px;border-radius:10px;border:1px solid #7398bd;background:#16243a;color:white;font-size:20px;text-align:center}
    #fixedBedLockOverlay button,#fixedBedRelock{border:1px solid #7398bd;border-radius:10px;padding:12px;background:#163f60;color:white;font-size:16px;cursor:pointer}
    #fixedBedRelock{position:fixed;right:12px;top:12px;z-index:10001;font-size:12px;padding:6px 10px}
    #fixedBedLockSettingsForm input{margin:4px 0;width:100%;box-sizing:border-box}
  `;
  document.head.append(style);
  let overlay, input, status, unlockButton, retryButton, relock;
  if (fixed) {
    overlay=document.createElement('section');overlay.id='fixedBedLockOverlay';
    overlay.setAttribute('aria-label','고정 베드 화면 잠금');
    overlay.innerHTML='<form><h1>화면이 잠겼습니다</h1><p>비밀번호를 입력해 잠금을 해제하세요.</p><input type="password" autocomplete="current-password" maxlength="128" aria-label="잠금 해제 비밀번호" placeholder="비밀번호"><button type="submit">잠금 해제</button><p role="status" aria-live="polite">잠금 설정 확인 중…</p><button type="button" data-retry>연결 다시 확인</button></form>';
    document.body.append(overlay);
    input=overlay.querySelector('input');status=overlay.querySelector('[role="status"]');
    unlockButton=overlay.querySelector('button[type="submit"]');retryButton=overlay.querySelector('[data-retry]');
    relock=document.createElement('button');relock.id='fixedBedRelock';relock.textContent='화면 잠금';relock.hidden=true;
    relock.addEventListener('click',()=>{state.relock();render();});document.body.append(relock);
    retryButton.addEventListener('click',load);
    overlay.querySelector('form').addEventListener('submit',async event=>{
      event.preventDefault();if(!state.config) return;
      unlockButton.disabled=true;status.textContent='확인 중…';
      const revision=state.config.revision;
      try {
        const result=await request('/api/fixed-bed-lock/unlock',{password:input.value});
        input.value='';
        if (state.config.revision === revision && result.revision === revision) state.unlock(revision);
        render();
        if (state.locked) status.textContent='잠금 설정이 변경됐습니다. 다시 입력해주세요.';
      } catch(error) {status.textContent=error.message;input.value='';input.focus();}
      finally {unlockButton.disabled=!state.config;}
    });
  }
  function render() {
    if(!fixed) return;
    const wasLocked=document.documentElement.classList.contains('fixed-bed-locked');
    document.documentElement.classList.toggle('fixed-bed-locked',state.locked);
    overlay.hidden=!state.locked;
    relock.hidden=!state.config?.enabled || state.locked;
    unlockButton.disabled=!state.config;
    if(state.config) {
      status.textContent='';retryButton.hidden=true;
      if(state.locked && !wasLocked) {input.value='';input.focus();}
    }
  }
  function applyConfig(value) {
    configVersion++;state.apply(value);render();
    const toggle=document.getElementById('fixedBedLockEnabled');
    if(toggle) {toggle.checked=state.config.enabled;toggle.disabled=false;}
    const save=document.getElementById('fixedBedLockSave');if(save) save.disabled=false;
    const current=document.getElementById('fixedBedLockCurrentPassword');
    if(current) {current.hidden=!state.config.hasPassword;current.disabled=!state.config.hasPassword;}
    const note=document.getElementById('fixedBedLockSettingsStatus');
    if(note) note.textContent='';
  }
  root.FixedBedLockUI={applyConfig};
  async function request(url,body) {
    const response=await fetch(url,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(response.status===401) throw Error('로그인이 필요합니다. 화면을 새로고침해주세요.');
    const result=await response.json();
    if(!response.ok) throw Error(result.error || '요청에 실패했습니다. 연결을 확인해주세요.');
    return result;
  }
  async function load() {
    const version=configVersion;
    try {const value=await request('/api/fixed-bed-lock');if(version===configVersion) applyConfig(value);}
    catch(error) {
      if(version!==configVersion) return;
      const note=fixed?status:document.getElementById('fixedBedLockSettingsStatus');
      if(note) note.textContent='잠금 설정을 불러오지 못했습니다. 서버 연결을 확인해주세요.';
    }
  }
  const form=document.getElementById('fixedBedLockSettingsForm');
  if(form) {
    const toggle=document.getElementById('fixedBedLockEnabled'),save=document.getElementById('fixedBedLockSave');
    toggle.disabled=true;save.disabled=true;
    toggle.addEventListener('change',async()=>{
      const note=document.getElementById('fixedBedLockSettingsStatus');
      const previous=state.config?.enabled === true,enabled=toggle.checked;
      if(enabled && !state.config?.hasPassword) {
        toggle.checked=previous;
        note.textContent='먼저 비밀번호를 입력하고 잠금 설정 저장을 눌러주세요.';
        document.getElementById('fixedBedLockNewPassword').focus();return;
      }
      toggle.disabled=true;save.disabled=true;note.textContent='저장 중…';
      try {
        applyConfig(await request('/api/fixed-bed-lock',{enabled}));
        note.textContent=enabled?'태블릿 잠금 켜짐':'태블릿 잠금 꺼짐';
      } catch(error) {toggle.checked=state.config?.enabled === true;note.textContent=error.message;}
      finally {toggle.disabled=false;save.disabled=false;}
    });
    form.addEventListener('submit',async event=>{
      event.preventDefault();const note=document.getElementById('fixedBedLockSettingsStatus');
      const password=document.getElementById('fixedBedLockNewPassword'),confirm=document.getElementById('fixedBedLockConfirmPassword');
      const current=document.getElementById('fixedBedLockCurrentPassword');
      if(password.value && state.config?.hasPassword && !current.value) {note.textContent='현재 fixed bed 비밀번호를 입력해주세요.';current.focus();return;}
      if(password.value!==confirm.value) {note.textContent='비밀번호 확인이 일치하지 않습니다.';return;}
      save.disabled=true;note.textContent='저장 중…';
      try {
        const value=await request('/api/fixed-bed-lock',{enabled:toggle.checked,...(password.value?{password:password.value,currentPassword:current.value}:{})});
        current.value='';password.value='';confirm.value='';applyConfig(value);
      } catch(error) {note.textContent=error.message;}
      finally {save.disabled=false;}
    });
  }
  render();load();
})(typeof window !== 'undefined' ? window : globalThis);
