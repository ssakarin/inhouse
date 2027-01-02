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
async function setup(authorized=false,seed=()=>{}) {
  const values = [headers, row("가상갑", 1), row("가상을", 2)];
  const patients = [
    patient("가상갑", "1"),
    patient("가상을", "2"),
    patient("가상을", "3"),
  ];
  const writes = [];
  const calls = { lists: 0, appointments: 0, histories: [] };
  seed(values);
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE care_records(id TEXT PRIMARY KEY,payload TEXT NOT NULL)");
  if(values.length>1)db.prepare("INSERT INTO care_records VALUES('sheet',?)").run(JSON.stringify(parse(values)));
  const restart=()=>createCare({
    db,
    encrypt: (x) => x,
    decrypt: (x) => x,
    listPatients: () => { calls.lists++; return patients; },
    patientValues: () => patients.values(),
    getPatientById: id => patients.find(p=>p.patientId===id),
    listUpcomingAppointments: () => { calls.appointments++; return []; },
    visitDatesOf: (p) => { calls.histories.push(p.patientId); return Object.keys(p.visitHistory); },
    isPrescriptionVisit: () => false,
    newVisitDatesOf: () => [],
    addDays: (d,n)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10),
    adminAccess: { authorized: () => authorized },
    readJson: async req => req.body || {},
    jsonResponse: (res, status, data) => Object.assign(res,{status,data}),
    googleApi:async()=>{writes.push("unexpected");throw Error("network disabled")},
  });
  const service=restart();
  const target = service.build().items[0];
  return {
    service,restart,db,
    patients,
    values,
    writes,
    calls,
    payload: { ...target, action: "save", note: "확인", complete: 2 },
  };
}
test("제작대 위치 변경을 공유하고 재시작 후에도 유지하며 잘못된 위치와 이전 버전을 거부한다",async()=>{
  const {service,restart}=await setup();
  const handle=require("./preparation").createPreparationHandler({
    care:service, readJson:async req=>req.body, jsonResponse:(res,status,data)=>Object.assign(res,{status,data})
  });
  async function call(body,site="same-origin"){
    const res={};
    await handle({method:body?"POST":"GET",url:"/api/preparation",headers:{"x-care":"1","sec-fetch-site":site},body},res);
    return res;
  }
  const edit={action:"updateHerbStorage",rev:0,code:"B-2-1",names:["새약재","용골"]};
  assert.equal((await call(edit,"cross-site")).status,403);
  assert.equal((await call({...edit,names:["용 골","용골"]})).status,409);
  assert.equal((await call({...edit,code:"__proto__"})).status,409);
  assert.equal((await call(edit)).status,200);
  assert.equal((await call(edit)).status,409);
  const storage=(await call()).data.storage;
  assert.deepEqual(storage,{rev:1,changes:{[edit.code]:edit.names}});
  assert.deepEqual(restart().herbStorage(),storage);
  assert.deepEqual((await call({...edit,rev:1,names:["구척"]})).data.storage.changes,{});
});

test("한약 처방 삭제는 관리자 세션과 환자관리 경로가 모두 필요하다",async()=>{
  for(const authorized of [false,true]){
    const {service,payload}=await setup(authorized);
    const remove=async (route,confirmed=true)=>{
      const res={};
      await service.handle({method:"POST",headers:{"x-care":"1"},body:{...payload,action:"deleteCourse",confirmed}},res,route);
      return res.status;
    };
    const exists=()=>service.build().items.some(x=>x.key===payload.key);
    assert.equal(await remove("/api/herb/save"),409);
    assert.equal(await remove("/api/care/save",false),authorized?409:403);
    assert.ok(exists());
    assert.equal(await remove("/api/care/save"),authorized?200:403);
    assert.equal(exists(),!authorized);
  }
});

