const test = require('node:test');
const assert = require('node:assert/strict');
const {createMorningSync} = require('./morning-sync');
function fixture() {
  const f = { time: Date.parse('2026-12-24T09:20:00+09:00'), calls: [] };
  f.make = () => createMorningSync({
    now: () => new Date(f.time), read: () => f.state, write: s => { f.state = s; },
    coordinator: () => ({status: () => ({enabled:true,applyEnabled:true}), run: async request => {
      f.calls.push(request);
      return {ok:true, appliedAt:'now', counts:{visits:5}, dryRun:f.dry};
    }}),
    syncSheet: async (...dates) => {
      f.calls.push(dates);
      if (f.fail) throw Error();
      return {changedRows:[1],missingRevisitNames:[]};
    }
  });
  return f;
}
test('09:20 Seoul, visits only, then sheet, once across restarts', async () => {
  const f = fixture(), job = f.make();
  f.time--;
  await job.tick();
  assert.equal(f.calls.length,0);
  f.time++;
  await Promise.all([job.tick(),job.tick()]);
  await f.make().tick();
  const day = '2026-12-23';
  assert.deepEqual(f.calls,[{scope:'visits',visits:{start:day,end:day}},[day,day]]);
  assert.equal(f.state.phase,'done');
  f.time += 4*86400000;
  await f.make().tick();
  assert.deepEqual(f.calls[2].visits,{start:'2026-12-24',end:'2026-12-27'});
});
test('skip Christmas and Sunday, resume Saturday and Monday', async () => {
  const f = fixture();
  for (const day of [24,25,26,27,28]) {
    f.time = Date.parse('2026-12-'+day+'T09:20:00+09:00');
    await f.make().tick();
  }
  assert.deepEqual(f.calls.filter(c => c.scope).map(c => c.visits), [
    {start:'2026-12-23',end:'2026-12-23'},
    {start:'2026-12-24',end:'2026-12-25'},
    {start:'2026-12-26',end:'2026-12-27'}
  ]);
});
test('first run covers previous workday through yesterday even after consecutive holidays',async () => {
  for (const [date,start,end] of [['2026-02-19','2026-02-14','2026-02-18'],['2026-12-28','2026-12-26','2026-12-27']]) {
    const f = fixture();
    f.time = Date.parse(date+'T09:20:00+09:00');
    await f.make().tick();
    assert.deepEqual(f.calls[0].visits,{start,end});
  }
});
test('no sheet on validation only, retry after five minutes',async () => {
  const f = fixture();
  f.dry=true;
  await f.make().tick();
  await f.make().tick();
  assert.equal(f.calls.length,1);
  assert.equal(f.state.phase,'visitsFailed');
  f.time+=300000;
  f.dry=false;
  await f.make().tick();
  assert.equal(f.state.phase,'done');
});
test('restart after sheet failure retries sheet alone',async () => {
  const f = fixture();
  f.fail=true;
  await f.make().tick();
  assert.equal(f.state.phase,'sheetFailed');
  f.fail=false;
  f.time+=300000;
  await f.make().tick();
  assert.equal(f.calls.length,3);
  assert.equal(f.state.phase,'done');
});
