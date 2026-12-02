const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('index.html', 'utf8');

function extract(name) {
  const at = source.indexOf(`function ${name}(`);
  assert.ok(at >= 0, name);
  const rest = source.slice(at);
  for (const match of rest.matchAll(/^\s*}\r?$/gm)) {
    const code = rest.slice(0, match.index + match[0].length);
    try { new vm.Script(code); return code; } catch {}
  }
  throw new Error(`Cannot extract ${name}`);
}
const constLine = name => source.match(new RegExp(`const ${name} = [^;]+;`))[0];

function load() {
  const ctx = {
    console,
    treatmentMinutes: { 핫팩: 14, 물리치료: 14, 침: 15, 전침: 15, 습부항: 3, 건부항: 3, 약침1: 1, 약침3: 1, 약침4: 10 },
    DEFAULT_TREATMENT_MINUTES: {},
  };
  vm.createContext(ctx);
  vm.runInContext([
    constLine('SIMULTANEOUS_TREATMENTS_1'), constLine('SIMULTANEOUS_TREATMENTS_2'), constLine('SIMULTANEOUS_TREATMENTS_3'),
    constLine('SIMULTANEOUS_TREATMENT_GROUPS'), constLine('SIMULTANEOUS_TREATMENTS'), constLine('NO_TIMER_TREATMENTS'),
    ...['getTreatmentSeconds', 'isSimultaneousTreatment', 'getSimultaneousGroup', 'isNoTimerTreatment', 'isDoctorProcedureTreatment',
      'isDoctorProcedureInProgress', 'getRemaining', 'shouldCompleteFollowingTreatmentTogether', 'getConcurrentTreatmentEndIndex',
      'getConcurrentTreatmentStartIndex', 'getConcurrentTreatmentNames', 'getConcurrentTimerTreatment', 'getConcurrentTreatmentSeconds',
      'arraysEqualShallow', 'findMatchingTreatmentGroupIndex', 'normalizeAddedTreatmentIndexes', 'getAddedTreatmentIndexesAfterEdit',
      'getTreatmentDiffNames', 'getNewlyAddedTreatmentIndexes', 'normalizePreCompletedTreatmentIndexes', 'getNextPendingTreatmentIndex',
      'getPreCompletedIndexesAfterEdit', 'isBedTreatmentNotStarted', 'buildBedTreatmentEditPatch', 'buildPastVisitTreatmentPatch'].map(extract),
  ].join('\n'), ctx);
  return ctx;
}
const plain = value => JSON.parse(JSON.stringify(value));
const PAST = ['핫팩', '물리치료', '전침', '습부항', '약침3'];

function waitingBed(overrides = {}) {
  return {
    patientKey: 'p1', name: '최영심', treatments: ['물리치료', '핫팩', '전침'], currentIndex: 0,
    running: false, startedAt: null, complete: false, addedTreatmentIndexes: [], preCompletedTreatmentIndexes: [],
    baseTreatments: ['핫팩', '물리치료', '전침'], treatmentOrderPlan: { label: '핫팩 위치 변경' },
    ...overrides,
  };
}

test('replaces treatments before the first step starts, keeping the visit order exactly', () => {
  const ctx = load();
  const result = plain(ctx.buildPastVisitTreatmentPatch(waitingBed(), PAST));
  assert.equal(result.error, undefined);
  assert.deepEqual(result.treatments, PAST);
  assert.deepEqual(result.bedPatch.treatments, PAST);
  assert.deepEqual(result.patientPatch.treatments, PAST);
  assert.equal(result.bedPatch.currentIndex, 0);
  assert.equal(result.bedPatch.running, false);
  assert.equal(result.bedPatch.remaining, result.bedPatch.total);
  assert.ok(result.bedPatch.total > 0);
});

test('clears the auto-order plan so "기본 순서로" cannot restore the old list', () => {
  const ctx = load();
  const { bedPatch } = plain(ctx.buildPastVisitTreatmentPatch(waitingBed(), PAST));
  assert.equal(bedPatch.baseTreatments, null);
  assert.equal(bedPatch.treatmentOrderPlan, null);
});

test('uses the same added-treatment bookkeeping as a nurse edit', () => {
  const ctx = load();
  const bed = waitingBed();
  const result = plain(ctx.buildPastVisitTreatmentPatch(bed, PAST));
  const nurseEdit = plain(ctx.buildBedTreatmentEditPatch(bed, PAST));
  assert.deepEqual(result.bedPatch.addedTreatmentIndexes, nurseEdit.addedTreatmentIndexes);
  assert.deepEqual(result.bedPatch.preCompletedTreatmentIndexes, nurseEdit.preCompletedTreatmentIndexes);
  // 습부항, 약침3 are new compared to the bed's list.
  assert.deepEqual(result.bedPatch.addedTreatmentIndexes, [3, 4]);
});

test('drops 한약 from the step list (it is a prescription, not a bed step)', () => {
  const ctx = load();
  const result = plain(ctx.buildPastVisitTreatmentPatch(waitingBed(), [...PAST, '한약']));
  assert.deepEqual(result.treatments, PAST);
  assert.equal('herbalPrescription' in result.bedPatch, false);
});

test('refuses once treatment has started, is running, or is complete', () => {
  const ctx = load();
  assert.equal(ctx.buildPastVisitTreatmentPatch(waitingBed({ currentIndex: 1 }), PAST).error, 'started');
  assert.equal(ctx.buildPastVisitTreatmentPatch(waitingBed({ running: true, startedAt: 1 }), PAST).error, 'started');
  assert.equal(ctx.buildPastVisitTreatmentPatch(waitingBed({ complete: true }), PAST).error, 'started');
});

test('refuses empty visits and beds without a patient', () => {
  const ctx = load();
  assert.equal(ctx.buildPastVisitTreatmentPatch(waitingBed(), []).error, 'empty');
  assert.equal(ctx.buildPastVisitTreatmentPatch(waitingBed(), ['한약']).error, 'empty');
  assert.equal(ctx.buildPastVisitTreatmentPatch(waitingBed({ patientKey: '' }), PAST).error, 'no-patient');
});

test('nurse edit helper still preserves a running step when its group survives the edit', () => {
  const ctx = load();
  const bed = waitingBed({ treatments: ['핫팩', '전침', '습부항'], currentIndex: 1, running: true, startedAt: 1 });
  const patch = plain(ctx.buildBedTreatmentEditPatch(bed, ['핫팩', '전침', '습부항', '약침3']));
  assert.equal(patch.currentTreatmentChanged, false);
  assert.deepEqual(patch.timerPatch, { currentIndex: 1 });
});
