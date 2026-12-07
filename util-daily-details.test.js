const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function setup(response) {
  const visible=new Set(),requests=[];
  const nodes=Object.fromEntries(['dailyDetailDate','dailyDetailBtn','dailyDetailStatus','dailyDetailResult','dailyDetailTitle'].map(id=>[id,{value:'',textContent:'',innerHTML:'',addEventListener(){}}]));
  nodes.dailyDetailOverlay={classList:{add:name=>visible.add(name),remove:name=>visible.delete(name)}};
  const c={window:{},document:{getElementById:id=>nodes[id],addEventListener(){}},fetch:async url=>{requests.push(url);return response;},Date};
  vm.createContext(c);vm.runInContext(fs.readFileSync('util-daily-details.js','utf8'),c);
  return {c,nodes,visible,requests};
}
test('moved util detail runtime loads only on request and retains patient groups and finance with escaped text',async()=>{
  const s=setup({ok:true,json:async()=>({details:[{name:'<환자>',chartNo:'123',isNewPatient:true,amount:1000,insuredCopay:2000,claimAmount:3000}]})});
  assert.equal(s.requests.length,0);
  s.nodes.dailyDetailDate.value='2026-12-07';await s.c.window.loadDailyPatientDetails();
  assert.equal(s.requests[0],'/api/daily-patient-details?date=2026-12-07');
  assert.match(s.nodes.dailyDetailResult.innerHTML,/&lt;환자&gt;/);
  assert.match(s.nodes.dailyDetailResult.innerHTML,/초진/);
  assert.match(s.nodes.dailyDetailResult.innerHTML,/6,000/);
  assert.equal(s.nodes.dailyDetailBtn.disabled,false);
  assert.equal(s.visible.has('show'),true);
  s.c.window.closeDailyPatientDetails();assert.equal(s.visible.has('show'),false);
});
test('invalid dates and server errors remain recoverable in util',async()=>{
  const s=setup({ok:false,json:async()=>({error:'조회 오류'})});
  s.nodes.dailyDetailDate.value='';await s.c.window.loadDailyPatientDetails();assert.equal(s.requests.length,0);
  s.nodes.dailyDetailDate.value='2026-12-07';await s.c.window.loadDailyPatientDetails();
  assert.equal(s.nodes.dailyDetailStatus.textContent,'조회 오류');assert.equal(s.nodes.dailyDetailBtn.disabled,false);
});
