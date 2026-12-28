const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { readExtras, restoreExtras } = require("./backup-extras");

test("scheduled backup restores selected tables only and rolls back on conflict", t => {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "clinic-test-"));
  const file = path.join(dir, "test.db");
  const db = new DatabaseSync(file);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const schema = `
    CREATE TABLE patients(chart_no, data_json);
    CREATE TABLE app_state(state_key PRIMARY KEY, data_json, updated_at);
    CREATE TABLE daily_clinic_metrics(date, data_json, source_file, imported_at);
    CREATE TABLE daily_clinic_metrics_imports(id, source_file, imported_at, previous_json);
    CREATE TABLE appointment_snapshots(date, data_json, source_file, imported_at, revision);
    CREATE TABLE appointment_import_log(id, source_file, imported_at, previous_json);
    CREATE TABLE appointment_treatment_plans(id, data_json);`;
  db.exec(schema + `
    INSERT INTO patients VALUES ('1','{"chartNo":"1"}');
    INSERT INTO daily_clinic_metrics VALUES ('d','{}','f','t');
    INSERT INTO daily_clinic_metrics_imports VALUES (1,'f','t','[]');
    INSERT INTO appointment_snapshots VALUES ('d','[]','f','t',4);
    INSERT INTO appointment_import_log VALUES (2,'f','t','[]');
    INSERT INTO appointment_treatment_plans VALUES ('a','{"chuna":true}');
    INSERT INTO app_state VALUES ('settings/test','{}','t'),('handwrittenReconcile/d','{}','t');`);
  const env = { ...process.env, DB_PATH: file, CLINIC_KEY_HEX: randomBytes(32).toString("hex") };
  const run = (script, ...args) => execFileSync(process.execPath, [path.join(__dirname, script), ...args], { env, encoding: "utf8" });
  run("backup-patients.js", "--backup-dir", dir, "--dry-run");
  assert.equal(fs.readdirSync(dir).length, 1);
  run("backup-patients.js", "--backup-dir", dir);
  const backup = path.join(dir, fs.readdirSync(dir).find(n => n.endsWith(".enc")));
  assert.ok(fs.readFileSync(backup, "utf8").startsWith("enc:v1:"));
  const data = JSON.parse(run("decrypt-backup.js", backup));
  assert.deepEqual(data.patients, [{ chartNo: "1" }]);
  assert.deepEqual(data.tables.app_state.map(r => r.state_key), ["handwrittenReconcile/d"]);
  const target = new DatabaseSync(":memory:");
  t.after(() => target.close());
  target.exec(schema + "INSERT INTO appointment_snapshots VALUES ('d','[]','f','t',8)");
  assert.throws(() => restoreExtras(target, data), /not empty/);
  assert.equal(target.prepare("SELECT * FROM daily_clinic_metrics").get(), undefined);
  target.exec("DELETE FROM appointment_snapshots");
  restoreExtras(target, data);
  assert.deepEqual(readExtras(target), readExtras(db));
  assert.equal(target.prepare("SELECT * FROM patients").get(), undefined);
  assert.equal(Object.keys(data.tables).some(name => name.startsWith("care_")), false, "한약 표가 없는 DB도 백업된다");
});
const careSchema = `
  CREATE TABLE app_state(state_key PRIMARY KEY, data_json, updated_at);
  CREATE TABLE daily_clinic_metrics(date, data_json, source_file, imported_at);
  CREATE TABLE daily_clinic_metrics_imports(id, source_file, imported_at, previous_json);
  CREATE TABLE appointment_snapshots(date, data_json, source_file, imported_at, revision);
  CREATE TABLE appointment_import_log(id, source_file, imported_at, previous_json);
  CREATE TABLE appointment_treatment_plans(id, data_json);
  CREATE TABLE care_records(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
  CREATE TABLE care_courses(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
  CREATE TABLE care_photos(course TEXT PRIMARY KEY, payload TEXT NOT NULL);
  CREATE TABLE care_deleted(id TEXT PRIMARY KEY, course TEXT NOT NULL, record TEXT, photos TEXT, deletedAt TEXT NOT NULL);
  INSERT INTO care_records VALUES ('courseMigration','{}');`;
