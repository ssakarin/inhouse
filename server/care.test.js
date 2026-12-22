"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { createCare, parse } = require("./care");
const headers =
  "환자명,한약 종류,패키지,탕전일,DM,발송일,방법,1차 팔로우업,종류,완료,2차 팔로우업,종류,완료,3차 팔로우업,완료,약 상담일,종류,메모,캘린더 ID (F),캘린더 ID (H)".split(
    ",",
  );
const row = (name, id) => [
  name,
  "일반",
  "",
  "2026-01-02",
  "",
  "2026-01-03",
  "",
  "2026-01-04",
  "",
  false,
  "2026-01-10",
  "",
  false,
  "2026-01-18",
  false,
  "",
  "",
  "",
  "F" + id,
  "H" + id,
];
const patient = (name, id) => ({
  patientId: id,
  name,
  chartNo: id,
  visitHistory: { "2026-01-01": { treatments: ["한약"] } },
});
async function setup(authorized = false) {
  const values = [headers, row("가상갑", 1), row("가상을", 2)];
  const patients = [
    patient("가상갑", "1"),
    patient("가상을", "2"),
    patient("가상을", "3"),
  ];
  const writes = [];
  const calls = { lists: 0, appointments: 0, histories: [] };
  const service = createCare({
    db: new DatabaseSync(":memory:"),
    encrypt: (x) => x,
    decrypt: (x) => x,
    listPatients: () => { calls.lists++; return patients; },
    patientValues: () => patients.values(),
    getPatientById: id => patients.find(p=>p.patientId===id),
    listUpcomingAppointments: () => { calls.appointments++; return []; },
    visitDatesOf: (p) => { calls.histories.push(p.patientId); return Object.keys(p.visitHistory); },
    isPrescriptionVisit: () => false,
    newVisitDatesOf: () => [],
    addDays: () => "",
    adminAccess: { authorized: () => authorized },
    readJson: async () => ({}),
    jsonResponse: (res, status, data) => Object.assign(res,{status,data}),
    googleApi: async (url, options, attempts) => {
      const range = decodeURIComponent(url).split("!").at(-1).split("?")[0];
      if (range==="J1:J") return {values:values.map(r=>[r[9]])};
      if (options.method==="POST") {
        assert.ok(url.endsWith("/values:batchUpdate"));const {data}=JSON.parse(options.body);
        for(const change of data) {
          assert.match(change.range,/!J[0-9]+$/);
          assert.deepEqual(change.values,[[true]]);
          values[Number(change.range.split("!J")[1])-1][9]=true;
          writes.push(change.range.split("!")[1]);
        }
        return {totalUpdatedCells:data.length};
      }
      if (options.method === "PUT" && range.startsWith("P")) {
        writes.push(range);
        assert.equal(attempts, 1);
        assert.match(url, /valueInputOption=USER_ENTERED/);
        const [d, k] = JSON.parse(options.body).values[0];
        const saved = [d && Date.parse(d) / 86400000 + 25569, k.replace(/^'/, "")];
        values[Number(range.match(/\d+/)[0]) - 1].splice(15, 2, ...saved);
        return { updatedCells: 2, updatedData: { values: [saved] } };
      }
      if (range.startsWith("P")) {
        return { values: [values[Number(range.match(/\d+/)[0]) - 1].slice(15, 17)] };
      }
      if (options.method === "PUT") {
        writes.push(range);
        assert.equal(attempts, 1);
        const done=JSON.parse(options.body).values[0][0];assert.equal(typeof done,range.startsWith("R")?"string":"boolean");
        values[Number(range.slice(1)) - 1][range.charCodeAt() - 65] = done;
        return { updatedCells: 1 };
      }
      return {
        values: structuredClone(
          range === "A1:T"
            ? values
            : [values[Number(range.match(/\d+/)[0]) - 1]],
        ),
      };
    },
  });
  await service.sync();
  const target = service.build().items[0];
  return {
    service,
    patients,
    values,
    writes,
    calls,
    payload: { ...target, action: "save", note: "확인", complete: 2 },
  };
}
test("ambiguous names and duplicate calendar IDs are not auto-linked", async () => {
  const { service, values } = await setup();
  const items = service.build().items;
  assert.equal(items[0].patient, "1");
  assert.equal(items[1].patient, "");
  assert.equal(items[1].choices.length, 2);
  assert.equal(parse([...values, row("가상갑", 1)]).skipped, 2);
  const res = {};
  await service.handle({}, res, "/api/care/list");
  assert.equal(res.status, 403);
});
test("row reorder follows identity and only checks intended stage once", async () => {
  const { service, values, writes, payload } = await setup();
  values.splice(1, 0, values.pop());
  await service.change(payload);
  assert.deepEqual(writes, ["M3"]);
  assert.equal(
    service.build().items.find((p) => p.key === payload.key).logs.length,
    1,
  );
  await assert.rejects(service.change(payload));
  assert.equal(writes.length, 1);
});
test("a changed name blocks completion. Note only never writes Sheets", async () => {
  const { service, values, writes, payload } = await setup();
  await service.change({ ...payload, complete: 0 });
  values[1][0] = "가상병";
  await assert.rejects(service.change({ ...payload, rev: 1 }));
  assert.deepEqual(writes, []);
});
test("same name must be explicitly linked before saving", async () => {
  const { service, writes } = await setup();
  const item = service.build().items[1];
  await assert.rejects(
    service.change({ ...item, action: "save", note: "test", patient: "2" }),
  );
  await service.change({ ...item, action: "link", patient: "2" });
  assert.equal(service.build().items[1].patient, "2");
  assert.deepEqual(writes, []);
});

test("관리 목록은 오래된 자료도 로컬에서 조회하고 새로고침만 시트를 읽는다", async (t) => {
  const { service, values } = await setup(true);
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
  t.mock.timers.tick(86400000);
  values.push(row("가상추가", 3));
  const res = {};
  await service.handle({ method: "GET" }, res, "/api/care/list");
  assert.equal(res.status, 200);
  assert.equal(service.build().items.length, 2);
  await service.handle({ method: "POST", headers: { "x-care": "1" } }, res, "/api/care/sync");
  assert.equal(res.status, 200);
  assert.equal(service.build().items.length, 3);
});
test("관리 사유별 발생일은 최근 내원일과 구분한다", async (t) => {
  t.mock.timers.enable({apis:["Date"], now:Date.parse("2026-12-20T16:00Z")});
  const patients = [[9,10,11],[18],[14],[1],[8,20]].map((days,i)=>({
    patientId:String(i),name:"테스트"+i,chartNo:String(i),
    visitHistory:Object.fromEntries(days.map(d=>["2026-12-"+String(d).padStart(2,"0"),{
      outcome:d===14?{score:2}:d===8?{score:1}:null
    }]))
  }));
  const service=createCare({
    db:new DatabaseSync(":memory:"), encrypt:x=>x,decrypt:x=>x,
    listPatients:()=>patients,visitDatesOf:p=>Object.keys(p.visitHistory),
    newVisitDatesOf:p=>p===patients[1]?["2026-12-18"]:[],
    listUpcomingAppointments:()=>[{date:"2026-12-19",patients:[{patientId:"3"}]}],
    isPrescriptionVisit:()=>false,
    addDays:(d,n)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10)
  });
  await service.change({action:"register",patient:"4",reason:"상담"});
  const missed=service.build().items.find(p=>p.types==="5");
  assert.equal(missed.next,"");
  await assert.rejects(service.change({...missed,action:"save",note:"",next:"2026-12-21"}),/조회 전용/);
  const dates=service.build().items.map(p=>p.reasonDates);
  assert.deepEqual(dates,[{4:"2026-12-21"},{3:"2026-12-21"},{2:"2026-12-21"},{5:"2026-12-19"},{2:"2026-12-08",6:"2026-12-21"}]);
});
test("환자사유로 표시한 악화는 주의환자 판정에서 빼고 신호등에는 남긴다", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T16:00Z") });
  const visits = (...marks) => Object.fromEntries(marks.map(([score, patientReason], i) =>
    ["2026-12-" + (17 + i), { treatments: ["침"], outcome: { score, patientReason } }]));
  const patients = [visits([4], [1]), visits([4], [1, true]), visits([2], [4, true], [2])]
    .map((visitHistory, i) => ({ patientId: String(i), name: "가상" + i, chartNo: String(i), visitHistory }));
  const service = createCare({
    db: new DatabaseSync(":memory:"), encrypt: (x) => x, decrypt: (x) => x,
    listPatients: () => patients, visitDatesOf: (p) => Object.keys(p.visitHistory), newVisitDatesOf: () => [],
    listUpcomingAppointments: () => [], isPrescriptionVisit: () => false,
    addDays: (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10),
  });
  await service.change({ action: "register", patient: "1", reason: "상담" });
  const items = service.build().items;
  assert.deepEqual(items.map((p) => [p.patient, p.reasons[2], p.scores, p.scoreReasons]), [
    ["0", "심한 악화 · 급격한 하락", "41", "00"],
    ["1", undefined, "41", "01"],
    ["2", "연속 악화", "242", "010"],
  ]);
});
test("최근 치료 조회는 인증 후 해당 환자의 최근 6회만 반환한다", async () => {
  const history = Object.fromEntries(Array.from({length:8},(_,i)=>["2025-01-0"+(i+1),{treatments:["침"],outcome:{score:4},doctorName:"담당",chiefComplaint:"요통"}]));
  const service=createCare({
    db:new DatabaseSync(":memory:"),getPatientById:id=>id==="1"?{visitHistory:history,memo2History:{"2025-01-08":"기록"}}:null,
    visitDatesOf:p=>Object.keys(p.visitHistory),isPrescriptionVisit:()=>false,
    adminAccess:{authorized:r=>r.ok},readJson:async()=>({patient:"1"}),
    jsonResponse:(res,status,data)=>Object.assign(res,{status,data})
  });
  const req={method:"POST",headers:{"x-care":"1"}},res={};
  await service.handle(req,res,"/api/care/visits");
  assert.equal(res.status,403);
  await service.handle({...req,ok:true},res,"/api/care/visits");
  assert.equal(res.data.visits.length,6);
  assert.deepEqual(res.data.visits[0],{date:"2025-01-08",treatments:["침"],doctor:"담당",chief:"요통",memo:"기록",score:4});
  assert.equal(res.data.visits.at(-1).date,"2025-01-03");
});

