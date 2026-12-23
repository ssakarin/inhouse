const test = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const vm = require('node:vm');
const html = require('node:fs').readFileSync(require.resolve('../index.html'), 'utf8');
const {createNeedleHistory,matchesNeedleStage} = require('./needle-history');

test('환자·침 종류별 최종 개수만 저장하고 환자 삭제 시 함께 제거한다', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE patients(patient_id TEXT PRIMARY KEY); INSERT INTO patients VALUES ('a'),('b')");
  const store = createNeedleHistory(db,JSON.stringify,JSON.parse);
  const save = (id,label,count) => store.save(id,{treatmentLabel:label,insertedCount:count,status:'pending'},'2026-12-22');
  save('a','침',20);
  save('a','침',17);
  save('a','전침',0);
  save('a','전침 + 침',31);
  save('b','침',12);
  save('unknown','침',12);
  save('a','침',-1);
  assert.deepEqual(store.read('a','침'),{date:'2026-12-22',count:17});
  assert.equal(store.read('a','전침').count,0);
  assert.equal(store.read('a','침 + 전침').count,31);
  assert.equal(store.read('b','전침'),null);
  assert.equal(store.read('unknown','침'),null);
  db.exec("DELETE FROM patients WHERE patient_id='a'");
  assert.equal(store.read('a','침'),null);
  assert.equal(store.read('b','침').count,12);
  db.close();
});

test('설정 중 환자, 치료, 회수 상태가 달라지면 이전 팝업을 적용하지 않는다', () => {
  const bed={patientKey:'a',patientId:'1',timestamp:100,treatments:['침'],running:false};
  const match=patch=>matchesNeedleStage({...bed,...patch},bed,{treatmentIndex:0});
  assert.equal(match({}),true);
  for (const patch of [{patientKey:'b'},{patientId:'2'},{timestamp:200},{treatments:['전침']},
    {currentIndex:1},{running:true},{needleSafety:{status:'matched'}},{complete:true}]) {
    assert.equal(match(patch),false);
  }
});

test('설정창에서 이전 값과 기본값을 미리 표시하고 시작을 눌러야 확정한다', async () => {
  const nodes = {}, bed = {patientKey:'a',patientId:'1',treatments:['침']};
  const info = {treatmentIndex:0,treatmentLabel:'침'};
  let history;
  const context = vm.createContext({
    window:{},AbortSignal,getBedData:()=>bed,getCurrentAcupunctureTreatmentInfo:()=>info,
    document:{getElementById:id=>nodes[id]??={classList:{add(){},remove(){}}}},
    fetch:async()=>({ok:true,json:async()=>({history})})
  });
  vm.runInContext(html.slice(html.indexOf('  let needleCountSetupState'),html.indexOf('  window.editNeedleCount')),context);
  for (const count of [null,17,0,24,25,32]) {
    history = count===null?null:{count,date:'2026-12-22'};
    const choice = context.requestPreviousNeedleCount(3,bed,info);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(nodes.needleCountStartButton.textContent,(count??20)+'개로 시작');
    if (history) assert.match(nodes.needleHistoryHint.textContent,/2026-12-22/);
    if (count===17) {
      assert.match(nodes.needleBaseCountOptions.innerHTML,/selected[^>]+>15</);
      assert.match(nodes.needleExtraCountOptions.innerHTML,/selected[^>]+>\+2</);
    }
    context.window.confirmNeedleCountSetup();
    assert.equal((await choice).insertedCount,count??20);
  }
});
