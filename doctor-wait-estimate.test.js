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

const NOW = 1_800_000_000_000;
const names = ['getDoctorHandsOnSeconds', 'isExamTreatment', 'roundWaitToFive', 'getDoctorWaitBreakdown',
  'getInitialVisitWaitEstimate', 'isDoctorProcedureTreatment', 'isNoTimerTreatment', 'getTreatmentBadgeClass',
  'getTreatmentSeconds', 'getProcedureSeconds', 'getRemaining', 'isDoctorProcedureInProgress', 'getConcurrentTreatmentNames',
  'isLongDoctorProcedureTreatment'];

function load({ beds = {}, waiting = [], holds = [], doctors = [['d1', {}]] } = {}) {
  const ctx = {
    Date: { now: () => NOW },
    NO_TIMER_TREATMENTS: new Set(['진찰', '베드진찰', '단추', '복추', '추나', '적외선', '테이핑', '벤치']),
    treatmentMinutes: { 진찰: 10, 베드진찰: 5, 핫팩: 14, 침: 15, 약침4: 10, 약침1: 1, 단추: 5, 복추: 10 },
    DEFAULT_TREATMENT_MINUTES: {},
    procedureMinutes: 1,
    DOCTOR_MOVE_MINUTES: Number(source.match(/const DOCTOR_MOVE_MINUTES = (\d+)/)[1]),
    ACTIVE_BED_NUMBERS: Array.from({ length: 16 }, (_, i) => i + 1),
    getDoctorBedNumbers: () => [101],
    getBedData: bedNo => beds[bedNo] || null,
    getDoctorBedNoForPatient: () => 101,
    getActiveDoctors: () => doctors,
    getWaitingPatients: () => waiting.map((patient, i) => [`w${i}`, patient]),
    getHoldBedEntries: () => holds.map((bed, i) => ({ bedNo: 901 + i, bed })),
    getConcurrentTreatmentEndIndex: (treatments, index) => index,
    getNextPendingTreatmentIndex: (treatments, start) => (start < treatments.length ? start : -1)
  };
  vm.createContext(ctx);
  vm.runInContext(names.map(extract).join('\n'), ctx);
  return ctx;
}

test('doctor wait counts in-progress work, hands-on minutes, exam queue, upcoming bed needs and moves', () => {
  const ctx = load({
    beds: {
      5: { doctorId: 'd1', treatments: ['복추'], currentIndex: 0, doctorProcedureStartedAt: NOW - 4 * 60000, doctorProcedureStartedIndex: 0, doctorProcedureStartedTreatment: '복추' },
      3: { doctorId: 'd1', treatments: ['약침4'], currentIndex: 0 },
      8: { doctorId: 'd1', treatments: ['침'], currentIndex: 0 },
      10: { doctorId: 'd1', treatments: ['핫팩', '침'], currentIndex: 1, lastAlertId: 'a-1' },
      12: { doctorId: 'd1', treatments: ['핫팩', '침'], currentIndex: 0, running: true, startedAt: NOW, remaining: 8 * 60 },
      14: { doctorId: 'd1', treatments: ['핫팩', '침'], currentIndex: 0, running: true, startedAt: NOW, remaining: 40 * 60 },
      6: { doctorId: 'd2', treatments: ['복추'], currentIndex: 0 }
    },
    waiting: [
      { doctorId: 'd1', visitType: '재진', treatments: ['진찰', '침'] },
      { doctorId: 'd1', visitType: '재진', treatments: ['핫팩'] }
    ]
  });
  const parts = ctx.getDoctorWaitBreakdown('d1', NOW);
  assert.equal(parts.activeSeconds, 6 * 60);          // 복추 10분 중 4분 경과
  assert.equal(parts.bedSeconds, (10 + 1 + 1) * 60);  // 약침4 10분 + 침 1분 + 10번 베드 침 1분
  assert.equal(parts.queueCount, 1);
  assert.equal(parts.queueSeconds, 5 * 60);           // 재진 진찰 = 베드진찰
  assert.equal(parts.upcomingSeconds, 60);            // 8분 뒤 침만 포함, 40분 뒤는 제외
  assert.equal(parts.moveCount, 5);                   // 베드 3 + 진찰 1 + 곧 생길 일 1, 진행 중 시술은 제외
  assert.equal(parts.moveSeconds, 5 * 60);
  const estimate = ctx.getInitialVisitWaitEstimate('d1');
  assert.equal(estimate.center, 29);
  assert.equal(estimate.min, 30);
  assert.equal(estimate.max, 40);
});