test("동명이인 연결은 처방, 당일, 전후 7일 순이며 같은 순위가 겹치면 보류한다", async () => {
  const {service,patients,values}=await setup();
  const candidate=()=>service.build().items.find(r=>r.name==="가상을").patient;
  const visit=(d,rx=false)=>({[d]:{treatments:rx?["한약"]:["침"]}});
  patients[1].visitHistory=visit("2026-01-02");
  patients[2].visitHistory=visit("2026-01-09",true);
  assert.equal(candidate(),"3");
  patients[2].visitHistory=visit("2026-01-09");
  assert.equal(candidate(),"2");
  patients[1].visitHistory=visit("2025-12-26");
  assert.equal(candidate(),"");
  patients[2].visitHistory=visit("2026-01-10");
  assert.equal(candidate(),"2");
  patients[1].visitHistory=visit("2025-12-25");
  assert.equal(candidate(),"");
  patients[1].visitHistory=visit("2026-01-02");
  patients[2].visitHistory=visit("2026-01-02");
  assert.equal(candidate(),"");
  patients[2].visitHistory={};
  values.push(row("가상을",3));
  await service.sync();
  assert.equal(candidate(),"");
});

test("새로고침은 지난 1차 일정을 자동 체크하지 않는다",async()=>{
 const {service,values,writes}=await setup();
 await service.sync(true);
 assert.deepEqual(writes,[]);
 assert.equal(values[1][9],false);
});
test("공통 메모는 R열에 저장하고 1·2·3차 체크와 해제는 J/M/O에만 쓴다",async()=>{
 const {service,values,writes}=await setup(true);
 values[1][17]="시트 원본";
 values[2][17]="동명이인";
 await service.sync();
 const p=service.build().items[0];
 await service.change({...p,action:"sheetMemo",note:"공통 메모"});
 assert.deepEqual(writes,["R2"]);
 for(const stage of [1,2,3])for(const done of [true,false]){
  const item=service.build().items[0],date=item.tasks[stage-1].date;
  await service.change({...item,action:"check",stage,date,done});
 }
 assert.deepEqual(writes,["R2","J2","J2","M2","M2","O2","O2"]);
 assert.equal(service.build().items[0].memo,"공통 메모");
 assert.equal(values[1][17],"공통 메모");
 assert.equal(values[2][17],"동명이인");
});

