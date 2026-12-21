const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createAdminAccess}=require('./server/admin-access');
function setup(data=new Map()) {
  let clears=0;
  const options={getState:key=>data.get(key),setState:(key,value)=>data.set(key,value),readJson:async req=>req.body,
    jsonResponse:(res,status,value)=>{res.status=status;res.value=value;},clearCurrent:()=>clears++};
  const service=createAdminAccess(options);
  const req=(body,cookie='',ip='desk')=>({method:body===undefined?'GET':'POST',body,headers:{cookie},socket:{remoteAddress:ip}});
  const response=()=>({headers:{},setHeader(key,value){this.headers[key]=value;},writeHead(status,headers){this.status=status;Object.assign(this.headers,headers);},end(body){this.body=body;}});
  async function call(action,body,cookie='',ip='desk') {const res=response();await service.handle(req(body,cookie,ip),res,'/api/admin-access/'+action);return res;}
  return {service,data,req,response,call,get clears(){return clears;}};
}
test('legacy password migrates to a server-only salted hash and one login shares all four pages',async()=>{
  const s=setup();
  assert.equal((await s.call('status')).value.authorized,false);
  assert.equal(JSON.stringify([...s.data.values()]).includes('337758'),false);
  const login=await s.call('login',{password:'337758'});
  assert.equal(login.status,200);assert.match(login.headers['Set-Cookie'],/HttpOnly; SameSite=Strict/);
  const cookie=login.headers['Set-Cookie'].split(';')[0];
  assert.equal((await s.call('status',undefined,cookie)).value.authorized,true);
  for(const page of ['/util.html','/stats.html','/db-viewer.html','/care.html']) {
    const res=s.response();assert.equal(s.service.gate(s.req(),res,new URL(page,'http://clinic')),true);
    assert.match(res.body,/adminAccessLogin/);assert.doesNotMatch(res.body,/337758/);
    assert.equal(s.service.gate(s.req(undefined,cookie),s.response(),new URL(page,'http://clinic')),false);
  }
  const restarted=setup(s.data);
  assert.equal((await restarted.call('status',undefined,cookie)).value.authorized,true);
});
test('password changes require the current password, persist, invalidate old sessions, and update deletion checks',async()=>{
  const s=setup();const login=await s.call('login',{password:'337758'}),cookie=login.headers['Set-Cookie'].split(';')[0];
  assert.equal((await s.call('password',{currentPassword:'wrong',password:'new-pass'})).status,403);
  assert.equal((await s.call('password',{currentPassword:'337758',password:'x'})).status,400);
  const changed=await s.call('password',{currentPassword:'337758',password:'new-pass'});
  assert.equal(changed.status,200);
  assert.equal((await s.call('status',undefined,cookie)).value.authorized,false);
  assert.equal((await s.call('verify',{password:'337758'})).status,403);
  assert.equal((await s.call('login',{password:'new-pass'})).status,200);
  assert.equal((await s.call('clear-current',{password:'337758'})).status,403);assert.equal(s.clears,0);
  assert.equal((await s.call('clear-current',{password:'new-pass'})).status,200);assert.equal(s.clears,1);
  const restarted=setup(s.data);assert.equal((await restarted.call('verify',{password:'new-pass'})).status,200);
  assert.equal(JSON.stringify([...s.data.values()]).includes('new-pass'),false);
});
test('throttles wrong guesses and preserves ordinary clinic pages; Windows path variants stay protected',async()=>{
  const s=setup();
  for(let i=0;i<5;i++)assert.equal((await s.call('login',{password:'wrong'})).status,403);
  assert.equal((await s.call('login',{password:'337758'})).status,429);
  assert.equal((await s.call('login',{password:'337758'},'','other')).status,200);
  for(const page of ['/','/?view=bed&bed=1','/?view=settings','/reservation-week.html'])
    assert.equal(s.service.gate(s.req(),s.response(),new URL(page,'http://clinic')),false);
  for(const page of ['/UTIL.HTML','/%64b-viewer.html','/stats.html/','/stats.html.'])
    assert.equal(s.service.gate(s.req(),s.response(),new URL(page,'http://clinic')),true);
});
test('no browser hardcoded management password or old sessionStorage bypass remains',()=>{
  for(const page of ['index.html','util.html','stats.html','db-viewer.html','care.html']) {
    const source=fs.readFileSync(page,'utf8');assert.doesNotMatch(source,/337758|khh_authed/);
    assert.match(source,/admin-access\.js/);
  }
});
test('cross-site requests cannot validate deletion or change the password',async()=>{
  const s=setup(),res=s.response(),req=s.req({currentPassword:'337758',password:'new-pass'});
  req.headers={origin:'http://other-site',host:'clinic','sec-fetch-site':'cross-site'};
  await s.service.handle(req,res,'/api/admin-access/password');
  assert.equal(res.status,403);
  assert.equal((await s.call('verify',{password:'337758'})).status,200);
});
