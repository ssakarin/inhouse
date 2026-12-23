const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const outcomeScores = require('./outcome-scores');
const server = fs.readFileSync('server/server.js', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');
const today = '2026-12-09';
const copy = value => JSON.parse(JSON.stringify(value));
test('고정 베드 신호등은 일반 5색과 환자사유 5색을 한 번에 저장하고 같은 선택만 해제한다', async () => {
  let current = null, closed = 0;
  const grid = {}, writes = [];
  const context = vm.createContext({
    window: { closeOutcomeChoicePopup: () => closed++ },
    document: { getElementById: id => id === 'outcomeChoiceGrid' ? grid : null },
    outcomeChoiceState: {patientId:'p'}, OUTCOME_LABELS:{},
    queueOutcomeSave: fn => fn(), getTodayOutcome: () => current,
    storeTodayOutcome: (id, score, source, patientReason) => {
      writes.push([id,score,source,patientReason]);
      current = score ? {score,patientReason} : null;
      return true;
    }
  });
  for (const name of ['outcomeDotClass','outcomeDotHtml','renderOutcomeChoices','saveTodayOutcome'])
    vm.runInContext(extract(html,name),context);
  const start = html.indexOf('  let outcomeChoiceSaving =');
  vm.runInContext(html.slice(start,html.indexOf('\n  };',start)+5),context);
  context.renderOutcomeChoices();
  const choices = [...grid.innerHTML.matchAll(/onclick="chooseOutcomeFromPopup\((\d), (true|false)\)"/g)];
  assert.equal(choices.length,10);
  assert.equal((grid.innerHTML.match(/outcome-n/g)||[]).length,5);
  for (const [i,match] of choices.entries()) {
    assert.equal(Number(match[1]),i%5+1);
    assert.equal(match[2],String(i>=5));
  }
  for (const n of [true,false,true,true]) {
    await context.window.chooseOutcomeFromPopup(3,n);
    context.renderOutcomeChoices();
    assert.equal((grid.innerHTML.match(/aria-pressed="true"/g)||[]).length,current?1:0);
  }
  assert.equal(closed,4);
  assert.deepEqual(writes,[['p',3,'bed',true],['p',3,'bed',false],['p',3,'bed',true],['p',null,'bed',false]]);
  current={score:2,patientReason:true};
  await context.saveTodayOutcome('p',4,'desk');
  assert.deepEqual(writes.at(-1),['p',4,'desk',true]);
});
function extract(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  const rest = source.slice(start);
  for (const match of rest.matchAll(/^\s*}\r?$/gm)) {
    const code = rest.slice(0, match.index + match[0].length);
    try { new vm.Script(code); return code; } catch {}
  }
  throw Error(name);
}
function setup(bedNo = 1) {
  let patient = { patientId: 'p1', chartNo: '123', name: '가상환자', visitHistory: { '2026-12-05': { treatments: ['침'] } } };
  let beds = { [bedNo]: { patientId: 'p1', patientKey: 'live-p1', chartNo: '123', timestamp: Date.parse(`${today}T09:00:00+09:00`), name: '가상환자', treatments: ['핫팩', '전침'], memo2: '현재 치료 메모' } };
  const broadcasts = [];
  const c = vm.createContext({ outcomeScores, cloneJson: copy, normalizeSearchText: String, normalizeChartNo: String,
    assertValidChartNo: () => {}, resolvePatientId: record => record.patientId,
    getPatientById: id => id === patient.patientId ? copy(patient) : null, getBedsState: () => copy(beds), getLocalDateKey: () => today,
    readJson: async req => req.body, jsonResponse: (res, status, data) => Object.assign(res, { status, data }),
    commitBeds: next => { beds = copy(next); broadcasts.push(copy(next)); },
    getPatientPhone: () => '', getPatientInsuranceType: () => '', encrypt: value => value,
    statements: { upsertPatient: { run: (...args) => { patient = JSON.parse(args[5]); } } },
    syncPatientVisitIndex: () => {}, indexCachedPatient: () => {},
    VISIT_STAT_FIELDS: ['diagnosisCode', 'totalFee', 'claimAmount', 'insuredCopay', 'nonCoveredAmount'],
    getVisitDateFromTimestamp: timestamp => outcomeScores.liveVisitDate({ timestamp }),
    getRecordedTreatments: bed => bed.treatments, normalizeBodyParts: value => value || {}, normalizeMemo2History: () => ({})
  });
  for (const name of ['writePatientRecord', 'savePatient']) vm.runInContext(extract(server, name), c);
  for (const name of ['visitStatFields', 'createChartVisitEntry', 'mergeChartVisitHistory']) vm.runInContext(extract(html, name), c);
  const route = server.slice(server.indexOf('  const outcomeMatch = pathname.match'), server.indexOf('  const patientIdMatch = pathname.match'));
  vm.runInContext(`async function handle(req,res,pathname){${route}}`, c);
  return { c, broadcasts, get patient() { return patient; }, get beds() { return beds; },
    async api(method, body) { const res = {}; await c.handle({ method, body }, res, '/api/patients/id/p1/outcomes'); return res; },
    async close(body) { const res = {}; await c.handle({ method: 'POST', body }, res, '/api/patients/id/p1/closure'); return res; },
    archive(staleBed = beds[bedNo], date = '') {
      const entry = c.createChartVisitEntry({ ...staleBed, visitDate: date });
      const patch = c.mergeChartVisitHistory(copy(patient), { visitEntry: entry });
      return c.savePatient({ ...patient, visitHistory: patch.visitHistory, visitDates: patch.visitDates });
    }
  };
}

