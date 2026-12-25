const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");

test("manual backup restores all selected data atomically, preserving local settings", async t => {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "clinic-restore-"));
  const dbPath = path.join(dir, "test.db");
  const password = randomBytes(12).toString("hex");
  process.env.CLINIC_KEY_HEX = randomBytes(32).toString("hex");
  const { encrypt, decrypt } = require("./crypto-util");
  const socket = net.createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, [path.join(__dirname, "server.js")], {
    windowsHide: true, env: { ...process.env, HOST: "127.0.0.1", PORT: String(port),
      DB_PATH: dbPath, CLINIC_BACKUP_DIR: dir, SLACK_BACKUP_DIR: dir, LOCALAPPDATA: dir,
      CLINIC_DELETE_PASSWORD: password, CLINIC_REQUIRE_LOGIN: "0" }
  });
  let db;
  t.after(async () => {
    db?.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let cookie = "";
  const api = (route, body) => fetch("http://127.0.0.1:" + port + "/api/" + route, {
    method: body === undefined ? "GET" : "POST", headers: { cookie },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
  let login;
  for (let i = 0; i < 100 && !login; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    login = await api("admin-access/login", { password }).catch(() => null);
  }
  assert.equal(login?.status, 200);
  cookie = login.headers.get("set-cookie").split(";")[0];
  db = new DatabaseSync(dbPath);
  const preview = async raw => (await api("import/clinic-preview", raw)).json();
  const apply = token => api("import/clinic-apply", { token, password });
  const patient = { chartNo: "8", patientId: "8", visitDates: ["2026-12-19"] };
  const old = await preview(encrypt(JSON.stringify([patient])));
  assert.equal(old.full, false);
  assert.equal((await apply(old.token)).status, 200);
  db.exec(`
    INSERT INTO appointment_snapshots VALUES ('2026-12-25','[]','test','t',1);
    INSERT INTO daily_clinic_metrics VALUES ('2026-12-19','{}','test','t');
    INSERT INTO app_state VALUES ('handwrittenReconcile/2026-12-19','{}','t');
  `);
  const raw = await (await api("export/patients")).text();
  const backup = JSON.parse(decrypt(raw));
  assert.equal(backup.tables.app_state.length, 1);
  db.exec(`
    UPDATE appointment_snapshots SET date='2026-12-11';
    DELETE FROM daily_clinic_metrics;
    INSERT INTO app_state VALUES ('settings/test','true','t');
  `);
  const last = () => db.prepare("SELECT MAX(date) AS d FROM appointment_snapshots").get().d;
  const bad = await preview(encrypt(JSON.stringify({ ...backup, patients: [patient, patient] })));
  assert.equal((await apply(bad.token)).ok, false);
  assert.equal(last(), "2026-12-11");
  assert.equal(db.prepare("SELECT count(*) AS n FROM patients").get().n, 1);
  const check = await preview(raw);
  assert.equal(check.currentLast, "2026-12-11");
  assert.equal(check.lastAppointment, "2026-12-25");
  assert.equal((await api("import/clinic-apply", { token: check.token, password: "wrong" })).status, 403);
  assert.equal(last(), "2026-12-11");
  assert.equal((await apply(check.token)).status, 200);
  assert.equal(last(), "2026-12-25");
  assert.equal(db.prepare("SELECT date FROM daily_clinic_metrics").get().date, "2026-12-19");
  assert.equal(db.prepare("SELECT visit_date FROM patient_visits").get().visit_date, "2026-12-19");
  assert.equal(db.prepare("SELECT data_json FROM app_state WHERE state_key='settings/test'").get().data_json, "true");
  assert.equal((await apply(check.token)).status, 409);
  const safety = fs.readdirSync(dir).find(name => name.startsWith("patients-before-clinic-restore-"));
  assert.equal(JSON.parse(decrypt(fs.readFileSync(path.join(dir, safety), "utf8"))).tables.appointment_snapshots[0].date, "2026-12-11");

  // 한약 처방: 백업 → 환자 삭제 → 복원하면 서버를 다시 켜지 않아도 처방, 약재, 사진이 돌아온다.
  const care = async (route, body) => {
    const response = await fetch("http://127.0.0.1:" + port + "/api/" + route, {
      method: body ? "POST" : "GET", headers: { cookie, "X-Care": "1" }, body: body && JSON.stringify(body)
    });
    if (response.status !== 200) assert.fail(route + " " + body?.action + " " + await response.text());
    return response.json();
  };
  const courses = async () => (await care("care/list")).items.filter(x => x.tasks);
  const date = "2026-12-19", photo = "data:image/jpeg;base64,/9j/AAAA";
  await api("patients", { chartNo: "9", patientId: "9", name: "가상환자", visitDates: [date], visitHistory: { [date]: { treatments: ["한약"] } } });
  await care("care/save", { action: "createCourse", patient: "9", requestId: "restore-test-0001", date, rx: "일반",
    pack: "", brewed: date, ship: "", method: "", tasks: [1, 2, 3].map(() => ({ date: "", kind: "원장" })) });
  const save = async body => care("care/save", { ...(await courses())[0], ...body });
  await save({ action: "herbExam", exam: { date, kind: "일반", chief: "백업 확인" }, photos: { 0: photo } });
  await save({ action: "formula", source: "가상탕\n당귀 10g", original: "", template: false, confirmed: true });
  const [saved] = await courses();
  const herbRaw = await (await api("export/patients")).text();
  const herbBackup = JSON.parse(decrypt(herbRaw));
  assert.equal(herbBackup.tables.care_courses.length, 1);
  assert.equal(herbBackup.tables.care_photos, undefined);
  const removed = await fetch("http://127.0.0.1:" + port + "/api/patients/id/9", {
    method: "DELETE", headers: { cookie }, body: JSON.stringify({ password })
  });
  assert.equal((await removed.json()).herbCourses, 1);
  assert.equal((await courses()).length, 0);
  assert.equal((await care("preparation")).queue.length, 0);
  const herbCheck = await preview(herbRaw);
  assert.equal(herbCheck.herbs, 1);
  assert.equal((await apply(herbCheck.token)).status, 200);
  assert.deepEqual(await courses(), [saved]);
  assert.equal((await care("preparation")).queue.length, 1);
  assert.deepEqual((await care("care/herbPhotos", { ...saved })).photos, { 0: photo });

  // 한약 기록이 없던 때의 백업을 복원하면 지금 처방은 그대로 남는다.
  const { care_records, care_courses, care_deleted, ...oldTables } = herbBackup.tables;
  const oldCheck = await preview(encrypt(JSON.stringify({ ...herbBackup, tables: oldTables })));
  assert.equal(oldCheck.herbs, null);
  assert.equal((await apply(oldCheck.token)).status, 200);
  assert.deepEqual(await courses(), [saved]);

  // 전체 삭제: 처방도 지우고, 삭제 직전 자동 백업을 복원하면 사진까지 돌아온다.
  const wiped = await fetch("http://127.0.0.1:" + port + "/api/patients", {
    method: "DELETE", headers: { cookie }, body: JSON.stringify({ password })
  });
  assert.equal((await wiped.json()).herbCourses, 1);
  assert.equal((await courses()).length, 0);
  const wipedBackup = fs.readdirSync(dir).find(name => name.startsWith("patients-delete-all-"));
  const wipedCheck = await preview(fs.readFileSync(path.join(dir, wipedBackup), "utf8"));
  assert.equal((await apply(wipedCheck.token)).status, 200);
  assert.deepEqual(await courses(), [saved]);
  assert.deepEqual((await care("care/herbPhotos", { ...saved })).photos, { 0: photo });
});
