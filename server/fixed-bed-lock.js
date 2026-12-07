'use strict';
const crypto = require('node:crypto');
const PUBLIC_KEY = 'settings/fixedBedLock';
const SECRET_KEY = '__fixedBedLockSecret';
function createFixedBedLock({getState, setState, broadcast, readJson, jsonResponse}) {
  const attempts = new Map();
  const config = () => ({enabled:getState(PUBLIC_KEY)?.enabled === true,
    revision:getState(PUBLIC_KEY)?.revision || '', hasPassword:Boolean(getState(SECRET_KEY)?.hash)});
  function verifyPassword(req,password) {
    const key=req.socket?.remoteAddress || 'unknown', now=Date.now();
    let attempt=attempts.get(key);
    if (!attempt || now-attempt.since>=60000) {attempt={since:now,count:0};attempts.set(key,attempt);}
    if (attempt.count>=5) return {status:429,error:'입력이 여러 번 틀렸습니다. 1분 후 다시 시도해주세요.'};
    const secret=getState(SECRET_KEY);
    const valid=typeof password==='string' && password.length<=128 && secret?.hash
      && crypto.timingSafeEqual(crypto.scryptSync(password,secret.salt,64),Buffer.from(secret.hash,'hex'));
    if (!valid) {attempt.count++;return {status:403,error:'비밀번호가 맞지 않습니다.'};}
    attempts.delete(key);return {status:200};
  }
  async function handle(req,res,pathname) {
    if (!['/api/fixed-bed-lock','/api/fixed-bed-lock/unlock'].includes(pathname)) return false;
    res.setHeader('Cache-Control','no-store');
    if (pathname === '/api/fixed-bed-lock' && req.method === 'GET') {
      jsonResponse(res,200,config());return true;
    }
    if (req.method !== 'POST') {jsonResponse(res,405,{error:'지원하지 않는 요청입니다.'});return true;}
    const origin=req.headers?.origin;
    let crossSite=req.headers?.['sec-fetch-site']==='cross-site';
    if(origin) {try{crossSite ||= new URL(origin).host!==req.headers.host;}catch{crossSite=true;}}
    if(crossSite){jsonResponse(res,403,{error:'다른 사이트에서 보낸 요청은 허용하지 않습니다.'});return true;}
    const body = await readJson(req) || {};
    if (pathname === '/api/fixed-bed-lock') {
      if (typeof body.enabled !== 'boolean') {jsonResponse(res,400,{error:'잠금 여부를 선택해주세요.'});return true;}
      const password = body.password;
      if (password !== undefined && (typeof password !== 'string' || password.length < 4 || password.length > 128 || !password.trim())) {
        jsonResponse(res,400,{error:'비밀번호는 4~128자로 입력해주세요.'});return true;
      }
      if (body.enabled && !password && !config().hasPassword) {
        jsonResponse(res,400,{error:'먼저 비밀번호를 지정해주세요.'});return true;
      }
      if (password !== undefined) {
        if (config().hasPassword) {
          const checked=verifyPassword(req,body.currentPassword);
          if (checked.status!==200) {jsonResponse(res,checked.status,{error:checked.error});return true;}
        }
        const salt=crypto.randomBytes(16).toString('hex');
        setState(SECRET_KEY,{salt,hash:crypto.scryptSync(password,salt,64).toString('hex')});
      }
      const next={enabled:body.enabled,revision:crypto.randomUUID(),hasPassword:Boolean(getState(SECRET_KEY)?.hash)};
      setState(PUBLIC_KEY,next);attempts.clear();broadcast(PUBLIC_KEY,next);
      jsonResponse(res,200,next);return true;
    }
    const current=config();
    if (!current.enabled) {jsonResponse(res,200,current);return true;}
    const checked=verifyPassword(req,body.password);
    if (checked.status!==200) {jsonResponse(res,checked.status,{error:checked.error});return true;}
    jsonResponse(res,200,current);return true;
  }
  return {handle};
}
module.exports={createFixedBedLock,PUBLIC_KEY};
