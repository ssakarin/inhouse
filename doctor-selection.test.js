const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const html = require('node:fs').readFileSync('index.html','utf8');
function fixture() {
  const elements = {}, subscriptions = {};
  const c = vm.createContext({
    staffByType:{doctors:new Map(),nurses:new Map()},
    document:{getElementById:id=>elements[id]},
    isDoctorUnavailable:d=>!!d?.vacation, getDoctorPageFilter:()=>null,
    getAppView:()=> 'desk', escapeHtml:x=>x,
    migrateNode:(key,fn)=>subscriptions[key]=fn,
    renderDoctorPageSelector(){},renderBedMonitors(){},refreshDoctorPageScope(){}
  });
  for(const name of ['getStaffSelectIds','getStaffLabel','getSortedStaff','doctorSelectionId','getSelectedStaff','setSelectedStaffByStoredValue']){
    const start=html.indexOf('  function '+name+'(');
    vm.runInContext(html.slice(start,html.indexOf('\n  }',start)+4),c);
  }
  c.fixedDoctorRoomAlertAudioInitialized=false;
  c.isFixedDoctorBedScreen=()=>true;
  c.getFixedDoctorBedNoFromUrl=()=>101;
  vm.runInContext('const selectedDoctorAlertIdByBed = {};'+html.slice(html.indexOf('  let autoRoomDoctor ='),html.indexOf('  let doctorAlertSelectInitialized')),c);
  const ids=c.getStaffSelectIds('doctors');
  for(const id of ids) elements[id]={value:'',set innerHTML(v){this.value=''}};
  // Run the actual dropdown rendering and staff subscription without the schedule calendar.
  const render=html.indexOf('  function renderStaffControls()');
  vm.runInContext(html.slice(render,html.indexOf('      const listStaff =',render))+'});}',c);
  const sub=html.indexOf("  ['doctors', 'nurses'].forEach",html.indexOf('window.deleteStaff ='));
  vm.runInContext(html.slice(sub,html.indexOf("  migrateNode('settings/procedureMinutes'",sub)),c);
  return {c,update:subscriptions['staff/doctors'],values:()=>Array.from(ids,id=>elements[id].value),elements};
}
test('등록 원장 한 명 자동 선택, 삭제 후 실시간 갱신 및 이전 차트 복원',()=>{
  const {c,update,values,elements}=fixture();
  const a={name:'A'},b={name:'B'};
  update({a,b});
  assert.deepEqual(values(),['','','']);
  for(const el of Object.values(elements))el.value='a';
  update({a,b});
  assert.deepEqual(values(),['a','a','a']);
  update({b});
  assert.deepEqual(values(),['b','b','b']);
  assert.equal(c.doctorSelectionId('a'),'b');
  assert.equal(c.doctorSelectionId(),'b');
  for(const scope of ['desk','receive','bed']){
    c.setSelectedStaffByStoredValue('doctors',scope,{doctorId:'a',doctorName:'A'});
    assert.equal(c.getSelectedStaff('doctors',scope).id,'b');
  }
  update({});
  assert.deepEqual(values(),['','','']);
  update({b});
  assert.deepEqual(values(),['b','b','b']);
});
test('자리비움 원장은 자동 선택하지 않고, 등록 원장이 여럿이면 수동 선택 유지',()=>{
  const {update,values}=fixture();
  const a={name:'A',vacation:true};
  update({a});
  assert.deepEqual(values(),['','','']);
  update({a,b:{name:'B'}});
  assert.deepEqual(values(),['','','']);
});
test('고정 원장실 알림은 단일 원장을 선택하고 직접 해제한 선택을 유지한다',()=>{
  const {c,update}=fixture();
  const a={name:'A'},b={name:'B'};
  c.isFixedDoctorBedScreen=()=>false;
  update({a});
  assert.equal(c.getSelectedDoctorAlertIdForBed(101),'');
  c.isFixedDoctorBedScreen=()=>true;
  update({a,b});
  assert.equal(c.getSelectedDoctorAlertIdForBed(101),'');
  update({b});
  assert.equal(c.getSelectedDoctorAlertIdForBed(101),'b');
  c.setSelectedDoctorAlertIdForBed(101,'');
  update({b});
  assert.equal(c.getSelectedDoctorAlertIdForBed(101),'');
  update({a});
  assert.equal(c.getSelectedDoctorAlertIdForBed(101),'a');
});
test('터치 없이 자동 선택한 원장실에서 첫 알림도 2초간 유효하면 바로 울린다',()=>{
  const {c,update}=fixture();
  let now=1000,chimes=0;
  Object.assign(c,{
    window:{getFixedDoctorBedNoFromUrl:()=>101},Date:{now:()=>now},
    getBedData:()=>null,seenFixedDoctorRoomAlertIds:new Set(),pendingFixedDoctorRoomAlertSince:new Map(),
    FIXED_DOCTOR_ROOM_ALERT_SETTLE_MS:2000,
    getDoctorProcedureAlertItems:id=>id==='a'?[{alertId:'first'}]:[],
    startFixedDoctorRoomAlertBeeps:immediate=>{if(immediate)chimes++},
    stopFixedDoctorRoomAlertBeeps:()=>{}
  });
  const start=html.indexOf('  function syncFixedDoctorRoomAlertAudio(');
  vm.runInContext(html.slice(start,html.indexOf('\n  }',start)+4),c);
  update({a:{name:'A'}});
  c.syncFixedDoctorRoomAlertAudio();
  assert.equal(chimes,0);
  now+=2000;
  c.syncFixedDoctorRoomAlertAudio();
  c.syncFixedDoctorRoomAlertAudio();
  assert.equal(chimes,1);
});
