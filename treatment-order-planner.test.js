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

test('only hotpack moves, so needles and cupping always stay after physiotherapy', () => {
  for (const list of planner.candidatesOf(BASIC, env)) {
    assert.deepEqual(list.filter(n => n !== '핫팩'), BASIC.filter(n => n !== '핫팩'));
    assert.ok(list.indexOf('물리치료') < list.indexOf('전침'));
  }
  assert.deepEqual(planner.candidatesOf(['물리치료', '전침', '습부항'], env), []);
  assert.deepEqual(planner.candidatesOf(['핫팩', '물리치료', '테이핑'], env), []);
});

test('hotpack is never inserted inside a concurrent needle+moxa group', () => {
  const lists = planner.candidatesOf(['핫팩', '물리치료', '전침', '전자뜸', '습부항'], env);
  assert.ok(lists.every(list => !(list.indexOf('핫팩') === list.indexOf('전침') + 1)));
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

test('another doctor\'s rush does not move hotpack, but a shared physio machine still does', () => {
  const busyOther = morningRush(8, false).map(s => ({ ...s, doctorId: 'd2' }));
  // bed 11's partner (12) is free: the other doctor's queue is irrelevant, keep the usual order
  assert.equal(planner.choose({ treatments: BASIC, bedNo: 11, doctorId: 'd1', now: 0, beds: busyOther }, env).changed, false);
  // bed 10's partner (9) starts hotpack then physio at the same time: start with physio instead
  const paired = planner.choose({ treatments: BASIC, bedNo: 10, doctorId: 'd1', now: 0, beds: busyOther }, env);
  assert.equal(paired.changed, true);
  assert.equal(paired.reason, '짝 베드 물리치료와 겹침');
  assert.deepEqual(paired.treatments.slice(0, 2), ['물리치료', '핫팩']);
});

test('a running physiotherapy on the partner bed blocks physio-first orders', () => {
  const partner = { bedNo: 1, doctorId: 'd2', treatments: ['물리치료', '핫팩', '전침', '습부항'], index: 0, running: true, remainingMin: 12, readyAt: 0 };
  const result = planner.choose({ treatments: ['물리치료', '핫팩', '전침', '습부항'], bedNo: 2, doctorId: 'd1', now: 0, beds: [partner] }, env);
  assert.equal(result.treatments[0], '핫팩');
});

test('약침4 keeps the doctor for its whole configured time', () => {
  assert.equal(planner.stepOf(['약침4'], env).doctor, 10);
  assert.equal(planner.stepOf(['약침4'], { ...env, seconds: name => (name === '약침4' ? 7 : 5) * 60 }).doctor, 7);
  assert.equal(planner.stepOf(['약침1'], env).doctor, 1);
});