test("scheduled backup restores herb locations, balances and movements together", t => {
  const db = careDb(t, ["herb_storage","herb_inventory","herb_movements"].map(table =>
    `CREATE TABLE ${table}(id INTEGER PRIMARY KEY,payload TEXT NOT NULL);
     INSERT INTO ${table} VALUES(1,'{"rev":3}');`).join(""));
  const target = careDb(t);
  const tables = readExtras(db);
  assert.equal(tables.herb_inventory.length, 1);
  restoreExtras(target, { format:"clinic-scheduled-v2", patients:[], tables }, { replace:true });
  assert.deepEqual(readExtras(target), tables);
});
function careDb(t, rows = "") {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(careSchema + rows);
  return db;
}
const careRows = `
  INSERT INTO care_records VALUES ('h1','{"rev":1}'),('p1','{"rev":2}');
  INSERT INTO care_courses VALUES ('h1','{"key":"h1"}');
  INSERT INTO care_photos VALUES ('h1','{"photos":"now"}');
  INSERT INTO care_deleted VALUES ('h0','{"key":"h0"}',NULL,'{"photos":"kept"}','t');`;
test("한약 기록은 사진만 빼고 백업하며, 복원해도 지금 있는 사진은 지우지 않는다", t => {
  const db = careDb(t, careRows);
  const backup = { format: "clinic-scheduled-v2", patients: [], tables: readExtras(db) };
  assert.equal(backup.tables.care_records.length, 3);
  assert.equal(JSON.stringify(backup).includes("photos"), false);

  // 백업한 뒤 h1을 지우고 h2를 등록했다.
  db.exec(`
    INSERT INTO care_deleted SELECT c.id,c.payload,NULL,p.payload,'t2' FROM care_courses c JOIN care_photos p ON p.course=c.id;
    DELETE FROM care_photos; DELETE FROM care_courses;
    INSERT INTO care_courses VALUES ('h2','{"key":"h2"}');
    INSERT INTO care_photos VALUES ('h2','{"photos":"new"}');`);
  restoreExtras(db, backup, { replace: true });
  assert.deepEqual(readExtras(db), backup.tables);
  assert.deepEqual(db.prepare("SELECT course,payload FROM care_photos ORDER BY course").all().map(r => ({ ...r })), [
    { course: "h0", payload: '{"photos":"kept"}' },
    { course: "h1", payload: '{"photos":"now"}' },
    { course: "h2", payload: '{"photos":"new"}' }
  ]);

  // 서버를 한 번 켠 새 DB에는 추가 자료만 넣을 수 있고, 이미 한약 기록이 있으면 넣지 않는다.
  const fresh = careDb(t);
  restoreExtras(fresh, backup);
  assert.deepEqual(readExtras(fresh), backup.tables);
  assert.throws(() => restoreExtras(fresh, backup), /not empty/);
});
test("한약 기록이 없던 때의 백업은 지금 한약 기록을 지우지 않고, 일부만 있거나 깨진 백업은 거절한다", t => {
  const db = careDb(t, careRows), before = readExtras(db);
  const { care_records, care_courses, care_deleted, ...old } = before;
  const restore = tables => restoreExtras(db, { format: "clinic-scheduled-v2", patients: [], tables }, { replace: true });
  restore(old);
  assert.throws(() => restore({ ...old, care_records }), /Missing table: care_courses/);
  assert.throws(() => restore({ ...before, care_courses: [{ id: "h1", payload: "깨짐" }] }));
  assert.throws(() => restore({ ...before, care_courses: [...care_courses, ...care_courses] }), /UNIQUE/);
  assert.deepEqual(readExtras(db), before);
  assert.equal(db.prepare("SELECT count(*) AS n FROM care_photos").get().n, 1);
});