for (const [source, bedNo] of [['desk', 1], ['bed', 1], ['bed', 101], ['bed', 15]]) {
  test(`${source} / 베드 ${bedNo}: 오늘 방문 기록 없이 저장·조회·변경·삭제 후 베드 비우기 이력 저장`, async () => {
    const s = setup(bedNo);
    const staleBed = copy(s.beds[bedNo]);
    let res = await s.api('POST', { date: today, score: 4, source });
    assert.equal(res.status, 200);
    assert.equal(s.beds[bedNo].outcome.score, 4);
    assert.equal(s.patient.visitHistory[today], undefined);
    assert.equal(s.broadcasts.length, 1);
    res = await s.api('GET');
    assert.equal(res.data.outcomes[0].score, 4);
    await s.api('POST', { date: today, score: 2, source });
    s.archive(staleBed); // 오래된 클라이언트가 비워도 서버 현재 점수를 사용한다.
    assert.equal(s.patient.visitHistory[today].outcome.score, 2);
    assert.deepEqual(s.patient.visitHistory[today].treatments, ['핫팩', '전침']);
    assert.equal(s.patient.visitHistory[today].memo2, '현재 치료 메모');
    await s.api('POST', { date: today, score: null, source });
    s.archive(staleBed);
    assert.equal(s.patient.visitHistory[today].outcome.score, null);
    assert.deepEqual((await s.api('GET')).data.outcomes, []);
  });
}

test('잘못된 점수와 내원하지 않은 날짜는 현재 베드나 방문 기록을 변경하지 않는다', async () => {
  const s = setup();
  const before = JSON.stringify(s.beds);
  assert.equal((await s.api('POST', { date: today, score: 8, source: 'bed' })).status, 400);
  assert.equal((await s.api('POST', { date: '2026-12-08', score: 3, source: 'bed' })).status, 409);
  assert.equal(JSON.stringify(s.beds), before);
  assert.equal(s.broadcasts.length, 0);
});

test('날짜를 지정한 자동 비우기도 해당 내원일 점수와 다른 방문 기록을 보존한다', async () => {
  const s = setup();
  await s.api('POST', { date: today, score: 5, source: 'bed' });
  const record = s.archive(s.beds[1], today);
  assert.equal(record.visitHistory[today].outcome.score, 5);
  assert.deepEqual(record.visitHistory['2026-12-05'].treatments, ['침']);
  const wrongDate = s.c.createChartVisitEntry({ ...s.beds[1], visitDate: '2026-12-08' });
  assert.equal(wrongDate.outcome, undefined);
});

test('bed/fixed bed 화면은 새로고침 뒤에도 현재 점수를 읽고 삭제 상태가 과거 캐시보다 우선한다', () => {
  const s = setup();
  let live = outcomeScores.setLiveOutcome(s.beds[1], today, 4);
  Object.assign(s.c, { getAllBedEntries: () => [{ bedNo: 1, bed: live }], isCleaningBed: bed => !!bed.bedCleaning,
    getDateKeyFromDate: () => today, getOutcomeEntry: () => ({ outcomes: [{ date: today, score: 5 }] }),
    pendingOutcomeByPatient: new Map(), OUTCOME_PAST_COUNT: 6, OUTCOME_LABELS: outcomeScores.OUTCOME_LEVELS });
  for (const name of ['getLiveTodayOutcome', 'getTodayOutcome', 'getTodayOutcomeScore', 'getRecentOutcomes']) vm.runInContext(extract(html, name), s.c);
  assert.equal(s.c.getTodayOutcomeScore('p1'), 4);
  assert.equal(s.c.getRecentOutcomes('p1').length, 1);
  live = outcomeScores.setLiveOutcome(live, today, null);
  assert.equal(s.c.getTodayOutcomeScore('p1'), 0);
  assert.equal(s.c.getRecentOutcomes('p1').length, 0);
});

