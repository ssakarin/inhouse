const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createAdminAccess}=require('./server/admin-access');
function setup(data=new Map(),initialPassword='first-pass') {
  let clears=0;
  const options={getState:key=>data.get(key),setState:(key,value)=>data.set(key,value),readJson:async req=>req.body,
    jsonResponse:(res,status,value)=>{res.status=status;res.value=value;},clearCurrent:()=>clears++,initialPassword};
  const service=createAdminAccess(options);
  const req=(body,cookie='',ip='desk')=>({method:body===undefined?'GET':'POST',body,headers:{cookie},socket:{remoteAddress:ip}});
  const response=()=>({headers:{},setHeader(key,value){this.headers[key]=value;},writeHead(status,headers){this.status=status;Object.assign(this.headers,headers);},end(body){this.body=body;}});
  async function call(action,body,cookie='',ip='desk') {const res=response();await service.handle(req(body,cookie,ip),res,'/api/admin-access/'+action);return res;}
  return {service,data,req,response,call,get clears(){return clears;}};
}
test('initial password from the environment is saved to a server-only salted hash and one login shares all five pages',async()=>{
  const s=setup();
  assert.equal((await s.call('status')).value.authorized,false);
  assert.equal(JSON.stringify([...s.data.values()]).includes('first-pass'),false);
  const login=await s.call('login',{password:'first-pass'});
  assert.equal(login.status,200);assert.match(login.headers['Set-Cookie'],/HttpOnly; SameSite=Strict/);
  const cookie=login.headers['Set-Cookie'].split(';')[0];
  assert.equal((await s.call('status',undefined,cookie)).value.authorized,true);
  for(const page of ['/util.html','/stats.html','/db-viewer.html','/care.html','/admin-herb.html']) {
    const res=s.response();assert.equal(s.service.gate(s.req(),res,new URL(page,'http://clinic')),true);
    assert.match(res.body,/adminAccessLogin/);assert.doesNotMatch(res.body,/first-pass/);
    assert.equal(s.service.gate(s.req(undefined,cookie),s.response(),new URL(page,'http://clinic')),false);
  }
  const restarted=setup(s.data);
  assert.equal((await restarted.call('status',undefined,cookie)).value.authorized,true);
});
test('password changes require the current password, persist, invalidate old sessions, and update deletion checks',async()=>{
  const s=setup();const login=await s.call('login',{password:'first-pass'}),cookie=login.headers['Set-Cookie'].split(';')[0];
  assert.equal((await s.call('password',{currentPassword:'wrong',password:'new-pass'})).status,403);
  assert.equal((await s.call('password',{currentPassword:'first-pass',password:'x'})).status,400);
  const changed=await s.call('password',{currentPassword:'first-pass',password:'new-pass'});
  assert.equal(changed.status,200);
  assert.equal((await s.call('status',undefined,cookie)).value.authorized,false);
  assert.equal((await s.call('verify',{password:'first-pass'})).status,403);
  assert.equal((await s.call('login',{password:'new-pass'})).status,200);
  assert.equal((await s.call('clear-current',{password:'first-pass'})).status,403);assert.equal(s.clears,0);
  assert.equal((await s.call('clear-current',{password:'new-pass'})).status,200);assert.equal(s.clears,1);
  const restarted=setup(s.data);assert.equal((await restarted.call('verify',{password:'new-pass'})).status,200);
  assert.equal(JSON.stringify([...s.data.values()]).includes('new-pass'),false);
});
test('throttles wrong guesses and preserves ordinary clinic pages; Windows path variants stay protected',async()=>{
  const s=setup();
  for(let i=0;i<5;i++)assert.equal((await s.call('login',{password:'wrong'})).status,403);
  assert.equal((await s.call('login',{password:'first-pass'})).status,429);
  assert.equal((await s.call('login',{password:'first-pass'},'','other')).status,200);
  for(const page of ['/','/?view=bed&bed=1','/?view=settings','/reservation-week.html','/preparation.html','/?view=desk'])
    assert.equal(s.service.gate(s.req(),s.response(),new URL(page,'http://clinic')),false);
  for(const page of ['/UTIL.HTML','/%64b-viewer.html','/stats.html/','/stats.html.'])
    assert.equal(s.service.gate(s.req(),s.response(),new URL(page,'http://clinic')),true);
});
test('no browser hardcoded management password or old sessionStorage bypass remains',()=>{
  for(const page of ['index.html','util.html','stats.html','db-viewer.html','care.html','preparation.html']) {
    const source=fs.readFileSync(page,'utf8');assert.doesNotMatch(source,/khh_authed/);
    assert.match(source,/admin-access\.js/);
  }
});
test('cross-site requests cannot validate deletion or change the password',async()=>{
  const s=setup(),res=s.response(),req=s.req({currentPassword:'first-pass',password:'new-pass'});
  req.headers={origin:'http://other-site',host:'clinic','sec-fetch-site':'cross-site'};
  await s.service.handle(req,res,'/api/admin-access/password');
  assert.equal(res.status,403);
  assert.equal((await s.call('verify',{password:'first-pass'})).status,200);
});
test('without any saved password only the server PC itself can set the first one, once',async()=>{
  const s=setup(new Map(),'');
  const local={remoteAddress:'127.0.0.1'},lan={remoteAddress:'192.168.0.20'};
  async function send(action,body,socket,headers) {
    const res=s.response();
    await s.service.handle({method:'POST',body,headers,socket},res,'/api/admin-access/'+action);
    return res;
  }
  const page=(socket,host)=>{const res=s.response();s.service.gate({headers:{host},socket},res,new URL('/care.html','http://clinic'));return res.body;};
  assert.equal((await send('login',{password:''},local,{host:'localhost:8787'})).status,409);
  assert.equal((await send('verify',{password:'anything'},lan,{host:'192.168.0.5:8787'})).status,409);
  assert.match(page(local,'localhost:8787'),/data-action="setup"/);
  assert.doesNotMatch(page(lan,'192.168.0.5:8787'),/data-action="setup"|name="password"/);
  assert.equal((await send('setup',{password:'chosen'},lan,{host:'192.168.0.5:8787'})).status,403);
  assert.equal((await send('setup',{password:'chosen'},local,{host:'other.example'})).status,403);
  assert.equal((await send('setup',{password:'chosen'},local,{host:'localhost:8787',origin:'http://other-site'})).status,403);
  assert.equal((await send('setup',{password:'abc'},local,{host:'localhost:8787'})).status,400);
  assert.equal(s.data.size,0);
  const done=await send('setup',{password:'chosen'},local,{host:'localhost:8787',origin:'http://localhost:8787'});
  assert.equal(done.status,200);assert.match(done.headers['Set-Cookie'],/^clinic_admin=/);
  assert.equal((await send('setup',{password:'again'},local,{host:'localhost:8787'})).status,409);
  assert.equal((await send('login',{password:'chosen'},lan,{host:'192.168.0.5:8787'})).status,200);
  assert.match(page(local,'localhost:8787'),/관리 페이지 로그인/);
});
test('관리 로그아웃은 현재 세션만 만료시키고 환자 데이터는 건드리지 않는다',async()=>{
  const s=setup();
  const login=async()=> (await s.call('login',{password:'first-pass'})).headers['Set-Cookie'].split(';')[0];
  const a=await login(),b=await login();
  const req=s.req({},a),res=s.response();
  req.headers['sec-fetch-site']='cross-site';
  await s.service.handle(req,res,'/api/admin-access/logout');
  assert.equal(res.status,403);
  assert.equal(s.service.authorized(s.req(undefined,a)),true);
  const logout=await s.call('logout',{},a);
  assert.equal(logout.status,200);
  assert.match(logout.headers['Set-Cookie'],/Max-Age=0/);
  assert.equal(s.service.authorized(s.req(undefined,a)),false);
  assert.equal(s.service.authorized(s.req(undefined,b)),true);
  assert.equal((await s.call('logout',{})).status,200);
  assert.equal(s.clears,0);
});
