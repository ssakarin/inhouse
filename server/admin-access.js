'use strict';
const crypto=require('node:crypto');
const path=require('node:path');
const PAGES=new Set(['/util.html','/stats.html','/db-viewer.html','/care.html','/admin-herb.html']);
const CONFIG='__adminAccessConfig',SESSIONS='__adminAccessSessions',COOKIE='clinic_admin';
function createAdminAccess({getState,setState,readJson,jsonResponse,clearCurrent,initialPassword=''}) {
  const attempts=new Map();
  function hash(password) {const salt=crypto.randomBytes(16).toString('hex');return {salt,hash:crypto.scryptSync(password,salt,64).toString('hex'),revision:crypto.randomUUID()};}
  // 저장된 비밀번호가 없으면 null. 코드에는 기본 비밀번호를 두지 않고, 서버 PC에서 처음 한 번 정한다.
  function config() {
    let value=getState(CONFIG);
    if(!value?.hash){
      if(!initialPassword)return null;
      value=hash(initialPassword);setState(CONFIG,value);
    }
    return value;
  }
  function onServerPc(req) {
    return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)
      && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers?.host||'');
  }
  function crossSite(req) {
    const origin=req.headers?.origin;
    if(req.headers?.['sec-fetch-site']==='cross-site')return true;
    try{return Boolean(origin) && new URL(origin).host!==req.headers.host;}catch{return true;}
  }
  const validNew=password=>typeof password==='string' && password.length>=4 && password.length<=128 && Boolean(password.trim());
  function check(req,password) {
    const stored=config();
    if(!stored)return {status:409,error:'관리 비밀번호가 아직 없습니다. 서버 PC에서 환자관리를 열어 먼저 정해주세요.'};
    const key=req.socket?.remoteAddress || 'unknown',now=Date.now();
    let attempt=attempts.get(key);
    if(!attempt || now-attempt.since>=60000){attempt={since:now,count:0};attempts.set(key,attempt);}
    if(attempt.count>=5)return {status:429,error:'입력이 여러 번 틀렸습니다. 1분 후 다시 시도해주세요.'};
    const valid=typeof password==='string' && password.length<=128
      && crypto.timingSafeEqual(crypto.scryptSync(password,stored.salt,64),Buffer.from(stored.hash,'hex'));
    if(!valid){attempt.count++;return {status:403,error:'비밀번호가 맞지 않습니다.'};}
    attempts.delete(key);return {status:200};
  }
  function requirePassword(req,res,password) {
    if(crossSite(req)){jsonResponse(res,403,{error:'다른 사이트에서 보낸 요청은 허용하지 않습니다.'});return false;}
    const result=check(req,password);
    if(result.status!==200){jsonResponse(res,result.status,{error:result.error});return false;}
    return true;
  }
  function sessionToken(req) {
    const cookie=String(req.headers.cookie||'').split(';').map(p=>p.trim()).find(p=>p.startsWith(COOKIE+'='));
    return cookie?.slice(COOKIE.length+1);
  }
  function authorized(req) {
    const token=sessionToken(req);
    if(!token)return false;
    const session=(getState(SESSIONS)||{})[token];
    return Boolean(session && session.expiresAt>Date.now() && session.revision===config()?.revision);
  }
  function login(req,res) {
    const now=Date.now(),sessions=Object.fromEntries(Object.entries(getState(SESSIONS)||{}).filter(([,v])=>v.expiresAt>now));
    const token=crypto.randomBytes(32).toString('hex');
    sessions[token]={expiresAt:now+12*60*60*1000,revision:config().revision};setState(SESSIONS,sessions);
    res.setHeader('Set-Cookie',`${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
  }
  async function handle(req,res,pathname) {
    if(!pathname.startsWith('/api/admin-access/'))return false;
    res.setHeader('Cache-Control','no-store');
    if(pathname==='/api/admin-access/status' && req.method==='GET') {
      config();jsonResponse(res,200,{authorized:authorized(req)});return true;
    }
    if(req.method!=='POST'){jsonResponse(res,405,{error:'지원하지 않는 요청입니다.'});return true;}
    if(pathname==='/api/admin-access/logout'){
      if(crossSite(req)){jsonResponse(res,403,{error:'다른 사이트에서 보낸 요청입니다.'});return true;}
      const token=sessionToken(req), sessions=getState(SESSIONS)||{};
      if(token && Object.hasOwn(sessions,token)){
        const rest={...sessions};delete rest[token];setState(SESSIONS,rest);
      }
      res.setHeader('Set-Cookie',COOKIE+'=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      jsonResponse(res,200,{ok:true});return true;
    }
    if(!['setup','login','password','verify','clear-current'].some(action=>pathname==='/api/admin-access/'+action))return false;
    const body=await readJson(req)||{};
    if(pathname.endsWith('/setup')) {
      const error=crossSite(req) || !onServerPc(req) ? [403,'서버 PC에서만 처음 비밀번호를 정할 수 있습니다.']
        : config() ? [409,'이미 관리 비밀번호가 있습니다. 새로고침 후 접속해주세요.']
        : validNew(body.password) ? null : [400,'비밀번호는 4~128자로 입력해주세요.'];
      if(error){jsonResponse(res,error[0],{error:error[1]});return true;}
      setState(CONFIG,hash(body.password));login(req,res);
      jsonResponse(res,200,{ok:true});return true;
    }
    if(pathname.endsWith('/password')) {
      if(!validNew(body.password)) {
        jsonResponse(res,400,{error:'새 비밀번호는 4~128자로 입력해주세요.'});return true;
      }
      if(!requirePassword(req,res,body.currentPassword))return true;
      setState(CONFIG,hash(body.password));setState(SESSIONS,{});attempts.clear();login(req,res);
      jsonResponse(res,200,{ok:true});return true;
    }
    if(!requirePassword(req,res,body.password))return true;
    if(pathname.endsWith('/login'))login(req,res);
    if(pathname.endsWith('/clear-current'))clearCurrent();
    jsonResponse(res,200,{ok:true});return true;
  }
  function gate(req,res,url) {
    let pathname;
    try {
      pathname='/'+path.win32.basename(decodeURIComponent(url.pathname).replace(/[\\/]+$/,'')).split(':')[0].replace(/[. ]+$/,'').toLowerCase();
    } catch{return false;}
    if(!PAGES.has(pathname) || authorized(req))return false;
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    // No protected page HTML or scripts are served before server authentication.
    const input=(name,label,autocomplete)=>`<input name="${name}" type="password" autocomplete="${autocomplete}" maxlength="128" placeholder="${label}" aria-label="${label}" required>`;
    const status='<p id="adminAccessLoginStatus" role="status" aria-live="polite"></p>';
    const form=config()
      ? `<form id="adminAccessLogin"><h1>관리 페이지 로그인</h1><p>유틸 · 통계 · DB · 환자관리 · 한약 공통 비밀번호</p>${input('password','비밀번호','current-password')}<button type="submit">접속</button>${status}</form>`
      : onServerPc(req)
      ? `<form id="adminAccessLogin" data-action="setup"><h1>관리 비밀번호 정하기</h1><p>유틸 · 통계 · DB · 환자관리 · 한약에 함께 쓸 비밀번호를 처음 한 번 정합니다. 4자 이상 입력하세요.</p>${input('password','새 비밀번호','new-password')}${input('confirm','새 비밀번호 확인','new-password')}<button type="submit">저장하고 접속</button>${status}</form>`
      : '<form><h1>관리 비밀번호가 없습니다</h1><p>서버 PC의 브라우저에서 http://localhost 주소로 환자관리를 열어 먼저 정해주세요.</p></form>';
    res.end(`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>관리 페이지 로그인</title><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#07111f;color:#eaf3ff;font-family:system-ui}form{width:min(340px,calc(100vw - 48px));display:grid;gap:16px}h1{font-size:23px;margin:0}input,button{font:inherit;padding:14px;border:1px solid #7398bd;border-radius:10px;background:#16243a;color:white;box-sizing:border-box;width:100%}button{background:#163f60;cursor:pointer}p{font-size:14px;margin:0;line-height:1.5}</style>${form}<script src="/admin-access.js" defer></script></html>`);
    return true;
  }
  return {handle,gate,requirePassword,authorized};
}
module.exports={createAdminAccess};
