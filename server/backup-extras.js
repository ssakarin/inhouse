"use strict";

const { decrypt, isEncrypted } = require("./crypto-util");
const format = "clinic-scheduled-v2";
const columns = {
  daily_clinic_metrics: ["date", "data_json", "source_file", "imported_at"],
  daily_clinic_metrics_imports: ["id", "source_file", "imported_at", "previous_json"],
  appointment_snapshots: ["date", "data_json", "source_file", "imported_at", "revision"],
  appointment_import_log: ["id", "source_file", "imported_at", "previous_json"],
  appointment_treatment_plans: ["id", "data_json"],
  appointment_settings: ["key", "value"],
  app_state: ["state_key", "data_json", "updated_at"]
};
// 한약 처방과 환자관리 기록. 사진(care_photos, care_deleted.photos)은 용량 때문에 백업하지 않는다.
// 이 표들이 없던 때 만든 파일도 복원할 수 있게, 셋이 모두 있거나 모두 없어야 한다.
const careColumns = {
  care_records: ["id", "payload"],
  care_courses: ["id", "payload"],
  care_deleted: ["id", "course", "record", "deletedAt"]
};
const careEncrypted = ["payload", "course", "record"];
const stockTables = ["herb_storage","herb_inventory","herb_movements"];

function backupColumns(tables) {
  const fields={...columns};
  if(Object.keys(careColumns).some(table => tables[table]))Object.assign(fields,careColumns);
  for(const table of stockTables)if(Object.hasOwn(tables,table))fields[table]=["id","payload"];
  return fields;
}

function scope(table) {
  return table === "app_state" ? " WHERE state_key GLOB 'handwrittenReconcile/*'" : "";
}

function hasTable(db, table) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function readExtras(db) {
  const tables = {};
  const care = Object.keys(careColumns).every(table => hasTable(db, table));
  for(const table of stockTables)if(hasTable(db,table))tables[table]=db.prepare(`SELECT id,payload FROM ${table}`).all();
  for (const [table, fields] of Object.entries(care ? { ...columns, ...careColumns } : columns)) {
    // New installations no longer create the legacy cutover table.
    if (table === "appointment_settings" && !hasTable(db, table)) {
      tables[table] = [];
      continue;
    }
    tables[table] = db.prepare(`SELECT ${fields.join(",")} FROM ${table}${scope(table)}`).all();
  }
  return tables;
}

function snapshot(db) {
  const patients = db.prepare("SELECT data_json FROM patients ORDER BY chart_no COLLATE NOCASE").all()
    .map(row => JSON.parse(decrypt(row.data_json)));
  return { format, patients, tables: readExtras(db) };
}

function validateBackup(backup) {
  if (backup?.format !== format || !backup.tables) throw new Error("Expected a v2 scheduled backup");
  if (!Array.isArray(backup.patients)) throw new Error("Missing patients");
  for (const [table, fields] of Object.entries(backupColumns(backup.tables))) {
    const rows = backup.tables[table];
    if (!Array.isArray(rows)) throw new Error("Missing table: " + table);
    for (const row of rows) {
      if (!fields.every(field => Object.hasOwn(row, field))) throw new Error("Incomplete data: " + table);
      if (table === "app_state" && !row.state_key.startsWith("handwrittenReconcile/")) throw new Error("Unexpected application state");
      for (const field of fields.filter(key => key.endsWith("_json"))) {
        const value = JSON.parse(decrypt(row[field]));
        if (table === "appointment_snapshots" && !Array.isArray(value)) throw new Error("Invalid appointments");
      }
      for (const field of fields) {
        if (careEncrypted.includes(field) && row[field] !== null) JSON.parse(decrypt(row[field]));
      }
    }
  }
}

// Keep the original encrypted DB column values, including nested import history.
function restoreExtras(db, backup, { replace = false } = {}) {
  validateBackup(backup);
  db.exec("SAVEPOINT restore_extras");
  try {
    // 사진은 파일에 없으므로 지금 있는 것을 지우지 않는다. 삭제한 처방이 복원되면 보관함의 사진도 다시 붙는다.
    if (replace && backup.tables.care_deleted) {
      db.exec("INSERT OR IGNORE INTO care_photos(course,payload) SELECT id,photos FROM care_deleted WHERE photos IS NOT NULL");
    }
    for (const [table, fields] of Object.entries(backupColumns(backup.tables))) {
      const rows = backup.tables[table];
      if (!rows.length && !replace) continue;
      if(stockTables.includes(table))db.exec(`CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY,payload TEXT NOT NULL)`);
      if (table === "appointment_settings") {
        if (!rows.length && !hasTable(db, table)) continue;
        db.exec("CREATE TABLE IF NOT EXISTS appointment_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      }
      // 새 DB에도 서버가 처음 켜질 때 적는 표시라 기존 자료로 보지 않는다.
      if (table === "care_records" && !replace) db.exec("DELETE FROM care_records WHERE id='courseMigration'");
      if (replace) {
        db.exec(`DELETE FROM ${table}${scope(table)}`);
      } else if (db.prepare(`SELECT 1 FROM ${table}${scope(table)} LIMIT 1`).get()) {
        throw new Error("Restore target is not empty: " + table);
      }
      const insert = db.prepare(`INSERT INTO ${table} (${fields.join(",")}) VALUES (${fields.map(() => "?").join(",")})`);
      for (const row of rows) {
        insert.run(...fields.map(field => row[field]));
      }
    }
    db.exec("RELEASE restore_extras");
  } catch (error) {
    db.exec("ROLLBACK TO restore_extras; RELEASE restore_extras");
    throw error;
  }
}

module.exports = { format, readExtras, restoreExtras, snapshot, validateBackup };

if (require.main === module) {
  const fs = require("node:fs");
  const { DatabaseSync } = require("node:sqlite");
  const [, , input, target] = process.argv;
  if (!input || !target || !fs.existsSync(target)) throw new Error("Usage: node server/backup-extras.js <backup.json.enc> <existing.db>");
  const raw = fs.readFileSync(input, "utf8").trim();
  if (!isEncrypted(raw)) throw new Error("Encrypted backup required");
  const backup = JSON.parse(decrypt(raw));
  const db = new DatabaseSync(target);
  try {
    restoreExtras(db, backup);
    console.log("Restored supplementary records only. Patients unchanged.");
  } finally {
    db.close();
  }
}
