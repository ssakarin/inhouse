"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { createCare, parse } = require("./care");
const { parseCareFormula } = require("../care-formula");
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
      if (/^C\d+$/.test(range) && options.method !== "PUT") {
        return { values: [[values[Number(range.slice(1)) - 1][2]]] };
      }
      if (range.startsWith("P")) {
        return { values: [values[Number(range.match(/\d+/)[0]) - 1].slice(15, 17)] };
      }
      if (options.method === "PUT") {
        writes.push(range);
        assert.equal(attempts, 1);
        const done=JSON.parse(options.body).values[0][0];assert.equal(typeof done,/^[RC]/.test(range)?"string":"boolean");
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
test("처방명과 약재 총량을 파싱하되 단위 누락, 중복, 범위, 음수, 잘린 입력은 거절", () => {
  const example = parseCareFormula("쌍화탕\r\n작약 150g, 숙지황 100g, 황기 100g\n당귀 50g, 천궁50g, 계피 30g, 감초30g");
  assert.deepEqual(example.errors, []);
  assert.equal(example.grams,510);
  assert.equal(example.items.length,7);
  assert.equal(parseCareFormula("처방 당귀 0.1g 지황0.2G").grams,0.3);
  assert.equal(parseCareFormula("처방: 당귀 50g，지황100g").grams,150);
  for(const s of ["당귀 5","당귀 0g","당귀 1kg","당귀 -1g","당귀 2~3g","당귀1g,당귀2g",
    "당귀 1g 이상","당귀 1,000g","당귀 1.1234g","당귀 1g / 지황 2g"]) {
    assert.ok(parseCareFormula("처방\n"+s).errors.length,s);
  }
});

test("처방은 환자와 시트 행에 연결되며 조제 대기는 필요한 정보만 반환한다", async () => {
  const {service,payload,writes,values}=await setup();
  const request={...payload,action:"formula",source:"기본방\n당귀 50g, 지황100g",
    original:"기본방\n당귀 50g, 지황100g",template:true,confirmed:true};
  await assert.rejects(service.change({...request,confirmed:false}));
  await assert.rejects(service.change({...request,patient:"2"}));
  await assert.rejects(service.change({...request,source:"기본방\n당귀 50g, 당귀 50g"}));
  await service.change(request);
  const [p]=service.preparationQueue();
  assert.equal(p.grams,150);
  assert.equal(p.name,"가상갑");
  for(const key of ["logs","original","source","memo","note","scores"]) assert.equal(key in p,false);
  const tick={...p, action:"prepareFormula",complete:true,checked:[0]};
  await assert.rejects(service.change({...tick,checked:[0,0]}));
  await assert.rejects(service.change({...tick,checked:[2]}));
  await assert.rejects(service.change(tick));
  await assert.rejects(service.change({...tick,complete:false}),/태블릿/);
  const [updated]=service.preparationQueue();
  assert.deepEqual(updated.checked,[]);
  assert.equal(updated.rev,p.rev);
  const revised={...request,rev:updated.rev,source:"수정방\n당귀 25g"};
  await service.change({...revised,reset:true});
  const [reset]=service.preparationQueue();
  assert.notEqual(reset.preparationRev,p.preparationRev);
  assert.deepEqual(reset.checked,[]);
  assert.equal(reset.grams,25);
  values[1][1]="변경";
  await service.sync();
  assert.equal(service.preparationQueue().length,0);
  await assert.rejects(service.change({...tick,rev:reset.rev}));
  values[1][1]="일반";
  await service.sync();
  const done={...tick,rev:reset.rev,complete:true};
  await service.change(done);
  assert.deepEqual(service.preparationQueue(),[]);
  const saved=service.build().items.find(x=>x.key===p.key).formula;
  assert.ok(saved.completedAt);
  assert.equal(saved.original,request.original);
  assert.equal(saved.template,true);
  await assert.rejects(service.change({...request,rev:done.rev+1,reset:true}));
  assert.deepEqual(writes,[]);
});

test("완료 취소와 기본 처방 해제는 체크를 유지하고 구성 삭제는 다른 관리 기록을 보존한다", async () => {
  const {service,payload,writes}=await setup();
  const current=()=>service.build().items.find(x=>x.key===payload.key);
  const save=(action,extra={})=>service.change({...current(),action,confirmed:true,...extra});
  await save("reaction",{stage:1,score:4,patientReason:false});
  const source="예시방\n당귀 30g";
  await save("formula",{source,original:source,template:true});
  const stale=current();
  const before=service.preparationQueue()[0];
  await save("prepareFormula",{checked:[0],complete:true});
  await assert.rejects(save("deleteFormula",{discardProgress:true}),/완료를 취소/);
  await save("removeTemplate");
  assert.equal(current().formula.template,false);
  assert.ok(current().formula.completedAt);
  assert.deepEqual(service.preparationQueue(),[]);
  await save("reopenFormula");
  assert.notEqual(service.preparationQueue()[0].preparationRev,before.preparationRev);
  assert.deepEqual(service.preparationQueue()[0].checked,[0]);
  await assert.rejects(save("deleteFormula",{rev:stale.rev,discardProgress:true}),/변경/);
  await assert.rejects(save("deleteFormula",{patient:"other",discardProgress:true}));
  await assert.rejects(save("deleteFormula"),/조제 진행/);
  await save("deleteFormula",{discardProgress:true});
  assert.equal(current().formula,undefined);
  assert.equal(current().reactions[0],4);
  assert.deepEqual(service.preparationQueue(),[]);
  assert.deepEqual(writes,[]);
});

test("태블릿 전용 인증은 조제 확인만 허용하고 12시간 후 만료된다", async t => {
  t.mock.timers.enable({apis:["Date"],now:Date.parse("2026-12-22T01:00Z")});
  const {service,payload}=await setup();
  const source="테스트\n당귀 50g";
  await service.change({...payload,action:"formula",source,original:source,template:false,confirmed:true});
  const handle = require("./preparation").createPreparationHandler({
    care:service, hasDeviceSession:r=>r.device,
    adminAccess:{authorized:()=>false, requirePassword:(_req,_res,password)=>password==="test"},
    readJson:async r=>r.body, jsonResponse:(res,status,data)=>Object.assign(res,{status,data})
  });
  async function call(body,cookie="",device=false,site="same-origin") {
    const res={setHeader(key,value){this[key]=value;}};
    await handle({method:body?"POST":"GET",headers:{"x-care":"1",cookie,"sec-fetch-site":site},body,device,socket:{}},res);
    return res;
  }
  assert.equal((await call()).status,403);
  assert.equal((await call(null,"",true)).status,200);
  const unlocked=await call({action:"unlock",password:"test"});
  const cookie=unlocked["Set-Cookie"].split(";")[0];
  assert.match(cookie,/^clinic_prep=/);
  const [p]=(await call(null,cookie)).data.queue;
  const check={...p,action:"formula",source:"변경\n지황 10g",checked:[0],complete:false};
  assert.equal((await call(check,cookie,false,"cross-site")).status,403);
  assert.equal((await call(check,cookie)).status,409);
  assert.equal(service.preparationQueue()[0].rev,p.rev);
  const result=await call({...check,complete:true},cookie);
  assert.deepEqual(result.data.queue,[]);
  assert.equal(service.build().items.find(x=>x.key===p.key).formula.name,"테스트");
  assert.equal((await call(check,cookie)).status,409);
  t.mock.timers.tick(43200001);
  assert.equal((await call(null,cookie)).status,403);
});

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
  patients[0].visitHistory["2026-12-11"].memo2 = "치료 중단 마지막 내원";
  assert.equal(service.build().items.find(p=>p.types==="4").lastMemo2, "치료 중단 마지막 내원");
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
  patients[1].memo2History = {"2026-12-18":"직접 등록 메모"};
  await service.change({ action: "register", patient: "1", reason: "상담" });
  assert.equal(service.build().items.find(p => p.types === "6").lastMemo2, "직접 등록 메모");
  patients[0].visitHistory["2026-12-17"].memo2 = "이전";
  patients[0].visitHistory["2026-12-18"].memo2 = "마지막 방문";
  const items = service.build().items;
  assert.equal(items.find(p => p.patient === "0").lastMemo2, "마지막 방문");
  assert.deepEqual(items.map((p) => [p.patient, p.reasons[2], p.scores, p.scoreReasons]), [
    ["0", "심한 악화 · 급격한 하락", "41", "00"],
    ["1", undefined, "41", "01"],
    ["2", "연속 악화", "242", "010"],
  ]);
});
test("마지막 방문 메모2와 신호등만 수정하고 이전 방문과 동시 수정은 보호한다", async () => {
  const date = "2025-01-08", older = "2025-01-07";
  let patient = {patientId:"1", visitHistory:{
    [older]:{memo2:"이전"}, [date]:{treatments:["침"], outcome:{score:4}}
  }};
  const service = createCare({
    db:new DatabaseSync(":memory:"), getPatientById:()=>patient, savePatient:p=>{patient=p;},
    visitDatesOf:p=>Object.keys(p.visitHistory).sort(), isPrescriptionVisit:()=>false,
    adminAccess:{authorized:()=>true}, readJson:async r=>r.body,
    jsonResponse:(res,status,data)=>Object.assign(res,{status,data})
  });
  async function call(body) {
    const res={};
    await service.handle({method:"POST",headers:{"x-care":"1"},body:{patient:"1",...body}},
      res,body?"/api/care/save":"/api/care/visits");
    return res;
  }
  const edit={action:"lastVisit",date,visitVersion:(await call()).data.visitVersion,memo1:"공통 메모",
    memo:"새 기록",score:2,patientReason:true};
  assert.equal((await call({...edit,date:older})).status,409);
  assert.equal((await call({...edit,score:6})).status,409);
  assert.equal((await call(edit)).status,200);
  assert.equal(patient.memo2,"새 기록");
  assert.equal((await call()).data.memo1,"공통 메모");
  assert.equal(patient.visitHistory[date].memo1,undefined);
  assert.equal(patient.memo2History[date],"새 기록");
  assert.equal(patient.visitHistory[date].memo2,"새 기록");
  assert.deepEqual(patient.visitHistory[older],{memo2:"이전"});
  assert.deepEqual(patient.visitHistory[date].treatments,["침"]);
  const outcome=patient.visitHistory[date].outcome;
  assert.equal(outcome.score,2);
  assert.equal(outcome.patientReason,true);
  assert.equal((await call(edit)).status,409);
  edit.visitVersion=(await call()).data.visitVersion;
  patient.memo1="다른 직원 수정";
  assert.equal((await call(edit)).status,409);
  edit.visitVersion=(await call()).data.visitVersion;
  edit.memo1="";
  edit.memo="";
  patient.visitHistory[date].closure={closed:true,at:"x",source:"care"}; // 상세를 연 뒤 종결해도 저장된다
  assert.equal((await call(edit)).status,200);
  assert.equal(patient.visitHistory[date].closure.closed,true);
  assert.equal(patient.memo1,"");
  assert.deepEqual(patient.visitHistory[date].outcome,outcome);
  assert.equal((await call()).data.visits[0].memo,"");
  Object.assign(edit,{visitVersion:(await call()).data.visitVersion,score:null,patientReason:false});
  assert.equal((await call(edit)).status,200);
  assert.equal(patient.visitHistory[date].outcome.score,null);
  edit.visitVersion=(await call()).data.visitVersion;
  patient.visitHistory["2025-01-09"]={};
  assert.equal((await call(edit)).status,409);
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

test("차수별 메모 네 항목은 시트를 건드리지 않고 앱에 저장한다", async () => {
  const { service, writes } = await setup(true);
  const item = () => service.build().items[0];
  const blank = { chief: "", change: "", reaction: "", question: "" };
  const save = (stage, notes) => service.change({ ...item(), action: "stageNotes", stage, notes: { ...blank, ...notes } });
  const stale = item();
  await save(1, { chief: " 통증 감소 ", question: "복용 시간\n문의" });
  await save(3, { reaction: "속쓰림" });
  const first = { chief: "통증 감소", question: "복용 시간\n문의" };
  assert.deepEqual(item().stageNotes, [first, {}, { reaction: "속쓰림" }]);
  assert.match(item().logs[1], /1차 메모 · 주소증 변화, 환자 문의사항$/);
  await service.sync();
  await service.change({ ...item(), action: "reaction", stage: 1, score: 4, patientReason: false });
  assert.deepEqual(item().stageNotes, [first, {}, { reaction: "속쓰림" }]);
  await save(3, {});
  assert.deepEqual(item().stageNotes, [first, {}, {}]);
  assert.match(item().logs[0], /3차 메모 · 특이 반응 삭제$/);
  assert.deepEqual(writes, []);
  await assert.rejects(service.change({ ...stale, action: "stageNotes", stage: 1, notes: blank }), /다른 곳/);
  await assert.rejects(service.change({ ...item(), patient: "x", action: "stageNotes", stage: 1, notes: blank }), /연결/);
  await assert.rejects(save(1, first), /변경된 내용/);
  for (const [stage, notes] of [[0, { chief: "a" }], [4, { chief: "a" }], [2, { chief: 1 }], [2, { chief: "a".repeat(2001) }]])
    await assert.rejects(save(stage, notes));
  await assert.rejects(service.change({ ...item(), action: "stageNotes", stage: 2 }));
});

test("앱 약 상담은 시트의 약 상담 칸과 따로 저장한다", async () => {
  const { service, writes, values } = await setup(true);
  values[1][16] = "시트종류";
  await service.sync();
  const item = () => service.build().items[0];
  const save = (date, kind) => service.change({ ...item(), action: "consult", date, kind });
  const stale = item();
  await save("2026-12-30", " 전화 ");
  assert.deepEqual(item().appConsult, { date: "2026-12-30", kind: "전화" });
  assert.equal(item().consultKind, "시트종류");
  assert.match(item().logs[0], /약 상담 · 2026-12-30 전화$/);
  await service.sync();
  assert.deepEqual(item().appConsult, { date: "2026-12-30", kind: "전화" });
  await assert.rejects(service.change({ ...stale, action: "consult", date: "", kind: "" }), /다른 곳/);
  await assert.rejects(service.change({ ...item(), patient: "x", action: "consult", date: "", kind: "" }), /연결/);
  await assert.rejects(save("", "전화"), /상담일/);
  await assert.rejects(save("2026-13-01", ""));
  await save("", "");
  assert.deepEqual(item().appConsult, { date: "", kind: "" });
  assert.deepEqual(writes, []);
});

test("처방 양을 고치면 시트에 글자로 저장하고 환자 연결은 유지한다", async () => {
  const { service, writes, values } = await setup(true);
  values[1][2] = 46024;
  await service.sync();
  const item = () => service.build().items[0];
  const save = (pack) => service.change({ ...item(), action: "sheetPack", pack });
  await service.change({ ...item(), action: "stageNotes", stage: 1,
    notes: { chief: "호전", change: "", reaction: "", question: "" } });
  const stale = item();
  assert.equal(stale.pack, "1/2");
  await save(" 1/3 ");
  assert.equal(values[1][2], "1/3");
  assert.deepEqual(writes, ["C2"]);
  await service.sync();
  assert.deepEqual([item().pack, item().changed, item().patient, item().stageNotes[0].chief], ["1/3", false, "1", "호전"]);
  assert.match(item().logs[0], /처방 양 · 1\/2 → 1\/3$/);
  await assert.rejects(service.change({ ...stale, action: "sheetPack", pack: "1" }), /변경/);
  await assert.rejects(save("1/3"));
  await assert.rejects(save("가".repeat(31)));
  await save("");
  assert.deepEqual([item().pack, item().changed], ["", false]);
  // 시트에서 직접 바꾼 양은 지금처럼 처방 변경으로 확인받는다.
  values[1][2] = "1/4";
  await service.sync();
  assert.equal(item().changed, true);
  values[2][2] = "=A1";
  await service.sync();
  const other = service.build().items.find((x) => x.name === "가상을");
  await assert.rejects(service.change({ ...other, action: "sheetPack", pack: "1" }), /수식/);
  assert.deepEqual(writes, ["C2", "C2"]);
});

test("마지막 방문에서 종결한 환자는 미내원 목록에서 빼고 표시만 남긴다", () => {
  const add = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
  const now = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const person = (id, marks, ages = [20, 16, 12]) => ({ patientId: id, name: "가상" + id, chartNo: id,
    visitHistory: Object.fromEntries(ages.map((n, i) => [add(now, -n), { treatments: ["침"], outcome: { score: 1 }, memo2: "㉥종결", ...(marks[i] === undefined ? {} : { closure: { closed: marks[i], at: "2026-12-01T00:00:00Z", source: "bed" } }) }])) });
  const patients = [
    person("열림", [undefined, undefined, false]),
    person("종결", [undefined, undefined, true]),
    person("재방문", [undefined, true]),
    person("초진종결", [true], [5]),
  ];
  const service = createCare({
    db: new DatabaseSync(":memory:"), encrypt: (x) => x, decrypt: (x) => x,
    listPatients: () => patients, visitDatesOf: (p) => Object.keys(p.visitHistory).sort(),
    listUpcomingAppointments: () => [{ date: add(now, -2), patients: [{ patientId: "열림" }, { patientId: "종결" }] }],
    isPrescriptionVisit: () => false, newVisitDatesOf: (p) => Object.keys(p.visitHistory).slice(0, 1), addDays: add,
  });
  const items = service.build().items;
  assert.deepEqual(Object.fromEntries(items.map((p) => [p.patient, [p.types, p.closed]])), {
    열림: ["245", false], 종결: ["2", true], 재방문: ["24", false], 초진종결: ["2", true],
  });
});
