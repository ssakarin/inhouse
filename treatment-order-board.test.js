const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const planner = require('./treatment-order-planner');
const source = fs.readFileSync('index.html', 'utf8');

function extract(name) {
  const at = source.indexOf(`function ${name}(`);
  assert.ok(at >= 0, name);
  const rest = source.slice(at);
  for (const match of rest.matchAll(/^\s*}\r?$/gm)) {
    const code = (source.slice(Math.max(0, at - 6), at) === 'async ' ? 'async ' : '') + rest.slice(0, match.index + match[0].length);
    try { new vm.Script(code); return code; } catch {}
  }
  throw new Error(`Cannot extract ${name}`);
}
const constLine = name => source.match(new RegExp(`const ${name} = [^;]+;`))[0];

function load({ enabled = true, now = 1_800_000_000_000 } = {}) {
  const ctx = {
    Date: { now: () => now }, console,
    window: { TreatmentOrderPlanner: planner },
    treatmentOrderAutoEnabled: enabled,
    treatmentMinutes: { 핫팩: 14, 물리치료: 14, 침: 15, 전침: 15, 습부항: 3, 건부항: 3, 전자뜸: 15, 왕뜸: 15, 적외선: 5, 약침1: 1, 약침4: 10, 단추: 5, 복추: 10, 진찰: 10, 베드진찰: 5 },
    DEFAULT_TREATMENT_MINUTES: {},
    ACTIVE_BED_NUMBERS: [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15],
    REGULAR_BED_NUMBERS: [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14],
    getPackageStateFromPatient: () => ({}), getPCreditsFromPackages: () => ({}), normalizeChartNo: v => v || '',
    normalizeMemo2History: () => [], lightenVisitHistoryForBoard: v => v, getVisitGoal: () => 0, normalizeVisitCountAdjustment: () => 0,
  };
  vm.createContext(ctx);
  vm.runInContext([
    constLine('SIMULTANEOUS_TREATMENTS_1'), constLine('SIMULTANEOUS_TREATMENTS_2'), constLine('SIMULTANEOUS_TREATMENTS_3'),
    constLine('SIMULTANEOUS_TREATMENT_GROUPS'), constLine('SIMULTANEOUS_TREATMENTS'), constLine('NO_TIMER_TREATMENTS'),
    ...['getTreatmentSeconds', 'isSimultaneousTreatment', 'getSimultaneousGroup', 'isNoTimerTreatment', 'isDoctorProcedureTreatment',
      'isDoctorProcedureInProgress', 'getRemaining', 'shouldCompleteFollowingTreatmentTogether', 'getConcurrentTreatmentEndIndex',
      'getConcurrentTreatmentNames', 'getConcurrentTimerTreatment', 'getConcurrentTreatmentSeconds',
      'normalizeBedPreferences', 'planTreatmentOrderForBed', 'getTreatmentOrderEnv', 'getOriginalTreatmentOrder', 'getTreatmentOrderEditPatch', 'getTreatmentsForRecord', 'getRecordedTreatments', 'getBedFormTreatments', 'getPatientRecordTreatments', 'createBedAssignment'].map(extract),
  ].join('\n'), ctx);
  return ctx;
}
const BASIC = ['핫팩', '물리치료', '전침', '습부항', '약침1'];
const plain = value => JSON.parse(JSON.stringify(value));
const patient = (name, doctorId = 'd1') => ({ name, doctorId, treatments: BASIC, bedStatus: 'waiting', visitType: '재진' });

test('manual edits clear obsolete automatic order metadata and preserve the edited record', () => {
  const ctx = load();
  const bed = { treatments: ['전침', '핫팩', '물리치료', '습부항', '약침1'], baseTreatments: BASIC,
    treatmentOrderPlan: { label: '자동조정' }, bodyParts: { bedPreferences: {} } };
  for (const edited of [
    ['전침', '핫팩', '물리치료', '약침1', '습부항'],
    ['전침', '물리치료', '습부항', '약침1'],
    ['전침', '테이핑', '핫팩', '물리치료', '습부항', '약침1'],
  ]) {
    const patch = ctx.getTreatmentOrderEditPatch(bed, edited);
    assert.deepEqual(plain(patch), { baseTreatments: null, treatmentOrderPlan: null });
    assert.deepEqual(plain(ctx.getPatientRecordTreatments(bed, edited)), edited);
    assert.deepEqual(plain(ctx.getTreatmentsForRecord({ ...bed, treatments: edited, ...patch })), edited);
    assert.equal(ctx.normalizeBedPreferences(bed.bodyParts.bedPreferences).keepTreatmentOrder, false);
  }
  for (const edited of [[...bed.treatments], [...bed.treatments, '테이핑'], bed.treatments.slice(0, -1)]) {
    assert.deepEqual(plain(ctx.getTreatmentOrderEditPatch(bed, edited)), {});
  }
  const reset = { ...bed, baseTreatments: null, treatmentOrderPlan: null };
  assert.deepEqual(plain(ctx.getPatientRecordTreatments(reset, BASIC)), BASIC);
});

