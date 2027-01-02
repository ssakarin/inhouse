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
