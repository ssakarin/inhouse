"use strict";
const { createHash, randomUUID } = require("node:crypto");
const { setOutcomeScore, isClosedVisit } = require("../outcome-scores");
const { parseCareFormula } = require("../care-formula");
const {validStorageChange,defaultStorage} = require("../herb-locations");
const text = (x) => String(x ?? "").trim();
const norm = (x) => text(x).normalize("NFC").replace(/\s/g, "");
const hash = (x) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");
const day = 86400000;
const today = () =>
  new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const valid = (s) =>
  typeof s === "string" &&
  /^20\d\d-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().startsWith(s);
const date = (x) =>
  typeof x === "number" && x > 30000 && x < 80000
    ? new Date((Math.floor(x) - 25569) * day).toISOString().slice(0, 10)
    : valid(x)
      ? x
      : "";
// 시트는 회차로 적은 1/2, 1/3을 1월 2일, 1월 3일 날짜로 바꿔 저장하므로 분수로 되돌린다.
const amount = (x) =>
  typeof x === "number" && date(x)
    ? date(x).slice(5).split("-").map(Number).join("/")
    : text(x);
function check(ok, message = "입력 내용을 다시 확인해 주세요.") {
  if (!ok) throw Object.assign(Error(message), { care: true });
}

function roundOf(pack,strict=false) {
  const raw=String(pack||"").trim();
  const m=/^(\d+)\s*\/\s*(\d+)$/.exec(raw);
  if(m && +m[1]>0 && +m[1]<=+m[2] && Number.isSafeInteger(+m[2]))
    return {number:+m[1],total:+m[2]};
  check(!strict || !raw.includes("/"),"처방 회차는 현재/전체로 입력하세요. 예: 2/3");
  return null;
}

// Legacy rows have no parent key. Infer only a consecutive run starting at 1/N.
// Always resolve patient identity first, never group by name or by prescription type.
function groupTreatments(items) {
  const patients=new Map();
  for(const x of items) {
    if(!x.tasks) continue;
    x.round=roundOf(x.pack);
    x.treatmentId=null;
    delete x.issued;
    delete x.treatmentStart;
    if(!x.patient || x.changed) continue;
    if(!patients.has(x.patient)) patients.set(x.patient,[]);
    patients.get(x.patient).push(x);
  }
  const day=x=>x.registeredOn||x.brewed||"";
  for(const rows of patients.values()){
    rows.sort((a,b)=>day(a).localeCompare(day(b)));
    let run=[];
    function finish(){
      if(!run.length)return;
      const first=run[0];
      if(run.every((x,i)=>x.round.number===i+1 && x.round.total===first.round.total &&
          (!x.parentKey||x.parentKey===first.key))){
        for(const x of run){
          x.treatmentId=first.key;
          x.treatmentStart=day(first);
          x.issued=run.length;
        }
      }
      run=[];
    }
    for(const [i,x] of rows.entries()){
      if(!x.round||!day(x)||day(x)===day(rows[i-1]||{})||day(x)===day(rows[i+1]||{})){
        finish();continue;
      }
      if(x.round.number===1)finish();
      run.push(x);
    }
    finish();
  }
}

const contactKind=value=>/^desk$/i.test(value?.trim())?"데스크":value;
// 비밀번호 없이 여는 조제 화면의 상세정보(/api/herb/)에서 저장할 수 있는 작업.
// 처방 삭제와 환자 연결·일반 관리 대상 등록, 내원 기록 수정은 환자관리에서만 한다.
const openActions = ["save", "check", "herbExam", "course", "editCourse", "createCourse", "formula", "deleteFormula",
  "reopenFormula", "undoBrew", "undoShipment", "removeTemplate", "herbConsultation", "dayMemo", "reopenTask", "reaction", "stageNotes"];
// 사진은 20장까지. herb-clinic.js의 photoLimit과 같다.
const photoSlot = /^1?\d$/;
const stages = ["연락 예정", "연락 완료", "부재중", "원장 확인", "관리 종료"];
// 한약 복용 후 반응. 진료 때 매기는 치료 경과 점수(outcome)와는 별개로 앱에만 저장한다.
const reactionLevels = ["지움", "많이 악화", "조금 악화", "그대로", "조금 호전", "많이 호전"];
// 차수별 메모. 구글 시트 없이도 남도록 앱에만 저장한다.
const stageNoteFields = {
  chief: "주소증 변화",
  change: "그 외 변경사항",
  reaction: "특이 반응",
  question: "환자 문의사항",
};
function parse(values) {
  const h = values[0] || [];
  for (const [i, v] of Object.entries({
    0: "환자명",
    1: "한약 종류",
    3: "탕전일",
    5: "발송일",
    7: "1차 팔로우업",
    9: "완료",
    10: "2차 팔로우업",
    12: "완료",
    13: "3차 팔로우업",
    14: "완료",
    18: "캘린더 ID (F)",
    19: "캘린더 ID (H)",
  }))
    check(
      text(h[i]).startsWith(v),
      "시트 열 구성이 달라 동기화를 중지했습니다.",
    );
  let rows = [],
    counts = new Map(),
    skipped = 0;
  values.slice(1).forEach((r, i) => {
    if (!text(r[0])) return;
    const ids = [text(r[18]), text(r[19])];
    for (const id of ids) if (id) counts.set(id, (counts.get(id) || 0) + 1);
    const brewed = date(r[3]);
    if (!brewed || !ids.every(Boolean)) {
      skipped++;
      return;
    }
    if (brewed < "2026-01-01") return;
    const key = "h" + hash(ids);
    const tasks = [7, 10, 13].map((j, n) => ({
      date: date(r[j]),
      kind: n === 2 ? "약 상담 예약" : text(r[j + 1]),
      done: r[[9, 12, 14][n]] === true,
    }));
    rows.push({
      key,
      ids,
      row: i + 2,
      name: text(r[0]),
      rx: amount(r[1]),
      pack: amount(r[2]),
      brewed,
      ship: date(r[5]),
      method: text(r[6]),
      tasks,
      consult: date(r[15]),
      consultKind: text(r[16]),
      memo: text(r[17]),
      identity: hash([ids, norm(r[0]), r[1], r[2], r[3], r[5]]),
      version: hash(r.slice(0, 20)),
    });
  });
  rows = rows.filter((r) => {
    if (r.ids.some((id) => counts.get(id) !== 1)) {
      skipped++;
      return false;
    }
    return true;
  });
  check(rows.length, "시트에서 유효한 처방을 찾지 못했습니다.");
  const consultColumns = norm(h[15]).includes("상담") && norm(h[16]).startsWith("종류");
  return { rows, skipped, consultColumns, stamp: Date.now() };
}
const herbSheet = "https://sheets.googleapis.com/v4/spreadsheets/1oh175aF-5MqCx46ejetGPzkNceQC2L3cvRpXp37epng/values/" +
  encodeURIComponent("시트1!A1:T") + "?valueRenderOption=UNFORMATTED_VALUE";
