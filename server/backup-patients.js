"use strict";

// Creates an encrypted full patient backup and applies a retention policy.
//
// Default policy:
// - keep all backups from the last 7 days
// - after 7 days and up to 30 days, keep the newest backup per week (Monday start)
// - after 30 days, keep the newest backup per month
// - delete backups older than 365 days
// - weekly/monthly thinning compares only the scheduled full backups; the
//   partial backups the server writes before imports, handwritten corrections
//   and deletions share this folder and are kept until 365 days
//
// Usage:
//   node server/backup-patients.js
//   node server/backup-patients.js --backup-dir "C:\backup\server"
//   node server/backup-patients.js --dry-run

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { encrypt } = require("./crypto-util");
const { snapshot } = require("./backup-extras");
const { recordBackupError } = require("./backup-status");

const ROOT_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(__dirname, "data");
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, "clinic.db");
const DEFAULT_BACKUP_DIR = process.env.CLINIC_BACKUP_DIR || "C:\\backup\\server";

const args = process.argv.slice(2);

function readArg(name, fallback = null) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1] || fallback;
}

function hasFlag(name) {
  return args.includes(name);
}

const BACKUP_DIR = path.resolve(ROOT_DIR, readArg("--backup-dir", DEFAULT_BACKUP_DIR));
const DRY_RUN = hasFlag("--dry-run");
const KEEP_ALL_DAYS = Number(readArg("--keep-all-days", "7"));
const KEEP_WEEKLY_DAYS = Number(readArg("--keep-weekly-days", "30"));
const KEEP_MONTHLY_DAYS = Number(readArg("--keep-monthly-days", "365"));
if (![KEEP_ALL_DAYS, KEEP_WEEKLY_DAYS, KEEP_MONTHLY_DAYS].every(Number.isFinite)
  || KEEP_ALL_DAYS < 0 || KEEP_WEEKLY_DAYS < KEEP_ALL_DAYS || KEEP_MONTHLY_DAYS < KEEP_WEEKLY_DAYS) {
  throw new Error("Retention days must satisfy 0 <= keep-all-days <= keep-weekly-days <= keep-monthly-days");
}

function timestampForFile(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, "-");
}

function parseTimestampFromName(name) {
  const match = name.match(/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{3}))?Z/);
  if (!match) return null;
  const [, day, hh, mm, ss, ms = "000"] = match;
  const date = new Date(`${day}T${hh}:${mm}:${ss}.${ms}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function backupTime(filePath, dirent) {
  return parseTimestampFromName(dirent.name) || fs.statSync(filePath).mtime;
}

function monthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function weekKey(date) {
  const monday = new Date(date);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  return `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, "0")}-${String(monday.getDate()).padStart(2, "0")}`;
}

function loadBackup() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    db.exec("BEGIN");
    const backup = snapshot(db);
    db.exec("COMMIT");
    return backup;
  } finally {
    db.close();
  }
}

function writeBackup(records) {
  const filename = `patients-scheduled-${timestampForFile()}.json.enc`;
  const filePath = path.join(BACKUP_DIR, filename);
  const body = encrypt(JSON.stringify(records));
  if (!DRY_RUN) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const temp = filePath + "." + process.pid + ".tmp";
    try {
      fs.writeFileSync(temp, body, { flag: "wx", flush: true });
      fs.renameSync(temp, filePath);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  return { filePath, filename, bytes: Buffer.byteLength(body, "utf8") };
}

function listBackupFiles() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR, { withFileTypes: true })
    .filter(dirent => dirent.isFile() && /^patients-.*\.json\.enc$/i.test(dirent.name))
    .map(dirent => {
      const filePath = path.join(BACKUP_DIR, dirent.name);
      return { filePath, name: dirent.name, time: backupTime(filePath, dirent), size: fs.statSync(filePath).size };
    })
    .sort((a, b) => b.time - a.time);
}

function isScheduledFullBackup(name) {
  return /^patients-scheduled-.*\.json\.enc$/i.test(name);
}

function pruneBackups() {
  const now = Date.now();
  const keepAllMs = KEEP_ALL_DAYS * 24 * 60 * 60 * 1000;
  const keepWeeklyMs = KEEP_WEEKLY_DAYS * 24 * 60 * 60 * 1000;
  const keepMonthlyMs = KEEP_MONTHLY_DAYS * 24 * 60 * 60 * 1000;
  const files = listBackupFiles();
  const newestByMonth = new Map();
  const newestByWeek = new Map();
  const deletes = [];

  for (const file of files) {
    const ageMs = now - file.time.getTime();
    if (ageMs <= keepAllMs) continue;
    if (ageMs > keepMonthlyMs) {
      deletes.push({ ...file, reason: "older-than-retention" });
      continue;
    }
    if (!isScheduledFullBackup(file.name)) continue;
    if (ageMs <= keepWeeklyMs) {
      const key = weekKey(file.time);
      if (!newestByWeek.has(key)) {
        newestByWeek.set(key, file);
        continue;
      }
      deletes.push({ ...file, reason: `extra-weekly-${key}` });
      continue;
    }
    const key = monthKey(file.time);
    if (!newestByMonth.has(key)) {
      newestByMonth.set(key, file);
      continue;
    }
    deletes.push({ ...file, reason: `extra-monthly-${key}` });
  }

  for (const file of deletes) {
    if (!DRY_RUN) fs.unlinkSync(file.filePath);
  }

  return { scanned: files.length, deleted: deletes.length, deletes };
}

function formatMb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// 파일을 만든 뒤 옛 백업 정리에서 난 오류는 백업 실패로 알리지 않는다.
let written = false;

function main() {
  const records = loadBackup();
  const backup = writeBackup(records);
  written = true;
  const prune = hasFlag("--no-prune") ? { scanned: 0, deleted: 0, deletes: [] } : pruneBackups();

  console.log(`[backup] patients=${records.patients.length}`);
  console.log("[backup] " + Object.entries(records.tables).map(([name, rows]) => name + "=" + rows.length).join(" "));
  console.log(`[backup] file=${backup.filePath}`);
  console.log(`[backup] size=${formatMb(backup.bytes)}`);
  console.log(`[backup] retention scanned=${prune.scanned} deleted=${prune.deleted}${DRY_RUN ? " dry-run" : ""}`);
  for (const item of prune.deletes.slice(0, 20)) {
    console.log(`[backup] ${DRY_RUN ? "would delete" : "deleted"} ${item.name} (${item.reason})`);
  }
  if (prune.deletes.length > 20) {
    console.log(`[backup] ... ${prune.deletes.length - 20} more`);
  }
}

try {
  main();
} catch (error) {
  console.error(`[backup] FAILED: ${error?.stack || error}`);
  if (!written && !DRY_RUN) {
    try { recordBackupError(path.dirname(DB_PATH), error); }
    catch (recordError) { console.error(`[backup] could not record failure: ${recordError?.message}`); }
  }
  process.exit(1);
}