test('initial and re-initial exams use the full exam time; unrelated doctors are ignored', () => {
  const ctx = load({
    waiting: [
      { doctorId: 'd1', visitType: '초진', treatments: ['진찰'] },
      { doctorId: 'd1', visitType: '재초진', treatments: ['진찰'] },
      { doctorId: 'd2', visitType: '초진', treatments: ['진찰'] }
    ]
  });
  const parts = ctx.getDoctorWaitBreakdown('d1', NOW);
  assert.equal(parts.queueCount, 2);
  assert.equal(parts.queueSeconds, 20 * 60);
});

test('an empty doctor shows 0~5 minutes and an occupied timed room delays new patients', () => {
  assert.deepEqual([ctx0().min, ctx0().max], [0, 5]);
  const ctx = load({ beds: { 101: { doctorId: 'd1', treatments: ['침'], currentIndex: 0, running: true, startedAt: NOW, remaining: 12 * 60 } } });
  const estimate = ctx.getInitialVisitWaitEstimate('d1');
  assert.equal(estimate.roomMinutes, 12);
  assert.equal(estimate.center, 12);
  function ctx0() { return load().getInitialVisitWaitEstimate('d1'); }
});

test('unassigned patients are quoted the shortest doctor', () => {
  const ctx = load({
    doctors: [['d1', {}], ['d2', {}]],
    beds: { 3: { doctorId: 'd1', treatments: ['복추'], currentIndex: 0 } }
  });
  assert.equal(ctx.getInitialVisitWaitEstimate('').center, 0);
  assert.equal(ctx.getInitialVisitWaitEstimate('d1').center, 11); // 복추 10분 + 이동 1분
});

function loadRevisit({ beds = [], waiting = [], holds = [] } = {}) {
  const ctx = {
    REGULAR_BED_NUMBERS: beds.map((_, i) => i + 1),
    BED_TURNOVER_MINUTES: Number(source.match(/const BED_TURNOVER_MINUTES = (\d+)/)[1]),
    getBedData: bedNo => beds[bedNo - 1],
    getBedRemainingTreatmentSeconds: minutes => (minutes == null ? 0 : minutes * 60),
    getWaitingPatients: () => waiting.map((patient, i) => [`w${i}`, patient]),
    getHoldBedEntries: () => holds.map((bed, i) => ({ bedNo: 901 + i, bed }))
  };
  vm.createContext(ctx);
  vm.runInContext(['roundWaitToFive', 'isRoomExamFirst', 'getRevisitWaitEstimate'].map(extract).join('\n'), ctx);
  return ctx;
}

test('revisit wait uses the (N+1)th soonest bed after patients already waiting for beds', () => {
  // 베드 남은 시간 3, 8, 12, 20분 · 앞에 베드 대기 2명(진료실 진찰 대기 1명은 제외) → 12분 + 정리 1분
  const ctx = loadRevisit({
    beds: [20, 3, 12, 8],
    waiting: [{ treatments: ['핫팩'] }, { treatments: ['진찰'] }],
    holds: [{ treatments: ['베드진찰', '침'] }]
  });
  const estimate = ctx.getRevisitWaitEstimate();
  assert.equal(estimate.ahead, 2);
  assert.equal(estimate.bedMinutes, 12);
  assert.equal(estimate.center, 13);
  assert.equal(estimate.min, 15);
  assert.equal(estimate.max, 20);
});

test('revisit wait is 0~5 minutes with a free bed and 30+ when the queue exceeds the beds', () => {
  const free = loadRevisit({ beds: [null, 10] }).getRevisitWaitEstimate();
  assert.deepEqual([free.min, free.max], [0, 5]);
  const full = loadRevisit({ beds: [5, 10], waiting: [{ treatments: ['침'] }, { treatments: ['침'] }] }).getRevisitWaitEstimate();
  assert.equal(full.overflow, true);
});