test('여러 환자 경과 한 번에 조회: 읽기만 하고 진행 중 베드 점수까지 포함한다', async () => {
  const patients = {
    p1: { patientId: 'p1', visitHistory: { '2026-12-05': { treatments: ['침'], outcome: { score: 4, at: '2026-12-05T01:00:00Z' } } } },
    p2: { patientId: 'p2', visitHistory: {} },
  };
  const beds = { 3: { patientId: 'p2', timestamp: Date.parse(`${today}T09:00:00+09:00`), treatments: ['침'], outcomeDate: today, outcome: { score: 2, at: '2026-12-09T01:00:00Z' } } };
  const before = JSON.stringify({ patients, beds });
  const c = vm.createContext({ URL, outcomeScores, normalizeSearchText: String,
    getPatientById: id => patients[id] ? copy(patients[id]) : null, getBedsState: () => beds,
    jsonResponse: (res, status, data) => Object.assign(res, { status, data }) });
  const route = server.slice(server.indexOf('  // 치료 경과 여러 명 한 번에 조회'), server.indexOf('  // 치료 후 경과 점수: GET 목록'));
  vm.runInContext(`async function handle(req,res,pathname){${route}}`, c);
  const res = {};
  assert.equal(await c.handle({ method: 'GET', url: '/api/patients/outcomes?ids=p1,p2,none,p1', headers: {} }, res, '/api/patients/outcomes'), true);
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.data.outcomes), ['p1', 'p2', 'none']);
  assert.deepEqual([...res.data.visitDates.p2], [today]);
  assert.equal(res.data.visitDates.none.length, 0);
  assert.equal(res.data.outcomes.p1[0].score, 4);
  assert.equal(res.data.outcomes.p2[0].score, 2);
  assert.equal(res.data.outcomes.none.length, 0);
  assert.equal(JSON.stringify({ patients, beds }), before);
});

test('환자사유 표시는 입실 중 저장과 베드 비우기 이력에 그대로 남는다', async () => {
  const s = setup();
  await s.api('POST', { date: today, score: 2, source: 'bed', patientReason: true });
  assert.equal(s.beds[1].outcome.patientReason, true);
  assert.equal((await s.api('GET')).data.outcomes[0].patientReason, true);
  s.archive();
  assert.equal(s.patient.visitHistory[today].outcome.patientReason, true);
  await s.api('POST', { date: today, score: 2, source: 'bed', patientReason: false });
  s.archive();
  assert.equal('patientReason' in s.patient.visitHistory[today].outcome, false);
});

test('종결: 입실 중에는 베드에 두고 퇴실 때 방문 기록에 남으며, 취소와 신호등이 서로 섞이지 않는다', async () => {
  const s = setup();
  const staleBed = copy(s.beds[1]);
  let res = await s.close({ date: today, closed: true, source: 'bed' });
  assert.equal(res.status, 200);
  assert.deepEqual(copy(res.data.closedDates), [today]);
  assert.equal(s.beds[1].closure.closed, true);
  assert.equal(s.beds[1].memo2, '현재 치료 메모');
  assert.equal(s.patient.visitHistory[today], undefined);
  await s.api('POST', { date: today, score: 4, source: 'bed' });
  assert.deepEqual(copy((await s.api('GET')).data.closedDates), [today]);
  s.archive(staleBed); // 종결 전 화면이 비워도 종결이 남는다
  assert.equal(s.patient.visitHistory[today].closure.closed, true);
  assert.equal(s.patient.visitHistory[today].outcome.score, 4);
  // 종결을 모르는 화면이 통째로 저장해도 지워지지 않는다
  const old = copy(s.patient); delete old.visitHistory[today].closure;
  s.c.savePatient(old);
  assert.equal(s.patient.visitHistory[today].closure.closed, true);
  res = await s.close({ date: today, closed: false, source: 'bed' });
  assert.deepEqual(copy(res.data.closedDates), []);
  // 이미 저장된 오늘 방문 기록도 베드와 같이 바뀐다
  assert.equal(s.patient.visitHistory[today].closure.closed, false);
  s.archive(staleBed);
  assert.equal(s.patient.visitHistory[today].closure.closed, false);
  assert.equal(s.patient.visitHistory[today].outcome.score, 4);
});

test('종결: 방문하지 않은 날과 잘못된 값은 거절하고, 지난 방문에는 바로 저장한다', async () => {
  const s = setup();
  const before = JSON.stringify([s.beds, s.patient]);
  assert.equal((await s.close({ date: '2026-12-08', closed: true })).status, 409);
  assert.equal((await s.close({ date: today, closed: 'yes' })).status, 400);
  assert.equal(JSON.stringify([s.beds, s.patient]), before);
  assert.deepEqual(copy((await s.close({ date: '2026-12-05', closed: true })).data.closedDates), ['2026-12-05']);
  assert.equal(s.patient.visitHistory['2026-12-05'].closure.closed, true);
});