test("시트에서 바뀐 R열은 덮어쓰지 않고 새로고침 후 삭제 가능",async()=>{
 const {service,values,writes}=await setup(true);
 const p=service.build().items[0];
 values[1][17]="시트 수정";
 await assert.rejects(service.change({...p,action:"sheetMemo",note:"변경"}));
 assert.deepEqual(writes,[]);
 await service.sync();
 await service.change({...service.build().items[0],action:"sheetMemo",note:""});
 assert.equal(values[1][17],"");
 assert.deepEqual(writes,["R2"]);
});

test("연락 체크와 메모 저장은 같은 이름의 내원 이력만 확인하고 목록 갱신 때 한 번만 분류한다", async () => {
  const { service, calls, payload } = await setup(true);
  let item = payload;
  for (const action of ["check", "sheetMemo"]) {
    Object.assign(calls, { lists: 0, appointments: 0, histories: [] });
    await service.change({
      ...item, action, stage: 2, date: item.tasks[1].date, done: true, note: "메모"
    });
    assert.deepEqual(calls, { lists: 0, appointments: 0, histories: ["1"] });
    const res = {};
    await service.handle({ method: "GET" }, res, "/api/care/list");
    assert.equal(calls.lists, 1);
    assert.equal(calls.appointments, 1);
    item = res.data.items[0];
  }
});