test("비밀번호 없는 상세정보 경로는 한약환자만 보여 주고 처방 삭제와 환자관리 작업은 거부한다",async()=>{
  const {service,patients}=await setup();
  patients.push({patientId:"77",name:"한약 아님",chartNo:"77",visitHistory:{"2026-12-01":{treatments:["침"]}}});
  const call=async(route,body,headers={"x-care":"1"})=>{
    const res={};
    await service.handle({method:body?"POST":"GET",headers,body},res,"/api/"+route);
    return res;
  };
  assert.equal((await call("care/list")).status,403);
  const list=await call("herb/list");
  assert.equal(list.status,200);
  assert.ok(list.data.items.length&&list.data.items.every(x=>x.tasks&&!x.choices.length));
  const item=()=>service.build().items[0];
  const save=(body,headers)=>call("herb/save",{...item(),...body},headers);
  assert.equal((await save({action:"herbExam",exam:{date:"2026-12-23",chief:"조제실 수정"},photos:{}})).status,200);
  assert.equal(item().exam.chief,"조제실 수정");
  assert.equal((await save({action:"save",state:"관리 종료",next:"",note:""})).status,200);
  assert.equal(item().state,"관리 종료");
  const before=JSON.stringify(service.build().items);
  for(const action of ["deleteCourse","link","register","lastVisit","sheetPack",undefined])
    assert.equal((await save({action,confirmed:true,reason:"등록"})).status,409);
  assert.equal((await save({action:"createCourse",patient:"77"})).status,409);
  assert.equal((await save({action:"save",state:"연락 예정",next:"",note:""},{})).status,403);
  assert.equal((await save({action:"save",state:"연락 예정",next:"",note:""},{"x-care":"1","sec-fetch-site":"cross-site"})).status,403);
  assert.equal(JSON.stringify(service.build().items),before);
  assert.equal((await call("herb/visits",{patient:item().patient})).status,200);
  assert.equal((await call("herb/visits",{patient:"77"})).status,409);
  assert.equal((await call("herb/search",{q:"77"})).status,404);
});
test("한약 목록의 연락처는 연결된 한약 환자에 한정하며 방문 조회와 조제 대기에는 포함하지 않는다",async()=>{
  const phone="010-0000-1234";
  const responses=async(authorized,routes)=>{
    const {service,patients}=await setup(authorized);
    for(const p of patients)p.phone=phone;
    patients.push({patientId:"77",name:"한약없음",chartNo:"77",phone,visitHistory:{}});
    await service.change({action:"register",patient:"77",reason:"등록"});
    const out=[];
    for(const [method,route,body] of routes){
      const res={};
      await service.handle({method,headers:{"x-care":"1"},body},res,"/api/"+route);
      assert.equal(res.status,200,route);
      out.push(res.data);
    }
    return {service,out};
  };
  const admin=await responses(true,[["GET","care/list"],["POST","care/sync",{}]]);
  for(const {items} of admin.out){
    assert.ok(items.some(x=>x.patient==="77"));
    for(const x of items)assert.equal(x.phone,x.patient?phone:undefined);
  }
  const open=await responses(false,[["GET","herb/list"],["POST","herb/sync",{}],["POST","herb/visits",{patient:"1"}]]);
  open.out.push(open.service.herbOverview(),open.service.preparationQueue());
  for(const i of [0,1,3]){
    assert.ok(open.out[i].items.some(x=>x.phone===phone));
    assert.ok(open.out[i].items.every(x=>x.patient!=="77" && (x.patient||!x.phone)));
  }
  for(const i of [2,4])assert.equal(JSON.stringify(open.out[i]).includes(phone),false);
  for(const {items} of open.out.slice(0,2))assert.ok(items.length&&items.every(x=>x.tasks),"한약환자만 보낸다");
});
test("상담 달력은 입력자 없이 같은 날짜의 여러 메모를 보존한다",async()=>{
  const {service,payload,writes}=await setup();
  const entry={at:"2026-12-22T11:30",kind:"상담 메모",channel:"",content:"첫 메모",
    response:"",score:0,review:false,followUp:""};
  const req={...payload,action:"herbConsultation",entry};
  await service.change(req);
  await service.change({...req,rev:payload.rev+1,entry:{...entry,content:"두 번째 메모"}});
  const p=service.build().items[0];
  assert.deepEqual(p.consultations.map(c=>c.content),["첫 메모","두 번째 메모"]);
  assert.deepEqual(p.tasks,payload.tasks);
  assert.deepEqual(writes,[]);
});
test("같은 날짜의 메모는 하나로 합쳐 저장하고 후속 업무 상태는 유지한다",async()=>{
  const {service,payload,writes}=await setup();
  const current=()=>service.build().items[0];
  const save=body=>service.change({...payload,rev:current().rev,...body});
  const date="2026-12-22";
  const entry={at:date+"T11:30",kind:"상담 메모",channel:"",content:"첫 메모",
    response:"",score:0,review:true,followUp:"2026-12-26"};
  await save({action:"stageNotes",stage:1,notes:{chief:"차수 메모",change:"",reaction:"",question:""}});
  await save({action:"stageNotes",stage:2,notes:{chief:"다른 차수",change:"",reaction:"",question:""}});
  await save({action:"herbConsultation",entry});
  await save({action:"herbConsultation",entry:{...entry,content:"업무 없는 메모",review:false,followUp:""}});
  await save({action:"herbConsultation",entry:{...entry,at:"2026-12-23T09:00",content:"다른 날",review:false,followUp:""}});
  await save({action:"herbConsultation",entry:{...entry,at:date+"T15:00",content:"마지막",review:false,followUp:""}});
  const first=current().consultations[0].id;
  await save({action:"herbConsultation",resolve:{id:first,task:"review"},
    entry:{...entry,at:date+"T16:00",kind:"추가 상담",content:"원장 확인",response:"처리",review:false,followUp:""}});
  const memo={action:"dayMemo",date,text:" 합친 메모 ",review:false,followUp:"",stages:[0]};
  await assert.rejects(save({...memo,patient:"other"}));
  await assert.rejects(save({...memo,rev:0}));
  await assert.rejects(save({...memo,date:"2026-13-01"}));
  await assert.rejects(save({...memo,followUp:"2026-12-21"}));
  await assert.rejects(save({...memo,text:"",review:true}));
  await assert.rejects(save({...memo,stages:[3]}));
  await save(memo);
  const texts=()=>current().consultations.filter(c=>!c.folded&&!c.resolved).map(c=>[c.at.slice(0,10),c.content]);
  assert.deepEqual(texts(),[["2026-12-23","다른 날"],[date,"합친 메모"]]);
  const kept=current().consultations.find(c=>c.id===first);
  assert.deepEqual([kept.folded,kept.content,kept.review,kept.followUp],[true,"",true,"2026-12-26"]);
  const done=current().consultations.find(c=>c.resolved);
  assert.deepEqual([done.resolved,done.response],[{id:first,task:"review"},""]);
  assert.deepEqual(current().stageNotes.map(x=>x.chief||""),["","다른 차수",""]);
  await save({...memo,text:"고침",stages:[]});
  assert.deepEqual(texts().at(-1),[date,"고침"]);
  // 지우면 미처리 업무는 사라지고 처리한 이력만 남는다.
  await save({...memo,text:"",stages:[]});
  assert.deepEqual(texts(),[["2026-12-23","다른 날"]]);
  assert.deepEqual(current().consultations.filter(c=>c.folded).map(c=>[c.review,c.followUp]),[[true,""]]);
  await save({action:"reopenTask",id:done.id});
  assert.equal(current().consultations.some(c=>c.resolved),false);
  await assert.rejects(save({action:"reopenTask",id:done.id}));
  // 새 날짜에는 메모를 새로 만들고, 처리한 업무는 바꾸지 못한다.
  const day={...memo,date:"2026-12-24",text:"새 메모",review:true,stages:[]};
  await save(day);
  const made=current().consultations.at(-1);
  await save({action:"herbConsultation",resolve:{id:made.id,task:"review"},
    entry:{...entry,at:"2026-12-24T23:59",kind:"추가 상담",content:"원장 확인",response:"확인함",review:false,followUp:""}});
  await assert.rejects(save({...day,review:false}),/이미 처리한/);
  await save({action:"reopenTask",id:current().consultations.at(-1).id});
  assert.equal(current().consultations.at(-1).content,"원장 확인 처리: 확인함");
  assert.deepEqual(current().tasks,payload.tasks);
  assert.deepEqual(writes,[]);
});
test("메모에 신호등을 함께 저장하고 글 없이 신호등만 남길 수 있다",async()=>{
  const {service,payload}=await setup();
  const current=()=>service.build().items[0], date="2026-12-22";
  const save=body=>service.change({...payload,rev:current().rev,action:"dayMemo",date,text:"",review:false,followUp:"",stages:[],...body});
  const seen=()=>current().consultations.map(c=>[c.content,c.score,c.patientReason]);
  await save({text:"메모",score:4,patientReason:true});
  assert.deepEqual(seen(),[["메모",4,true]]);
  await save({score:2,patientReason:false});
  assert.deepEqual(seen(),[["",2,false]]);
  await assert.rejects(save({text:"메모",score:6}));
  await assert.rejects(save({text:"메모",score:0,patientReason:true}));
  await assert.rejects(save({text:"메모",score:"3"}));
  await save({text:"예전 화면"});
  assert.deepEqual(seen(),[["예전 화면",0,false]]);
  await save({});
  assert.deepEqual(seen(),[]);
  await save({score:5});
  assert.deepEqual(seen(),[["",5,false]]);
});
test("상담과 두 후속 업무를 독립적으로 기록하며 정기 연락 및 시트는 유지한다",async()=>{
  const {service,payload,writes}=await setup();
  const entry={at:"2026-12-24T11:30",kind:"이상 증상",channel:"전화",author:"담당자",
    content:"가상 문의",response:"",score:2,review:true,followUp:"2026-12-26"};
  const request={...payload,action:"herbConsultation",entry};
  await assert.rejects(service.change({...request,patient:"other"}));
  await assert.rejects(service.change({...request,entry:{...entry,followUp:"2026-12-23"}}));
  await service.change(request);
  await assert.rejects(service.change(request));
  const current=()=>service.build().items[0];
  const id=current().consultations[0].id;
  const complete=task=>({...request,rev:current().rev,resolve:{id,task},
    entry:{...entry,at:"2026-12-26T10:10",kind:"추가 상담",review:false,followUp:"",response:"처리 기록"}});
  await assert.rejects(service.change({...complete("review"),entry}));
  await service.change(complete("review"));
  await assert.rejects(service.change(complete("review")));
  await service.change(complete("followUp"));
  const p=current();
  assert.deepEqual(p.consultations.slice(1).map(e=>e.resolved.task),["review","followUp"]);
  assert.equal(p.consultations[0].content,entry.content);
  assert.equal(p.next,payload.next);
  assert.deepEqual(p.tasks,payload.tasks);
  assert.equal(service.build().items[1].consultations,undefined);
  assert.deepEqual(writes,[]);
});
test("한약 문진과 사진은 선택한 처방에만 저장하고 환자 및 버전을 검증한다", async () => {
  const {service,payload,writes}=await setup(true);
  const exam={date:"2026-12-23",digestion:"기록",months:"2"};
  const photo="data:image/jpeg;base64,/9j/2Q==";
  const req={...payload,action:"herbExam",exam,contact:{state:"부재중",next:"2026-12-28"},photos:{0:photo}};
  await assert.rejects(service.change({...req,patient:"other"}));
  await assert.rejects(service.change({...req,exam:{...exam,payment:"기타"}}));
  await assert.rejects(service.change({...req,photos:{20:photo}}));
  await assert.rejects(service.change({...req,photos:{0:"data:image/webp;base64,/9j/2Q=="}}));
  await assert.rejects(service.change({...req,photos:{0:"data:text/html,wrong"}}));
  await service.change(req);
  await assert.rejects(service.change(req));
  const list=service.build().items;
  assert.equal(list[0].exam.digestion,"기록");
  assert.equal(list[0].state,"부재중");
  assert.equal(list[0].next,"2026-12-28");
  assert.equal(list[1].exam,undefined);
  assert.ok(!JSON.stringify(list).includes(photo));
  const get=async body=>{
    const res={};
    await service.handle({method:"POST",headers:{"x-care":"1"},body},res,"/api/care/herbPhotos");
    return res;
  };
  assert.equal((await get({...list[0],patient:"other"})).status,409);
  assert.equal((await get(list[0])).data.photos[0],photo);
  const webp="data:image/webp;base64,UklGRgAA";
  await service.change({...req,rev:list[0].rev,exam:{...exam,payment:"미수"},photos:{6:webp,19:webp}});
  assert.equal(service.build().items[0].exam.payment,"미수");
  assert.deepEqual((await get(service.build().items[0])).data.photos,{0:photo,6:webp,19:webp});
  await service.change({...req,rev:list[0].rev+1,photos:{0:null,6:null,19:null}});
  assert.deepEqual((await get(service.build().items[0])).data.photos,{});
  assert.deepEqual(writes,[]);
});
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

