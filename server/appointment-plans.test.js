'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const crypto=require('node:crypto');
const {automatic,createStore}=require('./appointment-plans');
const week=require('../reservation-week');
test('latest actual prior visit only, no fallback to stale master treatments or ambiguous patient',()=>{
  const patient={treatments:['복추'],bodyParts:{bedPreferences:{timeLimited:true}},visitHistory:{
    '2026-11-27':{treatments:['약침4','단추'],bodyParts:{bedPreferences:{timeLimited:true}}},
    '2026-11-28':{treatments:[],bodyParts:{bedPreferences:{timeLimited:false}}},
    '2026-12-01':{treatments:['복추']}
  }};
  const a=automatic({note:'4번약침'},patient,'2026-12-01','2026-11-30');
  assert.equal(a.previousDate,'2026-11-28');assert.deepEqual(a.values,{chuna:false,ultrasound:true,time:false});
  const earlier=automatic({},patient,'2026-11-28','2026-11-30');
  assert.deepEqual(earlier.values,{chuna:true,ultrasound:true,time:true});
});
test('encrypted overrides survive refresh, time moves and restart; false wins, reset is per-field and new dates are independent',()=>{
  const db=new DatabaseSync(':memory:');
  const key=crypto.randomBytes(32);
  const encrypt=value=>{const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,c.update(value),c.final(),c.getAuthTag()]).toString('base64');};
  const decrypt=value=>{const b=Buffer.from(value,'base64'),d=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));d.setAuthTag(b.subarray(-16));return Buffer.concat([d.update(b.subarray(12,-16)),d.final()]).toString();};
  let rows=[{date:'2026-12-01',entries:[{chartNo:'001',name:'가상환자',time:'09:30',note:'복추 약침4'}]}];
  const patients=[{name:'가상환자',visitHistory:{'2026-11-28':{treatments:['단추'],bodyParts:{bedPreferences:{timeLimited:true}}}}}];
  const options={encrypt,decrypt,appointments:{read:date=>rows.find(r=>r.date===date)},getPatientsByChartNo:()=>patients,now:()=>new Date('2026-11-30T00:00:00Z')};
  let store=createStore(db,options);
  let entry=store.enrich(rows)[0].entries[0],id=entry.plan.id;
  assert.deepEqual(entry.plan.values,{chuna:true,ultrasound:true,time:true});
  store.update({date:rows[0].date,id,field:'chuna',value:false});store.update({date:rows[0].date,id,field:'time',value:false});
  rows[0].entries[0].time='14:30';store=createStore(db,options);
  entry=store.enrich(rows)[0].entries[0];assert.equal(entry.plan.id,id);assert.equal(entry.plan.values.chuna,false);assert.equal(entry.plan.values.time,false);
  assert.equal(week.chunaCount([entry]),0);assert.equal(week.ultrasoundCount([entry]),1);assert.equal(week.timeCount([entry]),0);
  store.update({date:rows[0].date,id,field:'chuna',value:null});
  assert.equal(store.enrich(rows)[0].entries[0].plan.values.chuna,true);
  assert.equal(store.enrich(rows)[0].entries[0].plan.values.time,false);
  const next=store.enrich([{...rows[0],date:'2026-12-02'}])[0].entries[0];assert.notEqual(next.plan.id,id);assert.equal(next.plan.values.time,true);
  assert.throws(()=>store.update({date:'2026-12-02',id,field:'time',value:true}),e=>e.statusCode===409);
  assert.throws(()=>store.update({date:rows[0].date,id,field:'time',value:'false'}),e=>e.statusCode===400);
  assert.ok(!db.prepare('SELECT data_json FROM appointment_treatment_plans').get().data_json.includes('chuna'));
  patients.push({...patients[0]});assert.equal(store.enrich(rows)[0].entries[0].plan.auto.previousDate,null);
  db.close();
});