test("화면을 연 뒤 동명이인 또는 동일 내원에 대한 처방이 추가되면 잘못된 저장을 막는다", async () => {
  const { service, patients, values, writes, payload } = await setup(true);
  patients.push(patient("가상 갑", "4"));
  await assert.rejects(service.change({ ...payload, action: "sheetMemo" }), /처방 연결/);
  patients.pop();
  values.push(row("가상갑", 4));
  await assert.rejects(service.change({
    ...payload, action: "check", stage: 2, date: payload.tasks[1].date, done: true
  }), /처방 연결/);
  assert.deepEqual(writes, []);
});

test("동명이인을 직접 연결한 경우 지정된 환자만 메모를 저장할 수 있다", async () => {
  const { service, writes } = await setup(true);
  const item = service.build().items[1];
  await service.change({ ...item, action: "link", patient: "2" });
  const edit = { ...service.build().items[1], action: "sheetMemo", note: "메모" };
  await assert.rejects(service.change({ ...edit, patient: "3" }), /처방 연결/);
  await service.change(edit);
  assert.deepEqual(writes, ["R3"]);
});

test("약 상담일과 종류는 P·Q열에 저장하고 이어서 수정·삭제할 수 있다", async () => {
  const { service, values, writes } = await setup(true);
  const save = (date, kind) =>
    service.change({ ...service.build().items[0], action: "sheetConsult", date, kind });
  await save("2026-02-03", "+내원");
  assert.equal(values[1][15], 46056);
  let item = service.build().items[0];
  assert.deepEqual([item.consult, item.consultKind], ["2026-02-03", "+내원"]);
  await save("2026-02-04", "전화");
  await service.sync();
  item = service.build().items[0];
  assert.deepEqual([item.consult, item.consultKind], ["2026-02-04", "전화"]);
  await save("", "");
  assert.deepEqual(values[1].slice(15, 18), ["", "", ""]);
  assert.deepEqual(writes, ["P2:Q2", "P2:Q2", "P2:Q2"]);
  await assert.rejects(save("", "전화"), /약 상담일/);
  await assert.rejects(save("2026-02-30", ""));
  assert.equal(writes.length, 3);
});

