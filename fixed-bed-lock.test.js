const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createLockState}=require('./fixed-bed-lock');
const {createFixedBedLock,PUBLIC_KEY}=require('./server/fixed-bed-lock');
function server() {
  const data=new Map(),events=[];
  const service=createFixedBedLock({getState:k=>data.get(k),setState:(k,v)=>data.set(k,v),
    broadcast:(key,value)=>events.push({key,value}),readJson:async req=>req.body,
    jsonResponse:(res,status,value)=>{res.status=status;res.value=value;}});
  async function call(path='/api/fixed-bed-lock',body,ip='tablet') {
    const res={setHeader(){}};await service.handle({method:body===undefined?'GET':'POST',body,socket:{remoteAddress:ip}},res,path);return res;
  }
  return {data,events,call};
}
test('setting requires a password, stores only salted hash, broadcasts only public config and persists',async()=>{
  const s=server();assert.equal((await s.call()).value.enabled,false);
  assert.equal((await s.call(undefined,{enabled:true})).status,400);
  assert.equal((await s.call(undefined,{enabled:true,password:'a'})).status,400);
  const enabled=await s.call(undefined,{enabled:true,password:'test-pass'});
  assert.equal(enabled.status,200);assert.equal(enabled.value.hasPassword,true);
  assert.equal(JSON.stringify([...s.data.values()]).includes('test-pass'),false);
  assert.deepEqual(s.events,[{key:PUBLIC_KEY,value:enabled.value}]);
  assert.deepEqual((await s.call()).value,enabled.value);
  const unlock=await s.call('/api/fixed-bed-lock/unlock',{password:'test-pass'});
  assert.equal(unlock.value.revision,enabled.value.revision);
  const changed=await s.call(undefined,{enabled:true,password:'next-pass',currentPassword:'test-pass'});
  assert.notEqual(changed.value.revision,enabled.value.revision);
  assert.equal((await s.call('/api/fixed-bed-lock/unlock',{password:'test-pass'})).status,403);
  assert.equal((await s.call('/api/fixed-bed-lock/unlock',{password:'next-pass'})).status,200);
  await s.call(undefined,{enabled:false});
  assert.equal((await s.call('/api/fixed-bed-lock/unlock',{password:'wrong'})).value.enabled,false);
});
test('only first password setup skips current password; subsequent changes require it even while OFF',async()=>{
  const s=server();
  assert.equal((await s.call(undefined,{enabled:false,password:'first-pass'})).status,200);
  const before=(await s.call()).value, events=s.events.length;
  assert.equal((await s.call(undefined,{enabled:false,password:'next-pass'})).status,403);
  assert.equal((await s.call(undefined,{enabled:false,password:'next-pass',currentPassword:'wrong'})).status,403);
  assert.deepEqual((await s.call()).value,before);assert.equal(s.events.length,events);
  assert.equal((await s.call(undefined,{enabled:true})).status,200);
  assert.equal((await s.call('/api/fixed-bed-lock/unlock',{password:'first-pass'})).status,200);
  assert.equal((await s.call(undefined,{enabled:false,password:'next-pass',currentPassword:'first-pass'})).status,200);
  await s.call(undefined,{enabled:true});
  assert.equal((await s.call('/api/fixed-bed-lock/unlock',{password:'first-pass'})).status,403);
  assert.equal((await s.call('/api/fixed-bed-lock/unlock',{password:'next-pass'})).status,200);
});
test('wrong passwords are rejected and attempts are limited per device',async()=>{
  const s=server();await s.call(undefined,{enabled:true,password:'test-pass'});
  for(let i=0;i<5;i++) assert.equal((await s.call('/api/fixed-bed-lock/unlock',{password:'wrong'})).status,403);
  assert.equal((await s.call('/api/fixed-bed-lock/unlock',{password:'test-pass'})).status,429);
  assert.equal((await s.call('/api/fixed-bed-lock/unlock',{password:'test-pass'},'other')).status,200);
});
test('fixed screen fails closed, unlocks locally, relocks on revision change, and OFF unlocks immediately',()=>{
  const a=createLockState(true),b=createLockState(true);
  assert.equal(a.locked,true);
  for(const s of [a,b])s.apply({enabled:true,revision:'one'});
  a.unlock('wrong');assert.equal(a.locked,true);
  a.unlock('one');assert.equal(a.locked,false);assert.equal(b.locked,true);
  a.apply({enabled:true,revision:'one'});assert.equal(a.locked,false);
  a.apply({enabled:true,revision:'two'});assert.equal(a.locked,true);
  a.unlock('one');assert.equal(a.locked,true);
  a.unlock('two');a.relock();assert.equal(a.locked,true);
  a.apply({enabled:false,revision:'three'});assert.equal(a.locked,false);
  a.apply({enabled:true,revision:'four'});assert.equal(a.locked,true);
});
test('other pages and ordinary bed tabs stay visible even when fixed screens are locked',()=>{
  const s=createLockState(false);assert.equal(s.locked,false);
  s.apply({enabled:true,revision:'one'});assert.equal(s.locked,false);
});
test('real SSE routing delivers lock changes to both fixed-bed types and excludes reservation viewers',()=>{
  const source=fs.readFileSync('server/server.js','utf8');
  const start=source.indexOf('function sseClientAllowsState('),end=source.indexOf('\nfunction ',start+1);
  const c={};vm.createContext(c);vm.runInContext(source.slice(start,end),c);
  for(const role of ['fixed-bed','doctor-room','full'])assert.equal(c.sseClientAllowsState({role},PUBLIC_KEY),true);
  assert.equal(c.sseClientAllowsState({role:'reservations'},PUBLIC_KEY),false);
});
test('settings OFF switch persists immediately without submitting password fields and rolls back on failure',async()=>{
  const nodes=Object.fromEntries(['fixedBedLockSettingsForm','fixedBedLockEnabled','fixedBedLockSave','fixedBedLockCurrentPassword','fixedBedLockNewPassword','fixedBedLockConfirmPassword','fixedBedLockSettingsStatus'].map(id=>[id,{value:'',listeners:{},addEventListener(type,fn){this.listeners[type]=fn;}}]));
  const requests=[];let fail=false;
  const config={enabled:true,revision:'initial',hasPassword:true};
  const c={window:{},location:{search:''},URLSearchParams,
    document:{head:{append(){}},createElement:()=>({}),getElementById:id=>nodes[id]},
    fetch:async(url,options)=>{
      if(!options.body)return {ok:true,json:async()=>config};
      const body=JSON.parse(options.body);requests.push(body);
      return {ok:!fail,json:async()=>fail?{error:'연결 오류'}:{...config,enabled:body.enabled,revision:'saved'}};
    }};
  vm.createContext(c);vm.runInContext(fs.readFileSync('fixed-bed-lock.js','utf8'),c);
  for(let i=0;i<10;i++)await Promise.resolve();
  assert.equal(nodes.fixedBedLockEnabled.checked,true);
  nodes.fixedBedLockNewPassword.value='unsaved-password';
  nodes.fixedBedLockEnabled.checked=false;
  await nodes.fixedBedLockEnabled.listeners.change();
  assert.deepEqual(requests[0],{enabled:false});
  assert.equal(nodes.fixedBedLockEnabled.checked,false);
  assert.equal(nodes.fixedBedLockNewPassword.value,'unsaved-password');
  fail=true;nodes.fixedBedLockEnabled.checked=true;
  await nodes.fixedBedLockEnabled.listeners.change();
  assert.equal(nodes.fixedBedLockEnabled.checked,false);
  assert.equal(nodes.fixedBedLockSettingsStatus.textContent,'연결 오류');
});
