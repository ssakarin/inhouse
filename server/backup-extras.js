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

function scope(table) {
  return table === "app_state" ? " WHERE state_key GLOB 'handwrittenReconcile/*'" : "";
}

function readExtras(db) {
  const tables = {};
  for (const [table, fields] of Object.entries(columns)) {
    // New installations no longer create the legacy cutover table.
    if (table === "appointment_settings" &&
        !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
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
  for (const [table, fields] of Object.entries(columns)) {
    const rows = backup.tables[table];
    if (!Array.isArray(rows)) throw new Error("Missing table: " + table);
    for (const row of rows) {
      if (!fields.every(field => Object.hasOwn(row, field))) throw new Error("Incomplete data: " + table);
      if (table === "app_state" && !row.state_key.startsWith("handwrittenReconcile/")) throw new Error("Unexpected application state");
      for (const field of fields.filter(key => key.endsWith("_json"))) {
        const value = JSON.parse(decrypt(row[field]));
        if (table === "appointment_snapshots" && !Array.isArray(value)) throw new Error("Invalid appointments");
      }
    }
  }
}

// Keep the original encrypted DB column values, including nested import history.
function restoreExtras(db, backup, { replace = false } = {}) {
  validateBackup(backup);
  db.exec("SAVEPOINT restore_extras");
  try {
    for (const [table, fields] of Object.entries(columns)) {
      const rows = backup.tables[table];
      if (!rows.length && !replace) continue;
      if (table === "appointment_settings") {
        if (!rows.length && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
        db.exec("CREATE TABLE IF NOT EXISTS appointment_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      }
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