test("약 상담 칸이 바뀌었거나 수식·글자·다른 열이면 덮어쓰지 않는다", async () => {
  const { service, values, writes } = await setup(true);
  const save = () =>
    service.change({ ...service.build().items[0], action: "sheetConsult", date: "2026-02-03", kind: "" });
  values[1][15] = "2026-02-01";
  await assert.rejects(save(), /원본 행/);
  values[1][15] = "2월 초";
  await service.sync();
  await assert.rejects(save(), /날짜 형식/);
  values[1][15] = "";
  values[1][16] = "=A1";
  await service.sync();
  await assert.rejects(save(), /수식/);
  values[1][16] = "";
  values[0] = values[0].with(15, "비고");
  await service.sync();
  await assert.rejects(save(), /P·Q열/);
  assert.deepEqual(writes, []);
});

test("시트가 날짜로 바꾼 양은 분수로 되돌리고 다른 값은 그대로 둔다", () => {
  const packs = [46024, 46025, 15, "1/2", "15일분", ""].map((pack, i) => {
    const r = row("가상" + i, i + 1);
    r[2] = pack;
    return r;
  });
  assert.deepEqual(parse([headers, ...packs]).rows.map((r) => r.pack),
    ["1/2", "1/3", "15", "1/2", "15일분", ""]);
});

test("차수별 한약 반응은 시트를 건드리지 않고 앱에 저장한다", async () => {
  const { service, writes } = await setup(true);
  const item = () => service.build().items[0];
  const save = (stage, score, patientReason = false) =>
    service.change({ ...item(), action: "reaction", stage, score, patientReason });
  const stale = item();
  await save(1, 2);
  await save(3, 5);
  assert.deepEqual(item().reactions, [2, 0, 5]);
  assert.match(item().logs[0], /3차 한약 반응 · 많이 호전$/);
  await service.sync();
  await service.change({ ...item(), action: "sheetMemo", note: "메모" });
  assert.deepEqual(item().reactions, [2, 0, 5]);
  await save(1, 0);
  assert.deepEqual(item().reactions, [0, 0, 5]);
  assert.deepEqual(writes.length, 1);
  await assert.rejects(service.change({ ...stale, action: "reaction", stage: 1, score: 3, patientReason: false }), /다른 곳/);
  await assert.rejects(service.change({ ...item(), patient: "x", action: "reaction", stage: 1, score: 3, patientReason: false }), /연결/);
  for (const [stage, score] of [[0, 1], [4, 1], [1, 6], [1, -1], [1, "3"], [1, 1.5]])
    await assert.rejects(save(stage, score));
  await save(2, 2);
  await save(2, 2, true);
  assert.deepEqual([item().reactions, item().reactionReasons], [[0, 2, 5], [false, true, false]]);
  assert.match(item().logs[0], /2차 한약 반응 · 조금 악화 · 환자사유$/);
  await assert.rejects(save(2, 2, true));
  await assert.rejects(save(2, 2, "yes"));
  await save(2, 0, true);
  assert.deepEqual([item().reactions, item().reactionReasons], [[0, 0, 5], [false, false, false]]);
});