test("탕전실 전달사항만 조제 대기에 보내고 진찰 메모는 보내지 않는다",async()=>{
  const {service,payload}=await setup();
  await service.change({...payload,action:"formula",source:"기본방\n당귀 50g",original:"",confirmed:true,template:false});
  assert.equal(service.preparationQueue()[0].message,"");
  const item=service.build().items[0];
  await service.change({...item,action:"herbExam",exam:{date:"2026-12-23",chief:"비공개 진찰 내용",message:"진하게"},photos:{}});
  const queue=service.preparationQueue();
  assert.equal(queue[0].message,"진하게");
  assert.ok(!JSON.stringify(queue).includes("비공개"));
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
  await assert.rejects(service.change({...tick,rev:reset.rev-1}));
  const done={...tick,rev:reset.rev,complete:true};
  await service.change(done);
  const [brewing]=service.preparationQueue();
  assert.equal(brewing.brewing,true);
  assert.ok(brewing.brewStartedAt);
  const finish={...brewing,action:"prepareFormula",op:"finishBrew"};
  await assert.rejects(service.change({...finish,rev:done.rev}));
  await service.change(finish);
  await assert.rejects(service.change(finish));
  const [pending]=service.preparationQueue();
  assert.ok(pending.awaitingShipment);
  const ship={...pending,action:"prepareFormula",op:"ship",ship:pending.shipDate};
  await assert.rejects(service.change({...ship,ship:""}));
  await service.change(ship);
  await assert.rejects(service.change(ship));
  assert.deepEqual(service.preparationQueue(),[]);
  const saved=service.build().items.find(x=>x.key===p.key).formula;
  assert.ok(saved.completedAt);
  assert.ok(saved.brewFinishedAt);
  assert.equal(saved.original,request.original);
  assert.equal(saved.template,true);
  await assert.rejects(service.change({...request,rev:done.rev+1,reset:true}));
  assert.deepEqual(writes,[]);
});

test("같은 약재 두 위치의 재고는 한 번 차감하고 반환 선택과 완료 재시도를 구분한다",async()=>{
  const {service,payload,restart}=await setup();
  const current=()=>service.build().items.find(x=>x.key===payload.key);
  const save=(action,extra={})=>service.change({...current(),action,confirmed:true,...extra});
  const snapshot=()=>service.inventory.snapshot(service.preparationQueue(),true);
  const herb=(s)=>s.items.filter(i=>i.name==="숙지황");
  assert.equal(herb(snapshot()).length,1);
  const qty=()=>herb(snapshot())[0].qty;
  assert.equal(qty(),null);
  service.inventory.change({rev:0,layoutRev:0,op:"count",id:"숙지황",qty:100});
  const source="테스트\n숙 지황 30.5g";
  await save("formula",{source,original:source,template:false});
  assert.equal(herb(snapshot())[0].pending,30.5);
  const done={complete:true,checked:[0]};
  await save("prepareFormula",done);
  assert.equal(qty(),69.5);
  await assert.rejects(save("prepareFormula",done));
  await save("reopenFormula",{stockMode:"keep"});
  assert.equal(herb(snapshot())[0].pending,0);
  await save("prepareFormula",done);
  assert.equal(qty(),69.5);
  await save("reopenFormula",{stockMode:"return"});
  assert.equal(qty(),100);
  await save("prepareFormula",done);
  assert.equal(restart().preparationQueue()[0].brewing,true);
  await save("prepareFormula",{op:"finishBrew"});
  assert.equal(qty(),69.5);
  const [ready]=restart().preparationQueue();
  assert.ok(ready.awaitingShipment);
  assert.equal(herb(snapshot())[0].pending,0);
  await save("prepareFormula",{op:"ship",ship:ready.shipDate});
  assert.equal(restart().preparationQueue().length,0);
  assert.equal(herb(restart().inventory.snapshot([],true))[0].qty,69.5);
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
  assert.equal(service.preparationQueue()[0].brewing,true);
  await save("reopenFormula");
  assert.notEqual(service.preparationQueue()[0].preparationRev,before.preparationRev);
  assert.deepEqual(service.preparationQueue()[0].checked,[0]);
  await assert.rejects(save("deleteFormula",{rev:stale.rev,discardProgress:true}),/변경/);
  await assert.rejects(save("deleteFormula",{patient:"other",discardProgress:true}));
  await assert.rejects(save("deleteFormula"),/약재를 담는 중/);
  await save("deleteFormula",{discardProgress:true});
  assert.equal(current().formula,undefined);
  assert.equal(current().reactions[0],4);
  assert.deepEqual(service.preparationQueue(),[]);
  assert.deepEqual(writes,[]);
});

