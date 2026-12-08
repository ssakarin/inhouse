const test = require('node:test');
const assert = require('node:assert/strict');
const planner = require('./treatment-order-planner');

const MINUTES = { 핫팩: 14, 물리치료: 14, 침: 15, 전침: 15, 습부항: 3, 건부항: 3, 전자뜸: 15, 왕뜸: 15, 적외선: 5, 약침1: 1, 약침4: 10, 단추: 5, 복추: 10, 진찰: 10, 베드진찰: 5 };
const GROUPS = [['핫팩'], ['침', '전침', '왕뜸', '전자뜸', '적외선'], ['단추', '복추', '벤치']];
const NO_TIMER = new Set(['진찰', '베드진찰', '단추', '복추', '추나', '적외선', '테이핑', '벤치']);
const DOCTOR = new Set(['왕뜸', '전자뜸', '전침', '진료', '진찰', '베드진찰', '단추', '복추', '추나', '침', '건부항', '습부항']);
const env = {
  seconds: name => (MINUTES[name] ?? 5) * 60,
  groupKey: name => { const i = GROUPS.findIndex(g => g.includes(name)); return i >= 0 ? `g${i}` : null; },
  isNoTimer: name => NO_TIMER.has(name) || /약침/.test(name),
  isDoctorProc: name => /약침/.test(name) || DOCTOR.has(name),
};
const BASIC = ['핫팩', '물리치료', '전침', '습부항', '약침1'];
const fresh = (bedNo, treatments, readyAt, doctorId = 'd1') => ({ bedNo, doctorId, treatments, index: 0, readyAt });

test('an empty clinic keeps the usual order', () => {
  const result = planner.choose({ treatments: BASIC, bedNo: 1, doctorId: 'd1', now: 0, beds: [] }, env);
  assert.equal(result.changed, false);
  assert.deepEqual(result.treatments, BASIC);
});

test('only the [hotpack/physio] and [needle, moxa] blocks swap (hotpack alone counts); cupping stays after physio', () => {
  assert.deepEqual(planner.candidatesOf(BASIC, env), [BASIC, ['전침', '핫팩', '물리치료', '습부항', '약침1']]);
  assert.deepEqual(planner.candidatesOf(['핫팩', '물리치료', '전침', '전자뜸', '습부항'], env)[1],
    ['전침', '전자뜸', '핫팩', '물리치료', '습부항']);
  // 블록 안 순서는 그대로
  assert.deepEqual(planner.candidatesOf(['물리치료', '핫팩', '침', '건부항'], env)[1], ['침', '물리치료', '핫팩', '건부항']);
  // 물리치료만 있어도 묶음, 앞에 다른 치료가 있으면 그 자리는 유지
  assert.deepEqual(planner.candidatesOf(['적외선', '물리치료', '침'], env)[1], ['적외선', '침', '물리치료']);
  assert.deepEqual(planner.candidatesOf(['약침1', '물리치료', '전침', '습부항'], env)[1], ['약침1', '전침', '물리치료', '습부항']);
  // 핫팩만 있어도 묶음(물리치료 없음)
  assert.deepEqual(planner.candidatesOf(['핫팩', '전침', '습부항'], env)[1], ['전침', '핫팩', '습부항']);
  assert.deepEqual(planner.candidatesOf(['핫팩', '왕뜸'], env)[1], ['왕뜸', '핫팩']);
  // 침·뜸 묶음이 바로 뒤에 없거나 원장 시술이 없으면(적외선만) 바꾸지 않는다
  assert.deepEqual(planner.candidatesOf(['핫팩', '물리치료', '습부항', '전침'], env), []);
  assert.deepEqual(planner.candidatesOf(['핫팩', '적외선'], env), []);
  for (const [, swapped] of [planner.candidatesOf(BASIC, env)]) assert.ok(swapped.indexOf('물리치료') < swapped.indexOf('습부항'));
});

test('needling twice (needle before and after hotpack/physio) is never reordered', () => {
  for (const list of [['침', '핫팩', '물리치료', '전침'], ['전침', '핫팩', '물리치료', '침', '습부항'], ['왕뜸', '물리치료', '전자뜸']]) {
    assert.deepEqual(planner.candidatesOf(list, env), [], list.join(','));
    const busy = [1, 3, 5, 9, 11, 13].map(bedNo => fresh(bedNo, BASIC, 3));
    const result = planner.choose({ treatments: list, bedNo: 8, doctorId: 'd1', now: 0, beds: busy }, env);
    assert.equal(result.changed, false); assert.deepEqual(result.treatments, list);
  }
  // 적외선은 원장 시술이 아니므로 앞에 있어도 기존처럼 바꿀 수 있다
  assert.deepEqual(planner.candidatesOf(['적외선', '물리치료', '침'], env)[1], ['적외선', '침', '물리치료']);
});

