const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const html = require('node:fs').readFileSync(__dirname + '/index.html', 'utf8');

function section(start, end) {
  const i = html.indexOf(start);
  const j = html.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return html.slice(i, j);
}
function setup() {
  const c = vm.createContext({
    window: {}, treatmentSelections: { g: [{name:'스파인'}] }, getTodayKey:()=> '2026-12-04',
    syncTreatBtnStates() {}, getBedData: () => c.bed, getRemaining: () => 60,
    getConcurrentTreatmentNames: (names, i) => names.slice(i, i+1),
    getConcurrentTreatmentSeconds: () => 60, getCurrentAcupunctureTreatmentInfo: () => null,
    isFixedBedScreen: () => false, playTimerStartSound() {},
    showToast: message => { c.message = message; },
    updateBedRecord: async (no, patch) => { c.patch = patch; }
  });
  vm.runInContext(section('  function hasBedSpineSettingsChanged(', '  function renderSpineChoice(')
    + section('  window.startTimer = async', '  window.toggleTimer = async'), c);
  return c;
}

test('오늘 저장한 부위 우선, 없으면 지난 부위로 복원하고 이력이 없으면 비운다', () => {
  const c = setup();
  for (const site of ['경추','요추']) {
    const bed = {spineSite:site, spineSettingsAdjusted:true};
    c.restoreSpineSite('g',bed);
    assert.equal(c.gridSpineSite('g'),site);
    const label = c.getBedTreatmentDisplayName(bed,'스파인');
    assert.equal(label,'스파인('+site+')(설정)');
    assert.match(c.spineBadgeClass(label),/treatment-spine-adjusted/);
    assert.equal(c.getBedTreatmentDisplayName(bed,'침'),'침');
  }
  const history = {'2026-12-01':{spineSite:'요추'},'2026-12-02':{spineSite:'경추'}};
  c.restoreSpineSite('g',{spineSite:'요추',visitHistory:history});
  assert.equal(c.gridSpineSite('g'),'요추');
  c.restoreSpineSite('g',{visitHistory:history});
  assert.equal(c.gridSpineSite('g'),'경추');
  c.restoreSpineSite('g',{});
  assert.equal(c.gridSpineSite('g'),'');
  assert.equal(c.previousSpineSite(history,'2026-12-02').site,'요추');
  assert.equal(c.getBedTreatmentDisplayName({},'스파인'),'스파인(부위확인)');
});

test('지난 단일 부위가 자동 선택되고 직접 수정한 부위는 다시 그려도 유지된다',()=>{
  const c=setup();
  const row={querySelector:()=>null};
  const history={'2026-12-01':{spineSite:'경추'},'2026-12-02':{spineSite:'요추'},'2026-12-03':{spineSite:'경추+요추'}};
  const saved=[];
  Object.assign(c,{getScopeFromGridId:()=> 'desk',getBedNoForCreditGrid:()=>0,
    getPatientKeyForCreditGrid:()=>'', patientsByKey:new Map(),
    selectedChartPatientByScope:{desk:{visitHistory:history}},getTodayKey:()=> '2026-12-04',
    saveTreatmentSelectionChange:()=>saved.push(c.gridSpineSite('g'))});
  vm.runInContext(section('  function renderSpineChoice(', '  function getSpineSettingsFromPatient('),c);
  c.renderSpineChoice('g',{querySelector:()=>row});
  assert.match(row.innerHTML,/2026-12-02 요추/);
  assert.doesNotMatch(row.innerHTML,/둘 다|경추\+요추|불러오기/);
  assert.equal(c.gridSpineSite('g'),'요추');
  assert.match(row.innerHTML,/data-site="요추" aria-pressed="true"/);
  for(const site of ['경추','경추+요추'])row.onclick({target:{dataset:{site}}});
  c.renderSpineChoice('g',{querySelector:()=>row});
  assert.equal(c.gridSpineSite('g'),'경추');
  assert.deepEqual(saved,['경추']);
  assert.equal(history['2026-12-02'].spineSite,'요추');
});

test('현재 단계가 스파인일 때만 부위가 없거나 잘못된 경우 시작 차단',async () => {
  const c = setup();
  c.bed = {treatments:['침','스파인'],currentIndex:1};
  for (const site of [undefined,'', '기타','경추+요추']) {
    c.bed.spineSite = site;
    await c.window.startTimer(15);
    assert.equal(c.patch,undefined);
    assert.match(c.message,/선택/);
  }
  c.bed.spineSite = '요추';
  await c.window.startTimer(15);
  assert.equal(c.patch.running,true);
  c.bed.currentIndex = 0;
  c.bed.spineSite = '';
  c.patch = null;
  await c.window.startTimer(15);
  assert.equal(c.patch.running,true);
});