function createCare({
  db,
  googleApi,
  encrypt,
  decrypt,
  listPatients,
  patientValues = listPatients,
  getPatientById,
  savePatient,
  listUpcomingAppointments,
  visitDatesOf,
  isPrescriptionVisit,
  newVisitDatesOf,
  addDays,
  readJson,
  jsonResponse,
  adminAccess,
}) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS care_records (id TEXT PRIMARY KEY, payload TEXT NOT NULL)",
  );
  const get = db.prepare("SELECT payload FROM care_records WHERE id=?");
  const inventory=require("./herb-inventory").createInventory({db,encrypt,decrypt,check,herbStorage,updateHerbStorage});
  db.exec("CREATE TABLE IF NOT EXISTS herb_storage (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)");
  const readStorage=db.prepare("SELECT payload FROM herb_storage WHERE id=1");
  const putStorage=db.prepare("INSERT OR REPLACE INTO herb_storage(id,payload) VALUES(1,?)");
  function herbStorage(){
    const row=readStorage.get();
    return row ? JSON.parse(decrypt(row.payload)) : {rev:0,changes:{}};
  }
  function updateHerbStorage({code,names,rev}){
    check(validStorageChange(code,names),"칸과 약재명을 다시 확인하세요.");
    const current=herbStorage();
    check(current.rev===rev,"다른 기기에서 위치를 변경했습니다. 최신 위치를 확인하고 다시 수정하세요.");
    if(JSON.stringify(names)===JSON.stringify(defaultStorage.get(code)))delete current.changes[code];
    else current.changes[code]=names;
    current.rev++;
    putStorage.run(encrypt(JSON.stringify(current)));
    return current;
  }
  db.exec("CREATE TABLE IF NOT EXISTS care_photos (course TEXT PRIMARY KEY, payload TEXT NOT NULL)");
  const readPhotos = db.prepare("SELECT payload FROM care_photos WHERE course=?");
  const putPhotos = db.prepare("INSERT OR REPLACE INTO care_photos(course,payload) VALUES(?,?)");
  function photosFor(r) {
    const row = readPhotos.get(r.key);
    if (!row) return {};
    const saved = JSON.parse(decrypt(row.payload));
    return saved.patient === r.patient ? saved.photos : {};
  }
  const put = db.prepare(
    "INSERT OR REPLACE INTO care_records(id,payload) VALUES(?,?)",
  );
  function decodeRecord(payload) {
    const record=JSON.parse(decrypt(payload));
    const f=record?.formula;
    // Before brewing was tracked, the picking timestamp was the only start time.
    if(f?.completedAt && !f.brewStartedAt && !f.brewFinishedAt && !f.awaitingShipment && !f.shippedAt)
      f.brewStartedAt=f.completedAt;
    return record;
  }
  const read = (id) => {
    const row = get.get(id);
    return row ? decodeRecord(row.payload) : null;
  };
  // Keep only unfinished prescriptions in the tablet polling path.
  const isBrewing = f => !!f?.brewStartedAt && !f.brewFinishedAt && !f.discardedAt;
  const inPreparation = f => f && !f.discardedAt && (!f.completedAt || isBrewing(f) || f.awaitingShipment);
  let pendingFormulas, listToken = randomUUID();
  function write(id, value) {
    put.run(id, encrypt(JSON.stringify(value)));
    listToken = randomUUID();
    if (pendingFormulas && id.startsWith("h")) {
      if (inPreparation(value.formula)) pendingFormulas.set(id, value);
      else pendingFormulas.delete(id);
    }
  }
  // Import the last successful local snapshot once. Keep the original encrypted
  // record untouched so the exact pre-cutover data remains available.
  db.exec("CREATE TABLE IF NOT EXISTS care_courses (id TEXT PRIMARY KEY, payload TEXT NOT NULL)");
  const putCourse=db.prepare("INSERT INTO care_courses(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload");
  if (!read("courseMigration")) {
    const legacy=read("sheet");
    db.exec("BEGIN IMMEDIATE");
    try {
      for(const {ids,row,...course} of legacy?.rows||[]) {
        db.prepare("INSERT INTO care_courses(id,payload) VALUES(?,?)").run(course.key,encrypt(JSON.stringify(course)));
      }
      write("courseMigration",{imported:legacy?.rows?.length||0,skipped:legacy?.skipped||0,at:today()});
      db.exec("COMMIT");
    } catch(err){db.exec("ROLLBACK");throw err}
  }
  const courses=new Map();
  // 백업을 복원한 뒤에도 불러, 메모리에 둔 처방을 DB와 맞춘다.
  function reload() {
    courses.clear();
    for(const r of db.prepare("SELECT id,payload FROM care_courses ORDER BY rowid").all())
      courses.set(r.id,JSON.parse(decrypt(r.payload)));
    pendingFormulas=null;
    listToken=randomUUID();
  }
  reload();
  let busy=false;
  function saveCourse(row,state,photoPayload,key=row.key) {
    const course=row && {...row,round:roundOf(row.pack),version:randomUUID()};
    db.exec("BEGIN IMMEDIATE");
    try {
      if(course)putCourse.run(key,encrypt(JSON.stringify(course)));
      if(photoPayload)putPhotos.run(key,encrypt(JSON.stringify(photoPayload)));
      write(key,state);
      db.exec("COMMIT");
    } catch(err){db.exec("ROLLBACK");pendingFormulas=null;throw err}
    if(course)courses.set(key,course);
  }
  // 구글 시트에서 앱에 없는 처방과 1·2·3차의 체크된 완료만 가져온다. 시트에는 쓰지 않는다.
  // 시트에 체크가 없는 차수와 이미 있는 처방의 다른 내용은 앱 값을 그대로 둔다.
  let importing;
  function importSheet() {
    importing ??= readSheet().finally(()=>{importing=null});
    return importing;
  }
  async function readSheet() {
    let values;
    try {
      values=(await googleApi(herbSheet,{signal:AbortSignal.timeout(20000)}))?.values||[];
    } catch(err) {
      console.error("[care] 구글 시트 조회 실패:",err.message);
      check(false,"구글 시트를 읽지 못했습니다. 인터넷 연결과 구글 인증 파일을 확인하세요.");
    }
    const {rows,skipped}=parse(values), now=today();
    check(!busy,"저장 중입니다. 잠시 후 다시 시도하세요.");
    const inSheet=new Set(rows.map(r=>r.key));
    const deleted=new Set(db.prepare("SELECT id FROM care_deleted").all().map(x=>x.id));
    // 앱에서 따로 등록한 처방이 시트에도 있으면 두 번 만들지 않는다.
    const local=[...courses.values()].filter(c=>!inSheet.has(c.key));
    const near=(c,r)=>norm(c.name)===norm(r.name) &&
      Math.abs(Date.parse(c.brewed||c.registeredOn)-Date.parse(r.brewed))<=7*day;
    const result={added:0,checked:0,duplicates:[],skipped};
    const addedKeys=[];
    for(const {ids,row,...sheet} of rows) {
      const course=courses.get(sheet.key);
      if(!course) {
        if(deleted.has(sheet.key))continue;
        if(local.some(c=>near(c,sheet))) {result.duplicates.push(sheet.name);continue;}
        saveCourse(sheet,{rev:1,identity:sheet.identity,logs:[now+" · 구글 시트에서 가져옴"]});
        addedKeys.push(sheet.key);
        continue;
      }
      const stages=[0,1,2].filter(i=>sheet.tasks[i].done && !course.tasks[i].done);
      if(!stages.length)continue;
      const prev=read(course.key)||{rev:0,identity:course.identity,logs:[]};
      const tasks=course.tasks.map((t,i)=>stages.includes(i)?{...t,date:t.date||sheet.tasks[i].date,done:true}:t);
      const contact=prev.state==="관리 종료"?{}:{state:"연락 예정",next:null};
      saveCourse({...course,tasks},{...prev,...contact,rev:prev.rev+1,
        logs:[now+" · 구글 시트에서 "+stages.map(i=>i+1+"차").join(", ")+" 완료 가져옴",...prev.logs]});
      result.checked+=stages.length;
    }
    result.added=addedKeys.length;
    const unlinked=new Set(build().items.filter(x=>x.tasks && !x.patient).map(x=>x.key));
    result.unlinked=addedKeys.filter(k=>unlinked.has(k)).length;
    return result;
  }
  // 삭제한 처방은 화면과 계산에서만 빼고, 암호화된 원본을 보관함으로 옮겨 잘못 지웠을 때 되살릴 수 있게 한다.
  db.exec("CREATE TABLE IF NOT EXISTS care_deleted (id TEXT PRIMARY KEY, course TEXT NOT NULL, record TEXT, photos TEXT, deletedAt TEXT NOT NULL)");
  // also: 같은 트랜잭션에서 함께 지울 일.
  function removeCourses(keys,also=()=>{}) {
    db.exec("BEGIN IMMEDIATE");
    try {
      for(const key of keys) {
        db.prepare(`INSERT OR REPLACE INTO care_deleted(id,course,record,photos,deletedAt)
          SELECT c.id,c.payload,r.payload,p.payload,? FROM care_courses c
          LEFT JOIN care_records r ON r.id=c.id LEFT JOIN care_photos p ON p.course=c.id WHERE c.id=?`)
          .run(new Date().toISOString(),key);
        db.prepare("DELETE FROM care_photos WHERE course=?").run(key);
        db.prepare("DELETE FROM care_records WHERE id=?").run(key);
        db.prepare("DELETE FROM care_courses WHERE id=?").run(key);
      }
      also();
      db.exec("COMMIT");
    } catch(err){db.exec("ROLLBACK");throw err}
    for(const key of keys) {
      courses.delete(key);
      pendingFormulas?.delete(key);
    }
    listToken=randomUUID();
  }
  // DB 뷰어에서 환자 한 명을 지울 때 그 환자의 한약 처방도 보관함으로 옮긴다. deletePatient가 환자 기록을 지운다.
  function removePatient(patientId,deletePatient) {
    const keys=build().items.filter(x=>x.tasks && !x.changed && x.patient===patientId).map(x=>x.key);
    removeCourses(keys,deletePatient);
    return keys.length;
  }
  // 환자 DB 전체 삭제. 사진은 백업에 없으므로 보관함에 남겨, 백업을 복원하면 다시 붙게 한다.
  function removeAllPatients(deletePatients) {
    const keys=[...courses.keys()];
    removeCourses(keys,deletePatients);
    return keys.length;
  }
  function courseFields(b,previous) {
    for(const [field,max] of Object.entries({rx:100,pack:30,method:60})) {
      check(typeof b[field]==="string" && b[field].length<=max);
    }
    check(b.rx.trim() && (["일반","상대","분골","기름분골"].includes(b.rx.trim()) || previous?.rx===b.rx.trim()),"약 종류를 선택하세요.");
    check(["","택배","방문","원장"].includes(b.method.trim()) || previous?.method===b.method.trim(),"배송 방법을 선택하세요.");
    check(valid(b.date) && (!b.brewed || valid(b.brewed)) && (!b.ship || valid(b.ship)),"날짜를 확인하세요.");
    check(Array.isArray(b.tasks)&&b.tasks.length===3);
    const tasks=b.tasks.map((t,i)=>{
      check(t && (t.date===""||valid(t.date)) && typeof t.kind==="string" && t.kind.length<=60);
      const prior=previous?.tasks[i];
      check(!prior?.done || t.date===prior.date,"완료된 연락일은 완료를 해제한 뒤 변경하세요.");
      const kind=contactKind(t.kind.trim() || prior?.kind || (i===0?"데스크":"원장"));
      check(kind==="데스크" || kind==="원장" || kind===prior?.kind,"연락 방법은 데스크 또는 원장을 선택하세요.");
      return {date:t.date,kind,done:!!prior?.done};
    });
    return {rx:b.rx.trim(),pack:b.pack.trim(),method:b.method.trim(),brewed:b.brewed||"",
      ship:b.ship||"",registeredOn:b.date,tasks};
  }
  function prescriptionHistory(p, now) {
    const history = p.visitHistory || {},
      dates = visitDatesOf(p).filter((d) => valid(d) && d <= now);
    const rx = dates.filter(
      (d) =>
        isPrescriptionVisit(p, d) ||
        history[d]?.herbalPrescription ||
        history[d]?.treatments?.includes("한약"),
    );
    return { history, dates, rx };
  }

  // Use the same matching and competing-visit rules for list display and writes.
  function courseMatcher(courseRows, names) {
    const candidates = courseRows.map((r) => {
      if (r.owner) return [];
      const brewed = Date.parse(r.brewed);
      const near = (d) => Math.abs(brewed - Date.parse(d)) <= 7 * day;
      return (names.get(norm(r.name)) || [])
        .map(({ info, rx, dates }) => {
          const hits = rx.filter(near);
          const visits = dates.filter(near);
          const sameDay = visits.includes(r.brewed);
          const rank = hits.length ? 1 : sameDay ? 2 : visits.length ? 3 : 4;
          const matches = hits.length ? hits : sameDay ? [r.brewed] : visits;
          return {info, rank, matches};
        })
        .sort((a, b) => a.rank - b.rank);
    });
    // A visit already used to identify another course is not sufficient on its own.
    const claims = new Map();
    for (const list of candidates) {
      for (const c of list) {
        if (c.rank !== list[0].rank) break;
        for (const d of c.matches) {
          const key = c.info.id + "|" + d;
          claims.set(key, (claims.get(key) || 0) + 1);
        }
      }
    }
    return (i, s) => {
      const r = courseRows[i],
        choices = candidates[i].map((c) => c.info),
        [one, second] = candidates[i];
      const changed =
        s &&
        (s.identity !== r.identity || (s.patient && !choices.some((x) => x.id === s.patient)));
      const auto =
        one && one.info.chart && one.rank < 4 &&
        one.rank !== second?.rank &&
        one.matches.some((d) => claims.get(one.info.id + "|" + d) === 1);
      const p = changed
        ? null
        : s?.patient
          ? choices.find(x => x.id === s.patient)
          : auto
            ? one.info
            : null;
      return { choices, changed, p };
    };
  }

  function verifyCoursePatient(target, rows, expectedPatient) {
    if(target.owner) {
      check(target.owner===expectedPatient && getPatientById(expectedPatient),"처방 연결을 확인하세요.");
      return;
    }
    const name = norm(target.name);
    const now = today();
    const people = [];
    for (const person of patientValues()) {
      if (!person.patientId || norm(person.name) !== name) continue;
      const { dates, rx } = prescriptionHistory(person, now);
      people.push({ info: { id: person.patientId, chart: text(person.chartNo) }, dates, rx });
    }
    // Another course for the same name can claim the same visit.
    const courses = rows.filter(row => norm(row.name) === name);
    const match = courseMatcher(courses, new Map([[name, people]]));
    const { changed, p } = match(courses.indexOf(target), read(target.key));
    check(!changed && (p?.id || "") === expectedPatient,
      "처방 연결이 변경되었습니다. 새로고침해 주세요.");
  }

  function index() {
    const now = today(),
      cutoff = addDays(now, -29),
      byId = new Map(),
      names = new Map(),
      future = new Map(),
      missed = new Map();
    for (const group of listUpcomingAppointments(
      addDays(now, -7),
      addDays(now, 90),
    )) {
      for (const b of group.patients) {
        if (!b.patientId || b.attended) continue;
        if (group.date < now) missed.set(b.patientId, group.date);
        else if (!future.has(b.patientId)) future.set(b.patientId, group.date);
      }
    }
    for (const p of listPatients()) {
      const id = p.patientId;
      if (!id) continue;
      const { history, dates, rx } = prescriptionHistory(p, now);
      const last = dates.at(-1) || "",
        v = history[last] || {},
        age = (Date.parse(now) - Date.parse(last)) / day;
      const scoredDates = dates.filter((d) => {
        const score = history[d]?.outcome?.score;
        return Number.isInteger(score) && score >= 1 && score <= 5;
      });
      const byPatient = (d) => history[d].outcome.patientReason === true;
      const recentScored = scoredDates.slice(-6);
      const scores = recentScored.map((d) => history[d].outcome.score);
      // 환자사유(N)로 달라진 기록은 치료 반응이 아니므로 주의환자 판정에서 뺀다.
      const judged = scoredDates.filter((d) => !byPatient(d));
      const reasonDates = {};
      const [c, b, a] = judged.slice(-3).reverse().map((d) => history[d].outcome.score),
        reasons = {};
      const recent = dates.filter(
        (d) => d >= cutoff && !isPrescriptionVisit(p, d),
      );
      if (recent.some((d) => judged.includes(d))) {
        const flags = [];
        if (c === 1) flags.push("심한 악화");
        if (c <= 2 && b <= 2) flags.push("연속 악화");
        if (a > b && b > c) flags.push("연속 하락");
        if (b - c >= 2) flags.push("급격한 하락");
        if (a === 3 && b === 3 && c === 3) flags.push("3회 변화 없음");
        if (c <= 2 && age >= 7) flags.push("악화 후 미내원");
        if (flags.length) {
          reasons[2] = flags.join(" · ");
          reasonDates[2] = c <= 2 && age >= 7 ? addDays(last, 7) : judged.at(-1);
        }
      }
      const closed = isClosedVisit(history[last]);
      // 마지막 방문에서 종결한 환자는 다시 부를 대상이 아니다. 이후 내원하면 새 방문 기준으로 판단한다.
      if (!future.has(id) && !closed) {
        if (
          age >= 3 &&
          age <= 21 &&
          newVisitDatesOf(p).includes(last) &&
          !isPrescriptionVisit(p, last)
        )
          reasons[3] = "초진 후 " + age + "일";
        if (recent.length >= 3 && age >= 10) reasons[4] = age + "일간 미내원";
        if (missed.has(id) && (!last || last < missed.get(id)))
          reasons[5] = missed.get(id) + " 예약 내원 미확인";
      }
      if (reasons[3]) reasonDates[3] = addDays(last, 3);
      if (reasons[4]) reasonDates[4] = addDays(last, 10);
      if (reasons[5]) reasonDates[5] = missed.get(id);
      const info = {
        id,
        name: text(p.name),
        chart: text(p.chartNo),
        gender: text(p.gender), age: text(p.age),
        doc: text(v.doctorName || p.doctorName),
        last,
        chief: text(v.chiefComplaint),
        scores: scores.join(""),
        scoreReasons: recentScored.map((d) => (byPatient(d) ? "1" : "0")).join(""),
        appointment: future.get(id) || "",
        missedDate: missed.get(id) || "",
        closed,
      };
      const person = { info, reasons, reasonDates, rx, dates, lastMemo2: last ? visitMemo(p, last, true) : "" };
      byId.set(id, person);
      const n = norm(p.name);
      if (!names.has(n)) names.set(n, []);
      names.get(n).push(person);
    }
    return { byId, names, now };
  }
  function build() {
    const { byId, names, now } = index(),
      items = [],
      saved = new Map();
    for (const row of db
      .prepare("SELECT * FROM care_records WHERE id NOT IN ('sheet','courseMigration')")
      .iterate())
      saved.set(row.id, decodeRecord(row.payload));
    const courseRows = [...courses.values()];
    const match = courseMatcher(courseRows, names);
    const blank = { rev: 0, state: "연락 예정", logs: [] };
    for (const [i, r] of courseRows.entries()) {
      // 약 상담·연락 메모 기능은 없앴다. 예전 기록에 남은 값은 화면으로 보내지 않는다.
      const { owner, memo, consult, consultKind, ...course } = r;
      const s = saved.get(r.key);
      const linked = r.owner && byId.get(r.owner)?.info;
      const { choices, changed, p } = r.owner
        ? {choices:[],changed:!linked || s?.patient!==r.owner,p:linked}
        : match(i, s);
      const task = r.tasks.find((t) => t.date && !t.done);
      const { appConsult, ...state } = changed ? blank : s || blank;
      items.push({
        ...blank,
        ...course,
        ...state,
        tasks:r.tasks.map(t=>({...t,kind:contactKind(t.kind)})),
        note:state.note ?? Object.values(state.taskNotes || {}).filter(Boolean).join("\n"),
        ...p,
        rev: s?.rev || 0,
        patient: p?.id || "",
        choices,
        changed: !!changed,
        linked: !!s?.patient && !changed,
        next: state.next ?? task?.date ?? "",
        types: p ? "1" : "17",
        reason: changed
          ? "처방 변경 확인"
          : !p
            ? "환자 연결 필요"
            : task
              ? r.tasks.indexOf(task) + 1 + "차 팔로우업"
              : r.ship
                ? "팔로우업 일정 없음"
                : "발송 대기",
      });
    }
    groupTreatments(items);
    for (const [id, { info, reasons, reasonDates, lastMemo2 }] of byId) {
      const key = "p" + hash(id),
        s = saved.get(key);
      if (s?.manual) {
        reasons[6] = s.manual;
        reasonDates[6] = s.registeredOn || s.logs.find((l) => l.slice(10).startsWith(" · 직접 등록 · "))?.slice(0, 10) || "";
      }
      let types = Object.keys(reasons).join("");
      if (!types && !s) continue;
      items.push({
        ...blank,
        ...s,
        ...info,
        lastMemo2,
        key,
        patient: id,
        types: types || "8",
        reasons,
        reasonDates,
        reason: Object.values(reasons).join(" · ") || "이전 관리 기록",
        next: /^[2345]+$/.test(types) ? "" : s?.next || "",
        version: hash([id, info.last, types]),
      });
    }
    return {
      items,
      now,
      patientReasonEnabled:true,stageNotesEnabled:true,formulaEnabled:true,
      listToken, localCourses:true,
      skipped:read("courseMigration")?.skipped||0,
      orphan: [...saved.keys()].filter(
        (k) => k.startsWith("h") && !courseRows.some((r) => r.key === k),
      ).length,
    };
  }
  function visitVersion(patient, date) {
    // 종결은 따로 바로 저장되므로, 작성 중인 기록을 막지 않도록 비교에서 뺀다.
    const { closure, ...visit } = patient.visitHistory?.[date] || {};
    return hash([patient.patientId, date, visit,
      patient.memo2History?.[date], patient.memo2ByDate?.[date], patient.memo2, patient.memo1]);
  }
  function saveLastVisit(b, now) {
    check(typeof b.patient === "string" && b.patient && valid(b.date));
    const patient = getPatientById(b.patient);
    check(patient && visitDatesOf(patient).filter(d => valid(d) && d <= now).at(-1) === b.date &&
      visitVersion(patient, b.date) === b.visitVersion,
      "최근 방문 기록이 변경되었습니다. 목록을 새로고침하고 다시 열어 주세요.");
    check(typeof b.memo1 === "string" && b.memo1.length <= 10000 &&
      typeof b.memo === "string" && b.memo.length <= 10000 &&
      [null,1,2,3,4,5].includes(b.score) && typeof b.patientReason === "boolean" &&
      (b.score || !b.patientReason));
    const date = b.date, visit = patient.visitHistory?.[date] || {};
    const memo2 = text(b.memo);
    let next = { ...patient, visitHistory: { ...patient.visitHistory, [date]: { ...visit } } };
    if (text(b.memo1) !== text(patient.memo1)) next.memo1 = text(b.memo1);
    if (memo2 !== visitMemo(patient, date, true)) {
      next.memo2 = memo2;
      next.memo2History = { ...patient.memo2ByDate, ...patient.memo2History, [date]: memo2 };
      next.visitHistory[date].memo2 = memo2;
    }
    if ((visit.outcome?.score ?? null) !== b.score || !!visit.outcome?.patientReason !== b.patientReason) {
      next = setOutcomeScore(next, date, b.score, { source: "care", patientReason: b.patientReason });
    }
    savePatient(next);
  }
  function visitMemo(patient, date, latest) {
    return text(patient.visitHistory?.[date]?.memo2 ?? patient.memo2History?.[date] ??
      patient.memo2ByDate?.[date] ?? (latest ? patient.memo2 : ""));
  }
  function editedCourse(row,prev,b,patient){
    const next={...row};
    check(patient,"환자 연결을 확인하세요.");
    const fields=courseFields(b,row);
    check(!prev.formula?.completedAt || row.rx===fields.rx,"약재를 담은 뒤에는 약 종류를 변경할 수 없습니다.");
    Object.assign(next,fields,{owner:patient});
    return next;
  }
  function validateCourseGroup(row,next,patient){
    if(next.pack!==row.pack || next.registeredOn!==row.registeredOn){
      const round=roundOf(next.pack,next.pack!==row.pack);
      if(next.pack!==row.pack)next.parentKey=round?.number===1?row.key:null;
      if(patient){
        const rows=build().items.filter(x=>x.tasks && !x.changed && x.patient===patient);
        const linked=rows.filter(x=>x.treatmentId && x.issued>1).map(x=>[x.key,x.treatmentId]);
        const target=rows.find(x=>x.key===row.key);
        check(target,"환자 연결을 확인하세요.");
        Object.assign(target,next);
        groupTreatments(rows);
        check(linked.every(([k,id])=>rows.find(x=>x.key===k)?.treatmentId===id),
          "이미 연결된 처방의 순서 또는 총 회차가 달라집니다.");
        if(target.treatmentId)next.parentKey=target.treatmentId;
      }
    }
  }
  function contactFields(r,{state,next}) {
    check(stages.includes(state) && (!next || valid(next)));
    const planned=r.tasks?.find(t=>!t.done && t.date)?.date;
    return {state,next:state==="관리 종료"?"":next && next!==planned?next:null};
  }
  async function change(b) {
    check(!busy, "저장 중입니다. 잠시 후 다시 시도하세요.");
    busy = true;
    try {

      const now = today();
      if (b.action === "lastVisit") return saveLastVisit(b, now);
      if (b.action==="createCourse") {
        check(typeof b.patient==="string" && b.patient.trim(),"환자를 선택하세요.");
        const patient=getPatientById(b.patient);
        check(patient && patient.patientId===b.patient && text(patient.name),"환자를 다시 선택하세요.");
        check(typeof b.requestId==="string" && /^[a-z0-9-]{16,80}$/i.test(b.requestId));
        const key="h"+hash(["local",b.requestId]);
        const fields=courseFields(b);
        const existing=courses.get(key);
        if(existing) {
          check(existing.owner===b.patient && existing.requestHash===hash(fields),"이미 등록된 요청입니다.");
          return key;
        }
        const round=roundOf(fields.pack,true);
        const rows=build().items.filter(x=>x.tasks && !x.changed && x.patient===b.patient);
        let parentKey=null;
        if(round){
          parentKey=key;
          if(round.number>1 || b.parentKey){
            const last=rows.sort((a,b)=>(b.registeredOn||b.brewed||"").localeCompare(a.registeredOn||a.brewed||""))[0];
            check(last?.treatmentId && last.round.total===round.total && last.round.number+1===round.number &&
              (last.registeredOn||last.brewed)<fields.registeredOn && (!b.parentKey || b.parentKey===last.treatmentId),
              "이전 처방 회차와 진찰일을 확인하세요. 새 과정은 1회부터 시작합니다.");
            parentKey=last.treatmentId;
          }
        }
        const linked=rows.filter(x=>x.treatmentId && x.issued>1).map(x=>[x,x.treatmentId]);
        const added={...fields,key,parentKey,patient:b.patient};
        groupTreatments([...rows,added]);
        check(linked.every(([x,id])=>x.treatmentId===id) && (!round || added.treatmentId===parentKey),
          "기존 처방과 날짜나 회차가 겹칩니다. 진찰일과 회차를 확인하세요.");
        saveCourse({...fields,key,parentKey,owner:b.patient,requestHash:hash(fields),name:text(patient.name),
          identity:key},
          {patient:b.patient,identity:key,rev:1,logs:[now+" · 한약 진찰 등록"]});
        return key;
      }
      if (b.action === "register") {
        const person = listPatients().find((p) => p.patientId === b.patient);
        check(person && text(b.reason) && text(b.reason).length <= 120);
        const key = "p" + hash(b.patient),
          prev = read(key) || { rev: 0, logs: [] };
        check(
          !prev.manual || prev.state === "관리 종료",
          "이미 직접 등록된 환자입니다.",
        );
        check(!b.next || valid(b.next));
        write(key, {
          ...prev,
          manual: text(b.reason),
          registeredOn: now,
          state: "연락 예정",
          next: b.next || "",
          rev: prev.rev + 1,
          logs: [now + " · 직접 등록 · " + text(b.reason), ...prev.logs],
        });
        return;
      }
      if (["check","sheetPack","editCourse"].includes(b.action)) {
        const row=courses.get(b.key);
        check(row && row.version===b.version && typeof b.patient==="string","처방이 변경되었습니다. 새로고침해 주세요.");
        const prev=read(row.key)||{rev:0,logs:[]};
        check(prev.rev===b.rev,"다른 곳에서 변경됐습니다. 새로고침 후 다시 확인하세요.");
        verifyCoursePatient(row,[...courses.values()],b.patient);
        const update={...prev,rev:prev.rev+1,identity:row.identity,patient:b.patient};
        const next={...row};
        let label;
        if(b.action==="editCourse") {
          Object.assign(next,editedCourse(row,prev,b,b.patient));
          if(prev.exam)update.exam={...prev.exam,date:b.date,kind:next.rx};
          label="처방 및 연락 일정 수정";
        } else if(b.action==="sheetPack") {
          check(typeof b.pack==="string" && b.pack.trim().length<=30 && b.pack.trim()!==row.pack);
          next.pack=b.pack.trim();
          label="처방 회차 · "+(row.pack||"없음")+" → "+(next.pack||"없음");
        } else {
          const n=b.stage-1;
          check([0,1,2].includes(n)&&row.tasks[n].date&&row.tasks[n].date===b.date&&
            typeof b.done==="boolean"&&b.done!==row.tasks[n].done);
          next.tasks=row.tasks.map((t,i)=>i===n?{...t,done:b.done}:t);
          if(update.next===b.date)update.next=null;
          // 부재중이나 따로 잡아 둔 연락일은 상세정보에서 더 고칠 수 없으므로, 연락을 마치면 함께 정리한다.
          if(b.done&&prev.state!=="관리 종료")Object.assign(update,{state:"연락 예정",next:null});
          label=b.stage+"차 "+(b.done?"완료":"완료 해제")+" · "+b.date;
        }
        validateCourseGroup(row,next,b.patient);
        update.logs=[now+" · "+label,...prev.logs];
        saveCourse(next,update);
        return;
      }
      if (b.action === "prepareFormula") {
        const row = courses.get(b.key);
        const prev = row && read(row.key);
        const old = prev?.formula;
        check(old && row.identity === prev.identity &&
          prev.rev === b.rev && row.version === b.version && prev.patient === b.patient &&
          norm(getPatientById(prev.patient)?.name) === norm(row.name),
          "처방이나 준비 상태가 변경됐습니다. 다시 확인해 주세요.");
        if (b.op==="discardBrew") {
          check((isBrewing(old)||old.awaitingShipment) && !old.shippedAt && !old.discardedAt &&
            typeof b.remake==="boolean","탕전 중 또는 발송 대기 중인 처방의 폐기 방식을 확인하세요.");
          const discardedAt=new Date().toISOString();
          const formula={...old,awaitingShipment:false};
          if(b.remake){
            // The discarded batch stays consumed. The next pick needs a fresh usage ledger.
            delete formula.stockUsage;
            Object.assign(formula,{checked:[],completedAt:null,brewStartedAt:null,brewFinishedAt:null,
              preparationRev:prev.rev+1,updatedAt:discardedAt});
          }else formula.discardedAt=discardedAt;
          const label=b.remake?"탕전분 폐기 후 재조제":"탕전분 폐기 후 종료";
          const logs=[now+" · "+label+" · "+old.name+" "+old.grams+"g",...prev.logs];
          write(row.key,{...prev,rev:prev.rev+1,formula,logs});
          return;
        }
        if (b.op==="ship") {
          check(old.awaitingShipment && old.brewFinishedAt && !old.shippedAt,"발송 대기 중인 처방만 완료할 수 있습니다.");
          check(b.ship===now,"날짜가 변경되었습니다. 새로고침 후 발송일을 확인하세요.");
          const tasks=row.tasks.map((task,i)=>{
            const days=[7,14,28][i];
            if(task.done || !days || row.ship===now ||
              (task.date && (!row.ship || task.date!==addDays(row.ship,days))))return task;
            return {...task,date:addDays(now,days)};
          });
          const shipmentUndo={before:row.ship,after:now,dates:tasks.map((task,i)=>({
            before:row.tasks[i].date,after:task.date
          }))};
          const formula={...old,awaitingShipment:false,shippedAt:new Date().toISOString(),shipmentUndo};
          const logs=[now+" · 발송 완료 · "+old.name+(row.method?" · "+row.method:""), ...prev.logs];
          saveCourse({...row,ship:now,tasks},{...prev,rev:prev.rev+1,formula,logs});
          return;
        }
        if (b.op==="finishBrew") {
          check(isBrewing(old),"탕전 중인 처방만 완료할 수 있습니다.");
          const brewFinishedAt=new Date().toISOString();
          const logs=[now+" · 탕전 완료 · "+old.name+" "+old.grams+"g", ...prev.logs];
          write(row.key,{...prev,rev:prev.rev+1,formula:{...old,brewFinishedAt,awaitingShipment:true},logs});
          return;
        }
        check(!old.completedAt,"이미 약재 담기가 완료되었습니다.");
        check(b.complete === true, "개별 체크는 태블릿에서만 저장됩니다. 페이지를 새로고침해 주세요.");
        check(Array.isArray(b.checked) && b.checked.length === old.items.length,
          "모든 약재를 먼저 확인해 주세요.");
        const checked = [...new Set(b.checked)];
        check(checked.length === b.checked.length &&
          checked.every(i => Number.isInteger(i) && i >= 0 && i < old.items.length));
        const completedAt=new Date().toISOString();
        const formula = {...old, checked, completedAt, brewStartedAt:completedAt};
        const logs = [now+" · 약재 담기 완료 · "+formula.name+" "+formula.grams+"g", ...prev.logs];
        inventory.complete(formula,()=>write(row.key, {...prev, rev:prev.rev+1, formula, logs}));
        return;
      }
      const r = build().items.find((x) => x.key === b.key);
      check(
        r && r.rev === b.rev && r.version === b.version,
        "다른 곳에서 변경됐습니다. 새로고침 후 다시 확인하세요.",
      );
      check(!/^[2345]+$/.test(r.types), "조회 전용 항목입니다.");
      const prev = read(r.key) || { rev: 0, logs: [] };
      if (b.action === "herbConsultation") {
        check(r.tasks && !r.changed && r.patient && r.patient===b.patient,
          "처방과 환자 연결을 확인하세요.");
        const entries = [...(prev.consultations || [])];
        const c = b.entry;
        check(c && typeof c.at==="string" && valid(c.at.slice(0,10)) &&
          /^.{10}T([01]\d|2[0-3]):[0-5]\d$/.test(c.at), "상담 일시를 확인하세요.");
        check(["상담 메모","정기 연락","환자 문의","이상 증상","추가 상담","복약 지도","기타"].includes(c.kind));
        check(["","전화","카톡","내원","기타"].includes(c.channel));
        check(typeof c.content==="string" && c.content.trim() && c.content.length<=3000 &&
          typeof c.response==="string" && c.response.length<=3000, "상담 내용과 답변을 확인하세요.");
        check(Number.isInteger(c.score) && c.score>=0 && c.score<=5);
        check(typeof c.review==="boolean" && (c.followUp==="" ||
          (valid(c.followUp) && c.followUp>=c.at.slice(0,10))),"추가 연락일은 상담일 이후로 지정하세요.");
        const entry={id:randomUUID(),at:c.at,kind:c.kind,channel:c.channel,
          content:c.content.trim(),response:c.response.trim(),score:c.score,review:c.review,
          followUp:c.followUp,createdAt:new Date().toISOString()};
        if (b.resolve) {
          const {id,task}=b.resolve;
          const source=entries.find(x=>x.id===id);
          check(source && ["review","followUp"].includes(task) && source[task] &&
            !entries.some(x=>x.resolved?.id===id && x.resolved.task===task),
            "처리할 업무가 없거나 이미 완료했습니다.");
          check(entry.at>=source.at && entry.response,"원래 상담 이후의 일시와 처리 내용을 입력하세요.");
          entry.resolved={id,task};
        }
        entries.push(entry);
        write(r.key,{...prev,patient:r.patient,identity:r.identity,rev:prev.rev+1,consultations:entries,
          logs:[now+" · 한약 상담 · "+entry.kind,...prev.logs]});
        return;
      }
      // 메모는 날짜마다 하나다. 예전에 나뉜 상담 메모와 차수별 메모는 화면이 합쳐서 보내므로
      // 저장할 때 하나로 모은다. 후속 업무가 걸린 나머지 기록은 업무 상태만 남긴다(folded).
      if (b.action === "dayMemo") {
        check(r.tasks && !r.changed && r.patient===b.patient, "처방 연결이 변경되었습니다. 새로고침해 주세요.");
        check(valid(b.date) && typeof b.text==="string" && b.text.length<=10000);
        check(typeof b.review==="boolean" && typeof b.followUp==="string");
        check(Array.isArray(b.stages) && b.stages.every(n=>[0,1,2].includes(n)));
        // 신호등: 정기 연락일이 아닌 날의 메모에 함께 저장한다. 글 없이 신호등만 남길 수도 있다.
        const score=b.score??0, patientReason=b.patientReason??false;
        check(Number.isInteger(score) && score>=0 && score<=5 && typeof patientReason==="boolean" && (score || !patientReason),
          "신호등 값을 확인하세요.");
        const content=b.text.trim(), keep=!!content || score>0;
        check(keep || (!b.review && !b.followUp), "메모를 입력하세요.");
        const entries=prev.consultations || [];
        const sameDay=c=>c.at.slice(0,10)===b.date;
        const done=(c,task)=>entries.some(x=>x.resolved?.id===c.id && x.resolved.task===task);
        const main=entries.filter(c=>sameDay(c) && !c.resolved && !c.folded).at(-1);
        const followUpOk=b.followUp==="" || b.followUp===main?.followUp || (valid(b.followUp) && b.followUp>=b.date);
        check(followUpOk, "추가 연락일은 상담일 이후로 지정하세요.");
        const plain={kind:"상담 메모",channel:"",score:0,patientReason:false,response:"",updatedAt:new Date().toISOString()};
        const consultations=entries.flatMap(c=>{
          if (!sameDay(c)) return [c];
          if (c.resolved) return [{...c,response:""}];
          if (keep && c===main) {
            for (const task of ["review","followUp"])
              check(b[task]===c[task] || !done(c,task), "이미 처리한 후속 업무는 바꿀 수 없습니다.");
            return [{...c,...plain,content,score,patientReason,review:b.review,followUp:b.followUp}];
          }
          // 메모를 지우면 미처리 업무도 함께 지우고, 처리한 업무의 이력만 남긴다.
          const review=c.review && (keep || done(c,"review"));
          const followUp=keep || done(c,"followUp") ? c.followUp : "";
          return review || followUp ? [{...c,...plain,content:"",review,followUp,folded:true}] : [];
        });
        if (keep && !main) consultations.push({id:randomUUID(),
          at:b.date+"T"+new Date(Date.now()+9*3600000).toISOString().slice(11,16),
          ...plain,content,score,patientReason,review:b.review,followUp:b.followUp,createdAt:new Date().toISOString()});
        write(r.key,{...prev,patient:r.patient,identity:r.identity,rev:prev.rev+1,consultations,
          ...(prev.stageNotes?{stageNotes:[0,1,2].map(n=>b.stages.includes(n)?{}:prev.stageNotes[n]||{})}:{}),
          logs:[now+" · "+b.date+" 메모 "+(keep?"저장":"삭제"),...prev.logs]});
        return;
      }
      // 후속 업무 처리를 되돌린다. 처리하며 쓴 글은 그날 메모로 남긴다.
      if (b.action === "reopenTask") {
        check(r.tasks && !r.changed && r.patient===b.patient, "처방 연결이 변경되었습니다. 새로고침해 주세요.");
        const old=prev.consultations?.find(c=>c.id===b.id);
        check(old?.resolved, "처리 기록을 찾을 수 없습니다. 새로고침해 주세요.");
        const {resolved,...rest}=old;
        const left=old.response
          ? [{...rest,kind:"상담 메모",response:"",content:(resolved.task==="review"?"원장 확인":"추가 연락")+" 처리: "+old.response}]
          : old.review || old.followUp ? [{...rest,content:"",folded:true}] : [];
        write(r.key,{...prev,rev:prev.rev+1,consultations:prev.consultations.flatMap(c=>c===old?left:[c]),
          logs:[now+" · 후속 업무 처리 취소",...prev.logs]});
        return;
      }
      // 상세정보의 경과 표에서 날짜, 배송, 연락 방법만 고칠 때 쓴다. 진찰 기록은 그대로 둔다.
      if (b.action === "course") {
        check(r.tasks && r.patient && r.patient === b.patient && !r.changed, "환자 연결을 확인하세요.");
        check(b.course && typeof b.course==="object", "처방 일정을 확인하세요.");
        const row=courses.get(r.key), next=editedCourse(row,prev,b.course,r.patient);
        validateCourseGroup(row,next,r.patient);
        saveCourse(next,{...prev,patient:r.patient,identity:r.identity,rev:prev.rev+1,
          ...(prev.exam?{exam:{...prev.exam,date:next.registeredOn,kind:next.rx}}:{}),
          logs:[now+" · 처방 일정 저장",...prev.logs]},null,r.key);
        return;
      }
      if (b.action === "deleteCourse") {
        check(r.tasks && r.patient && r.patient === b.patient && !r.changed, "환자 연결을 확인하세요.");
        check(b.confirmed === true, "삭제할 처방을 다시 확인하세요.");
        check(!build().items.some(x=>x.tasks && x.key!==r.key && x.patient===r.patient &&
          (x.parentKey===r.key || (r.treatmentId && x.treatmentId===r.treatmentId && x.round.number>r.round.number))),
          "다음 회차가 연결되어 있습니다. 마지막 회차부터 삭제하세요.");
        removeCourses([r.key]);
        return;
      }
      if (b.action === "herbExam") {
        check(r.tasks && r.patient && r.patient === b.patient && !r.changed, "환자 연결을 확인하세요.");
        const exam = {};
        for (const field of ["date","kind","months","payment","digestion","stool","gas","food","chief","special","message","constitution","temperature","packs","bags","volume"]) {
          const v = b.exam?.[field] ?? "";
          check(typeof v === "string" && v.length <= (field === "chief" ? 5000 : ["special","message"].includes(field) ? 3000 : 200));
          exam[field] = v.trim();
        }
        check(valid(exam.date), "진찰일을 확인하세요.");
        check(!exam.payment || /^([1-6]|완료|미수)$/.test(exam.payment));
        // 단위 없는 숫자는 개월로 저장하던 예전 화면의 값이다.
        check(!exam.months || /^([1-6]|[1-9]\d{0,2}(일|주|개월))$/.test(exam.months),"복약 기간을 확인하세요.");
        for (const k of ["packs","bags","volume"]) check(!exam[k] || /^[1-9]\d{0,3}$/.test(exam[k]));
        const row=courses.get(r.key);
        const next=b.course?editedCourse(row,prev,b.course,r.patient):null;
        if(next){
          validateCourseGroup(row,next,r.patient);
          exam.date=next.registeredOn;
          exam.kind=next.rx;
        }
        const contact=b.contact?contactFields(next||r,b.contact):{};
        const changes = Object.entries(b.photos || {});
        const photos = changes.length ? photosFor(r) : {};
        for (const [slot,photo] of changes) {
          check(photoSlot.test(slot));
          if (photo === null) delete photos[slot];
          else {
            validatePhoto(photo);
            if (b.newSlots?.includes(slot)) check(!photos[slot],"다른 기기에서 사진을 등록했습니다. 사진을 다시 확인하세요.");
            photos[slot] = photo;
          }
        }
        saveCourse(next,{...prev,patient:r.patient,identity:r.identity,rev:prev.rev+1,exam,...contact,
          logs:[now+(next?" · 한약 진찰 및 처방 일정 저장":" · 한약 진찰 기록 저장"),
            ...(b.contact?[now+" · "+contact.state+(contact.next?" · "+contact.next:"")]:[]),...prev.logs]},
          changes.length?{patient:r.patient,identity:r.identity,photos}:null,r.key);
        return;
      }
      if (["deleteFormula","reopenFormula","undoBrew","undoShipment","removeTemplate"].includes(b.action)) {
        const old = prev.formula;
        check(r.tasks && old && r.patient && !r.changed && r.patient === b.patient && b.confirmed === true,
          "환자와 저장된 약재 구성을 다시 확인해 주세요.");
        const next = {...prev, rev:prev.rev+1};
        let label;
        if (b.action === "undoShipment") {
          check(old.shippedAt && old.brewFinishedAt,"발송을 완료한 처방만 취소할 수 있습니다.");
          const row=courses.get(r.key);
          const {shipmentUndo:undo,...formula}=old;
          next.formula={...formula,shippedAt:null,awaitingShipment:true};
          // Only revert dates still matching this shipment. Keep subsequent edits and completed contacts.
          const restore=undo && row.ship===undo.after;
          const tasks=row.tasks.map((task,i)=>{
            const dates=undo?.dates[i];
            return restore && dates && !task.done && task.date===dates.after ? {...task,date:dates.before} : task;
          });
          next.logs=[now+" · 발송 완료 취소 · "+old.name,...prev.logs];
          saveCourse({...row,ship:restore ? undo.before : row.ship,tasks},next);
          return;
        } else if (b.action === "undoBrew") {
          check(!old.discardedAt && old.brewStartedAt && old.brewFinishedAt && !old.shippedAt,"발송 전 탕전 완료 건만 되돌릴 수 있습니다.");
          next.formula={...old,brewFinishedAt:null,awaitingShipment:false};
          label="탕전 완료 취소";
        } else if (b.action === "deleteFormula") {
          check(!old.completedAt, "약재 담기 완료를 취소한 뒤 삭제해 주세요.");
          check(!old.checked.length || b.discardProgress === true, "약재를 담는 중입니다. 준비 상태를 확인해 주세요.");
          delete next.formula;
          label = "약재 구성 삭제";
        } else if (b.action === "reopenFormula") {
          check(isBrewing(old), "탕전 중인 처방만 조제 대기로 되돌릴 수 있습니다.");
          // Some pre-inventory records have no usage ledger. Keep their prior deduction.
          check(old.stockUsage || b.stockMode!=="return","차감 내역이 없어 재고를 반환할 수 없습니다.");
          next.formula = {...old, stockUsage:old.stockUsage||[], completedAt:null, brewStartedAt:null, brewFinishedAt:null, awaitingShipment:false, shippedAt:null, preparationRev:next.rev};
          label = "약재 담기 완료 취소";
        } else {
          check(old.template, "기본 처방으로 지정되지 않았습니다.");
          next.formula = {...old, template:false};
          label = "기본 처방 해제";
        }
        next.logs = [now+" · "+label+" · "+old.name+" "+old.grams+"g", ...prev.logs];
        if(b.action==="reopenFormula"){
          inventory.reopen(next.formula,b.stockMode,()=>write(r.key,next));
          return;
        }
        write(r.key,next);
        return;
      }
      if (b.action === "formula") {
        check(r.tasks && r.patient && !r.changed && r.patient === b.patient,
          "먼저 처방의 환자 연결을 확인해 주세요.");
        const old = prev.formula;
        const {name, items, grams, errors} = parseCareFormula(b.source);
        check(!errors.length, errors[0]);
        check(typeof b.original === "string" && b.original.length <= 6000 &&
          typeof b.template === "boolean" && b.confirmed === true);
        const same = old && old.name === name && JSON.stringify(old.items) === JSON.stringify(items);
        check(!old?.completedAt || same, "약재를 담은 처방의 구성은 수정할 수 없습니다.");
        check(same || !old?.checked.length || b.reset === true, "변경 시 기존 준비 확인을 초기화해야 합니다.");
        const formula = {
          name, items, grams, original:b.original, source:b.source, template:b.template,
          ...(same&&old.brewStartedAt?{brewStartedAt:old.brewStartedAt,brewFinishedAt:old.brewFinishedAt,awaitingShipment:old.awaitingShipment,shippedAt:old.shippedAt,shipmentUndo:old.shipmentUndo,discardedAt:old.discardedAt}:{}),
          ...(same&&old.stockUsage?{stockUsage:old.stockUsage}:{}),
          checked:same ? old.checked : [], completedAt:same ? old.completedAt : null,
          preparationRev:same ? old.preparationRev : prev.rev+1,
          updatedAt:same ? old.updatedAt : new Date().toISOString()
        };
        write(r.key, {...prev, patient:r.patient, identity:r.identity, rev:prev.rev+1, formula,
          logs:[now+" · 약재 구성 저장 · "+formula.name+" "+formula.grams+"g", ...prev.logs]});
        return;
      }
      if (b.action === "reaction") {
        const n = b.stage - 1;
        check(r.tasks && !r.changed && r.patient === b.patient,
          "처방 연결이 변경되었습니다. 새로고침해 주세요.");
        check([0, 1, 2].includes(n) && Number.isInteger(b.score) && b.score >= 0 && b.score <= 5 &&
          typeof b.patientReason === "boolean");
        const reactions = [0, 1, 2].map((i) => prev.reactions?.[i] || 0);
        const reactionReasons = [0, 1, 2].map((i) => prev.reactionReasons?.[i] === true);
        const byPatient = b.score > 0 && b.patientReason;
        check(reactions[n] !== b.score || reactionReasons[n] !== byPatient);
        reactions[n] = b.score;
        reactionReasons[n] = byPatient;
        write(r.key, {
          ...prev,
          identity: r.identity,
          patient: r.patient,
          rev: prev.rev + 1,
          reactions,
          reactionReasons,
          logs: [now + " · " + b.stage + "차 한약 반응 · " + reactionLevels[b.score] + (byPatient ? " · 환자사유" : ""), ...prev.logs],
        });
        return;
      }
      if (b.action === "stageNotes") {
        const n = b.stage - 1;
        check(r.tasks && !r.changed && r.patient === b.patient,
          "처방 연결이 변경되었습니다. 새로고침해 주세요.");
        check([0, 1, 2].includes(n) && b.notes && typeof b.notes === "object");
        const notes = {}, changed = [];
        for (const [k, label] of Object.entries(stageNoteFields)) {
          check(typeof b.notes[k] === "string" && b.notes[k].length <= 2000);
          const value = b.notes[k].trim();
          if (value !== (prev.stageNotes?.[n]?.[k] || "")) changed.push(label + (value ? "" : " 삭제"));
          if (value) notes[k] = value;
        }
        check(changed.length, "변경된 내용이 없습니다.");
        write(r.key, {
          ...prev,
          identity: r.identity,
          patient: r.patient,
          rev: prev.rev + 1,
          stageNotes: [0, 1, 2].map((i) => (i === n ? notes : prev.stageNotes?.[i] || {})),
          logs: [now + " · " + b.stage + "차 메모 · " + changed.join(", "), ...prev.logs],
        });
        return;
      }
      if (b.action === "link") {
        check(!courses.get(r.key)?.owner);
        check(
          r.choices?.some((x) => x.id === b.patient),
          "동일 이름의 환자를 선택하세요.",
        );
        check(
          !prev.patient || prev.patient === b.patient || !prev.logs.length,
          "상담 기록이 있는 연결은 변경할 수 없습니다.",
        );
        write(r.key, {
          ...prev,
          identity: r.identity,
          patient: b.patient,
          rev: prev.rev + 1,
        });
        return;
      }
      check(
        b.action === "save" && r.patient && r.patient === b.patient,
        "먼저 환자를 연결해 주세요.",
      );
      check(
        typeof b.note === "string" &&
          b.note.length <= 3000,
      );
      const entry = [now, b.state, b.note.trim()];
      const rec = {
        ...prev,
        patient: r.patient,
        identity: r.identity,
        rev: prev.rev + 1,
        ...contactFields(r,b),
      };
      check(!b.score, "한약 경과 점수 입력은 종료되었습니다. 페이지를 새로고침해 주세요.");
      if (b.complete) {
        const n = b.complete - 1;
        check(
          r.tasks &&
            [0, 1, 2].includes(n) &&
            r.tasks[n].date &&
            !r.tasks[n].done &&
            b.state !== "부재중",
        );

        entry.push(b.complete+"차 완료");
        if(rec.next===r.tasks[n].date)rec.next=null;
      }
      rec.logs = [entry.filter(Boolean).join(" · "), ...prev.logs];
      if(b.complete) {
        const row=courses.get(r.key);
        saveCourse({...row,tasks:row.tasks.map((t,i)=>i===b.complete-1?{...t,done:true}:t)},rec);
      } else write(r.key,rec);
    } finally {
      busy = false;
    }
  }
  const batches=require("./herb-batches").createBatches({
    db,encrypt,decrypt,inventory,check,today,valid,queue:preparationQueue,
    templates:()=>build().items.filter(x=>x.formula?.template&&!x.changed).map(x=>x.formula.source).filter(Boolean)
  });
  function preparationQueue() {
    const queue = [];
    const rows = [...courses.values()];
    if (!pendingFormulas) {
      const active = new Map();
      for (const row of rows) {
        const saved = read(row.key);
        if (inPreparation(saved?.formula)) active.set(row.key, saved);
      }
      pendingFormulas = active;
    }
    for (const [key, saved] of pendingFormulas) {
      const row = rows.find(r => r.key === key);
      const f = saved.formula;
      if (!row || row.identity !== saved.identity) continue;
      const person = getPatientById(saved.patient);
      if (!person || norm(person.name) !== norm(row.name)) continue;
      queue.push({key:row.key, version:row.version, rev:saved.rev, patient:saved.patient,
        name:row.name, chart:text(person.chartNo), brewed:row.brewed, rx:f.name, message:saved.exam?.message||"",
        grams:f.grams, items:f.items.map(x=>({...x})), checked:f.checked, updatedAt:f.updatedAt,
        ...(f.stockUsage||f.completedAt?{stockTaken:true}:{}),
        ...(f.awaitingShipment?{awaitingShipment:true,shipDate:today(),scheduledShip:row.ship,method:row.method,brewFinishedAt:f.brewFinishedAt}:{}),
        ...(isBrewing(f)?{brewing:true,brewStartedAt:f.brewStartedAt}:{}),
        preparationRev:f.preparationRev ?? f.updatedAt});
    }
    return queue.concat(batches.pending()).sort((a,b) => !!a.awaitingShipment-!!b.awaitingShipment || !!a.brewing-!!b.brewing || a.brewed.localeCompare(b.brewed) || a.updatedAt.localeCompare(b.updatedAt));
  }
  function validatePhoto(photo) {
    check(typeof photo === "string" && photo.length < 1500000 && /^data:image\/(jpeg;base64,\/9j\/|webp;base64,UklGR)[A-Za-z0-9+/]+=*$/.test(photo), "사진 형식 또는 용량을 확인하세요.");
  }
  // Keep only slot numbers and retry IDs in memory. Phone tokens never grant read access.
  const transfers = new Map();
  function photoCourse(b) {
    const r = build().items.find(x=>x.key===b.key);
    check(r?.tasks && !r.changed && r.patient && r.patient===b.patient && r.rev===b.rev && r.version===b.version,
      "처방 정보를 새로고침하세요.");
    return r;
  }
  function transfer(path,b) {
    const now = Date.now();
    for (const [token,t] of transfers) if(now >= t.expires+60000) transfers.delete(token);
    if(path === "/api/care/photoStart"){
      const {key,patient,version,rev,name,exam,registeredOn,brewed}=photoCourse(b);
      const token=randomUUID(), control=randomUUID(), expires=now+300000;
      const label=String(name||"").slice(0,1)+"○○ · "+(exam?.date||registeredOn||brewed||"");
      check(Array.isArray(b.reserved) && b.reserved.length<=20);
      transfers.set(token,{key,patient,version,rev,control,expires,label,reserved:b.reserved,uploads:new Map()});
      const addresses=Object.values(require("node:os").networkInterfaces()).flat()
        .filter(x=>!x.internal && x.family==="IPv4" && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x.address));
      return {token,control,expires,lan:addresses[0]?.address};
    }
    const t=transfers.get(b.token);
    const expired="QR이 종료되었습니다. PC에서 다시 등록을 눌러 주세요.";
    check(t,expired);
    if(path === "/api/care/photoStatus"){
      check(b.control===t.control);
      if(b.close)t.done=true;
      const slots=[...t.uploads.values()];
      const fresh=slots.slice(b.seen||0);
      const photos=fresh.length?photosFor(photoCourse(t)):{};
      return {count:slots.length,done:!!t.done || now>=t.expires,
        photos:Object.fromEntries(fresh.map(i=>[i,photos[i]]))};
    }
    check(now<t.expires && !t.done,expired);
    if(b.action==="finish")t.done=true;
    else if(b.action==="add"){
      check(typeof b.id==="string" && /^[a-f0-9]{32}$/.test(b.id));
      if(!t.uploads.has(b.id)){
        validatePhoto(b.photo);
        const r=photoCourse(t), photos=photosFor(r);
        const slot=Array.from({length:20},(_,i)=>String(i)).find(i=>!photos[i] && !t.reserved.includes(i));
        check(slot!==undefined,"사진은 처방당 20장까지 등록할 수 있습니다.");
        photos[slot]=b.photo;
        putPhotos.run(r.key,encrypt(JSON.stringify({patient:r.patient,identity:r.identity,photos})));
        t.uploads.set(b.id,slot);
      }
    } else check(b.action==="info");
    return {label:t.label,count:t.uploads.size};
  }
  // 탕전실에서 신규 등록할 때만 쓰는 환자 선택표. 전체 검색·연락처·내원 이력은 제공하지 않는다.
  const selections=new Map();
  function courseSearch(q){
    check(typeof q==="string" && q.length<=80 && norm(q),"이름 전체 또는 차트번호를 입력하세요.");
    const query=norm(q), now=Date.now();
    for(const [id,x] of selections)if(x.until<=now)selections.delete(id);
    const matches=listPatients().filter(p=>text(p.name)&&
      (text(p.chartNo)===query || (query.length>=2 && norm(p.name)===query)));
    check(matches.length<=15,"동명이인이 많습니다. 차트번호를 입력하세요.");
    return matches.map(p=>{
      if(selections.size>=500)selections.delete(selections.keys().next().value);
      const selection=randomUUID();
      selections.set(selection,{patient:p.patientId,chart:text(p.chartNo),name:text(p.name),until:now+900000});
      return {id:p.patientId,name:text(p.name),chart:text(p.chartNo),selection};
    });
  }
  async function handle(req, res, path) {
    const send = (status, obj) => {
      jsonResponse(res, status, obj);
      return true;
    };
    const open = path.startsWith("/api/herb/");
    if (open) path = path.replace("/api/herb/", "/api/care/");
    else if (!adminAccess.authorized(req))
      return send(403, { error: "관리자 로그인이 필요합니다." });
    // 비밀번호 없는 경로는 한약 처방이 있는 환자만 다룬다.
    const herbItems = () => build().items.filter(x => x.tasks);
    // 한약 화면의 연락처는 차트 연결이 확인된 한약 처방에 한정한다.
    const listed = () => {
      if (open) return {...build(), items:herbItems().map(x => ({...x, phone:herbPhone(x), choices:[]}))};
      const all = build();
      return {...all, items:all.items.map(x => x.patient ? {...x, phone:text(getPatientById(x.patient)?.phone)} : x)};
    };
    try {
      if (path === "/api/care/list" && req.method === "GET") return send(200, listed());
      if (
        req.method !== "POST" ||
        req.headers["x-care"] !== "1" ||
        req.headers["sec-fetch-site"] === "cross-site" ||
        (req.headers.origin &&
          new URL(req.headers.origin).host !== req.headers.host)
      )
        return send(403, { error: "허용되지 않은 요청입니다." });
      const b = await readJson(req);
      if (path === "/api/care/photoPatients") {
        const query=norm(b.query).slice(0,60), date=today();
        const rows=herbItems().filter(r=>r.patient && !r.changed).map(r=>({
          key:r.key,patient:r.patient,rev:r.rev,version:r.version,name:r.name,chart:r.chart,
          date:r.exam?.date||r.registeredOn||r.brewed||"",round:r.round?.number
        })).filter(r=>query ? norm(r.name).includes(query) || norm(r.chart)===query : r.date===date)
          .sort((a,b)=>b.date.localeCompare(a.date)||String(a.name).localeCompare(String(b.name),"ko"));
        return send(200,{rows:rows.slice(0,60),more:rows.length>60});
      }
      if (["/api/care/photoStart","/api/care/photoStatus","/api/care/photoUpload"].includes(path))
        return send(200,transfer(path,b));
      if (path === "/api/care/herbPhotos") {
        const r=photoCourse(b);
        const photos=Object.fromEntries(Object.entries(photosFor(r)).filter(([slot])=>photoSlot.test(slot)));
        return send(200,{photos});
      }
      if (path === "/api/care/visits") {
        check(typeof b.patient === "string" && !!b.patient);
        check(!open || herbItems().some(x => x.patient === b.patient), "한약환자만 볼 수 있습니다.");
        const patient = getPatientById(b.patient);
        check(patient, "환자를 찾을 수 없습니다.");
        const now = today();
        const visits = visitDatesOf(patient)
          .filter((d) => valid(d) && d <= now)
          .slice(-6).reverse().map((date, i) => {
            const v = patient.visitHistory?.[date] || {};
            const treatments = Array.isArray(v.treatments) ? v.treatments.map(text).filter(Boolean) : [];
            if ((v.herbalPrescription || isPrescriptionVisit(patient,date)) && !treatments.includes("한약")) {
              treatments.push("한약");
            }
            const score = v.outcome?.score;
            return {
              date, treatments, doctor: text(v.doctorName), chief: text(v.chiefComplaint),
              memo: visitMemo(patient, date, i === 0),
              score: Number.isInteger(score) && score >= 1 && score <= 5 ? score : null,
              ...(v.outcome?.patientReason === true ? { patientReason: true } : {}),
              ...(isClosedVisit(v) ? { closed: true } : {}),
            };
          });
        return send(200, {visits, memo1: text(patient.memo1),
          visitVersion: visits.length ? visitVersion(patient, visits[0].date) : null});
      }
      if(open && path==="/api/care/courseSearch")return send(200,courseSearch(b.q));
      if (path === "/api/care/search" && !open) {
        const q = norm(b.q);
        check(q.length >= 2 || /^[0-9]$/.test(q));
        return send(
          200,
          listPatients()
            .filter((p) => (q.length >= 2 && norm(p.name).includes(q)) || text(p.chartNo) === q)
            .slice(0, 30)
            .map((p) => ({
              id: p.patientId,
              name: text(p.name),
              chart: p.chartNo,
              last: visitDatesOf(p).at(-1),
            })),
        );
      }
      if (path === "/api/care/check") return send(200,{listToken,now:today()});
      if (path === "/api/care/importSheet") return send(200, await importSheet());
      if (path === "/api/care/sync") return send(200, listed());
      if (path !== "/api/care/save") return send(404, { error: "경로 오류" });
      if (open) {
        check(openActions.includes(b.action), "이 작업은 환자관리에서만 할 수 있습니다.");
        if(b.action==="createCourse" && !b.parentKey){
          const ticket=selections.get(b.selection),p=ticket&&getPatientById(ticket.patient);
          check(ticket && ticket.until>Date.now() && ticket.patient===b.patient && p &&
            text(p.name)===ticket.name && text(p.chartNo)===ticket.chart &&
            (!ticket.requestId || ticket.requestId===b.requestId),"환자를 다시 검색하고 선택하세요.");
          ticket.requestId=b.requestId;
        }else check(b.patient && herbItems().some(x => x.patient === b.patient && (b.action === "createCourse" || x.key === b.key)),
          "처방 정보를 새로고침하세요.");
      }
      const key=await change(b);
      return send(200, { ok: true, key });
    } catch (e) {
      return send(e.care ? 409 : 500, {
        error: e.care
          ? e.message
          : "처리 실패 · 새로고침 후 저장 상태를 확인하세요.",
      });
    }
  }
  // 조제 화면용 목록. 화면에 그리는 값만 고르고, 메모와 문진은 내용 대신 있는지만 보낸다. 내용은 상세정보에서 따로 조회한다.
  function herbPhone(x){
    if(!x.tasks||!x.patient||x.changed)return "";
    const p=getPatientById(x.patient);
    return p && norm(p.name)===norm(x.name)?text(p.phone):"";
  }
  function herbOverview(token) {
    const now = today(), current = listToken+"/"+now;
    if (token === current) return {token:current};
    const mark = x => x ? "메모" : "";
    const items = build().items.filter(p => p.tasks).map(p => ({
      key:p.key, patient:!!p.patient, name:p.name, chart:p.chart, phone:herbPhone(p), doc:p.doc, closed:p.closed, types:p.types,
      rx:p.rx, pack:p.pack, brewed:p.brewed, ship:p.ship, registeredOn:p.registeredOn,
      exam:{date:p.exam?.date}, logs:p.logs.slice(0,1).map(x => x.slice(0,10)),
      state:p.state, next:p.next, reactions:p.reactions, reactionReasons:p.reactionReasons,
      tasks:p.tasks.map(({date,kind,done}) => ({date,kind,done})),
      stageNotes:p.stageNotes?.map(n => n && Object.fromEntries(Object.entries(n).map(([k,v]) => [k,mark(v)]))),
      consultations:(p.consultations || []).map(c => ({id:c.id, at:c.at, kind:"상담 메모", channel:"",
        content:mark(c.content || c.channel || c.kind !== "상담 메모"), response:mark(c.response),
        score:c.score, patientReason:c.patientReason, review:c.review, followUp:c.followUp,
        folded:c.folded, resolved:c.resolved && {id:c.resolved.id, task:c.resolved.task}})),
      formula:p.formula ? (p.formula.discardedAt ? "폐기 종료" : p.formula.shippedAt ? "발송 완료" : p.formula.awaitingShipment ? "발송 대기" : p.formula.brewFinishedAt ? "탕전 완료" : isBrewing(p.formula) ? "탕전 중" : p.formula.completedAt ? "약재 담기 완료" : "조제 대기") : "",
    }));
    return {token:current, now, items};
  }
  return { handle, build, change, reload, removePatient, removeAllPatients, preparationQueue, herbOverview, herbStorage, updateHerbStorage, inventory, batches };
}
module.exports = { createCare, parse };