function assignMorning(ctx, count) {
  const beds = {};
  [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14].slice(0, count).forEach((no, i) => {
    beds[String(no)] = ctx.createBedAssignment(`p${i}`, patient(`환자${i}`), no, beds);
  });
  return beds;
}

test('bed writes clear both the label and restore baseline on manual reorder', async () => {
  const ctx = load();
  const bed = { treatments: ['전침', '핫팩', '물리치료', '습부항', '약침1'], baseTreatments: BASIC,
    treatmentOrderPlan: { label: '자동조정' } };
  let saved;
  ctx.getBedData = () => bed;
  ctx.getAppView = () => 'receive';
  ctx.localBedsRequest = async (url, body) => { saved = plain(body.patch); };
  vm.runInContext(extract('updateBedRecord'), ctx);
  const treatments = ['전침', '핫팩', '물리치료', '약침1', '습부항'];
  await ctx.updateBedRecord(1, { treatments });
  assert.deepEqual(saved, { treatments, baseTreatments: null, treatmentOrderPlan: null });
  assert.deepEqual(plain(ctx.getTreatmentsForRecord({ ...bed, ...saved })), treatments);
  await ctx.updateBedRecord(1, { treatments: [...bed.treatments, '테이핑'] });
  assert.equal(saved.baseTreatments, undefined, 'unrelated additions retain the existing plan');
});

test('순서고정 patients are never reordered, even in the morning rush', () => {
  const ctx = load();
  const beds = {};
  [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13].forEach((no, i) => {
    beds[String(no)] = ctx.createBedAssignment(`p${i}`, patient(`환자${i}`), no, beds);
  });
  assert.ok(Object.values(beds).some(bed => bed.baseTreatments), 'others still get reordered');
  const kept = { ...patient('고정'), bodyParts: { bedPreferences: { keepTreatmentOrder: true } } };
  const bed = ctx.createBedAssignment('keep', kept, 14, beds);
  assert.deepEqual(plain(bed.treatments), BASIC);
  assert.ok(!bed.baseTreatments && !bed.treatmentOrderPlan);
});

test('a treatment added after the swap is kept: record and 원래대로 only undo the swapped blocks', () => {
  const ctx = load();
  const swapped = ['전침', '핫팩', '물리치료', '습부항', '약침1'];
  const withTaping = { treatments: [...swapped, '테이핑'], baseTreatments: BASIC };
  assert.deepEqual(plain(ctx.getOriginalTreatmentOrder(withTaping)), [...BASIC, '테이핑']);
  assert.deepEqual(plain(ctx.getRecordedTreatments(withTaping)), [...BASIC, '테이핑']);
  const removed = { treatments: ['전침', '핫팩', '물리치료', '습부항'], baseTreatments: BASIC };
  assert.deepEqual(plain(ctx.getOriginalTreatmentOrder(removed)), ['핫팩', '물리치료', '전침', '습부항']);
  // 묶음 자체를 손대면 되돌릴 수 없으니 지금 목록 그대로 기록한다.
  const touched = { treatments: ['침', '핫팩', '물리치료', '습부항', '약침1'], baseTreatments: BASIC };
  assert.equal(ctx.getOriginalTreatmentOrder(touched), null);
  assert.deepEqual(plain(ctx.getTreatmentsForRecord(touched)), touched.treatments);
});

test('switched off: assignment keeps the requested order and adds no plan', () => {
  const ctx = load({ enabled: false });
  const beds = assignMorning(ctx, 8);
  assert.ok(Object.values(beds).every(bed => bed.treatments.join() === BASIC.join() && !bed.baseTreatments));
});