test('doctor room shows patient detail only during the doctor stage', () => {
  const ctx = { NO_TIMER_TREATMENTS: new Set(['진찰', '베드진찰', '단추', '복추', '추나', '적외선', '테이핑', '벤치']), arrival: false };
  ctx.isFixedBedArrivalPending = () => ctx.arrival;
  ctx.getBedData = () => null;
  vm.createContext(ctx);
  vm.runInContext(['getDoctorRoomStage', 'isDoctorProcedureInProgress', 'getConcurrentTreatmentNames', 'isDoctorProcedureTreatment'].map(extract).join('\n'), ctx);
  ctx.getConcurrentTreatmentEndIndex = (treatments, index) => index;
  ctx.isSimultaneousTreatment = () => false;
  const stage = bed => ctx.getDoctorRoomStage(101, bed);
  assert.equal(stage(null), 'empty');
  assert.equal(stage({ treatments: ['진찰', '침'], currentIndex: 0 }), 'doctor');
  assert.equal(stage({ treatments: ['진찰', '침'], currentIndex: 1, running: true }), 'idle');
  assert.equal(stage({ treatments: ['진찰', '핫팩'], currentIndex: 1 }), 'idle');
  assert.equal(stage({ treatments: ['진찰'], currentIndex: 0, complete: true }), 'idle');
  assert.equal(stage({ treatments: ['진찰'], currentIndex: 0, bedCleaning: true }), 'idle');
  ctx.arrival = true;
  assert.equal(stage({ treatments: ['핫팩'], currentIndex: 0 }), 'doctor');
});

test('doctor-room override state is only read through its lazy getter', () => {
  // renderUpcomingAlerts runs during page init before the state's declaration line executes,
  // so any direct read (doctorRoomDetailOverride.x) crashes the whole board on load.
  const body = source.slice(source.indexOf('  var doctorRoomDetailOverride;'), source.indexOf('  function renderBedDoctorAlertPanel()'))
    + extract('renderBedDoctorAlertPanel');
  const directReads = body.match(/(?<!get)doctorRoomDetailOverride\.(key|open|listOpen)/g) || [];
  const inGetter = (extract('getDoctorRoomDetailOverride').match(/doctorRoomDetailOverride\./g) || []).length;
  assert.equal(directReads.length - inGetter, 0);
});

test('with the order planner loaded, needle and cupping use the same hands-on minutes (move counted once)', () => {
  const ctx = load({ beds: {
    3: { doctorId: 'd1', treatments: ['전침'], currentIndex: 0 },
    5: { doctorId: 'd1', treatments: ['습부항'], currentIndex: 0 },
    6: { doctorId: 'd1', treatments: ['약침1'], currentIndex: 0 }
  } });
  ctx.window = { TreatmentOrderPlanner: require('./treatment-order-planner') };
  assert.equal(ctx.getDoctorHandsOnSeconds(['전침']), 150);
  assert.equal(ctx.getDoctorHandsOnSeconds(['습부항']), 30);
  const parts = ctx.getDoctorWaitBreakdown('d1');
  // 전침 3.5 + 부항 1.5 + 약침1 1 = 6분 (손시간 2.5+0.5+1 + 이동 3회)
  assert.equal(parts.bedSeconds + parts.moveSeconds, 6 * 60);
  assert.equal(parts.moveCount, 3);
});

test('patients held for the doctor room count chuna and 약침4 at their full time', () => {
  const ctx = load({ holds: [
    { doctorId: 'd1', treatments: ['핫팩', '복추'], currentIndex: 1 },
    { doctorId: 'd1', treatments: ['약침4'], currentIndex: 0 },
    { doctorId: 'd1', treatments: ['핫팩', '물리치료'], currentIndex: 1 }
  ] });
  const parts = ctx.getDoctorWaitBreakdown('d1');
  assert.equal(parts.queueCount, 2);
  assert.equal(parts.queueSeconds, (10 + 10) * 60);
});