test('needle/moxa first can also swap so hotpack/physio goes first', () => {
  const list = ['전침', '전자뜸', '핫팩', '물리치료', '습부항'];
  assert.deepEqual(planner.candidatesOf(list, env), [list, ['핫팩', '물리치료', '전침', '전자뜸', '습부항']]);
  assert.deepEqual(planner.candidatesOf(['침', '핫팩'], env)[1], ['핫팩', '침']);
  assert.deepEqual(planner.candidatesOf(['약침1', '전침', '물리치료', '습부항'], env)[1], ['약침1', '물리치료', '전침', '습부항']);
  assert.deepEqual(planner.candidatesOf(['침', '적외선', '핫팩'], env)[1], ['핫팩', '침', '적외선']);
  // 원장 시술 없는 침·뜸 묶음(적외선만), 붙어 있지 않은 경우, 침을 두 번 맞는 경우는 그대로
  assert.deepEqual(planner.candidatesOf(['적외선', '물리치료'], env), []);
  assert.deepEqual(planner.candidatesOf(['전침', '습부항', '핫팩', '물리치료'], env), []);
  assert.deepEqual(planner.candidatesOf(['침', '습부항', '전침', '핫팩', '물리치료'], env), []);
  // 되돌리기와 문구도 반대 방향으로 동작한다
  const swapped = ['핫팩', '물리치료', '전침', '전자뜸', '습부항'];
  assert.deepEqual(planner.undoSwap([...swapped, '약침1'], list, env), [...list, '약침1']);
  // 다른 환자들이 침부터 받아 원장이 지금 바쁘면 핫팩·물리치료를 먼저 한다
  const needleFirst = [1, 3, 5, 9].map(bedNo => fresh(bedNo, ['전침', '핫팩', '물리치료', '습부항'], 3));
  const result = planner.choose({ treatments: list, bedNo: 8, doctorId: 'd1', now: 0, beds: needleFirst }, env);
  assert.equal(result.changed, true);
  assert.deepEqual(result.treatments, swapped);
  assert.equal(result.label, '핫팩·물리치료 앞으로 전침·전자뜸 뒤로');
  // 원장이 한가하면(다른 환자는 핫팩부터) 침을 먼저 그대로 둔다
  const hotpackFirst = [1, 3, 5, 9, 11, 13].map(bedNo => fresh(bedNo, BASIC, 3));
  assert.equal(planner.choose({ treatments: list, bedNo: 8, doctorId: 'd1', now: 0, beds: hotpackFirst }, env).changed, false);
});

test('the label names what moves forward and what moves back', () => {
  const busy = [1, 3, 5, 9, 11, 13].map(bedNo => fresh(bedNo, BASIC, 3));
  const result = planner.choose({ treatments: ['핫팩', '물리치료', '전침', '전자뜸', '습부항'], bedNo: 8, doctorId: 'd1', now: 0, beds: busy }, env);
  assert.equal(result.changed, true);
  assert.equal(result.label, '전침·전자뜸 앞으로 핫팩·물리치료 뒤로');
});

function morningRush(count, plan) {
  const beds = [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14].slice(0, count);
  const states = [];
  for (const bedNo of beds) {
    const result = plan ? planner.choose({ treatments: BASIC, bedNo, doctorId: 'd1', now: 0, beds: states }, env) : { treatments: BASIC };
    states.push(fresh(bedNo, result.treatments, planner.PREP_MINUTES));
  }
  return states;
}
const totalWait = states => planner.simulate(states.map(s => planner.patientOf(s, env)), 0).totalWait;

test('a morning rush spreads needle turns and cuts total doctor waiting', () => {
  const planned = morningRush(8, true), usual = morningRush(8, false);
  const moved = planned.filter(s => s.treatments.join() !== BASIC.join());
  assert.ok(moved.length >= 2 && moved.length < 8, `moved ${moved.length}`);
  assert.ok(totalWait(planned) < totalWait(usual) * 0.8, `${totalWait(planned)} vs ${totalWait(usual)}`);
});

test('paired beds never run physiotherapy at the same time', () => {
  const states = morningRush(13, true);
  const physio = planner.simulate(states.map(s => planner.patientOf(s, env)), 0).physio;
  for (const [a, b] of Object.entries(planner.PHYSIO_PAIRS)) {
    if (Number(a) > Number(b) || !physio[a] || !physio[b]) continue;
    const [x, y] = [physio[a], physio[b]];
    assert.ok(!(x[0] < y[1] - 0.5 && y[0] < x[1] - 0.5), `beds ${a}&${b}: ${x} / ${y}`);
  }
});

test('bed 8 has no physiotherapy partner', () => {
  assert.equal(planner.PHYSIO_PAIRS[8], undefined);
  assert.equal(planner.PHYSIO_PAIRS[7], undefined);
});

test('another doctor\'s rush does not reorder, but a shared physio machine still does', () => {
  const busyOther = morningRush(8, false).map(s => ({ ...s, doctorId: 'd2' }));
  // bed 11's partner (12) is free: the other doctor's queue is irrelevant, keep the usual order
  assert.equal(planner.choose({ treatments: BASIC, bedNo: 11, doctorId: 'd1', now: 0, beds: busyOther }, env).changed, false);
  // bed 10's partner (9) runs hotpack then physio at the same time: needle first pushes physio later
  const paired = planner.choose({ treatments: BASIC, bedNo: 10, doctorId: 'd1', now: 0, beds: busyOther }, env);
  assert.equal(paired.changed, true);
  assert.equal(paired.reason, '짝 베드 물리치료와 겹침');
  assert.deepEqual(paired.treatments, ['전침', '핫팩', '물리치료', '습부항', '약침1']);
});

test('a running physiotherapy on the partner bed blocks physio-first orders', () => {
  const partner = { bedNo: 1, doctorId: 'd2', treatments: ['물리치료', '핫팩', '전침', '습부항'], index: 0, running: true, remainingMin: 12, readyAt: 0 };
  const result = planner.choose({ treatments: ['물리치료', '핫팩', '전침', '습부항'], bedNo: 2, doctorId: 'd1', now: 0, beds: [partner] }, env);
  assert.deepEqual(result.treatments, ['전침', '물리치료', '핫팩', '습부항']);
});

test('약침4 keeps the doctor for its whole configured time', () => {
  assert.equal(planner.stepOf(['약침4'], env).doctor, 10);
  assert.equal(planner.stepOf(['약침4'], { ...env, seconds: name => (name === '약침4' ? 7 : 5) * 60 }).doctor, 7);
  assert.equal(planner.stepOf(['약침1'], env).doctor, 1);
});
