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
});
