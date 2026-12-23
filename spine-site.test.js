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
    window: {}, treatmentSelections: { g: [{name:'스파인'}] },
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

test('같은 치료 목록이어도 환자별 부위를 복원하고 새 내원은 미선택으로 둔다', () => {
  const c = setup();
  for (const site of ['경추','요추','경추+요추']) {
    const bed = {spineSite:site, spineSettingsAdjusted:true};
    c.restoreSpineSite('g',bed);
    assert.equal(c.gridSpineSite('g'),site);
    const label = c.getBedTreatmentDisplayName(bed,'스파인');
    assert.equal(label,'스파인('+site+')(설정)');
    assert.match(c.spineBadgeClass(label),/treatment-spine-adjusted/);
    assert.equal(c.getBedTreatmentDisplayName(bed,'침'),'침');
  }
  const history = {'2026-12-01':{spineSite:'요추'},'2026-12-02':{spineSite:'경추'}};
  c.restoreSpineSite('g',{visitHistory:history});
  assert.equal(c.gridSpineSite('g'),'');
  assert.match(c.previousSpineSite(history,'2026-12-02'),/12-01 요추/);
  assert.equal(c.getBedTreatmentDisplayName({},'스파인'),'스파인(부위확인)');
});

test('현재 단계가 스파인일 때만 부위가 없거나 잘못된 경우 시작 차단',async () => {
  const c = setup();
  c.bed = {treatments:['침','스파인'],currentIndex:1};
  for (const site of [undefined,'', '기타']) {
    c.bed.spineSite = site;
    await c.window.startTimer(15);
    assert.equal(c.patch,undefined);
    assert.match(c.message,/선택/);
  }
  c.bed.spineSite = '경추+요추';
  await c.window.startTimer(15);
  assert.equal(c.patch.running,true);
  c.bed.currentIndex = 0;
  c.bed.spineSite = '';
  c.patch = null;
  await c.window.startTimer(15);
  assert.equal(c.patch.running,true);
});
