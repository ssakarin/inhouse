'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../reservation-week'),'utf8');
test('reservation screen reloads on SSE and reconnect, not on its 30-second active heartbeat',async()=>{
  const requests=[],listeners={},timers=[],scheduled=[];
  const nodes=Object.fromEntries(['grid','status','reload','details','detailToggle'].map(id=>[id,{disabled:false,textContent:'',innerHTML:'',addEventListener(){},hidePopover(){},querySelectorAll(){return []}}]));
  class Events {
    constructor(url){assert.equal(url,'/api/events?role=reservations');}
    addEventListener(name,fn){listeners[name]=fn;}
  }
  const doc={hidden:false,getElementById:id=>nodes[id],addEventListener(){}};
  const context={document:doc,window:{addEventListener(){}},EventSource:Events,URLSearchParams,location:{search:''},
    fetch:async(url)=>{requests.push(url);return {ok:true,status:200,json:async()=>({days:[],groups:[]})}},
    setInterval:(fn,ms)=>timers.push({fn,ms}),setTimeout:fn=>scheduled.push(fn)};
  vm.runInNewContext(source,context);
  const flush=async()=>{for(let i=0;i<15;i++)await Promise.resolve();while(scheduled.length){scheduled.shift()();for(let i=0;i<15;i++)await Promise.resolve();}};
  await flush();let reads=requests.filter(u=>u==='/api/appointments/week').length;
  assert.equal(reads,1);assert.equal(timers.length,1);assert.equal(timers[0].ms,30000);
  await timers[0].fn();await flush();assert.equal(requests.filter(u=>u==='/api/appointments/week').length,reads);
  listeners.state({data:JSON.stringify({key:'appointmentPlansRevision'})});await flush();
  assert.equal(requests.filter(u=>u==='/api/appointments/week').length,++reads);
  listeners.state({data:JSON.stringify({key:'appointmentsRevision'})});await flush();
  assert.equal(requests.filter(u=>u==='/api/appointments/week').length,++reads);
  listeners.state({data:JSON.stringify({key:'unrelated'})});await flush();
  assert.equal(requests.filter(u=>u==='/api/appointments/week').length,reads);
  listeners.open();await flush();assert.equal(requests.filter(u=>u==='/api/appointments/week').length,++reads);
});
test('reservation SSE channel filters bed data and unrelated state',()=>{
  const server=fs.readFileSync(require.resolve('./server'),'utf8');
  function extract(name){const start=server.indexOf('function '+name+'('),end=server.indexOf('\nfunction ',start+1);return server.slice(start,end);}
  const context={};vm.createContext(context);
  vm.runInContext(extract('sseClientAllowsState')+extract('sseClientAllowsBed'),context);
  assert.equal(context.sseClientAllowsState({role:'reservations'},'appointmentsRevision'),true);
  assert.equal(context.sseClientAllowsState({role:'reservations'},'appointmentPlansRevision'),true);
  assert.equal(context.sseClientAllowsState({role:'reservations'},'patients'),false);
  assert.equal(context.sseClientAllowsBed({role:'reservations'},101),false);
});