test("조제 화면은 메모를 노출하지 않고 발송일과 미완료 기본 연락 일정을 저장한다", async () => {
  const {service,payload}=await setup(false,values=>{
    values[1][10]="2026-01-17";
    values[1][13]="2026-01-31";
    values[1][14]=true;
  });
  const source="테스트\n당귀 50g";
  await service.change({...payload,action:"formula",source,original:source,template:false,confirmed:true});
  const now=()=>service.build().items.find(x=>x.key===payload.key);
  await service.change({...now(),action:"dayMemo",date:"2026-01-02",text:"비밀 메모",score:4,patientReason:true,review:false,followUp:"",stages:[]});
  await service.change({...now(),action:"herbExam",exam:{date:"2026-01-01",kind:"일반",chief:"비밀 문진",message:"비밀 전달"},photos:{}});
  const handle = require("./preparation").createPreparationHandler({
    care:service, readJson:async r=>r.body, jsonResponse:(res,status,data)=>Object.assign(res,{status,data})
  });
  async function call(body,site="same-origin",url="/api/preparation") {
    const res={};
    await handle({method:body?"POST":"GET",url,headers:{"x-care":"1","sec-fetch-site":site},body},res);
    return res;
  }
  const list=await call(null,undefined,"/api/preparation?view=herbs");
  const herb=list.data.items.find(x=>x.key===payload.key);
  assert.equal(herb.formula,"조제 대기");
  assert.deepEqual(herb.consultations.map(c=>[c.content,c.score,c.patientReason]),[["메모",4,true]]);
  assert.ok(!JSON.stringify(list.data).includes("비밀"));
  assert.equal((await call(null,undefined,"/api/preparation?view=herbs&token="+encodeURIComponent(list.data.token))).data.items,undefined);
  const [p]=(await call()).data.queue;
  const check={...p,action:"formula",source:"변경\n지황 10g",checked:[0],complete:false};
  assert.equal((await call(check,"cross-site")).status,403);
  assert.equal((await call(check)).status,409);
  assert.equal(service.preparationQueue()[0].rev,p.rev);
  const result=await call({...check,complete:true});
  assert.equal(result.data.queue[0].brewing,true);
  assert.equal(now().formula.name,"테스트");
  assert.equal((await call(check)).status,409);
  assert.equal((await call(null,undefined,"/api/preparation?view=herbs&token="+encodeURIComponent(list.data.token))).data.items
    .find(x=>x.key===payload.key).formula,"탕전 중");
  const finished=await call({...result.data.queue[0],op:"finishBrew"});
  const [ready]=finished.data.queue;
  assert.equal(service.herbOverview().items.find(x=>x.key===payload.key).formula,"발송 대기");
  assert.match(now().logs[0],/탕전 완료/);
  const sent=await call({...ready,op:"ship",ship:ready.shipDate});
  assert.deepEqual(sent.data.queue,[]);
  assert.equal(now().ship,ready.shipDate);
  assert.equal(now().tasks[0].date,"2026-01-04");
  assert.equal(now().tasks[1].date,new Date(Date.parse(ready.shipDate)+14*86400000).toISOString().slice(0,10));
  assert.equal(now().tasks[2].date,"2026-01-31");
  assert.equal(now().tasks[2].done,true);
  assert.ok(now().formula.shippedAt);
  assert.match(now().logs[0],/발송 완료/);
  assert.equal(service.herbOverview().items.find(x=>x.key===payload.key).formula,"발송 완료");
  await assert.rejects(service.change({...now(),action:"reopenFormula",confirmed:true}));
  await assert.rejects(service.change({...now(),action:"undoBrew",confirmed:true}));
  const undo={...now(),action:"undoShipment",confirmed:true};
  await service.change(undo);
  await assert.rejects(service.change(undo));
  assert.equal(now().ship,"2026-01-03");
  assert.equal(now().tasks[1].date,"2026-01-17");
  assert.equal(now().tasks[2].done,true);
  const [again]=service.preparationQueue();
  assert.ok(again.awaitingShipment);
  const back=await call({...again,op:"undoBrew",confirmed:true});
  assert.equal(back.data.queue[0].brewing,true);
  assert.equal(back.data.queue[0].brewStartedAt,result.data.queue[0].brewStartedAt);
  const backPick=await call({...back.data.queue[0],op:"undoPick",confirmed:true});
  assert.equal(backPick.data.queue[0].brewing,undefined);
  assert.equal(backPick.data.queue[0].stockTaken,true);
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
test("기존 시트 사본은 한 번만 이관하고 재시작해도 완료 상태와 ID가 유지된다",async()=>{
  const {service,payload,db,restart,writes}=await setup();
  await service.change(payload);
  await assert.rejects(service.change(payload));
  const old=JSON.parse(db.prepare("SELECT payload FROM care_records WHERE id='sheet'").get().payload);
  assert.equal(old.rows[0].tasks[1].done,false);
  const rows=restart().build().items;
  assert.equal(rows.length,2);
  assert.equal(rows[0].key,payload.key);
  assert.deepEqual(rows[0].tasks.map(t=>t.done),[false,true,false]);
  assert.deepEqual(writes,[]);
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

test("빈 DB에서 한약 등록, 일정 수정, 체크, 조제와 재시작까지 외부 호출 없이 진행한다",async()=>{
  const {service,restart,writes}=await setup(true,rows=>rows.length=1);
  const b={action:"createCourse",patient:"2",requestId:"unique-request-id-123",date:"2026-12-01",rx:"일반",pack:"1/2",method:"",brewed:"",ship:"",
    tasks:[1,2,3].map(()=>({date:"",kind:""}))};
  const key=await service.change(b);
  assert.equal(await service.change(b),key);
  await assert.rejects(service.change({...b,patient:"3"}));
  const current=()=>service.build().items.find(x=>x.key===key);
  assert.equal(current().patient,"2");
  assert.equal(current().next,"");
  assert.deepEqual(current().tasks.map(t=>t.kind),["데스크","원장","원장"]);
  await assert.rejects(service.change({...b,requestId:"invalid-contact-method",tasks:b.tasks.map(t=>({...t,kind:"기타"}))}),/연락 방법/);
  const edit={...b,...current(),action:"editCourse",brewed:"2026-12-02",ship:"2026-12-03",method:"택배",
      tasks:b.tasks.map((t,i)=>({...t,date:"2026-12-1"+i,kind:["원장","desk","데스크"][i]}))};
  await service.change(edit);
  await assert.rejects(service.change(edit));
  assert.equal(current().next,"2026-12-10");
  assert.deepEqual(current().tasks.map(t=>t.kind),["원장","데스크","데스크"]);
  await service.change({...current(),action:"check",stage:1,date:"2026-12-10",done:true});
  assert.equal(current().next,"2026-12-11");
  await assert.rejects(service.change({...current(),action:"editCourse",date:b.date,tasks:b.tasks}));
  await service.change({...current(),action:"formula",source:"기본방\n당귀 50g",original:"",confirmed:true,template:false});
  const fresh=restart();
  assert.equal(fresh.preparationQueue()[0].key,key);
  assert.equal(fresh.build().items.filter(x=>x.tasks).length,1);
  assert.equal(fresh.build().items[0].ship,edit.ship);
  for(const route of ["list","check","sync"]){
    const res={};
    await fresh.handle({method:route==="list"?"GET":"POST",headers:{"x-care":"1"}},res,"/api/care/"+route);
    assert.equal(res.status,200);
  }
  assert.deepEqual(writes,[]);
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
    db:new DatabaseSync(":memory:"), encrypt:x=>x,decrypt:x=>x,getPatientById:()=>patient, savePatient:p=>{patient=p;},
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
    db:new DatabaseSync(":memory:"),encrypt:x=>x,decrypt:x=>x,getPatientById:id=>id==="1"?{visitHistory:history,memo2History:{"2025-01-08":"기록"}}:null,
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
  const duplicate=await setup(false,v=>v.push(row("가상을",3)));
  duplicate.patients[1].visitHistory=visit("2026-01-02");
  duplicate.patients[2].visitHistory={};
  assert.equal(duplicate.service.build().items[1].patient,"");
});
test("처방 회차와 1·2·3차 완료 및 해제는 DB에서만 변경하며 오래된 요청은 거부한다",async()=>{
 const {service,restart,payload,writes}=await setup(true);
 await service.change({...payload,action:"sheetPack",pack:"15일분"});
 await assert.rejects(service.change({...payload,action:"sheetPack",pack:"30일분"}));
 for(const stage of [1,2,3])for(const done of [true,false]){
  const item=service.build().items[0],date=item.tasks[stage-1].date;
  await service.change({...item,action:"check",stage,date,done});
  assert.equal(service.build().items[0].tasks[stage-1].done,done);
 }
 assert.equal(restart().build().items[0].pack,"15일분");
 assert.deepEqual(writes,[]);
});
test("관리 재개나 정기 연락 완료는 예전 부재중 상태와 따로 잡은 연락일을 정리한다",async()=>{
 const {service}=await setup(true);
 const item=()=>service.build().items[0];
 const save=(state,next="")=>service.change({...item(),action:"save",state,next,note:""});
 const planned=item().tasks.find(t=>t.date&&!t.done).date;
 await save("부재중","2027-02-01");
 await save("관리 종료");
 assert.deepEqual([item().state,item().next],["관리 종료",""]);
 await save("연락 예정");
 assert.equal(item().next,planned);
 await save("부재중","2027-02-01");
 const n=item().tasks.findIndex(t=>t.date&&!t.done);
 await service.change({...item(),action:"check",stage:n+1,date:item().tasks[n].date,done:true});
 assert.equal(item().state,"연락 예정");
 assert.equal(item().next,item().tasks.find(t=>t.date&&!t.done)?.date||"");
 await save("관리 종료");
 await service.change({...item(),action:"check",stage:n+1,date:item().tasks[n].date,done:false});
 await service.change({...item(),action:"check",stage:n+1,date:item().tasks[n].date,done:true});
 assert.equal(item().state,"관리 종료");
});
test("연락 체크는 같은 이름의 내원 이력만 확인하고 목록 갱신 때 한 번만 분류한다", async () => {
  const { service, calls, payload } = await setup(true);
  let item = payload;
  for (const action of ["check"]) {
    Object.assign(calls, { lists: 0, appointments: 0, histories: [] });
    await service.change({
      ...item, action, stage: 2, date: item.tasks[1].date, done: true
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
  await assert.rejects(service.change({ ...payload, action: "sheetPack", pack: "15일분" }), /처방 연결/);

  await assert.rejects(service.change({
    ...payload, action: "check", stage: 2, date: payload.tasks[1].date, done: true
  }), /처방 연결/);
  assert.deepEqual(writes, []);
});

test("동명이인을 직접 연결한 경우 지정된 환자만 회차를 저장할 수 있다", async () => {
  const { service, writes } = await setup(true);
  const item = service.build().items[1];
  await service.change({ ...item, action: "link", patient: "2" });
  const edit = { ...service.build().items[1], action: "sheetPack", pack: "15일분" };
  await assert.rejects(service.change({ ...edit, patient: "3" }), /처방 연결/);
  await service.change(edit);
  assert.deepEqual(writes, []);
});

test("시트가 날짜로 바꾼 회차는 분수로 되돌리고 다른 값은 그대로 둔다", () => {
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
  await service.change({ ...item(), action: "sheetPack", pack: "15일분" });
  assert.deepEqual(item().reactions, [2, 0, 5]);
  await save(1, 0);
  assert.deepEqual(item().reactions, [0, 0, 5]);
  assert.deepEqual(writes.length, 0);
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

test("없앤 약 상담·연락 메모는 목록에 보내지 않고 저장 요청도 거부한다", async () => {
  const {service,writes}=await setup(true,v=>{v[1][15]="2026-02-03";v[1][16]="전화";v[1][17]="예전 메모"});
  const item = () => service.build().items[0];
  for (const field of ["memo","consult","consultKind","appConsult"]) assert.equal(field in item(),false);
  for (const action of ["consult","sheetConsult","sheetMemo"])
    await assert.rejects(service.change({ ...item(), action, date:"2026-12-30", kind:"전화", note:"메모" }));
  assert.deepEqual(writes, []);
});

test("처방 회차를 고치면 DB에 글자로 저장하고 환자 연결은 유지한다", async () => {
  const {service,writes}=await setup(true,v=>v[1][2]=46024);
  const item = () => service.build().items[0];
  const save = (pack) => service.change({ ...item(), action: "sheetPack", pack });
  await service.change({ ...item(), action: "stageNotes", stage: 1,
    notes: { chief: "호전", change: "", reaction: "", question: "" } });
  const stale = item();
  assert.equal(stale.pack, "1/2");
  await save(" 1/3 ");
  assert.equal(item().pack, "1/3");
  assert.deepEqual(writes, []);
  assert.deepEqual([item().pack, item().changed, item().patient, item().stageNotes[0].chief], ["1/3", false, "1", "호전"]);
  assert.match(item().logs[0], /처방 회차 · 1\/2 → 1\/3$/);
  await assert.rejects(service.change({ ...stale, action: "sheetPack", pack: "1" }), /변경/);
  await assert.rejects(save("1/3"));
  await assert.rejects(save("가".repeat(31)));
  await save("");
  assert.deepEqual([item().pack, item().changed], ["", false]);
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

test("기존 1/3과 2/3을 묶고 3/3까지 추가한 뒤 새 1/3은 분리한다",async()=>{
  const {service,restart}=await setup(true,v=>{
    v[1][2]="1/3";
    v[2]=row("가상갑",2);
    v[2][2]="2/3";
    v[2][3]="2026-01-05";
  });
  const list=s=>s.build().items.filter(x=>x.tasks);
  for(const item of service.build().items.filter(x=>x.tasks))await service.change({...item,action:"link",patient:"1"});
  const [first,second]=list(service);
  assert.equal(first.treatmentId,first.key);
  assert.equal(second.treatmentId,first.key);
  assert.equal(second.issued,2);
  const b={action:"createCourse",patient:"1",parentKey:first.key,requestId:"test-treatment-third",date:"2026-02-01",rx:"분골",pack:"3/3",method:"",brewed:"",ship:"",
    tasks:[1,2,3].map(()=>({date:"",kind:""}))};
  await assert.rejects(service.change({...b,patient:"2"}));
  await assert.rejects(service.change({...b,pack:"4/3"}));
  await assert.rejects(service.change({...b,rx:"기타"}),/약 종류/);
  await assert.rejects(service.change({...b,method:"직접"}),/배송/);
  await service.change(b);
  await assert.rejects(service.change({...b,requestId:"test-duplicate-third"}));
  await assert.rejects(service.change({...first,action:"sheetPack",pack:"1/2"}));
  await service.change({...b,date:"2026-03-01",requestId:"test-treatment-new",parentKey:null,pack:"1/3"});
  const rows=list(restart());
  assert.deepEqual(rows.map(x=>x.issued),[3,3,3,1]);
  assert.equal(rows[2].treatmentId,first.key);
  assert.equal(rows[3].treatmentId,rows[3].key);
});

test("중복 회차는 임의로 연결하지 않는다",async()=>{
  const {service}=await setup(true,v=>{
    for(let i=1;i<=3;i++){
      v[i]=row("가상갑",i);
      v[i][2]=i===1?"1/3":"2/3";
      v[i][3]="2026-01-0"+(i+1);
    }
  });
  for(const item of service.build().items.filter(x=>x.tasks))await service.change({...item,action:"link",patient:"1"});
  assert.deepEqual(service.build().items.filter(x=>x.tasks).map(x=>x.treatmentId),[null,null,null]);
});


test("기존 desk 연락 방법도 데스크로 표시한다",async()=>{
  const {service}=await setup(true,v=>v[1][8]="desk");
  assert.equal(service.build().items[0].tasks[0].kind,"데스크");
});

test("복약 기간은 일, 주, 개월로 저장하고 예전 개월 숫자도 받는다",async()=>{
  const {service,payload}=await setup(true);
  const save=months=>{const p=service.build().items[0];
    return service.change({...payload,rev:p.rev,version:p.version,action:"herbExam",exam:{date:"2026-01-01",kind:"일반",months},photos:{}})};
  for(const months of ["15일","2주","3개월","3",""]){
    await save(months);
    assert.equal(service.build().items[0].exam.months,months);
  }
  for(const months of ["0일","7","1000일","2년","1.5주"])await assert.rejects(save(months));
});
test("처방 한 건을 삭제하면 목록에서 빠지고 원본은 보관함에 남는다",async()=>{
  const {service,restart,db,patients}=await setup(true);
  const patient=patients[0].patientId;
  const make=(date,pack,parentKey)=>service.change({action:"createCourse",patient,requestId:"delete-test-"+date,
    date,rx:"일반",pack,brewed:"",ship:"",method:"",parentKey,tasks:[1,2,3].map(()=>({date:"",kind:"원장"}))});
  const first=await make("2026-03-01","1/2"), second=await make("2026-03-20","2/2",first);
  const find=(key,s=service)=>s.build().items.find(x=>x.key===key);
  const req=key=>{const {rev,version}=find(key);return {action:"deleteCourse",key,patient,rev,version,confirmed:true}};
  await service.change({...req(second),action:"herbExam",exam:{date:"2026-03-20",kind:"일반",chief:"기록"},
    photos:{0:"data:image/jpeg;base64,/9j/AAAA"}});
  await service.change({...req(second),action:"formula",source:"가상탕\n당귀 10g",original:"",template:false});
  assert.equal(service.preparationQueue().length,1);
  const others=service.build().items.length;
  await assert.rejects(service.change(req(first)),/마지막 회차/);
  await assert.rejects(service.change({...req(second),confirmed:false}));
  await assert.rejects(service.change({...req(second),patient:"other"}));
  await assert.rejects(service.change({...req(second),rev:99}));
  await service.change(req(second));
  assert.equal(service.preparationQueue().length,0);
  const again=restart();
  assert.equal(find(second,again),undefined);
  assert.ok(find(first,again));
  assert.equal(again.build().items.length,others-1);
  assert.equal(again.build().orphan,0);
  const kept=db.prepare("SELECT * FROM care_deleted").all();
  assert.equal(kept.length,1);
  assert.equal(kept[0].id,second);
  assert.equal(JSON.parse(kept[0].record).exam.chief,"기록");
  assert.ok(kept[0].photos.includes("/9j/AAAA"));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM care_photos").get().n,0);
  await service.change(req(first));
  assert.equal(find(first),undefined);
});
test("경과 표에서 처방 일정만 고치면 진찰 기록은 그대로 둔다",async()=>{
  const {service,restart,payload}=await setup(true);
  const current=()=>service.build().items[0];
  const req=body=>({...payload,rev:current().rev,version:current().version,...body});
  await service.change(req({action:"herbExam",exam:{date:"2026-01-01",kind:"일반",chief:"기록",food:"예전 문진"},photos:{}}));
  const p=current();
  const course={date:"2025-12-31",rx:p.rx,pack:p.pack||"",brewed:"2026-01-03",ship:"2026-01-05",method:"택배",
    tasks:[{date:"2026-01-12",kind:"데스크"},{date:"2026-01-19",kind:"원장"},{date:"",kind:"원장"}]};
  await assert.rejects(service.change(req({action:"course",course:{...course,date:""}})));
  await assert.rejects(service.change(req({action:"course",course,patient:"other"})));
  await assert.rejects(service.change(req({action:"course"})));
  const saveCourse=async body=>{
    const res={};
    await service.handle({method:"POST",headers:{"x-care":"1"},body:req({action:"course",course,...body})},res,"/api/herb/save");
    return res.status;
  };
  assert.equal(await saveCourse({patient:"other"}),409);
  assert.equal(await saveCourse({}),200);
  const row=restart().build().items[0];
  assert.deepEqual([row.registeredOn,row.brewed,row.ship,row.method],["2025-12-31","2026-01-03","2026-01-05","택배"]);
  assert.deepEqual(row.tasks.map(t=>[t.date,t.kind]),course.tasks.map(t=>[t.date,t.kind]));
  assert.deepEqual([row.exam.date,row.exam.chief,row.exam.food],["2025-12-31","기록","예전 문진"]);
  assert.equal(row.rev,p.rev+1);
});
test("상세창에서 처방 일정과 문진을 함께 저장하며 실패하면 모두 유지한다",async()=>{
  const {service,restart,payload,db}=await setup(true);
  const before=service.build().items[0];
  const course={date:"2026-01-01",rx:"분골",pack:"1/3",brewed:"2026-01-02",ship:"2026-01-04",method:"택배",
    tasks:["11","18"].map(d=>({date:"2026-01-"+d,kind:"데스크"})).concat({date:"2026-02-01",kind:"원장"})};
  const req={...payload,action:"herbExam",course,exam:{date:course.date,chief:"기록"},photos:{0:"data:image/jpeg;base64,/9j/2Q=="}};
  db.exec("CREATE TRIGGER photo_fail BEFORE INSERT ON care_photos BEGIN SELECT RAISE(ABORT,'reject photo'); END");
  await assert.rejects(service.change(req),/reject photo/);
  assert.equal(service.build().items[0].version,before.version);
  assert.equal(restart().build().items[0].ship,before.ship);
  db.exec("DROP TRIGGER photo_fail");
  await service.change(req);
  const row=restart().build().items[0];
  assert.equal(row.exam.chief,"기록");
  assert.equal(row.exam.kind,course.rx);
  assert.equal(row.ship,course.ship);
  assert.equal(row.next,course.tasks[0].date);
  await assert.rejects(service.change(req));
});
test("환자를 삭제하면 그 환자의 한약 처방만 함께 보관함으로 옮기고, 실패하면 모두 그대로 둔다",async()=>{
  const {service,restart,db,patients}=await setup(true);
  const gone=patients[0].patientId, other=patients[1].patientId;
  const make=(patient,date)=>service.change({action:"createCourse",patient,requestId:"patient-delete-"+patient+date,
    date,rx:"일반",pack:"",brewed:"",ship:"",method:"",tasks:[1,2,3].map(()=>({date:"",kind:"원장"}))});
  const added=await make(gone,"2026-03-01"), kept=await make(other,"2026-03-01");
  const added2=service.build().items.find(x=>x.key===added);
  await service.change({...added2,action:"formula",source:"가상탕\n당귀 10g",original:"",template:false,confirmed:true});
  const owned=service.build().items.filter(x=>x.tasks&&x.patient===gone).map(x=>x.key);
  assert.equal(owned.length,2,"시트에서 옮겨 온 처방과 새로 등록한 처방");
  const before=JSON.stringify(service.build().items);
  assert.throws(()=>service.removePatient(gone,()=>{throw Error("삭제 실패")}),/삭제 실패/);
  assert.equal(JSON.stringify(service.build().items),before);
  assert.equal(service.preparationQueue().length,1);
  const token=service.herbOverview().token;
  assert.equal(service.removePatient(gone,()=>patients.splice(0,1)),2);
  assert.notEqual(service.herbOverview().token,token);
  assert.equal(service.preparationQueue().length,0);
  for(const s of [service,restart()]) {
    const keys=s.build().items.map(x=>x.key);
    assert.ok(owned.every(key=>!keys.includes(key)));
    assert.ok(keys.includes(kept));
  }
  assert.deepEqual(db.prepare("SELECT id FROM care_deleted ORDER BY id").all().map(x=>x.id),[...owned].sort());
  assert.equal(service.removePatient("없는 환자",()=>{}),0);
  // 전체 삭제는 환자와 연결되지 않은 처방까지 모두 옮기고, 실패하면 그대로 둔다.
  const all=service.build().items.filter(x=>x.tasks).map(x=>x.key);
  assert.throws(()=>service.removeAllPatients(()=>{throw Error("삭제 실패")}),/삭제 실패/);
  assert.equal(service.build().items.filter(x=>x.tasks).length,all.length);
  assert.equal(service.removeAllPatients(()=>patients.splice(0)),all.length);
  for(const s of [service,restart()])assert.equal(s.build().items.length,0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM care_deleted").get().n,owned.length+all.length);
});

test("품목과 보관 위치를 함께 등록하고 기존 약재와 위치 버전을 보존한다",async()=>{
  const {service,restart}=await setup();
  const {defaultStorage}=require("../herb-locations");
  const add={op:"new",name:"신규약재",unit:"g",pack:500,min:200,rev:0,layoutRev:0,locationCode:"A-1-2R"};
  const inv=service.inventory;
  assert.throws(()=>inv.change({...add,locationCode:"A-1-1R"}));
  assert.throws(()=>inv.change({...add,pack:-1}));
  assert.equal(service.herbStorage().rev,0);
  assert.equal(inv.snapshot([],true).rev,0);
  inv.change(add);
  assert.deepEqual(service.herbStorage().changes[add.locationCode],[...defaultStorage.get(add.locationCode),add.name]);
  assert.throws(()=>inv.change({...add,name:"동시등록",rev:1}));
  const next=restart().inventory;
  assert.equal(next.snapshot([],true).items.find(i=>i.id===add.name).location,add.locationCode);
  let rev=1;
  for(const code of ["B-1-1","냉장 2층","냉동","제작대 오른쪽 하단",""]){
    const name="테스트약재"+rev;
    next.change({...add,name,rev,layoutRev:rev,locationCode:code});
    const saved=next.snapshot([],true);
    assert.equal(saved.items.find(i=>i.id===name).location,code||"미정");
    assert.equal(saved.layoutRev,code?rev+1:rev);
    rev++;
  }
});

test("사진 QR은 처방별 추가만 허용하고 중복, 종료, 만료 및 PC 저장 충돌을 처리한다",async t=>{
  const {service,payload}=await setup(true);
  const call=async(route,body)=>{
    const res={};
    await service.handle({method:"POST",headers:{"x-care":"1"},body},res,"/api/herb/"+route);
    return res;
  };
  const start=async()=> (await call("photoStart",{...payload,reserved:["0"]})).data;
  const session=await start();
  const photo="data:image/jpeg;base64,/9j/2Q==";
  const add={token:session.token,action:"add",id:"a".repeat(32),photo};
  assert.equal((await call("photoUpload",{...add,token:"bad"})).status,409);
  assert.equal((await call("photoUpload",{...add,photo:"bad"})).status,409);
  assert.equal((await call("photoUpload",add)).data.count,1);
  assert.equal((await call("photoUpload",add)).data.count,1);
  assert.equal((await call("photoStatus",{token:add.token})).status,409);
  assert.deepEqual((await call("photoStatus",session)).data.photos,{1:photo});
  assert.equal((await call("photoUpload",{token:add.token,action:"finish"})).status,200);
  assert.equal((await call("photoStatus",session)).data.done,true);
  assert.equal((await call("photoUpload",add)).status,409);
  const closed=await start();
  await call("photoStatus",{...closed,close:true});
  assert.equal((await call("photoUpload",{...add,token:closed.token})).status,409);
  const old=await start();
  t.mock.method(Date,"now",()=>old.expires);
  assert.equal((await call("photoUpload",{...add,token:old.token})).status,409);
  t.mock.restoreAll();
  const exam={date:"2026-12-23",chief:"작성 중이던 문진"};
  await assert.rejects(service.change({...payload,action:"herbExam",exam,photos:{1:photo},newSlots:["1"]}));
  await service.change({...payload,action:"herbExam",exam,photos:{0:photo},newSlots:["0"]});
  const item=service.build().items[0];
  assert.equal(item.exam.chief,exam.chief);
  assert.deepEqual((await call("herbPhotos",item)).data.photos,{0:photo,1:photo});
});

test("스마트폰 목록은 진찰일과 환자로 검색하고 진료 내용은 보내지 않는다", async t=>{
  const {service}=await setup();
  const list=async query=>{
    const res={};
    await service.handle({method:"POST",headers:{"x-care":"1"},body:{query}},res,"/api/herb/photoPatients");
    assert.equal(res.status,200);
    return res.data.rows;
  };
  t.mock.method(Date,"now",()=>Date.parse("2026-01-02T10:00:00+09:00"));
  const rows=await list("");
  assert.equal(rows.length,1);
  assert.equal(rows[0].name,"가상갑");
  assert.equal(rows[0].date,"2026-01-02");
  assert.ok(!("exam" in rows[0] || "tasks" in rows[0] || "phone" in rows[0]));
  t.mock.restoreAll();
  assert.equal((await list("가상갑")).length,1);
  assert.equal((await list("없는이름")).length,0);
  if(rows[0].chart)assert.equal((await list(rows[0].chart))[0].key,rows[0].key);
});

test("예비 조제는 환자 없이 대기하고 약재 차감과 입고·출고를 구분한다",async t=>{
 const {service,db,restart,writes}=await setup(true,rows=>rows.length=1);
 t.after(()=>db.close());
 const inv=service.inventory, batch=service.batches;
 const create={op:"create",source:"시험처방\n감초 10g",requestId:"a".repeat(32)};
 assert.throws(()=>batch.change(create),/부족/);
 inv.change({op:"in",id:"감초",qty:15,expiry:"2099-01-01",rev:0,layoutRev:service.herbStorage().rev});
 const stock=()=>inv.snapshot(service.preparationQueue(),true).items.find(i=>i.id==="감초");
 batch.change(create);
 assert.throws(()=>batch.change(create));
 assert.equal(stock().qty,15);assert.equal(stock().pending,10);
 assert.equal(batch.change({op:"preview",source:create.source}).ok,false);
 assert.equal(service.herbOverview().items.length,0);
 const [p]=service.preparationQueue();
 const done={op:"complete",key:p.key,rev:p.rev,checked:[0],complete:true};
 assert.throws(()=>batch.change({...done,checked:[]}));
 batch.change(done);
 assert.throws(()=>batch.change(done));
 const [brewing]=service.preparationQueue();
 assert.deepEqual([brewing.key,brewing.brewing],[p.key,true]);
 assert.equal(brewing.plan,undefined);
 assert.equal(brewing.message,undefined);
 assert.equal(batch.snapshot().batches[0].history[0].qty,undefined);
 assert.equal(stock().qty,5);assert.equal(stock().pending,0);
 const update=b=>batch.change({...b,key:p.key,rev:batch.snapshot().batches[0].rev});
 update({op:"undoPick",confirmed:true});
 assert.equal(service.preparationQueue()[0].stockTaken,true);
 assert.equal(stock().pending,0);
 assert.equal(stock().qty,5);
 assert.throws(()=>update({op:"undoPick",confirmed:true}));
 update({op:"complete",checked:[0],complete:true});
 assert.equal(stock().qty,5);
 const started=service.preparationQueue()[0].brewStartedAt;
 assert.throws(()=>update({op:"receive",qty:7,expiry:"2020-01-01"}));
 update({op:"receive",qty:7,expiry:"2099-01-01"});
 assert.equal(service.preparationQueue().length,0);
 assert.equal(batch.snapshot().batches[0].canUndoReceipt,true);
 update({op:"undoReceipt"});
 assert.throws(()=>update({op:"undoReceipt"}));
 const [restored]=restart().preparationQueue();
 assert.equal(restored.brewStartedAt,started);
 assert.equal(restored.previousQty,7);
 assert.equal(restored.brewing,true);
 assert.equal(batch.snapshot().batches[0].left,0);
 assert.equal(stock().qty,5);
 update({op:"receive",qty:7});
 assert.equal(batch.snapshot().batches[0].expiry,"2099-01-01");
 assert.throws(()=>update({op:"issue",qty:8}));
 update({op:"issue",qty:2});
 assert.equal(batch.snapshot().batches[0].canUndoReceipt,false);
 assert.throws(()=>update({op:"undoReceipt"}));
 assert.equal(restart().batches.snapshot().batches[0].left,5);
 update({op:"discard",qty:5});
 assert.equal(stock().qty,5);assert.equal(writes.length,0);
 assert.equal(batch.snapshot().batches[0].state,"소진");
});

test("탕약 완성 수량 필수 입력, 중복 방지, 보유량 수정과 기한 없는 출고",async t=>{
 const {service,db}=await setup();
 t.after(()=>db.close());
 const b=service.batches;
 service.inventory.change({op:"in",id:"감초",qty:15,rev:0,layoutRev:service.herbStorage().rev});
 b.change({op:"create",source:"시험처방\n감초 10g",requestId:"c".repeat(32),memo:"",plan:8});
 const [p]=service.preparationQueue();
 const current=()=>b.snapshot().batches[0];
 const update=body=>b.change({key:p.key,rev:current().rev,...body});
 update({op:"complete",checked:[0],complete:true});
 for(const qty of [undefined,null,0,-1,1.5,100001])assert.throws(()=>update({op:"receive",qty}),/완성 수량/);
 assert.equal(current().state,"탕전 중");
 update({op:"receive",qty:8});
 assert.equal(current().left,8);
 assert.throws(()=>update({op:"receive",qty:8}));
 update({op:"adjust",qty:6});
 update({op:"issue",qty:2});
 assert.equal(current().left,4);
 assert.throws(()=>update({op:"adjust",qty:-1}));
 update({op:"adjust",qty:0});
 assert.equal(current().state,"소진");
});

test("만들어 둔 한약은 약재 차감 없이 바로 등록하고 출고한다",async()=>{
  const {service,restart}=await setup(),b=service.batches;
  const stock=JSON.stringify(service.inventory.snapshot([],true));
  const templates=b.snapshot().templates;
  const add={op:"register",requestId:"a".repeat(32),name:" 쌍화탕 ",qty:20};
  for(const bad of [{name:" "},{name:"가".repeat(56)},{qty:0},{qty:1.5},{requestId:"x"}])assert.throws(()=>b.change({...add,...bad}));
  assert.equal(b.snapshot().batches.length,0);
  b.change(add);
  assert.throws(()=>b.change(add),/이미 접수/);
  const [x]=restart().batches.snapshot().batches;
  assert.deepEqual([x.name,x.state,x.left],["쌍화탕","보유",20]);
  assert.deepEqual(b.snapshot().templates,templates);
  assert.equal(b.pending().length,0);
  assert.equal(JSON.stringify(service.inventory.snapshot([],true)),stock);
  assert.throws(()=>b.change({op:"undoReceipt",key:"batch:"+x.id,rev:x.rev}));
  b.change({op:"issue",key:"batch:"+x.id,rev:x.rev,qty:5});
  assert.equal(b.snapshot().batches[0].left,15);
});

test("예비 조제는 환자 예약분을 보호하고 대기 취소 시 약재를 건드리지 않는다",async t=>{
 const {service,payload,db}=await setup();
 t.after(()=>db.close());
 const inv=service.inventory,b=service.batches;
 inv.change({op:"in",id:"감초",qty:15,expiry:"2099-01-01",rev:0,layoutRev:service.herbStorage().rev});
 const source="시험처방\n감초 10g";
 b.change({op:"create",source,requestId:"b".repeat(32)});
 const [p]=service.preparationQueue();
 await service.change({...payload,action:"formula",source,original:"",confirmed:true,template:true});
 assert.throws(()=>b.change({op:"complete",key:p.key,rev:p.rev,checked:[0],complete:true}),/부족/);
 b.change({op:"cancel",key:p.key,rev:p.rev});
 const current=inv.snapshot(service.preparationQueue(),true).items.find(i=>i.id==="감초");
 assert.equal(current.qty,15);assert.equal(current.pending,10);
 assert.equal(b.change({op:"preview",source}).ok,false);
 assert.deepEqual(b.snapshot().templates,[source]);
 assert.equal(service.preparationQueue().length,1);
});

test("탕전실은 관리자 로그인 없이 정확한 환자 검색과 첫 한약 등록을 허용하고 등록 전 검색 결과에는 연락처를 숨긴다",async t=>{
 const {service,patients,db}=await setup(false,rows=>rows.length=1);
 t.after(()=>db.close());
 patients[1].phone="010-0000-0000";
 async function call(path,body){
   const res={};
   await service.handle({method:"POST",headers:{"x-care":"1"},body},res,"/api/herb/"+path);
   return res;
 }
 assert.deepEqual((await call("courseSearch",{q:"가상"})).data,[]);
 assert.equal((await call("courseSearch",{q:"가상을"})).data.length,2);
 const [choice]=(await call("courseSearch",{q:"2"})).data;
 assert.deepEqual(Object.keys(choice).sort(),["chart","id","name","selection"]);
 const b={action:"createCourse",patient:"2",selection:choice.selection,requestId:"prep-first-course-123",date:"2026-12-01",rx:"일반",pack:"1/2",method:"",brewed:"",ship:"",tasks:[1,2,3].map(()=>({date:"",kind:""}))};
 assert.equal((await call("save",{...b,patient:"3"})).status,409);
 assert.equal((await call("save",{...b,selection:null})).status,409);
 const saved=await call("save",b);
 assert.equal(saved.status,200);
 assert.equal((await call("save",b)).data.key,saved.data.key);
 assert.equal((await call("save",{...b,requestId:"prep-first-course-456"})).status,409);
 const rows=(await call("sync",{})).data.items;
 assert.equal(rows.length,1);assert.equal(rows[0].patient,"2");assert.equal(rows[0].phone,patients[1].phone);
});

test("구글 시트에서 신규 처방과 체크된 차수만 가져오고 앱 기록은 지우지 않는다",async()=>{
  const db=new DatabaseSync(":memory:");
  const person=(name,id)=>({...patient(name,id),visitHistory:{"2026-01-02":{treatments:["한약"]}}});
  const patients=[person("가상갑","1"),person("가상을","2"),person("가상병","3")];
  let values=[headers,row("가상갑",1)], calls=0, fail=false;
  const care=createCare({db,encrypt:x=>x,decrypt:x=>x,listPatients:()=>patients,
    getPatientById:id=>patients.find(p=>p.patientId===id),listUpcomingAppointments:()=>[],
    visitDatesOf:p=>Object.keys(p.visitHistory),isPrescriptionVisit:()=>false,newVisitDatesOf:()=>[],
    addDays:(d,n)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10),
    readJson:async req=>req.body,adminAccess:{authorized:()=>false},
    jsonResponse:(res,status,body)=>Object.assign(res,{status,body}),
    googleApi:async(url,options)=>{calls++;assert.equal(options.method,undefined);if(fail)throw Error("끊김");return {values}}});
  const run=async(headersIn={"x-care":"1"})=>{const res={};await care.handle({method:"POST",headers:headersIn,body:{}},res,"/api/herb/importSheet");return res};
  const item=name=>care.build().items.find(x=>x.tasks&&x.name===name);
  assert.equal((await run({})).status,403);
  assert.equal(calls,0);

  assert.deepEqual((await run()).body,{added:1,checked:0,duplicates:[],skipped:0,unlinked:0});
  assert.equal(item("가상갑").patient,"1");
  assert.equal((await run()).body.added,0);

  // 앱에서 1차를 완료했고 시트에는 2차만 체크되어 있다.
  let p=item("가상갑");
  await care.change({action:"check",key:p.key,patient:"1",rev:p.rev,version:p.version,stage:1,date:p.tasks[0].date,done:true});
  values[1][12]=true;
  values[1][10]="2026-01-11";
  assert.equal((await run()).body.checked,1);
  p=item("가상갑");
  assert.deepEqual(p.tasks.map(t=>t.done),[true,true,false]);
  assert.equal(p.tasks[1].date,"2026-01-10");
  assert.match(p.logs[0],/2차 완료 가져옴$/);
  const rev=p.rev;
  values[1][12]=false;
  assert.equal((await run()).body.checked,0);
  assert.deepEqual([item("가상갑").tasks[1].done,item("가상갑").rev],[true,rev]);

  // 앱에서 먼저 등록한 처방은 두 번 만들지 않고, 앱에서 삭제한 처방은 되살리지 않는다.
  await care.change({action:"createCourse",patient:"2",requestId:"sheet-import-test-1",date:"2026-01-02",rx:"일반",pack:"",brewed:"",ship:"",method:"",
    tasks:[0,1,2].map(()=>({date:"",kind:""}))});
  const fresh=row("가상병",3);
  fresh[9]=true;
  values.push(row("가상을",2),fresh);
  assert.deepEqual((await run()).body,{added:1,checked:0,duplicates:["가상을"],skipped:0,unlinked:0});
  assert.equal(item("가상병").tasks[0].done,true);
  p=item("가상병");
  await care.change({action:"deleteCourse",key:p.key,patient:"3",rev:p.rev,version:p.version,confirmed:true});
  assert.equal((await run()).body.added,0);

  fail=true;
  const failed=await run();
  assert.equal(failed.status,409);
  assert.match(failed.body.error,/구글 시트를 읽지 못했습니다/);
});

test("기존 약재 담기 완료 건은 원래 시각으로 탕전 중에 표시하고 재차감하지 않는다",async()=>{
  const {service,payload,db,restart}=await setup();
  const source="테스트\n숙 지황 30.5g";
  service.inventory.change({rev:0,layoutRev:0,op:"count",id:"숙지황",qty:100});
  await service.change({...payload,action:"formula",source,original:source,template:false,confirmed:true});
  await service.change({...service.preparationQueue()[0],action:"prepareFormula",checked:[0],complete:true});
  const record=JSON.parse(db.prepare("SELECT payload FROM care_records WHERE id=?").get(payload.key).payload);
  delete record.formula.brewStartedAt;
  db.prepare("UPDATE care_records SET payload=? WHERE id=?").run(JSON.stringify(record),payload.key);
  const fresh=restart();
  const [brew]=fresh.preparationQueue();
  assert.equal(brew.brewStartedAt,record.formula.completedAt);
  assert.equal(fresh.herbOverview().items.find(x=>x.key===payload.key).formula,"탕전 중");
  const stock=()=>fresh.inventory.snapshot(fresh.preparationQueue(),true).items.find(x=>x.name==="숙지황");
  assert.equal(stock().pending,0);
  await fresh.change({...brew,action:"reopenFormula",confirmed:true,stockMode:"keep"});
  await fresh.change({...fresh.preparationQueue()[0],action:"prepareFormula",checked:[0],complete:true});
  assert.equal(stock().qty,69.5);
});

for(const batch of [false,true])test((batch?"예비 조제":"환자 처방")+" 폐기 후 재조제와 종료는 이미 사용한 약재를 반환하지 않는다",async t=>{
  const {service,payload,db,restart}=await setup();
  t.after(()=>db.close());
  const source="시험처방\n감초 10g";
  service.inventory.change({op:"in",id:"감초",qty:35,rev:0,layoutRev:service.herbStorage().rev});
  if(batch)service.batches.change({op:"create",source,requestId:"d".repeat(32),memo:""});
  else await service.change({...payload,action:"formula",source,original:source,template:false,confirmed:true});
  const current=()=>service.preparationQueue()[0];
  const stock=()=>service.inventory.snapshot(service.preparationQueue(),true).items.find(i=>i.id==="감초");
  const handle=require("./preparation").createPreparationHandler({
    care:service,readJson:async req=>req.body,jsonResponse:(res,status)=>{res.status=status;}
  });
  async function post(fields,expected=200,p=current()){
    const res={};
    await handle({method:"POST",url:"/api/preparation",headers:{"x-care":"1"},
      body:{key:p.key,rev:p.rev,version:p.version,patient:p.patient,...(batch?{action:"batch"}:{}),...fields}},res);
    assert.equal(res.status,expected);
  }
  const pick={complete:true,checked:[0],...(batch?{op:"complete"}:{})};
  const remake={op:"discardBrew",remake:true};
  await post(remake,409);
  await post(pick);
  const first=current();
  assert.equal(stock().qty,25);
  await post({op:"discardBrew"},409);
  await post(remake);
  await post(remake,409,first);
  assert.equal(current().key,first.key);
  assert.notEqual(current().preparationRev,first.preparationRev);
  assert.deepEqual(current().checked,[]);
  assert.equal(stock().pending,10);
  assert.equal(stock().qty,25);
  await post(pick);
  assert.equal(stock().qty,15);
  if(!batch)await post({op:"finishBrew"});
  await post({op:"discardBrew",remake:false});
  assert.equal(stock().qty,15);
  assert.equal(stock().pending,0);
  assert.equal(restart().preparationQueue().length,0);
  if(batch)assert.equal(service.batches.snapshot().batches[0].state,"폐기");
  else {
    const row=service.build().items.find(x=>x.key===payload.key);
    assert.equal(service.herbOverview().items.find(x=>x.key===row.key).formula,"폐기 종료");
    assert.match(row.logs[0],/폐기 후 종료/);
    await assert.rejects(service.change({...row,action:"undoBrew",confirmed:true}));
    await assert.rejects(service.change({...row,action:"reopenFormula",confirmed:true}));
  }
});
