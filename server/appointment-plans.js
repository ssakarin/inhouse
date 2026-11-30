'use strict';
const crypto=require('node:crypto');
const calendar=require('../clinic-calendar');
const fields=['chuna','ultrasound'];
const text=value=>String(value || '').normalize('NFC').trim().replace(/\s+/g,' ');
const chart=value=>text(value).replace(/^0+(?=\d)/,'');
function automatic(entry,patient,bookingDate,today) {
  const history=patient?.visitHistory || {};
  const date=Object.keys(history).filter(date=>/^\d{4}-\d{2}-\d{2}$/.test(date) && date<bookingDate && date<=today).sort().pop();
  const visit=date ? history[date] : null;
  const treatments=Array.isArray(visit?.treatments) ? visit.treatments.filter(t=>typeof t==='string').join(' ') : '';
  const note=text(entry.note);
  const fromNote={chuna:/복추|단추|추나/.test(note),ultrasound:/약침4|4번약침/.test(note)};
  const fromVisit={chuna:/복추|단추|추나/.test(treatments),ultrasound:/약침4|4번약침/.test(treatments)};
  return {values:Object.fromEntries(fields.map(k=>[k,fromNote[k] || fromVisit[k]])),fromNote,fromVisit,previousDate:date || null};
}
function createStore(db,{encrypt,decrypt,getPatientsByChartNo,appointments,now=()=>new Date()}) {
  db.exec('CREATE TABLE IF NOT EXISTS appointment_treatment_plans (id TEXT PRIMARY KEY, data_json TEXT NOT NULL)');
  const id=(date,entry)=>crypto.createHash('sha256').update(JSON.stringify([date,chart(entry.chartNo),text(entry.name)])).digest('hex');
  const read=db.prepare('SELECT data_json FROM appointment_treatment_plans WHERE id=?');
  const write=db.prepare('INSERT INTO appointment_treatment_plans VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data_json=excluded.data_json');
  function enrich(groups) {
    const patients=new Map(),plans=new Map(),today=calendar.seoul(now()).date;
    return groups.map(group=>({...group,entries:group.entries.map(entry=>{
      const identity=JSON.stringify([chart(entry.chartNo),text(entry.name)]);
      if(!patients.has(identity)) {
        const matches=getPatientsByChartNo(entry.chartNo).filter(p=>text(p.name)===text(entry.name));
        patients.set(identity,matches.length===1?matches[0]:null);
      }
      const key=id(group.date,entry);
      if(!plans.has(key)) {const row=read.get(key);plans.set(key,row?JSON.parse(decrypt(row.data_json)):{});}
      const overrides=Object.fromEntries(fields.filter(k=>typeof plans.get(key)[k]==='boolean').map(k=>[k,plans.get(key)[k]])), auto=automatic(entry,patients.get(identity),group.date,today);
      return {...entry,plan:{id:key,auto,overrides,values:Object.fromEntries(fields.map(k=>[k,typeof overrides[k]==='boolean'?overrides[k]:auto.values[k]]))}};
    })}));
  }
  function update(body) {
    if(!body || !/^\d{4}-\d{2}-\d{2}$/.test(body.date || '') || !/^[a-f0-9]{64}$/.test(body.id || '') || !fields.includes(body.field) || ![true,false,null].includes(body.value)) {
      throw Object.assign(Error('INVALID_PLAN'),{statusCode:400});
    }
    const group=appointments.read(body.date);
    if(!group || !group.entries.some(entry=>id(body.date,entry)===body.id)) throw Object.assign(Error('BOOKING_NOT_FOUND'),{statusCode:409});
    const row=read.get(body.id),overrides=row?JSON.parse(decrypt(row.data_json)):{};
    if(body.value===null) delete overrides[body.field]; else overrides[body.field]=body.value;
    write.run(body.id,encrypt(JSON.stringify(overrides)));
    return {ok:true};
  }
  return {enrich,update};
}
module.exports={automatic,createStore};
