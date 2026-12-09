// 환자 기록 점검 (읽기 전용): db viewer에서 안 보이거나 어긋날 수 있는 방문 기록을 찾는다.
// 진료실 서버 PC(암호 키가 있는 곳)에서 실행:  node server/check-visit-records.js
// DB는 읽기 전용으로 열고 아무것도 고치지 않는다. 출력에는 이름 대신 차트번호만 쓴다.
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

// crypto-util은 키가 없으면 새 키를 만들어 버리므로, 키가 있을 때만 불러온다.
const keyPath = process.env.CLINIC_KEY_PATH || "C:\\clinic-secret\\key.bin";
if (!process.env.CLINIC_KEY_HEX && !fs.existsSync(keyPath)) {
  console.error(`암호 키(${keyPath})가 없습니다. 진료실 서버 PC에서 실행하세요. (새 키를 만들지 않도록 여기서 멈춥니다)`);
  process.exit(1);
}
const { decrypt } = require("./crypto-util");

const dbPath = process.env.DB_PATH || path.join(__dirname, "data", "clinic.db");
const db = new DatabaseSync(dbPath, { readOnly: true });
const isDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
const AMOUNTS = ["totalFee", "claimAmount", "insuredCopay", "nonCoveredAmount"];
const findings = new Map();
const note = (kind, chartNo, detail = "") => {
  if (!findings.has(kind)) findings.set(kind, []);
  findings.get(kind).push(detail ? `${chartNo} ${detail}` : String(chartNo));
};

const records = new Map();
for (const row of db.prepare("SELECT patient_id, chart_no, data_json FROM patients").all()) {
  let record;
  try {
    record = JSON.parse(decrypt(row.data_json));
  } catch (error) {
    note("복호화·JSON 읽기 실패 (db viewer에서 안 열림)", row.chart_no, error.message);
    continue;
  }
  records.set(row.patient_id, record);
  const chartNo = row.chart_no;
  if (record.chartNo && String(record.chartNo) !== String(chartNo)) note("표의 차트번호와 기록 안 차트번호가 다름", chartNo, `기록=${record.chartNo}`);
  if (record.patientId && record.patientId !== row.patient_id) note("표의 환자ID와 기록 안 환자ID가 다름", chartNo);
  if (record.outcomeScores) note("예전 테스트 신호등 칸(outcomeScores) 남아 있음 — 화면에서 안 쓰임", chartNo, `${Object.keys(record.outcomeScores).length}건`);

  const history = record.visitHistory && typeof record.visitHistory === "object" ? record.visitHistory : {};
  const dates = Array.isArray(record.visitDates) ? record.visitDates.map(String) : [];
  for (const date of dates) if (!history[date]) note("visitDates에는 있는데 방문 기록(visitHistory)이 없음 — 날짜 상세가 빈칸", chartNo, date);
  for (const [date, visit] of Object.entries(history)) {
    if (!isDate(date)) { note("방문 기록 날짜 형식이 이상함", chartNo, date); continue; }
    if (!dates.includes(date)) note("방문 기록은 있는데 visitDates에 없음 — 달력·방문횟수에서 빠질 수 있음", chartNo, date);
    if (!visit || typeof visit !== "object") { note("방문 기록이 객체가 아님", chartNo, date); continue; }
    if (visit.treatments !== undefined && !Array.isArray(visit.treatments)) note("치료목록이 목록 형식이 아님 — db viewer에 안 보임", chartNo, date);
    if (Array.isArray(visit.bodyParts)) note("치료부위가 예전 목록 형식([])임", chartNo, date);
    for (const field of AMOUNTS) {
      if (visit[field] !== undefined && visit[field] !== null && visit[field] !== "" && !Number.isFinite(Number(visit[field]))) note("금액 칸에 숫자가 아닌 값", chartNo, `${date} ${field}`);
    }
    if (visit.outcome !== undefined) {
      const score = visit.outcome?.score;
      if (score !== null && ![1, 2, 3, 4, 5].includes(Number(score))) note("신호등 점수가 1~5가 아님", chartNo, date);
      else if (score !== null) note("(참고) 신호등 점수가 저장된 방문", chartNo, date);
    }
    const memoHistory = record.memo2History || {};
    if (Object.prototype.hasOwnProperty.call(visit, "memo2") && Object.prototype.hasOwnProperty.call(memoHistory, date)
      && String(visit.memo2 || "").trim() !== String(memoHistory[date] || "").trim()) {
      note("Memo2가 방문 기록과 memo2History에서 다름 — 화면마다 다르게 보일 수 있음", chartNo, date);
    }
  }
  for (const date of Object.keys(record.memo2History || {})) {
    if (isDate(date) && !history[date] && String(record.memo2History[date] || "").trim()) note("방문 기록 없는 날짜에 Memo2만 있음 — db viewer에서 안 보임", chartNo, date);
  }
}

// 날짜별 환자 목록(patient_visits 표)과 환자 기록이 맞는지
for (const row of db.prepare("SELECT patient_id, chart_no, visit_date FROM patient_visits").all()) {
  const record = records.get(row.patient_id);
  if (!record) { note("날짜별 목록에는 있는데 환자 기록이 없음", row.chart_no, row.visit_date); continue; }
  if (!record.visitHistory?.[row.visit_date]) note("날짜별 목록에는 있는데 그 환자 방문 기록에는 그 날짜가 없음", row.chart_no, row.visit_date);
}

// 입실 중 베드에 저장된 오늘 점수(beds[번호].outcome/outcomeDate): 베드 비우기 때 방문 기록으로 옮겨진다.
const { liveVisitDate } = require("../outcome-scores");
const bedsRow = db.prepare("SELECT data_json FROM app_state WHERE state_key = 'beds'").get();
if (bedsRow) {
  let beds = {};
  try { beds = JSON.parse(decrypt(bedsRow.data_json)) || {}; } catch (error) { note("베드 상태 읽기 실패", "-", error.message); }
  for (const [bedNo, bed] of Object.entries(beds)) {
    if (!bed || bed.outcome === undefined) continue;
    const chartNo = bed.chartNo || "-";
    const score = bed.outcome?.score;
    if (score !== null && ![1, 2, 3, 4, 5].includes(Number(score))) note("베드 신호등 점수가 1~5가 아님", chartNo, `${bedNo}번`);
    else if (bed.bedCleaning) note("(참고) 청소 중 베드에 남은 점수 — 쓰이지 않음", chartNo, `${bedNo}번`);
    else if (bed.outcomeDate !== liveVisitDate(bed)) note("베드 점수 날짜가 그 베드 내원일과 다름 — 방문 기록으로 안 옮겨짐", chartNo, `${bedNo}번 ${bed.outcomeDate}`);
    else if (!records.has(bed.patientId)) note("점수가 있는 베드 환자의 환자 기록이 없음", chartNo, `${bedNo}번`);
    else note("(참고) 입실 중 베드에 저장된 오늘 점수", chartNo, `${bedNo}번 ${bed.outcomeDate} ${score ?? "지움"}`);
  }
}

console.log(`환자 ${records.size}명 점검 (${dbPath})`);
if (!findings.size) console.log("문제 없음");
for (const [kind, items] of findings) {
  console.log(`\n■ ${kind}: ${items.length}건`);
  items.slice(0, 8).forEach(item => console.log(`   - ${item}`));
  if (items.length > 8) console.log(`   … 외 ${items.length - 8}건`);
}