test('switched on: a rush reorders some beds once, remembers the original and records assignment time', () => {
  const ctx = load();
  const beds = assignMorning(ctx, 8);
  const moved = Object.values(beds).filter(bed => bed.baseTreatments);
  assert.ok(moved.length >= 2 && moved.length < 8, `moved ${moved.length}`);
  for (const bed of moved) {
    assert.deepEqual(plain(bed.baseTreatments), BASIC);
    assert.notDeepEqual(plain(bed.treatments), BASIC);
    assert.ok(bed.treatmentOrderPlan.label);
    assert.equal(bed.currentIndex, 0);
    assert.equal(bed.total, ctx.getConcurrentTreatmentSeconds(bed.treatments, 0));
  }
  assert.ok(Object.values(beds).every(bed => bed.assignedAt === 1_800_000_000_000));
});

test('records and next-visit defaults keep the original order unless nurses changed the treatments', () => {
  const ctx = load();
  const moved = { treatments: ['물리치료', '전침', '습부항', '약침1', '핫팩'], baseTreatments: BASIC };
  assert.deepEqual(plain(ctx.getTreatmentsForRecord(moved)), BASIC);
  assert.deepEqual(plain(ctx.getRecordedTreatments(moved)), BASIC);
  assert.deepEqual(plain(ctx.getRecordedTreatments({ ...moved, herbalPrescription: true })), [...BASIC, '한약']);
  const edited = { ...moved, treatments: [...moved.treatments, '테이핑'] };
  assert.deepEqual(plain(ctx.getTreatmentsForRecord(edited)), edited.treatments);
  assert.deepEqual(plain(ctx.getTreatmentsForRecord({ treatments: BASIC })), BASIC);
});

test('doctor rooms, the spine bed and returning patients are never reordered', () => {
  const ctx = load();
  const beds = assignMorning(ctx, 8);
  assert.ok(!ctx.createBedAssignment('r', patient('원장실'), 101, beds).baseTreatments);
  assert.ok(!ctx.createBedAssignment('s', patient('스파인'), 15, beds).baseTreatments);
  const returning = { ...patient('복귀'), treatments: BASIC, waitingStage: { treatments: BASIC, currentIndex: 2, remaining: 60 } };
  const bed = ctx.createBedAssignment('w', returning, 14, beds);
  assert.equal(bed.currentIndex, 2);
  assert.ok(!bed.baseTreatments);
});

test('a patient sent back to waiting keeps the remembered original order on reassignment', () => {
  const ctx = load();
  const moved = { ...patient('복귀'), treatments: ['물리치료', '전침', '습부항', '약침1', '핫팩'], baseTreatments: BASIC,
    treatmentOrderPlan: { label: '핫팩 맨 뒤로' },
    waitingStage: { treatments: ['물리치료', '전침', '습부항', '약침1', '핫팩'], currentIndex: 1, remaining: 0 } };
  const bed = ctx.createBedAssignment('w', moved, 3, {});
  assert.deepEqual(plain(bed.baseTreatments), BASIC);
  assert.equal(bed.currentIndex, 1);
});

test('bed edit forms show the swapped order in progress so autosave never puts the original back', () => {
  const ctx = load();
  const bed = { treatments: ['전침', '핫팩', '물리치료'], baseTreatments: ['핫팩', '물리치료', '전침'], herbalPrescription: true };
  // 폼(자동저장이 베드 목록을 덮어씀)에는 지금 진행 순서, 환자 기록에는 원래 순서
  assert.deepEqual(plain(ctx.getBedFormTreatments(bed)), ['전침', '핫팩', '물리치료', '한약']);
  assert.deepEqual(plain(ctx.getPatientRecordTreatments(bed, ['전침', '핫팩', '물리치료', '습부항'])), ['핫팩', '물리치료', '전침', '습부항']);
  assert.deepEqual(plain(ctx.getPatientRecordTreatments({ treatments: [] }, ['핫팩', '전침'])), ['핫팩', '전침']);
  assert.equal((source.match(/setTreatmentSelection\(ids\.treatmentGrid, getBedFormTreatments\(bed\)\)/g) || []).length, 2);
  assert.doesNotMatch(source, /setTreatmentSelection\(ids\.treatmentGrid, getRecordedTreatments\(bed\)\)/);
});
