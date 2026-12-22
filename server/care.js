"use strict";
const { createHash } = require("node:crypto");
const base =
  "https://sheets.googleapis.com/v4/spreadsheets/1oh175aF-5MqCx46ejetGPzkNceQC2L3cvRpXp37epng/values/";
const url = (range) => base + encodeURIComponent("시트1!" + range);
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
// 시트는 양으로 적은 1/2, 1/3을 1월 2일, 1월 3일 날짜로 바꿔 저장하므로 분수로 되돌린다.
const amount = (x) =>
  typeof x === "number" && date(x)
    ? date(x).slice(5).split("-").map(Number).join("/")
    : text(x);
function check(ok, message = "입력 내용을 다시 확인해 주세요.") {
  if (!ok) throw Object.assign(Error(message), { care: true });
}
const stages = ["연락 예정", "연락 완료", "부재중", "원장 확인", "관리 종료"];
// 한약 복용 후 반응. 진료 때 매기는 치료 경과 점수(outcome)와는 별개로 앱에만 저장한다.
const reactionLevels = ["지움", "많이 악화", "조금 악화", "그대로", "조금 호전", "많이 호전"];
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
function createCare({
  db,
  encrypt,
  decrypt,
  googleApi,
  listPatients,
  patientValues = listPatients,
  getPatientById,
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
  const put = db.prepare(
    "INSERT OR REPLACE INTO care_records(id,payload) VALUES(?,?)",
  );
  const read = (id) => {
    const row = get.get(id);
    return row ? JSON.parse(decrypt(row.payload)) : null;
  };
  const write = (id, value) => put.run(id, encrypt(JSON.stringify(value)));
  let snapshot = read("sheet"),
    pending,
    warning = "",
    busy = false;
  async function fetchValues() {
    const result = await googleApi(
      url("A1:T") + "?valueRenderOption=UNFORMATTED_VALUE",
      { signal: AbortSignal.timeout(20000) },
    );
    return result.values || [];
  }
  async function fetchSheet() {return parse(await fetchValues())}
  // n: 0·1·2는 차수 완료 칸, "R"은 메모, "P"는 약 상담일과 종류(P:Q) 칸
  async function writeSheetCell(r,n,value) {
    const fresh=await fetchSheet(),target=fresh.rows.find(t=>t.key===r.key);
    accept(fresh);
    check(target && target.version===r.version && target.identity===r.identity,
      "원본 행이 변경됐습니다. 새로고침 후 확인하세요.");
    const current=await googleApi(url("A"+target.row+":T"+target.row)+"?valueRenderOption=UNFORMATTED_VALUE",{signal:AbortSignal.timeout(10000)});
    const row=current.values?.[0], isMemo=n==="R", isConsult=n==="P", col=isMemo ? 17 : [9,12,14][n];
    check(row && hash(row.slice(0,20))===r.version &&
      (isMemo || isConsult || (value ? [false,"",undefined].includes(row[col]) : row[col]===true)),
      "처방이나 완료 상태가 변경되어 중단했습니다.");
    verifyCoursePatient(target, fresh.rows, r.patient);
    if (isConsult) {
      check(fresh.consultColumns, "시트의 P·Q열이 약 상담일·종류가 아니어서 저장하지 않았습니다.");
      check(!text(row[15]) || date(row[15]), "시트의 약 상담일이 날짜 형식이 아닙니다. 시트에서 직접 확인해 주세요.");
      const range="P"+target.row+":Q"+target.row;
      const formulas=await googleApi(url(range)+"?valueRenderOption=FORMULA",{signal:AbortSignal.timeout(10000)});
      check(!(formulas.values?.[0] || []).some(v=>text(v).startsWith("=")),
        "시트의 약 상담 칸이 수식이라 저장하지 않았습니다. 시트에서 직접 수정해 주세요.");
      // 날짜는 시트 날짜로 해석시키고, 종류는 앞에 '를 붙여 항상 글자로 저장한다.
      const saved=await googleApi(url(range)+"?valueInputOption=USER_ENTERED&includeValuesInResponse=true&responseValueRenderOption=UNFORMATTED_VALUE",{
        method:"PUT",body:JSON.stringify({values:[[value.date,value.kind && "'"+value.kind]]}),signal:AbortSignal.timeout(15000)
      },1);
      const [savedDate="",savedKind=""]=saved.updatedData?.values?.[0] || [];
      check(saved.updatedCells===2 && date(savedDate)===value.date && text(savedKind)===value.kind,
        "시트 반영을 확인하지 못했습니다. 원본을 확인하세요.");
      target.consult=value.date;
      target.consultKind=value.kind;
      row[15]=savedDate;
      row[16]=savedKind;
      target.version=hash(row.slice(0,20));
      accept(fresh);
      return;
    }
    const cell=(isMemo ? "R" : ["J","M","O"][n])+target.row;
    const result=await googleApi(url(cell)+"?valueInputOption=RAW",{
      method:"PUT",body:JSON.stringify({values:[[value]]}),signal:AbortSignal.timeout(15000)
    },1);
    check(result.updatedCells===1,"시트 반영을 확인하지 못했습니다. 원본을 확인하세요.");
    if (isMemo) target.memo=value;
    else target.tasks[n].done=value;
    row[col]=value;
    target.version=hash(row.slice(0,20));
    accept(fresh);
  }
  function accept(s) {
    write("sheet", s);
    snapshot = s;
    warning = "";
  }
  function sync() {
    if (!pending)
      pending = fetchSheet()
        .then(accept)
        .catch((e) => {
          warning = e.care
            ? e.message
            : "시트 연결 실패 · 마지막 저장 자료를 표시합니다.";
        })
        .finally(() => {
          pending = null;
        });
    return pending;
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
  function courseMatcher(sheetRows, names) {
    const candidates = sheetRows.map((r) => {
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
      const r = sheetRows[i],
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
      if (!future.has(id)) {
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
        doc: text(v.doctorName || p.doctorName),
        last,
        chief: text(v.chiefComplaint),
        scores: scores.join(""),
        scoreReasons: recentScored.map((d) => (byPatient(d) ? "1" : "0")).join(""),
        appointment: future.get(id) || "",
        missedDate: missed.get(id) || "",
      };
      const person = { info, reasons, reasonDates, rx, dates };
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
      .prepare("SELECT * FROM care_records WHERE id!='sheet'")
      .iterate())
      saved.set(row.id, JSON.parse(decrypt(row.payload)));
    const sheetRows = snapshot?.rows || [];
    const match = courseMatcher(sheetRows, names);
    const blank = { rev: 0, state: "연락 예정", logs: [] };
    for (const [i, r] of sheetRows.entries()) {
      const { ids, row, ...sheet } = r;
      const s = saved.get(r.key);
      const { choices, changed, p } = match(i, s);
      const task = r.tasks.find((t) => t.date && !t.done);
      const state = changed ? blank : s || blank;
      items.push({
        ...blank,
        ...sheet,
        ...state,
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
    for (const [id, { info, reasons, reasonDates }] of byId) {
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
      sheetMemoEnabled:true,
      sheetConsultEnabled:true,
      patientReasonEnabled:true,
      stamp: snapshot?.stamp,
      skipped: snapshot?.skipped,
      warning,
      orphan: [...saved.keys()].filter(
        (k) => k.startsWith("h") && !sheetRows.some((r) => r.key === k),
      ).length,
    };
  }
  async function change(b) {
    check(!busy, "저장 중입니다. 잠시 후 다시 시도하세요.");
    busy = true;
    try {
      if (pending) await pending;
      const now = today();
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
      if (["check", "sheetMemo", "sheetConsult"].includes(b.action)) {
        const row = snapshot?.rows.find(x => x.key === b.key);
        check(row && row.version === b.version && typeof b.patient === "string",
          "처방이 변경되었습니다. 새로고침해 주세요.");
        const prev = read(row.key) || { rev: 0, logs: [] };
        check(prev.rev === b.rev, "다른 곳에서 변경됐습니다. 새로고침 후 다시 확인하세요.");
        // The current patient link is checked against fresh sheet data before PUT.
        const r = { ...row, patient: b.patient };
        const update = {...prev, rev:prev.rev+1, identity:r.identity, patient:r.patient};
        if (b.action === "sheetMemo") {
          check(typeof b.note === "string" && b.note.length <= 6000);
          await writeSheetCell(r,"R",b.note.trim());
        } else if (b.action === "sheetConsult") {
          const kind = text(b.kind);
          check(b.date === "" || valid(b.date));
          check(kind.length <= 60 && (b.date || !kind), "약 상담일을 먼저 입력해 주세요.");
          await writeSheetCell(r,"P",{date:b.date,kind});
        } else {
          const n = b.stage - 1;
          check([0,1,2].includes(n) && r.tasks[n].date && r.tasks[n].date === b.date &&
            typeof b.done === "boolean" && b.done !== r.tasks[n].done);
          await writeSheetCell(r,n,b.done);
          if (update.next === b.date) update.next = null;
          update.logs = [now+" · "+b.stage+"차 "+(b.done?"완료":"완료 해제")+" · "+b.date,...prev.logs];
        }
        write(r.key,update);
        return;
      }
      const r = build().items.find((x) => x.key === b.key);
      check(
        r && r.rev === b.rev && r.version === b.version,
        "다른 곳에서 변경됐습니다. 새로고침 후 다시 확인하세요.",
      );
      check(!/^[2345]+$/.test(r.types), "조회 전용 항목입니다.");
      const prev = read(r.key) || { rev: 0, logs: [] };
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
      if (b.action === "link") {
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
        stages.includes(b.state) &&
          (!b.next || valid(b.next)) &&
          typeof b.note === "string" &&
          b.note.length <= 3000,
      );
      const entry = [now, b.state, b.note.trim()];
      const rec = {
        ...prev,
        patient: r.patient,
        identity: r.identity,
        rev: prev.rev + 1,
        state: b.state,
        next: b.state === "관리 종료" ? "" : b.next || null,
      };
      if (r.tasks && rec.next === r.tasks.find((t) => !t.done && t.date)?.date)
        rec.next = null;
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
        await writeSheetCell(r,n,true);
        entry.push(b.complete+"차 완료");
        if(rec.next===r.tasks[n].date)rec.next=null;
      }
      rec.logs = [entry.filter(Boolean).join(" · "), ...prev.logs];
      write(r.key, rec);
    } finally {
      busy = false;
    }
  }
  async function handle(req, res, path) {
    const send = (status, obj) => {
      jsonResponse(res, status, obj);
      return true;
    };
    if (!adminAccess.authorized(req))
      return send(403, { error: "관리자 로그인이 필요합니다." });
    try {
      if (path === "/api/care/list" && req.method === "GET") {
        // Post-save list reads use the local snapshot. Only explicit sync pulls Sheets.
        return send(200, build());
      }
      if (
        req.method !== "POST" ||
        req.headers["x-care"] !== "1" ||
        req.headers["sec-fetch-site"] === "cross-site" ||
        (req.headers.origin &&
          new URL(req.headers.origin).host !== req.headers.host)
      )
        return send(403, { error: "허용되지 않은 요청입니다." });
      const b = await readJson(req);
      if (path === "/api/care/visits") {
        check(typeof b.patient === "string" && !!b.patient);
        const patient = getPatientById(b.patient);
        check(patient, "환자를 찾을 수 없습니다.");
        const now = today();
        const visits = visitDatesOf(patient)
          .filter((d) => valid(d) && d <= now)
          .slice(-6).reverse().map((date) => {
            const v = patient.visitHistory?.[date] || {};
            const treatments = Array.isArray(v.treatments) ? v.treatments.map(text).filter(Boolean) : [];
            if ((v.herbalPrescription || isPrescriptionVisit(patient,date)) && !treatments.includes("한약")) {
              treatments.push("한약");
            }
            const score = v.outcome?.score;
            return {
              date, treatments, doctor: text(v.doctorName), chief: text(v.chiefComplaint),
              memo: text(v.memo2 ?? patient.memo2History?.[date]),
              score: Number.isInteger(score) && score >= 1 && score <= 5 ? score : null,
              ...(v.outcome?.patientReason === true ? { patientReason: true } : {}),
            };
          });
        return send(200, {visits});
      }
      if (path === "/api/care/search") {
        const q = norm(b.q);
        check(q.length >= 2);
        return send(
          200,
          listPatients()
            .filter((p) => norm(p.name).includes(q) || text(p.chartNo) === q)
            .slice(0, 30)
            .map((p) => ({
              id: p.patientId,
              name: text(p.name),
              chart: p.chartNo,
              last: visitDatesOf(p).at(-1),
            })),
        );
      }
      if (path === "/api/care/sync") {
        check(!busy);
        await sync();
        return send(200, build());
      }
      if (path !== "/api/care/save") return send(404, { error: "경로 오류" });
      await change(b);
      return send(200, { ok: true });
    } catch (e) {
      return send(e.care ? 409 : 500, {
        error: e.care
          ? e.message
          : "처리 실패 · 새로고침 후 시트와 저장 상태를 확인하세요.",
      });
    }
  }
  return { handle, build, sync, change };
}
module.exports = { createCare, parse };
