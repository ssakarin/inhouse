const http = require("node:http");
const adminAccess = require('./admin-access').createAdminAccess({
  getState:getStateValue,setState:setStateValue,readJson,jsonResponse,
  initialPassword:process.env.CLINIC_DELETE_PASSWORD || '337758',
  clearCurrent:() => {
    commitBeds({},cloneJson(getBedsState()));
    for(const key of ['patients','bedAssignmentAlerts']) {
      setStateValue(key,{});sseBroadcastState(key,{});
    }
  }
});
const fixedBedLock = require('./fixed-bed-lock').createFixedBedLock({
  getState:getStateValue, setState:setStateValue, broadcast:sseBroadcastState, readJson, jsonResponse
});
const { accumulateTreatmentChange, acknowledgeTreatmentChange } = require("./treatment-change-alerts");
const dailyMetrics = require("../daily-metrics");
const recentRevenue = require("../recent-revenue");
const googleDailyImport = require("../google-daily-import");
const handwrittenReconcile = require("../handwritten-reconcile");
const outcomeScores = require("../outcome-scores");
const appointmentImport = require("../appointment-import");
const dailyImportPreviews = new Map();
const handwrittenPreviews = new Map();
const signageState = require("./signage-state");
const { reconcileAssignmentAlerts, startInitialExamOnConfirmation } = require("./bed-assignment-alerts");
const signageTts = require("./signage-tts");
const getSignageSpeech = signageTts.createSpeechCache();
const fs = require("node:fs");
const path = require("node:path");
const { URL } = require("node:url");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { encrypt, decrypt, isEncrypted, KEY_PATH } = require("./crypto-util");
const { stampBedStageTimes } = require("./bed-stage-time");
const { computeFollowupAnalysis } = require("../followup-analysis");
const followupCache = new Map();
let followupCacheRevision = -1;
const {
  CATEGORY_KEYS: NONCOVERED_CATEGORY_KEYS,
  buildNoncoveredBreakdown,
  classifyNoncoveredVisit,
  hasPharmaPackageUsage,
  isHerbalPurchaseVisit,
  sheetCategoryKey
} = require("./noncovered-breakdown");

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 8787);
const ROOT_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(__dirname, "data");
const BACKUP_DIR = process.env.CLINIC_BACKUP_DIR || "C:\\backup\\server";
const SLACK_BACKUP_DIR = process.env.SLACK_BACKUP_DIR || "C:\\backup\\slack";
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, "clinic.db");
const DEFAULT_GOOGLE_SERVICE_ACCOUNT_FILES = [
  "C:\\3rd_visit_check\\service_account.json",
  path.join(ROOT_DIR, "..", "3rd_visit_check", "service_account.json"),
  process.env.OneDrive ? path.join(process.env.OneDrive, "문서", "3rd_visit_check", "service_account.json") : "",
  process.env.USERPROFILE ? path.join(process.env.USERPROFILE, "OneDrive", "문서", "3rd_visit_check", "service_account.json") : ""
].filter(Boolean);
const GOOGLE_SERVICE_ACCOUNT_FILE = process.env.GOOGLE_SERVICE_ACCOUNT_FILE
  || DEFAULT_GOOGLE_SERVICE_ACCOUNT_FILES.find(candidate => fs.existsSync(candidate))
  || DEFAULT_GOOGLE_SERVICE_ACCOUNT_FILES[0];
const THIRD_VISIT_SPREADSHEET_ID = process.env.THIRD_VISIT_SPREADSHEET_ID || "15gFBhgjPRiQpno5Q-LmAlB1SbvyP_VNrYTLpD7lhuy4";
const THIRD_VISIT_WORKSHEET_INDEX = Number(process.env.THIRD_VISIT_WORKSHEET_INDEX || 1);
const DAILY_METRICS_SPREADSHEET_ID = process.env.DAILY_METRICS_SPREADSHEET_ID || "1ai2Feihd-MbEzD6bTqaumJsfvRMpVJcYPiEdcCbK3CU";
const DAILY_METRICS_WORKSHEET_ID = Number(process.env.DAILY_METRICS_WORKSHEET_ID || 602390876);

// Device login is disabled by default so clinic tablets/desks can connect
// directly. Set CLINIC_REQUIRE_LOGIN=1 and CLINIC_PASSWORD to re-enable it.
const AUTH_ENABLED = process.env.CLINIC_REQUIRE_LOGIN === "1";
const LOGIN_PASSWORD = process.env.CLINIC_PASSWORD || "";
const SLACK_TOKEN = process.env.SLACK_TOKEN || "";
const ONLINE_MANAGEMENT_SLACK_CHANNEL = process.env.ONLINE_MANAGEMENT_SLACK_CHANNEL || "\uC628\uB77C\uC778\uAD00\uB9AC";
const DOCTOR1_SLACK_CHANNEL = process.env.DOCTOR1_SLACK_CHANNEL || "\uC9C4\uB8CC\uC6D0\uC7A51";
const SESSION_COOKIE = "sid";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 365; // 1 year — enter once per device

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });
fs.mkdirSync(SLACK_BACKUP_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
const stateValueCache = new Map();
let patientCache = null;
let patientChartIndex = null;
let patientDataRevision = 0;
let deskWeeklyWidgetCache = null;
db.exec(`
  PRAGMA auto_vacuum = INCREMENTAL;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA journal_size_limit = 16777216;
  CREATE TABLE IF NOT EXISTS patients (
    patient_id TEXT PRIMARY KEY,
    chart_no TEXT NOT NULL,
    name TEXT,
    phone TEXT,
    insurance_type TEXT,
    data_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS app_state (
    state_key TEXT PRIMARY KEY,
    data_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS patient_visits (
    patient_id TEXT NOT NULL,
    chart_no TEXT NOT NULL,
    visit_date TEXT NOT NULL,
    doctor_name TEXT,
    visit_type TEXT,
    chief_complaint TEXT,
    diagnosis_code TEXT,
    total_fee REAL,
    claim_amount REAL,
    insured_copay REAL,
    noncovered_amount REAL,
    PRIMARY KEY (patient_id, visit_date)
  );
  CREATE INDEX IF NOT EXISTS idx_patients_chart_no ON patients (chart_no);
  CREATE INDEX IF NOT EXISTS idx_patients_name ON patients (name);
  CREATE INDEX IF NOT EXISTS idx_patient_visits_date ON patient_visits (visit_date);
  CREATE INDEX IF NOT EXISTS idx_patient_visits_doctor ON patient_visits (doctor_name);
  CREATE INDEX IF NOT EXISTS idx_patient_visits_chart_no ON patient_visits (chart_no);
`);

const appointmentStore = require('./appointments').createStore(db, { encrypt, decrypt });
const appointmentPlans = require('./appointment-plans').createStore(db, {encrypt,decrypt,getPatientsByChartNo,appointments:appointmentStore});
const bogamSync = require('./bogam-sync');
const bogamTransport = require('./bogam-transport');
// Shared coordinator for manual requests and the booking scheduler.
// Initialized lazily, after schema/statements are ready on the first API call.
let bogamCoordinator;
function getBogamCoordinator() {
  if (bogamCoordinator) return bogamCoordinator;
  const config = bogamTransport.loadConfig(process.env.BOGAM_SYNC_CONFIG);
  bogamCoordinator = bogamSync.createCoordinator({
    enabled: config.enabled, applyEnabled: config.applyEnabled,
    initialStatus: getStateValue('bogamSyncStatus') || {},
    fetchSource: bogamTransport.createTransport(config),
    publish: status => {
      setStateValue('bogamSyncStatus', status); sseBroadcastState('bogamSyncStatus', status);
      // Separate small key so desk and reservation pages can show a warning banner.
      const health = bogamSync.bookingHealth(status);
      if (JSON.stringify(health) !== JSON.stringify(getStateValue('appointmentsSyncHealth'))) {
        setStateValue('appointmentsSyncHealth', health); sseBroadcastState('appointmentsSyncHealth', health);
      }
    },
    apply: data => {
      const importStats = {};
      const records = bogamSync.planPatients(data.visits, getPatientsByChartNo, importStats);
      const appliedAt = new Date().toISOString();
      const lastAppliedAtByScope = { ...(getBogamCoordinator().status().lastAppliedAtByScope || {}) };
      if (data.scope !== 'bookings') lastAppliedAtByScope.visits = appliedAt;
      if (data.scope !== 'visits') lastAppliedAtByScope.bookings = appliedAt;
      const stateBefore = new Map(stateValueCache);
      db.exec('BEGIN IMMEDIATE');
      try {
        records.forEach(record => savePatient(mergePatientImportRecord(record, true)));
        appointmentStore.replaceFromBogam(data.groups, appliedAt);
        const revision = { importedAt: appliedAt, revision: crypto.randomUUID() };
        setStateValue('appointmentsRevision', revision);
        // Persist success in the SAME transaction as patients and bookings.
        setStateValue('bogamSyncStatus', { ...getBogamCoordinator().status(), running: false,
          phase: 'completed', lastAppliedAt: appliedAt, lastAppliedAtByScope });
        db.exec('COMMIT');
        sseBroadcastState('appointmentsRevision', revision);
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch {}
        stateValueCache.clear();
        for (const [key, value] of stateBefore) stateValueCache.set(key, value);
        invalidatePatientCache();
        throw error;
      }
      const requestedDates = new Set(data.visits.map(row => row.date));
      const multipleVisitDays = records.reduce((n,p) => n + (p.bogamMultipleVisitDates || []).filter(date => requestedDates.has(date)).length, 0);
      return { appliedAt, lastAppliedAtByScope, scope: data.scope, patients: records.length, multipleVisitDays, ...importStats };
    }
  });
  return bogamCoordinator;
}

db.exec(`CREATE TABLE IF NOT EXISTS daily_clinic_metrics (date TEXT PRIMARY KEY, data_json TEXT NOT NULL, source_file TEXT NOT NULL, imported_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS daily_clinic_metrics_imports (id INTEGER PRIMARY KEY AUTOINCREMENT, source_file TEXT NOT NULL, imported_at TEXT NOT NULL, previous_json TEXT NOT NULL);`);
function readDailyMetrics(start, end) {
  return db.prepare("SELECT date,data_json,source_file,imported_at FROM daily_clinic_metrics WHERE date BETWEEN ? AND ? ORDER BY date").all(start,end).map(row=>({...JSON.parse(decrypt(row.data_json)),sourceFile:row.source_file,importedAt:row.imported_at}));
}
function saveDailyMetrics(rows, sourceFile, mergeExisting = false) {
  const clean=dailyMetrics.validate(rows);const stamp=new Date().toISOString();const file=String(sourceFile||"엑셀").slice(0,255);
  const previous=clean.map(row=>db.prepare("SELECT * FROM daily_clinic_metrics WHERE date=?").get(row.date)).filter(Boolean);
  const finalRows=dailyMetrics.validate(clean.map(row=>{const old=previous.find(r=>r.date===row.date);return mergeExisting&&old?googleDailyImport.merge(JSON.parse(decrypt(old.data_json)),row):row;}));
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT INTO daily_clinic_metrics_imports(source_file,imported_at,previous_json) VALUES(?,?,?)").run(file,stamp,encrypt(JSON.stringify(previous)));
    const upsert=db.prepare("INSERT INTO daily_clinic_metrics VALUES(?,?,?,?) ON CONFLICT(date) DO UPDATE SET data_json=excluded.data_json,source_file=excluded.source_file,imported_at=excluded.imported_at");
    for(const row of finalRows){upsert.run(row.date,encrypt(JSON.stringify(row)),file,stamp);}
    db.exec("COMMIT");return {ok:true,days:clean.length,start:clean[0].date,end:clean.at(-1).date};
  } catch(e) {db.exec("ROLLBACK");throw e;}
}

// 1회 마이그레이션: 예전 DB(auto_vacuum=NONE)를 INCREMENTAL로 전환하면서
// VACUUM으로 단편화(빈 페이지)를 회수하고 비대해진 WAL을 잘라낸다.
// 전환된 뒤(auto_vacuum=2)에는 매 시작마다 건너뛴다 → pull + 재시작만으로 자가 정리.
try {
  const autoVacuum = db.prepare("PRAGMA auto_vacuum").get()?.auto_vacuum;
  if (autoVacuum !== 2) {
    console.log("[db] one-time maintenance: converting to incremental auto_vacuum + VACUUM...");
    const startedAt = Date.now();
    db.exec("PRAGMA auto_vacuum = INCREMENTAL; VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
    console.log(`[db] one-time VACUUM done in ${Date.now() - startedAt}ms`);
  }
} catch (error) {
  console.warn(`[db] startup maintenance failed: ${error.message}`);
}

function readMaybeEncryptedJson(raw) {
  return JSON.parse(isEncrypted(raw) ? decrypt(raw) : raw);
}

function encryptedJson(value) {
  return encrypt(JSON.stringify(value));
}

function normalizePatientName(value) {
  return normalizeSearchText(value).normalize("NFC").replace(/\s+/g, " ");
}

function makeDuplicatePatientId(chartNo, name) {
  const hash = crypto.createHash("sha1").update(`${chartNo}\0${normalizePatientName(name)}`).digest("hex").slice(0, 10);
  return `${chartNo}__${hash}`;
}

function patientIdForMigratedRow(chartNo, record = {}) {
  return normalizeSearchText(record.patientId || record.patient_id || chartNo);
}

function ensurePatientIdentitySchema() {
  const patientColumns = new Set(db.prepare("PRAGMA table_info(patients)").all().map(column => column.name));
  if (!patientColumns.has("patient_id")) {
    db.exec("ALTER TABLE patients RENAME TO patients_legacy");
    db.exec(`
      CREATE TABLE patients (
        patient_id TEXT PRIMARY KEY,
        chart_no TEXT NOT NULL,
        name TEXT,
        phone TEXT,
        insurance_type TEXT,
        data_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_patients_chart_no ON patients (chart_no);
      CREATE INDEX IF NOT EXISTS idx_patients_name ON patients (name);
    `);
    const legacyRows = db.prepare("SELECT chart_no, name, phone, data_json, updated_at FROM patients_legacy").all();
    const insert = db.prepare(`
      INSERT INTO patients (patient_id, chart_no, name, phone, insurance_type, data_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    db.exec("BEGIN");
    try {
      for (const row of legacyRows) {
        const chartNo = normalizeChartNo(row.chart_no);
        if (!chartNo) continue;
        const record = readMaybeEncryptedJson(row.data_json);
        const patientId = patientIdForMigratedRow(chartNo, record);
        const normalized = { ...record, patientId, chartNo };
        insert.run(
          patientId,
          chartNo,
          normalizeSearchText(normalized.name || row.name),
          getPatientPhone(normalized) || normalizeSearchText(row.phone),
          getPatientInsuranceType(normalized) || normalizeSearchText(row.insurance_type),
          encryptedJson(normalized),
          row.updated_at || new Date().toISOString()
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    db.exec("DROP TABLE patients_legacy");
  }

  const visitColumns = new Set(db.prepare("PRAGMA table_info(patient_visits)").all().map(column => column.name));
  if (!visitColumns.has("patient_id")) {
    db.exec("ALTER TABLE patient_visits RENAME TO patient_visits_legacy");
    db.exec(`
      CREATE TABLE patient_visits (
        patient_id TEXT NOT NULL,
        chart_no TEXT NOT NULL,
        visit_date TEXT NOT NULL,
        doctor_name TEXT,
        visit_type TEXT,
        chief_complaint TEXT,
        diagnosis_code TEXT,
        total_fee REAL,
        claim_amount REAL,
        insured_copay REAL,
        noncovered_amount REAL,
        PRIMARY KEY (patient_id, visit_date)
      );
      CREATE INDEX IF NOT EXISTS idx_patient_visits_date ON patient_visits (visit_date);
      CREATE INDEX IF NOT EXISTS idx_patient_visits_doctor ON patient_visits (doctor_name);
      CREATE INDEX IF NOT EXISTS idx_patient_visits_chart_no ON patient_visits (chart_no);
    `);
    const rows = db.prepare("SELECT chart_no, visit_date, doctor_name, visit_type, chief_complaint FROM patient_visits_legacy").all();
    const chartToPatient = new Map(db.prepare("SELECT patient_id, chart_no FROM patients").all().map(row => [normalizeChartNo(row.chart_no), row.patient_id]));
    const insert = db.prepare(`
      INSERT OR REPLACE INTO patient_visits (patient_id, chart_no, visit_date, doctor_name, visit_type, chief_complaint)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    db.exec("BEGIN");
    try {
      for (const row of rows) {
        const chartNo = normalizeChartNo(row.chart_no);
        const patientId = chartToPatient.get(chartNo);
        if (!chartNo || !patientId) continue;
        insert.run(patientId, chartNo, row.visit_date, row.doctor_name, row.visit_type, row.chief_complaint);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    db.exec("DROP TABLE patient_visits_legacy");
  }
}

ensurePatientIdentitySchema();

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_patients_chart_no ON patients (chart_no);
  CREATE INDEX IF NOT EXISTS idx_patients_name ON patients (name);
  CREATE INDEX IF NOT EXISTS idx_patient_visits_date ON patient_visits (visit_date);
  CREATE INDEX IF NOT EXISTS idx_patient_visits_doctor ON patient_visits (doctor_name);
  CREATE INDEX IF NOT EXISTS idx_patient_visits_chart_no ON patient_visits (chart_no);
`);

function ensurePatientSearchColumns() {
  const columns = new Set(db.prepare("PRAGMA table_info(patients)").all().map(column => column.name));
  if (!columns.has("patient_id")) throw new Error("patients.patient_id migration failed");
  if (!columns.has("chart_no")) db.exec("ALTER TABLE patients ADD COLUMN chart_no TEXT");
  if (!columns.has("name")) db.exec("ALTER TABLE patients ADD COLUMN name TEXT");
  if (!columns.has("phone")) db.exec("ALTER TABLE patients ADD COLUMN phone TEXT");
  if (!columns.has("insurance_type")) db.exec("ALTER TABLE patients ADD COLUMN insurance_type TEXT");
}

ensurePatientSearchColumns();

function ensurePatientVisitStatColumns() {
  const columns = new Set(db.prepare("PRAGMA table_info(patient_visits)").all().map(column => column.name));
  const definitions = {
    diagnosis_code: "TEXT",
    total_fee: "REAL",
    claim_amount: "REAL",
    insured_copay: "REAL",
    noncovered_amount: "REAL"
  };
  let changed = false;
  for (const [name, type] of Object.entries(definitions)) {
    if (columns.has(name)) continue;
    db.exec(`ALTER TABLE patient_visits ADD COLUMN ${name} ${type}`);
    changed = true;
  }
  return changed;
}

const patientVisitStatSchemaChanged = ensurePatientVisitStatColumns();

const statements = {
  listPatients: db.prepare("SELECT patient_id, data_json FROM patients ORDER BY chart_no COLLATE NOCASE, name COLLATE NOCASE, patient_id"),
  countPatients: db.prepare("SELECT COUNT(*) AS count FROM patients"),
  searchPatients: db.prepare(`
    SELECT patient_id, data_json FROM patients
    WHERE chart_no LIKE ? ESCAPE '\\'
       OR name LIKE ? ESCAPE '\\'
       OR phone LIKE ? ESCAPE '\\'
       OR insurance_type LIKE ? ESCAPE '\\'
    ORDER BY chart_no COLLATE NOCASE, name COLLATE NOCASE, patient_id
    LIMIT ?
  `),
  getPatientById: db.prepare("SELECT patient_id, data_json FROM patients WHERE patient_id = ?"),
  listPatientsByChartNo: db.prepare("SELECT patient_id, data_json FROM patients WHERE chart_no = ? ORDER BY name COLLATE NOCASE, patient_id"),
  findPatientByChartName: db.prepare("SELECT patient_id, data_json FROM patients WHERE chart_no = ? AND name = ? ORDER BY patient_id LIMIT 1"),
  upsertPatient: db.prepare(`
    INSERT INTO patients (patient_id, chart_no, name, phone, insurance_type, data_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(patient_id) DO UPDATE SET
      chart_no = excluded.chart_no,
      name = excluded.name,
      phone = excluded.phone,
      insurance_type = excluded.insurance_type,
      data_json = excluded.data_json,
      updated_at = excluded.updated_at
  `),
  deletePatient: db.prepare("DELETE FROM patients WHERE patient_id = ?"),
  deleteAllPatients: db.prepare("DELETE FROM patients"),
  deletePatientVisits: db.prepare("DELETE FROM patient_visits WHERE patient_id = ?"),
  deleteAllPatientVisits: db.prepare("DELETE FROM patient_visits"),
  upsertPatientVisit: db.prepare(`
    INSERT INTO patient_visits (
      patient_id, chart_no, visit_date, doctor_name, visit_type, chief_complaint,
      diagnosis_code, total_fee, claim_amount, insured_copay, noncovered_amount
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(patient_id, visit_date) DO UPDATE SET
      chart_no = excluded.chart_no,
      doctor_name = excluded.doctor_name,
      visit_type = excluded.visit_type,
      chief_complaint = excluded.chief_complaint,
      diagnosis_code = excluded.diagnosis_code,
      total_fee = excluded.total_fee,
      claim_amount = excluded.claim_amount,
      insured_copay = excluded.insured_copay,
      noncovered_amount = excluded.noncovered_amount
  `),
  listVisitChartNosByMonth: db.prepare(`
    SELECT
      pv.patient_id,
      pv.chart_no,
      pv.visit_date,
      pv.doctor_name,
      pv.visit_type,
      pv.chief_complaint,
      p.name,
      p.phone
    FROM patient_visits pv
    LEFT JOIN patients p ON p.patient_id = pv.patient_id
    WHERE pv.visit_date >= ? AND pv.visit_date <= ?
    ORDER BY pv.visit_date, pv.chart_no COLLATE NOCASE, p.name COLLATE NOCASE, pv.patient_id
  `),
  listVisitsAfterDate: db.prepare(`
    SELECT
      pv.patient_id,
      pv.chart_no,
      pv.visit_date,
      pv.doctor_name,
      pv.visit_type,
      pv.chief_complaint,
      p.name
    FROM patient_visits pv
    LEFT JOIN patients p ON p.patient_id = pv.patient_id
    WHERE pv.visit_date >= ?
    ORDER BY pv.visit_date, pv.chart_no COLLATE NOCASE, p.name COLLATE NOCASE, pv.patient_id
  `),
  listRecentVisitContacts: db.prepare(`
    SELECT
      pv.patient_id,
      pv.chart_no,
      p.name,
      p.phone,
      MAX(pv.visit_date) AS latest_visit_date,
      COUNT(DISTINCT pv.visit_date) AS visit_count
    FROM patient_visits pv
    INNER JOIN patients p ON p.patient_id = pv.patient_id
    WHERE pv.visit_date >= ? AND pv.visit_date <= ?
    GROUP BY pv.patient_id, pv.chart_no, p.name, p.phone
    ORDER BY latest_visit_date DESC, pv.chart_no COLLATE NOCASE, p.name COLLATE NOCASE, pv.patient_id
  `),
  getDailyGoogleSheetMetrics: db.prepare(`
    WITH target_date(value) AS (SELECT ?)
    SELECT
      COUNT(*) AS patient_count,
      COALESCE(SUM(CASE WHEN NOT EXISTS (
        SELECT 1
        FROM patient_visits previous_visit
        WHERE previous_visit.patient_id = pv.patient_id
          AND previous_visit.visit_date < pv.visit_date
      ) THEN 1 ELSE 0 END), 0) AS new_patient_count,
      COALESCE(SUM(CASE WHEN julianday(pv.visit_date) - julianday((
        SELECT MAX(previous_visit.visit_date)
        FROM patient_visits previous_visit
        WHERE previous_visit.patient_id = pv.patient_id
          AND previous_visit.visit_date < pv.visit_date
      )) > 90 THEN 1 ELSE 0 END), 0) AS reinitial_patient_count,
      COALESCE(SUM(COALESCE(pv.insured_copay, 0)), 0) AS insured_copay,
      COALESCE(SUM(CASE
        WHEN COALESCE(p.insurance_type, '') NOT LIKE '%자동차%'
         AND COALESCE(p.insurance_type, '') NOT LIKE '%자보%'
        THEN COALESCE(pv.claim_amount, 0) ELSE 0 END), 0) AS claim_amount,
      COALESCE(SUM(COALESCE(pv.noncovered_amount, 0)), 0) AS noncovered_amount,
      COALESCE(SUM(CASE
        WHEN COALESCE(p.insurance_type, '') LIKE '%자동차%'
          OR COALESCE(p.insurance_type, '') LIKE '%자보%'
        THEN COALESCE(pv.total_fee, 0) ELSE 0 END), 0) AS auto_amount
    FROM patient_visits pv
    LEFT JOIN patients p ON p.patient_id = pv.patient_id
    WHERE pv.visit_date = (SELECT value FROM target_date)
  `),
  listDailyNoncoveredVisits: db.prepare(`
    SELECT
      pv.patient_id,
      pv.visit_date,
      pv.chief_complaint,
      pv.diagnosis_code,
      pv.noncovered_amount
    FROM patient_visits pv
    WHERE pv.visit_date = ?
      AND COALESCE(pv.noncovered_amount, 0) > 0
    ORDER BY pv.patient_id
  `),
  listDailyIndicatorVisits: db.prepare(`
    SELECT
      pv.rowid AS visit_order,
      pv.patient_id,
      pv.visit_date,
      pv.chief_complaint,
      pv.diagnosis_code,
      pv.insured_copay,
      pv.claim_amount,
      pv.noncovered_amount
    FROM patient_visits pv
    WHERE pv.visit_date = ?
    ORDER BY pv.patient_id
  `),
  getVisitNoncovered: db.prepare(`
    SELECT chief_complaint, diagnosis_code, noncovered_amount
    FROM patient_visits
    WHERE patient_id = ? AND visit_date = ?
  `),
  getState: db.prepare("SELECT data_json FROM app_state WHERE state_key = ?"),
  upsertState: db.prepare(`
    INSERT INTO app_state (state_key, data_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(state_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at
  `),
  deleteState: db.prepare("DELETE FROM app_state WHERE state_key = ?"),
  deleteOldDischargedPatientStates: db.prepare("DELETE FROM app_state WHERE state_key LIKE 'dischargedPatients/%' AND state_key <> ?")
};

// One-time migration: encrypt any rows still stored as plaintext (data written
// before encryption-at-rest was enabled). Runs every startup but is a no-op once
// everything is encrypted, since isEncrypted() skips already-encrypted rows.
function migrateEncryptAtRest() {
  const patientRows = db.prepare("SELECT patient_id, chart_no, data_json FROM patients").all();
  const stateRows = db.prepare("SELECT state_key, data_json FROM app_state").all();
  const updatePatient = db.prepare("UPDATE patients SET data_json = ? WHERE patient_id = ?");
  const updateState = db.prepare("UPDATE app_state SET data_json = ? WHERE state_key = ?");
  let migrated = 0;
  db.exec("BEGIN");
  try {
    for (const row of patientRows) {
      if (!isEncrypted(row.data_json)) {
        const record = readMaybeEncryptedJson(row.data_json);
        updatePatient.run(encryptedJson({ ...record, patientId: row.patient_id, chartNo: normalizeChartNo(record.chartNo || row.chart_no) }), row.patient_id);
        migrated += 1;
      }
    }
    for (const row of stateRows) {
      if (!isEncrypted(row.data_json)) {
        updateState.run(encrypt(row.data_json), row.state_key);
        migrated += 1;
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  if (migrated) console.log(`[crypto] Encrypted ${migrated} plaintext row(s) at rest`);
}

migrateEncryptAtRest();

function backfillPatientSearchColumns() {
  const rows = db.prepare("SELECT patient_id, chart_no, name, phone, insurance_type, data_json FROM patients WHERE name IS NULL OR phone IS NULL OR insurance_type IS NULL").all();
  if (!rows.length) return;
  const update = db.prepare("UPDATE patients SET name = ?, phone = ?, insurance_type = ? WHERE patient_id = ?");
  let updated = 0;
  db.exec("BEGIN");
  try {
    for (const row of rows) {
      const record = JSON.parse(decrypt(row.data_json));
      update.run(normalizeSearchText(record.name), getPatientPhone(record), getPatientInsuranceType(record), row.patient_id);
      updated += 1;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  if (updated) console.log(`[db] Backfilled search columns for ${updated} patient row(s)`);
}

backfillPatientSearchColumns();
ensurePatientVisitIndex();
ensurePatientCache();

function normalizeChartNo(value) {
  return String(value || "").trim().replace(/\.0$/, "");
}

function assertValidChartNo(chartNo) {
  if (/^\d+$/.test(chartNo)) return;
  const error = new Error("Chart number must contain digits only.");
  error.statusCode = 400;
  error.code = "INVALID_CHART_NO";
  throw error;
}

function assertValidChartNoRecord(record) {
  if (!record || typeof record !== "object" || !Object.prototype.hasOwnProperty.call(record, "chartNo")) return;
  const chartNo = normalizeChartNo(record.chartNo);
  if (chartNo) assertValidChartNo(chartNo);
}

function assertValidChartNoCollection(records) {
  if (!records || typeof records !== "object") return;
  for (const record of Object.values(records)) assertValidChartNoRecord(record);
}

function normalizeSearchText(value) {
  return String(value || "").trim();
}

function getPatientPhone(record = {}) {
  return normalizeSearchText(record.phone || record.phoneNumber || record.tel || record.mobile || record.contact);
}

function getPatientInsuranceType(record = {}) {
  return normalizeSearchText(record.insuranceType || record.insurance_type || record["보험종별"] || record.insuranceKind || record.insuKind || record.InsuKind);
}

function escapeLike(value) {
  return String(value || "").replace(/[\\%_]/g, match => `\\${match}`);
}

function jsonResponse(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function textResponse(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

const DEFAULT_BODY_LIMIT_BYTES = 50 * 1024 * 1024;
const LARGE_BODY_LIMIT_BYTES = 10 * 1024 * 1024 * 1024;

function readBody(req, maxBytes = DEFAULT_BODY_LIMIT_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        const limitMb = Math.round(maxBytes / 1024 / 1024);
        reject(new Error(`Request body too large; limit is ${limitMb}MB`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  return raw ? JSON.parse(raw) : null;
}

function parsePatientRow(row) {
  const record = JSON.parse(decrypt(row.data_json));
  return {
    ...record,
    patientId: record.patientId || row.patient_id || record.chartNo,
    chartNo: normalizeChartNo(record.chartNo)
  };
}

function patientSort(a, b) {
  return normalizeChartNo(a.chartNo).localeCompare(normalizeChartNo(b.chartNo), "ko", { numeric: true })
    || normalizeSearchText(a.name).localeCompare(normalizeSearchText(b.name), "ko")
    || normalizeSearchText(a.patientId).localeCompare(normalizeSearchText(b.patientId), "ko");
}

function indexCachedPatient(record) {
  if (!patientCache || !patientChartIndex || !record?.patientId) return;
  const previous = patientCache.get(record.patientId);
  if (previous?.chartNo) {
    const oldChartNo = normalizeChartNo(previous.chartNo);
    const oldIds = patientChartIndex.get(oldChartNo);
    if (oldIds) {
      oldIds.delete(record.patientId);
      if (!oldIds.size) patientChartIndex.delete(oldChartNo);
    }
  }
  patientCache.set(record.patientId, record);
  const chartNo = normalizeChartNo(record.chartNo);
  if (!patientChartIndex.has(chartNo)) patientChartIndex.set(chartNo, new Set());
  patientChartIndex.get(chartNo).add(record.patientId);
  patientDataRevision += 1;
  deskWeeklyWidgetCache = null;
}

function removeCachedPatient(patientId) {
  if (!patientCache || !patientChartIndex) return;
  const normalizedId = normalizeSearchText(patientId);
  const previous = patientCache.get(normalizedId);
  if (previous?.chartNo) {
    const ids = patientChartIndex.get(normalizeChartNo(previous.chartNo));
    if (ids) {
      ids.delete(normalizedId);
      if (!ids.size) patientChartIndex.delete(normalizeChartNo(previous.chartNo));
    }
  }
  patientCache.delete(normalizedId);
  patientDataRevision += 1;
  deskWeeklyWidgetCache = null;
}

function clearPatientCache() {
  patientCache = new Map();
  patientChartIndex = new Map();
  patientDataRevision += 1;
  deskWeeklyWidgetCache = null;
}

function invalidatePatientCache() {
  patientCache = null;
  patientChartIndex = null;
  patientDataRevision += 1;
  deskWeeklyWidgetCache = null;
}

// 대량 import/삭제 후 호출: 빈 페이지를 OS로 반환(incremental_vacuum)하고
// WAL 파일을 journal_size_limit 이하로 잘라 단편화·WAL 팽창을 막는다.
function runDbMaintenance() {
  try {
    db.exec("PRAGMA incremental_vacuum;");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch (error) {
    console.warn(`[db] maintenance failed: ${error.message}`);
  }
}

function ensurePatientCache() {
  if (patientCache && patientChartIndex) return;
  patientCache = new Map();
  patientChartIndex = new Map();
  for (const row of statements.listPatients.all()) {
    indexCachedPatient(parsePatientRow(row));
  }
  console.log(`[db] Loaded ${patientCache.size} patient row(s) into memory cache`);
}

function listPatients() {
  ensurePatientCache();
  return [...patientCache.values()].sort(patientSort);
}

function listUpcomingAppointments(startDate = "", endDate = "") {
  const today = new Date();
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const start = /^\d{4}-\d{2}-\d{2}$/.test(startDate) ? startDate : todayKey;
  const end = /^\d{4}-\d{2}-\d{2}$/.test(endDate) ? endDate : todayKey;
  const byDate = new Map();
  const importedByDate = new Map(appointmentStore.list(start, end).map(group => [group.date, group]));
  const realtimePatients = Object.values(getStateValue("patients") || {}).filter(patient => patient && typeof patient === "object");
  const findRealtimeRegistration = (patient, date) => realtimePatients.find(realtime => {
    const timestamp = Number(realtime.timestamp || 0);
    if (!timestamp || ymd(new Date(timestamp)) !== date) return false;
    const patientId = normalizeSearchText(patient.patientId || "");
    const realtimePatientId = normalizeSearchText(realtime.patientId || "");
    if (patientId && realtimePatientId) return patientId === realtimePatientId;
    const chartNo = normalizeChartNo(patient.chartNo || "");
    const realtimeChartNo = normalizeChartNo(realtime.chartNo || "");
    return Boolean(chartNo && chartNo === realtimeChartNo
      && normalizeSearchText(patient.name || "") === normalizeSearchText(realtime.name || ""));
  });
  const revision = patientDataRevision;
  let index = listUpcomingAppointments.patientIndex;
  if (!index || index.revision !== revision) {
    const byIdentity = new Map();
    const legacyByDate = new Map();
    for (const patient of listPatients()) {
      const identity = JSON.stringify([normalizeChartNo(patient.chartNo), normalizePatientName(patient.name)]);
      if (!byIdentity.has(identity)) byIdentity.set(identity, []);
      byIdentity.get(identity).push(patient);
      const latestHistoryByDate = new Map();
      for (const entry of (Array.isArray(patient.appointmentHistory) ? patient.appointmentHistory : [])) {
        const date = String(entry?.confirmedDate || "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        const previous = latestHistoryByDate.get(date);
        const entryTime = Number(entry?.cancelledAt || entry?.processedAt || 0);
        const previousTime = Number(previous?.cancelledAt || previous?.processedAt || 0);
        if (!previous || entryTime >= previousTime) latestHistoryByDate.set(date, entry);
      }
      const historyDates = [...latestHistoryByDate.entries()]
        .filter(([, entry]) => !["deleted", "cancelled", "declined"].includes(String(entry?.result || "").toLowerCase()))
        .map(([date]) => date);
      const dates = [...new Set([
        ...(Array.isArray(patient.appointmentDates) ? patient.appointmentDates : []),
        patient.appointmentDate || "", ...historyDates
      ].map(value => String(value || "").trim()).filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value)))];
      for (const date of dates) {
        if (!legacyByDate.has(date)) legacyByDate.set(date, []);
        legacyByDate.get(date).push(patient);
      }
    }
    index = { revision, byIdentity, legacyByDate };
    listUpcomingAppointments.patientIndex = index;
  }
  const { byIdentity, legacyByDate } = index;
  for (const [date, patients] of legacyByDate) {
    if (date < start || date > end || importedByDate.has(date)) continue;
    for (const patient of patients) {
      if (!byDate.has(date)) byDate.set(date, []);
      const visited = Object.prototype.hasOwnProperty.call(patient.visitHistory || {}, date)
        || (patient.visitDates || []).includes(date);
      const visitTimestamp = Number(patient.visitHistory?.[date]?.timestamp || 0);
      const realtimeRegistration = findRealtimeRegistration(patient, date);
      const registeredAt = Number(realtimeRegistration?.timestamp || 0);
      byDate.get(date).push({
        patientId: patient.patientId || "",
        chartNo: patient.chartNo || "",
        name: patient.name || "환자",
        phone: getPatientPhone(patient),
        doctorId: realtimeRegistration?.doctorId || patient.doctorId || "",
        doctorName: realtimeRegistration?.doctorName || patient.doctorName || "",
        confirmedAt: patient.appointmentConfirmedAt || null,
        visited,
        visitedAt: visitTimestamp || null,
        registered: Boolean(realtimeRegistration),
        registeredAt: registeredAt || null,
        attended: visited || Boolean(realtimeRegistration)
      });
    }
  }
  for (const [date, snapshot] of importedByDate) {
    const patients = appointmentImport.patientsOf(snapshot.entries).map(booking => {
      const matches = byIdentity.get(JSON.stringify([booking.chartNo, normalizePatientName(booking.name)])) || [];
      const patient = matches.length === 1 ? matches[0] : null;
      const registration = findRealtimeRegistration({ ...booking, patientId: patient?.patientId || '' }, date);
      const visited = Boolean(patient && (Object.prototype.hasOwnProperty.call(patient.visitHistory || {}, date)
        || (patient.visitDates || []).includes(date)));
      return { ...booking, patientId: patient?.patientId || '', doctorId: '',
        matchStatus: patient ? 'matched' : matches.length > 1 ? 'ambiguous' : 'unmatched',
        visited, visitedAt: Number(patient?.visitHistory?.[date]?.timestamp || 0) || null,
        registered: Boolean(registration), registeredAt: Number(registration?.timestamp || 0) || null,
        attended: visited || Boolean(registration) };
    });
    byDate.set(date, patients);
  }
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, patients]) => ({
    date,
    source: importedByDate.has(date) ? 'donguibogam' : 'legacy',
    importedAt: importedByDate.get(date)?.importedAt || null,
    sourceFile: importedByDate.get(date)?.sourceFile || '',
    count: patients.length,
    visitedCount: patients.filter(patient => patient.attended).length,
    patients: importedByDate.has(date) ? patients : patients.sort(patientSort)
  }));
}

function countPatients() {
  if (patientCache) return patientCache.size;
  return Number(statements.countPatients.get()?.count || 0);
}

function searchPatients(query, limit = 50) {
  const q = normalizeSearchText(query);
  if (!q) return [];
  const safeLimit = Math.max(1, Math.min(100, Number(limit || 50)));
  ensurePatientCache();
  return [...patientCache.values()]
    .filter(record =>
      normalizeChartNo(record.chartNo).includes(q)
      || normalizeSearchText(record.name).includes(q)
      || getPatientPhone(record).includes(q)
      || getPatientInsuranceType(record).includes(q)
    )
    .sort(patientSort)
    .slice(0, safeLimit);
}

function randomPatients(limit = 10, excludeChartNos = []) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit || 10)));
  const excluded = new Set((excludeChartNos || []).map(normalizeChartNo).filter(Boolean));
  ensurePatientCache();
  const candidates = [];
  for (const record of patientCache.values()) {
    const chartNo = normalizeChartNo(record.chartNo);
    if (!record?.name || !chartNo || excluded.has(chartNo)) continue;
    candidates.push(record);
  }
  const source = candidates.length
    ? candidates
    : [...patientCache.values()].filter(record => record?.name && normalizeChartNo(record.chartNo));
  const count = Math.min(safeLimit, source.length);
  for (let i = 0; i < count; i += 1) {
    const j = i + Math.floor(Math.random() * (source.length - i));
    [source[i], source[j]] = [source[j], source[i]];
  }
  return source.slice(0, count).map(record => enrichRandomPatientRecord(record));
}

function getLocalDateKey(date = new Date()) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function latestPastVisitDateFromRecord(record = {}) {
  const today = getLocalDateKey();
  const dates = [
    ...(Array.isArray(record.visitDates) ? record.visitDates : []),
    ...Object.keys(record.visitHistory || {})
  ]
    .map(date => String(date || "").trim())
    .filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && date < today)
    .sort();
  return dates[dates.length - 1] || "";
}

function daysSinceVisitDate(dateStr) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ""));
  if (!match) return null;
  const [, yyyy, mm, dd] = match;
  const visitDate = new Date(Number(yyyy), Number(mm) - 1, Number(dd));
  if (Number.isNaN(visitDate.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  visitDate.setHours(0, 0, 0, 0);
  const elapsedDays = Math.floor((today - visitDate) / 86400000);
  return Number.isFinite(elapsedDays) && elapsedDays >= 0 ? elapsedDays : null;
}

function getVisitTypeByLatestVisitDate(record = {}) {
  const latestVisitDate = latestPastVisitDateFromRecord(record);
  const elapsedDays = daysSinceVisitDate(latestVisitDate);
  return elapsedDays === null || elapsedDays > 90 ? "초진" : "재진";
}

function enrichRandomPatientRecord(record = {}) {
  const lastVisitDate = latestPastVisitDateFromRecord(record);
  return {
    ...record,
    lastVisitDate,
    visitType: getVisitTypeByLatestVisitDate(record)
  };
}

function visitEntriesFromRecord(record = {}) {
  const dates = Array.isArray(record.visitDates) ? record.visitDates.map(String) : [];
  Object.keys(record.visitHistory || {}).forEach(date => dates.push(String(date)));
  return [...new Set(dates.filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)))]
    .sort()
    .map(date => {
      const entry = record.visitHistory?.[date] || {};
      return {
        date,
        doctorName: normalizeSearchText(entry.doctorName || record.doctorName),
        visitType: normalizeSearchText(entry.visitType || record.visitType),
        chiefComplaint: normalizeSearchText(entry.chiefComplaint || record.chiefComplaint),
        diagnosisCode: normalizeSearchText(entry.diagnosisCode),
        totalFee: normalizeVisitStatAmount(entry.totalFee),
        claimAmount: normalizeVisitStatAmount(entry.claimAmount),
        insuredCopay: normalizeVisitStatAmount(entry.insuredCopay),
        nonCoveredAmount: normalizeVisitStatAmount(entry.nonCoveredAmount)
      };
    });
}

function normalizeVisitStatAmount(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function syncPatientVisitIndex(record = {}) {
  const chartNo = normalizeChartNo(record?.chartNo);
  const patientId = normalizeSearchText(record?.patientId || chartNo);
  if (!chartNo || !patientId) return;
  statements.deletePatientVisits.run(patientId);
  for (const entry of visitEntriesFromRecord(record)) {
    statements.upsertPatientVisit.run(
      patientId,
      chartNo,
      entry.date,
      entry.doctorName,
      entry.visitType,
      entry.chiefComplaint,
      entry.diagnosisCode,
      entry.totalFee,
      entry.claimAmount,
      entry.insuredCopay,
      entry.nonCoveredAmount
    );
  }
}

function rebuildPatientVisitIndex() {
  const rows = statements.listPatients.all();
  statements.deleteAllPatientVisits.run();
  for (const row of rows) {
    syncPatientVisitIndex(parsePatientRow(row));
  }
  if (rows.length) console.log(`[db] Rebuilt visit index for ${rows.length} patient row(s)`);
}

function ensurePatientVisitIndex() {
  const patientCount = countPatients();
  const visitCount = Number(db.prepare("SELECT COUNT(*) AS count FROM patient_visits").get()?.count || 0);
  if (patientCount && (!visitCount || patientVisitStatSchemaChanged)) rebuildPatientVisitIndex();
}

function patientsByVisitMonth(month) {
  const normalizedMonth = String(month || "").trim();
  if (!/^\d{4}-\d{2}$/.test(normalizedMonth)) throw new Error("month must be YYYY-MM");
  const [year, rawMonth] = normalizedMonth.split("-").map(Number);
  const start = `${normalizedMonth}-01`;
  const end = `${normalizedMonth}-${String(new Date(year, rawMonth, 0).getDate()).padStart(2, "0")}`;
  const counts = {};
  const patientsById = new Map();
  for (const row of statements.listVisitChartNosByMonth.all(start, end)) {
    counts[row.visit_date] = (counts[row.visit_date] || 0) + 1;
    const chartNo = normalizeChartNo(row.chart_no);
    const patientId = normalizeSearchText(row.patient_id || chartNo);
    if (!chartNo || !patientId) continue;
    const fullRecord = getPatientById(patientId) || {};
    const fullVisit = fullRecord.visitHistory?.[row.visit_date] || {};
    const patient = patientsById.get(patientId) || {
      patientId,
      chartNo,
      name: row.name || fullRecord.name || "",
      phone: row.phone || getPatientPhone(fullRecord) || "",
      age: fullRecord.age || "",
      gender: fullRecord.gender || "",
      visitDates: [],
      visitHistory: {}
    };
    if (!patient.visitDates.includes(row.visit_date)) patient.visitDates.push(row.visit_date);
    patient.visitHistory[row.visit_date] = {
      doctorName: row.doctor_name || "",
      visitType: row.visit_type || "",
      chiefComplaint: row.chief_complaint || "",
      ...(Number(fullVisit.timestamp || 0) ? { timestamp: Number(fullVisit.timestamp) } : {}),
      nurseId: fullVisit.nurseId || "",
      nurseName: fullVisit.nurseName || "",
      ...(fullVisit.outcome ? { outcome: fullVisit.outcome } : {})
    };
    patientsById.set(patientId, patient);
  }
  const records = [...patientsById.values()];
  records.sort((a, b) => normalizeChartNo(a.chartNo).localeCompare(normalizeChartNo(b.chartNo), "ko", { numeric: true }));
  return { month: normalizedMonth, counts, patients: records };
}

function ymd(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function recentVisitContactsReport(months = 6) {
  const normalizedMonths = Math.max(1, Math.min(24, Number.parseInt(months, 10) || 6));
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const targetMonthIndex = today.getFullYear() * 12 + today.getMonth() - normalizedMonths;
  const targetYear = Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const targetDay = Math.min(today.getDate(), new Date(targetYear, targetMonth + 1, 0).getDate());
  const startDate = new Date(targetYear, targetMonth, targetDay);
  const start = ymd(startDate);
  const end = ymd(today);
  const patients = statements.listRecentVisitContacts.all(start, end).map(row => ({
    patientId: row.patient_id || "",
    chartNo: normalizeChartNo(row.chart_no),
    name: row.name || "",
    phone: row.phone || "",
    latestVisitDate: row.latest_visit_date || "",
    visitCount: Number(row.visit_count || 0)
  }));
  return { months: normalizedMonths, start, end, patients };
}

const PACKAGE_REPORT_LABELS = {
  p6: "약침 6",
  p13: "약침 13",
  "p초음파6": "초음파약침 6",
  "p초음파13": "초음파약침 13",
  "p자하거": "약침(자하거)",
  "p라인": "약침(라인)"
};

function isValidReportDate(value) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00`);
  return !Number.isNaN(date.getTime()) && ymd(date) === text;
}

function reportDateRange(period = "week", requestedStart = "", requestedEnd = "") {
  const customStart = String(requestedStart || "").trim();
  const customEnd = String(requestedEnd || "").trim();
  if (customStart || customEnd) {
    if (!isValidReportDate(customStart) || !isValidReportDate(customEnd)) throw new Error("start and end must be YYYY-MM-DD");
    if (customStart > customEnd) throw new Error("start must be on or before end");
    return { period: "custom", start: customStart, end: customEnd };
  }
  const normalizedPeriod = period === "month" ? "month" : "week";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let startDate;
  if (normalizedPeriod === "month") {
    const targetMonthIndex = today.getFullYear() * 12 + today.getMonth() - 1;
    const targetYear = Math.floor(targetMonthIndex / 12);
    const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
    const targetDay = Math.min(today.getDate(), new Date(targetYear, targetMonth + 1, 0).getDate());
    startDate = new Date(targetYear, targetMonth, targetDay);
  } else {
    startDate = new Date(today);
    startDate.setDate(startDate.getDate() - 6);
  }
  return { period: normalizedPeriod, start: ymd(startDate), end: ymd(today) };
}

function packageReportEntries(value, type) {
  if (Array.isArray(value)) return value.map((entry, index) => ({ id: entry?.id || String(index), ...(entry || {}) }));
  return Object.entries(value || {}).map(([id, entry]) => ({ id, ...(entry || {}) }));
}

function packageReportBalance(pkg = {}) {
  const opening = Number(pkg.openingQty || 0) || 0;
  const purchases = packageReportEntries(pkg.purchases, "purchase").reduce((sum, entry) => sum + (Number(entry.qty ?? entry.totalQty ?? 0) || 0), 0);
  const usages = packageReportEntries(pkg.usages, "usage").reduce((sum, entry) => sum + (Number(entry.qty ?? entry.totalQty ?? 0) || 0), 0);
  return Math.max(0, opening + purchases - usages);
}

function localDateTimeString(timestamp) {
  const date = new Date(Number(timestamp || 0));
  if (Number.isNaN(date.getTime())) return "";
  const pad = value => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function patientSettingsHistoryReport(period = "week", start = "", end = "") {
  const range = reportDateRange(period, start, end);
  const packageRows = [];
  const spineRows = [];
  const treatmentSummaryCounts = new Map();
  for (const patient of listPatients()) {
    const identity = {
      patientId: patient.patientId || "",
      chartNo: normalizeChartNo(patient.chartNo),
      name: patient.name || ""
    };
    const packages = patient.packages && typeof patient.packages === "object" ? patient.packages : {};
    Object.entries(packages).forEach(([key, pkg]) => {
      const currentBalance = packageReportBalance(pkg || {});
      packageReportEntries(pkg?.purchases, "purchase").forEach(entry => {
        const date = String(entry.date || "").trim();
        const qty = Number(entry.qty ?? entry.totalQty ?? 0) || 0;
        if (qty <= 0 || date < range.start || date > range.end) return;
        packageRows.push({
          ...identity,
          date,
          type: entry.kind === "bonus" ? "보너스" : "결제",
          packageName: PACKAGE_REPORT_LABELS[key] || key,
          packageKey: key,
          qty,
          currentBalance
        });
      });
      packageReportEntries(pkg?.usages, "usage").forEach(entry => {
        const date = String(entry.date || "").trim();
        const qty = Number(entry.qty ?? entry.totalQty ?? 0) || 0;
        if (qty <= 0 || date < range.start || date > range.end) return;
        packageRows.push({
          ...identity,
          date,
          type: "사용",
          packageName: PACKAGE_REPORT_LABELS[key] || key,
          packageKey: key,
          qty,
          currentBalance
        });
      });
    });

    const spine = patient.spineSettings && typeof patient.spineSettings === "object" ? patient.spineSettings : null;
    const updatedAt = Number(spine?.updatedAt || 0);
    const updatedDate = updatedAt ? ymd(new Date(updatedAt)) : "";
    if (spine && updatedDate >= range.start && updatedDate <= range.end) {
      spineRows.push({
        ...identity,
        updatedAt: localDateTimeString(updatedAt),
        cervicalLevels: Array.isArray(spine.cervicalLevels) ? spine.cervicalLevels.join(", ") : "",
        cervicalForce: spine.cervicalForce ?? "",
        cervicalCondition: spine.cervicalCondition || "",
        cervicalRotation: spine.cervicalRotation ?? "",
        lumbarLevels: Array.isArray(spine.lumbarLevels) ? spine.lumbarLevels.join(", ") : "",
        lumbarForce: spine.lumbarForce ?? "",
        lumbarCondition: spine.lumbarCondition || "",
        lumbarRotation: spine.lumbarRotation ?? ""
      });
    }

    visitDatesOf(patient).filter(date => date >= range.start && date <= range.end).forEach(date => {
      if (isPrescriptionVisit(patient, date)) return;
      const entry = getVisitRecord(patient, date);
      const treatments = Array.isArray(entry.treatments) ? entry.treatments : [];
      const doctorName = String(entry.doctorName || patient.doctorName || "").trim() || "미지정";
      const addTreatmentSummary = (category, treatmentName) => {
        const key = JSON.stringify([doctorName, category, treatmentName]);
        treatmentSummaryCounts.set(key, (treatmentSummaryCounts.get(key) || 0) + 1);
      };
      treatments.forEach(rawTreatment => {
        const treatment = String(rawTreatment || "").trim();
        if (!treatment) return;
        if (isSimpleChunaTreatment(treatment)) {
          addTreatmentSummary("추나", "단추");
        } else if (isComplexChunaTreatment(treatment)) {
          addTreatmentSummary("추나", "복추");
        } else if (isPharmaTreatment(treatment)) {
          addTreatmentSummary("약침", normalizeTreatmentStatName(treatment));
        }
      });
    });
  }
  packageRows.sort((a, b) => b.date.localeCompare(a.date) || a.chartNo.localeCompare(b.chartNo, "ko", { numeric: true }));
  spineRows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.chartNo.localeCompare(b.chartNo, "ko", { numeric: true }));
  const treatmentSummaryRows = [...treatmentSummaryCounts.entries()]
    .map(([key, count]) => {
      const [doctorName, category, treatmentName] = JSON.parse(key);
      return { doctorName, category, treatmentName, count };
    })
    .sort((a, b) => {
      const categoryOrder = { "추나": 0, "약침": 1 };
      return a.doctorName.localeCompare(b.doctorName, "ko", { numeric: true })
        || (categoryOrder[a.category] ?? 9) - (categoryOrder[b.category] ?? 9)
        || a.treatmentName.localeCompare(b.treatmentName, "ko", { numeric: true });
    });
  return { ...range, packageRows, spineRows, treatmentSummaryRows, spineHistoryMode: "latest-settings-updated-in-range" };
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

function shiftYear(dateStr, years) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ""));
  if (!match) return dateStr;
  const year = Number(match[1]) + years;
  const month = Number(match[2]);
  const day = Number(match[3]);
  const daysInTargetMonth = new Date(year, month, 0).getDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(day, daysInTargetMonth)).padStart(2, "0")}`;
}

function visitDatesOf(record = {}) {
  const dates = Array.isArray(record.visitDates) ? record.visitDates.map(String) : [];
  Object.keys(record.visitHistory || {}).forEach(date => dates.push(String(date)));
  return [...new Set(dates.filter(Boolean))].sort();
}

function isPrescriptionChiefComplaint(value) {
  const text = String(value || "").trim().replace(/\s+/g, "");
  return text === "처방" || text === "-처방-";
}

function isPrescriptionVisit(record = {}, date) {
  const history = record.visitHistory || {};
  if (Object.prototype.hasOwnProperty.call(history, date)) {
    return isPrescriptionChiefComplaint(history[date]?.chiefComplaint);
  }
  return isPrescriptionChiefComplaint(record.chiefComplaint);
}

function normalizeVisitType(value) {
  const text = String(value || "").trim().replace(/\s+/g, "");
  if (text.includes("초진")) return "초진";
  if (text.includes("재진") || text === "자보(재)") return "재진";
  return "";
}

function getVisitRecord(record = {}, date) {
  return (record.visitHistory || {})[date] || {};
}

function explicitNewVisitDatesOf(record = {}) {
  return visitDatesOf(record).filter(date => normalizeVisitType(getVisitRecord(record, date).visitType) === "초진");
}

function newVisitDatesOf(record = {}) {
  const explicitDates = explicitNewVisitDatesOf(record);
  if (explicitDates.length) return explicitDates;
  const dates = visitDatesOf(record);
  return dates.length ? [dates[0]] : [];
}

function nonPrescriptionVisitDatesOf(record = {}) {
  return visitDatesOf(record).filter(date => !isPrescriptionVisit(record, date));
}

function visitsWithinDays(dates, startDate, days, referenceDate = "") {
  const followupEnd = addDays(startDate, days - 1);
  const endDate = referenceDate && referenceDate < followupEnd ? referenceDate : followupEnd;
  return dates.filter(date => date >= startDate && date <= endDate).length;
}

function hasFullFollowupWindow(firstDate, referenceDate, days = 21) {
  return firstDate <= addDays(referenceDate, -days);
}

const DESK_WEEKLY_WIDGET_CACHE_MS = 5 * 60 * 1000;

function computeDeskWeeklyWidget(rangeDays = 14, doctor = "") {
  ensurePatientCache();
  const doctorFilter = normalizeSearchText(doctor);
  const matchesVisitDoctor = (record, date) => !doctorFilter
    || normalizeSearchText(getVisitRecord(record, date).doctorName || record.doctorName) === doctorFilter;
  const safeRangeDays = Number(rangeDays) === 7 ? 7 : 14;
  const today = getLocalDateKey();
  const currentEnd = addDays(today, -1);
  const currentStart = addDays(currentEnd, -(safeRangeDays - 1));
  const currentPatientIds = new Set();
  const currentClinicDates = new Set();
  let currentVisits = 0;
  let currentChunaVisits = 0;
  let currentNewPatients = 0;
  let currentReturningPatients = 0;
  let currentThirdVisitPatients = 0;

  const comparisonPeriodCount = 28 / safeRangeDays;
  const comparisonWeeks = Array.from({ length: comparisonPeriodCount }, (_, index) => {
    const end = addDays(currentStart, -(index * safeRangeDays + 1));
    return { start: addDays(end, -(safeRangeDays - 1)), end, patientIds: new Set(), clinicDates: new Set(), visits: 0, chunaVisits: 0, newPatients: 0, returningPatients: 0, thirdVisitPatients: 0 };
  });

  for (const record of patientCache.values()) {
    const patientId = String(record.patientId || record.chartNo || record.name || "");
    if (!patientId) continue;
    const treatmentDates = nonPrescriptionVisitDatesOf(record);
    const scopedTreatmentDates = treatmentDates.filter(date => matchesVisitDoctor(record, date));
    const currentTreatmentDates = scopedTreatmentDates.filter(date => date >= currentStart && date <= currentEnd);
    if (currentTreatmentDates.length) {
      currentPatientIds.add(patientId);
      currentVisits += currentTreatmentDates.length;
      currentTreatmentDates.forEach(date => currentClinicDates.add(date));
      currentChunaVisits += currentTreatmentDates.filter(date => {
        const treatments = Array.isArray(getVisitRecord(record, date).treatments) ? getVisitRecord(record, date).treatments : [];
        return treatments.some(raw => {
          const treatment = normalizeTreatmentStatName(raw);
          return isSimpleChunaTreatment(treatment) || isComplexChunaTreatment(treatment);
        });
      }).length;
    }
    comparisonWeeks.forEach(week => {
      const weekTreatmentDates = scopedTreatmentDates.filter(date => date >= week.start && date <= week.end);
      if (!weekTreatmentDates.length) return;
      week.patientIds.add(patientId);
      week.visits += weekTreatmentDates.length;
      week.chunaVisits += weekTreatmentDates.filter(date => {
        const treatments = Array.isArray(getVisitRecord(record, date).treatments) ? getVisitRecord(record, date).treatments : [];
        return treatments.some(raw => {
          const treatment = normalizeTreatmentStatName(raw);
          return isSimpleChunaTreatment(treatment) || isComplexChunaTreatment(treatment);
        });
      }).length;
      weekTreatmentDates.forEach(date => week.clinicDates.add(date));
    });

    for (const firstDate of newVisitDatesOf(record)) {
      if (isPrescriptionVisit(record, firstDate)) continue;
      if (!matchesVisitDoctor(record, firstDate)) continue;
      if (firstDate >= currentStart && firstDate <= currentEnd) {
        currentNewPatients += 1;
        const currentFollowupCount = treatmentDates.filter(date => date >= firstDate && date <= currentEnd).length;
        if (currentFollowupCount >= 2) currentReturningPatients += 1;
        if (currentFollowupCount >= 3) currentThirdVisitPatients += 1;
      }
      comparisonWeeks.forEach(week => {
        if (firstDate < week.start || firstDate > week.end) return;
        week.newPatients += 1;
        const comparisonFollowupCount = treatmentDates.filter(date => date >= firstDate && date <= week.end).length;
        if (comparisonFollowupCount >= 2) week.returningPatients += 1;
        if (comparisonFollowupCount >= 3) week.thirdVisitPatients += 1;
      });

    }
  }

  const currentClinicDays = Math.max(1, currentClinicDates.size);
  const comparisonClinicDays = Math.max(1, comparisonWeeks.reduce((sum, week) => sum + week.clinicDates.size, 0));
  const comparisonVisits = comparisonWeeks.reduce((sum, week) => sum + week.visits, 0);
  const comparisonChunaVisits = comparisonWeeks.reduce((sum, week) => sum + week.chunaVisits, 0);
  const comparisonNewPatients = comparisonWeeks.reduce((sum, week) => sum + week.newPatients, 0);
  const comparison = {
    start: comparisonWeeks.at(-1)?.start || "",
    end: comparisonWeeks[0]?.end || "",
    clinicDays: comparisonClinicDays,
    averagePatientsPerDay: comparisonVisits / comparisonClinicDays,
    averageChunaPerDay: comparisonChunaVisits / comparisonClinicDays,
    averageNewPatientsPerDay: comparisonNewPatients / comparisonClinicDays,
    newPatients: comparisonNewPatients,
    returningPatients: comparisonWeeks.reduce((sum, week) => sum + week.returningPatients, 0),
    thirdVisitPatients: comparisonWeeks.reduce((sum, week) => sum + week.thirdVisitPatients, 0)
  };
  comparison.returnRate = comparison.newPatients ? comparison.returningPatients / comparison.newPatients : 0;
  comparison.thirdVisitRate = comparison.newPatients ? comparison.thirdVisitPatients / comparison.newPatients : 0;
  const currentReturnRate = currentNewPatients ? currentReturningPatients / currentNewPatients : 0;
  const currentThirdVisitRate = currentNewPatients ? currentThirdVisitPatients / currentNewPatients : 0;

  return {
    generatedAt: new Date().toISOString(),
    rangeDays: safeRangeDays,
    doctor: doctorFilter,
    current: {
      start: currentStart,
      end: currentEnd,
      clinicDays: currentClinicDays,
      patients: currentPatientIds.size,
      visits: currentVisits,
      chunaVisits: currentChunaVisits,
      averagePatientsPerDay: currentVisits / currentClinicDays,
      averageChunaPerDay: currentChunaVisits / currentClinicDays,
      averageNewPatientsPerDay: currentNewPatients / currentClinicDays,
      newPatients: currentNewPatients,
      returningPatients: currentReturningPatients,
      thirdVisitPatients: currentThirdVisitPatients,
      returnRate: currentReturnRate,
      thirdVisitRate: currentThirdVisitRate,
      returnDeltaPp: (currentReturnRate - comparison.returnRate) * 100,
      thirdVisitDeltaPp: (currentThirdVisitRate - comparison.thirdVisitRate) * 100,
      patientDifference: currentVisits / currentClinicDays - comparison.averagePatientsPerDay,
      newPatientDifference: currentNewPatients / currentClinicDays - comparison.averageNewPatientsPerDay
    },
    comparison
  };
}

function getDeskWeeklyWidget(rangeDays = 14, doctor = "") {
  const now = Date.now();
  const safeRangeDays = Number(rangeDays) === 7 ? 7 : 14;
  const doctorFilter = normalizeSearchText(doctor);
  if (deskWeeklyWidgetCache
      && deskWeeklyWidgetCache.revision === patientDataRevision
      && deskWeeklyWidgetCache.rangeDays === safeRangeDays
      && deskWeeklyWidgetCache.doctor === doctorFilter
      && now - deskWeeklyWidgetCache.createdAt < DESK_WEEKLY_WIDGET_CACHE_MS) {
    return deskWeeklyWidgetCache.value;
  }
  const value = computeDeskWeeklyWidget(safeRangeDays, doctorFilter);
  deskWeeklyWidgetCache = { revision: patientDataRevision, rangeDays: safeRangeDays, doctor: doctorFilter, createdAt: now, value };
  return value;
}

function isoWeekKey(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const weekYear = d.getFullYear();
  const week1 = new Date(weekYear, 0, 4);
  const weekNo = 1 + Math.round(((d - week1) / 86400000 - 3 + ((week1.getDay() + 6) % 7)) / 7);
  return `${weekYear}${String(weekNo).padStart(2, "0")}`;
}

function periodKey(dateStr, unit = "week") {
  const d = new Date(`${dateStr}T00:00:00`);
  const year = d.getFullYear();
  const month = d.getMonth() + 1;
  if (unit === "day") return dateStr.replaceAll("-", "");
  if (unit === "month") return `${year}${String(month).padStart(2, "0")}`;
  if (unit === "quarter") return `${year}Q${Math.ceil(month / 3)}`;
  if (unit === "year") return String(year);
  return isoWeekKey(dateStr);
}

function normalizeTreatmentStatName(name) {
  const text = String(name || "").trim();
  if (text === "추나" || text === "단추") return "단순추나";
  if (text === "복추") return "복잡추나";
  return text;
}

function isSimpleChunaTreatment(name) {
  const text = String(name || "").trim();
  return text === "추나" || text === "단추" || text === "단순추나";
}

function isComplexChunaTreatment(name) {
  const text = String(name || "").trim();
  return text === "복추" || text === "복잡추나";
}

function isPharmaTreatment(name) {
  return String(name || "").trim().includes("약침");
}

function packagePurchaseDatesInRange(record = {}, start = "", end = "") {
  const packages = record.packages && typeof record.packages === "object" ? record.packages : {};
  const dates = [];
  Object.entries(packages).forEach(([key, pkg]) => {
    if (!String(key || "").startsWith("p")) return;
    const purchases = Array.isArray(pkg?.purchases) ? pkg.purchases : [];
    purchases.forEach(entry => {
      const date = String(entry?.date || "").trim();
      const qty = Number(entry?.qty ?? entry?.totalQty ?? 0) || 0;
      if (qty > 0 && date >= start && date <= end) dates.push(date);
    });
  });
  return [...new Set(dates)];
}

function hasPackagePurchaseInRange(record = {}, start = "", end = "") {
  return packagePurchaseDatesInRange(record, start, end).length > 0;
}

function createStatsTrendBucket(key) {
  return {
    key,
    visits: 0,
    coreVisits: 0,
    newPatients: 0,
    followupEligibleNewPatients: 0,
    returningPatients: 0,
    thirdVisitPatients: 0,
    chunaTotal: 0,
    simpleChunaTotal: 0,
    complexChunaTotal: 0,
    pharmaTotal: 0,
    patientIds: new Set(),
    prescriptionPatientIds: new Set(),
    chunaPatientIds: new Set(),
    pharmaPatientIds: new Set(),
    pharmaPackagePurchasePatientIds: new Set(),
    dates: new Set(),
    clinicDates: new Set()
  };
}

function getStatsTrendBucket(trendBuckets, key) {
  if (!trendBuckets[key]) trendBuckets[key] = createStatsTrendBucket(key);
  return trendBuckets[key];
}

function collectStatsDoctors() {
  return db.prepare(`
    SELECT DISTINCT doctor_name AS doctorName
    FROM patient_visits
    WHERE doctor_name IS NOT NULL AND TRIM(doctor_name) <> ''
    ORDER BY doctor_name COLLATE NOCASE
  `).all().map(row => row.doctorName);
}

function getSeoulHourFromTimestamp(timestamp) {
  const value = Number(timestamp || 0);
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const hour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul",
    hour: "2-digit",
    hourCycle: "h23"
  }).format(date));
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null;
}

function noFollowupNewPatientsFromRecords(records, docFilter = "", maxDaysAgo = 20) {
  const todayStr = ymd(new Date());
  const safeMaxDaysAgo = Math.max(7, Math.min(365, Number.parseInt(maxDaysAgo, 10) || 20));
  const targetDates = new Map(Array.from({ length: safeMaxDaysAgo - 6 }, (_, index) => safeMaxDaysAgo - index).map(daysAgo => [addDays(todayStr, -daysAgo), daysAgo]));
  const rows = [];
  for (const record of records) {
    const dates = visitDatesOf(record).filter(date => date <= todayStr);
    if (!dates.length) continue;
    for (const firstDate of newVisitDatesOf(record).filter(date => date <= todayStr)) {
      if (!targetDates.has(firstDate)) continue;
      const firstEntry = getVisitRecord(record, firstDate);
      if (isPrescriptionVisit(record, firstDate)) continue;
      const doctorName = normalizeSearchText(firstEntry.doctorName || record.doctorName);
      if (docFilter && doctorName !== docFilter) continue;
      if (dates.some(date => date > firstDate && date <= todayStr)) continue;
      const visit = statements.getVisitNoncovered.get(record.patientId || "", firstDate) || {};
      if (isHerbalPurchaseVisit({ patient: record, visit, date: firstDate })) continue;
      rows.push({
        chartNo: record.chartNo || "",
        name: record.name || "",
        firstDate,
        daysAgo: targetDates.get(firstDate),
        doctorName,
        age: record.age || "",
        gender: record.gender || "",
        phone: getPatientPhone(record)
      });
    }
  }
  return rows.sort((a, b) => b.daysAgo - a.daysAgo || String(a.chartNo).localeCompare(String(b.chartNo), "ko", { numeric: true }));
}

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function attachOnlineManagementMatches(rows = [], messages = []) {
  const texts = messages.map(message => String(message?.text || "")).filter(Boolean);
  return rows.map(row => {
    const name = normalizeSearchText(row.name);
    if (!name) return row;
    const codeToken = "(?:[12]00-\\d+|[dDeE]?\\d+)";
    const pattern = new RegExp(`^\\s*${escapeRegExp(name)}(?:님)?\\s*[:：]?\\s*(${codeToken})(?:\\s*[,，\\s]+\\s*(${codeToken}))?(?![\\d-])`, "i");
    const matches = [];
    for (const text of texts) {
      for (const line of text.split(/\r?\n|\\n/)) {
        const match = line.match(pattern);
        if (!match) continue;
        const codes = match.slice(1, 3).filter(Boolean).map(token => {
          const legacyMatch = token.match(/^(100|200)-(\d+)$/);
          if (legacyMatch) return `${legacyMatch[1] === "200" ? "d" : "e"}${legacyMatch[2]}`;
          return /^d/i.test(token) ? `d${token.replace(/\D/g, "")}` : `e${token.replace(/\D/g, "")}`;
        });
        matches.push(codes.join(","));
      }
    }
    return { ...row, onlineManagementMatches: [...new Set(matches)] };
  });
}

async function noFollowupNewPatientsReport({ days = 20, includeSlack = true } = {}) {
  const safeDays = Math.max(7, Math.min(365, Number.parseInt(days, 10) || 20));
  let rows = noFollowupNewPatientsFromRecords(listPatients(), "", safeDays);
  let slackError = "";
  if (includeSlack) {
    try {
      const slack = await readOnlineManagementSlackMessages(Math.min(30, safeDays));
      rows = attachOnlineManagementMatches(rows, slack.messages || []);
    } catch (error) {
      slackError = error?.message || String(error);
    }
  }
  return { ok: true, days: safeDays, rows, slackError };
}

function computeClinicStats(options) {
  const base=computeBoardClinicStats(options);
  if(options.docFilter || !options.useDaily)return base;
  const rows=readDailyMetrics(options.start,options.end);
  if(!rows.length)return base;
  const board=db.prepare(`SELECT pv.visit_date date,COUNT(*) visits,SUM(COALESCE(pv.total_fee,0)) totalFee,
    MAX(CASE WHEN pv.total_fee IS NOT NULL OR pv.insured_copay IS NOT NULL OR pv.claim_amount IS NOT NULL OR pv.noncovered_amount IS NOT NULL THEN 1 ELSE 0 END) hasCombinedFinance,
    MAX(CASE WHEN pv.noncovered_amount IS NOT NULL THEN 1 ELSE 0 END) hasNoncoveredFinance,
    SUM(COALESCE(pv.insured_copay,0)) insuredCopay,SUM(COALESCE(pv.noncovered_amount,0)) nonCoveredAmount,
    SUM(CASE WHEN COALESCE(p.insurance_type,'') LIKE '%자동차%' OR COALESCE(p.insurance_type,'') LIKE '%자보%' THEN 0 ELSE COALESCE(pv.claim_amount,0) END) claimAmount,
    SUM(CASE WHEN COALESCE(p.insurance_type,'') LIKE '%자동차%' OR COALESCE(p.insurance_type,'') LIKE '%자보%' THEN COALESCE(pv.total_fee,0) ELSE 0 END) autoAmount
    FROM patient_visits pv LEFT JOIN patients p ON p.patient_id=pv.patient_id WHERE pv.visit_date BETWEEN ? AND ? GROUP BY pv.visit_date`).all(options.start,options.end);
  return dailyMetrics.overlay(base,rows,board,date=>periodKey(date,options.chartUnit));
}
function computeBoardClinicStats({ start, end, docFilter = "", chartUnit = "week" }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start || "") || !/^\d{4}-\d{2}-\d{2}$/.test(end || "")) {
    throw new Error("start and end must be YYYY-MM-DD");
  }
  const records = listPatients();
  const inRange = date => date >= start && date <= end;
  const patientSet = new Set();
  const prescriptionPatientSet = new Set();
  const newPatientSet = new Set();
  let visits = 0;
  let coreVisits = 0;
  let prescriptionVisits = 0;
  let newPatients = 0;
  let followupEligibleNewPatients = 0;
  let returningPatients = 0;
  let thirdVisitPatients = 0;
  let matureFollowupEligibleNewPatients = 0;
  let matureReturningPatients = 0;
  let matureThirdVisitPatients = 0;
  let matureCohortEligibleNewPatients = 0;
  let matureCohortReturningPatients = 0;
  let matureCohortThirdVisitPatients = 0;
  let matureFourthVisitPatients = 0;
  let matureFollowupVisitTotal = 0;
  let matureFollowupCombinedFeeTotal = 0;
  const treatmentCounts = {};
  let pharmaTotal = 0;
  let chunaTotal = 0;
  let simpleChunaTotal = 0;
  let complexChunaTotal = 0;
  const chunaPatientSet = new Set();
  const simpleChunaPatientSet = new Set();
  const complexChunaPatientSet = new Set();
  const pharmaPatientSet = new Set();
  const pharmaTypesByPatient = new Map();
  const pharmaPackagePurchasePatientSet = new Set();
  const clinicDateSet = new Set();
  const doctorCounts = {};
  const doctorPatientSets = {};
  const doctorClinicDateSets = {};
  const weekdayCounts = {};
  const weekdayDateSets = {};
  const treatmentComboCounts = {};
  const trendBuckets = {};
  const financialTotals = { totalFee: 0, claimAmount: 0, insuredCopay: 0, nonCoveredAmount: 0 };
  const financialCoverage = { totalFee: 0, claimAmount: 0, insuredCopay: 0, nonCoveredAmount: 0 };
  const financialTrend = {};
  const doctorFinancials = {};
  let doctorAutoAmount = 0;
  let hasDoctorAutoAmount = false;
  const diagnosisCounts = {};
  const diagnosisCategoryCounts = {};
  const initialDiagnosisCounts = {};
  const diagnosisRetention = {};
  const diagnosisTrend = {};
  const treatmentRetention = {};
  const doctorRetention = {};
  const visitStageCounts = { first: 0, second: 0, third: 0, fourthPlus: 0 };
  const hourlyPatientCounts = Object.fromEntries(Array.from({ length: 24 }, (_, hour) => [String(hour).padStart(2, "0"), 0]));
  const hourlyPatientCountsByDayType = {
    weekday: Object.fromEntries(Array.from({ length: 24 }, (_, hour) => [String(hour).padStart(2, "0"), 0])),
    saturday: Object.fromEntries(Array.from({ length: 24 }, (_, hour) => [String(hour).padStart(2, "0"), 0]))
  };
  const nurseAssignmentsByDate = {};
  let unknownTimeVisits = 0;
  const weekdays = ["일", "월", "화", "수", "목", "금", "토"];
  const weekdayHourlyCounts = Object.fromEntries(weekdays.map(day => [day, Object.fromEntries(Array.from({ length: 10 }, (_, index) => [String(index + 9).padStart(2, "0"), 0]))]));

  for (const record of records) {
    const dates = visitDatesOf(record);
    if (!dates.length) continue;
    const pid = String(record.patientId || record.chartNo || record.name || "");
    if (!pid) continue;
    let matchedCore = false;

    for (const date of dates.filter(inRange)) {
      const entry = getVisitRecord(record, date);
      const doctorName = normalizeSearchText(entry.doctorName || record.doctorName);
      if (docFilter && doctorName !== docFilter) continue;
      const visitHour = getSeoulHourFromTimestamp(entry.timestamp);
      if (visitHour === null) unknownTimeVisits += 1;
      else {
        const hourKey = String(visitHour).padStart(2, "0");
        hourlyPatientCounts[hourKey] += 1;
        const day = new Date(`${date}T00:00:00`).getDay();
        if (day >= 1 && day <= 5) {
          const clinicHourKey = String(Math.min(18, Math.max(9, visitHour))).padStart(2, "0");
          hourlyPatientCountsByDayType.weekday[clinicHourKey] += 1;
          weekdayHourlyCounts[weekdays[day]][clinicHourKey] += 1;
        } else if (day === 6) {
          const clinicHourKey = String(Math.min(14, Math.max(9, visitHour))).padStart(2, "0");
          hourlyPatientCountsByDayType.saturday[clinicHourKey] += 1;
          weekdayHourlyCounts[weekdays[day]][clinicHourKey] += 1;
        }
      }
      const nurseName = normalizeSearchText(entry.nurseName) || "미지정";
      if (!nurseAssignmentsByDate[date]) nurseAssignmentsByDate[date] = {};
      nurseAssignmentsByDate[date][nurseName] = (nurseAssignmentsByDate[date][nurseName] || 0) + 1;
      const isPrescription = isPrescriptionVisit(record, date);
      visits += 1;
      const treatments = Array.isArray(entry.treatments) ? entry.treatments : [];
      const weekday = weekdays[new Date(`${date}T00:00:00`).getDay()];
      weekdayCounts[weekday] = (weekdayCounts[weekday] || 0) + 1;
      if (!weekdayDateSets[weekday]) weekdayDateSets[weekday] = new Set();
      weekdayDateSets[weekday].add(date);
      const key = periodKey(date, chartUnit);
      const trendBucket = getStatsTrendBucket(trendBuckets, key);
      trendBucket.visits += 1;
      trendBucket.dates.add(date);
      const financeBucket = financialTrend[key] || (financialTrend[key] = {
        key, totalFee: 0, claimAmount: 0, insuredCopay: 0, nonCoveredAmount: 0,
        coveredVisits: 0, noncoveredVisits: 0, autoAmount: 0, hasAutoAmount: false
      });
      let hasFinancialValue = false;
      for (const field of Object.keys(financialTotals)) {
        if (!Object.prototype.hasOwnProperty.call(entry, field) || entry[field] === '' || entry[field] === null || entry[field] === undefined) continue;
        const amount = Number(entry[field]);
        if (!Number.isFinite(amount)) continue;
        financialTotals[field] += amount;
        financialCoverage[field] += 1;
        financeBucket[field] += amount;
        if (field === "nonCoveredAmount") financeBucket.noncoveredVisits += 1;
        if (docFilter && field === "totalFee") {
          const insuranceType = getPatientInsuranceType(entry) || getPatientInsuranceType(record);
          if (insuranceType) {
            const autoAmount = /자동차|자보/.test(insuranceType) ? amount : 0;
            financeBucket.autoAmount += autoAmount;
            financeBucket.hasAutoAmount = true;
            doctorAutoAmount += autoAmount;
            hasDoctorAutoAmount = true;
          }
        }
        hasFinancialValue = true;
      }
      if (hasFinancialValue) financeBucket.coveredVisits += 1;
      if (doctorName) {
        const doctorFinance = doctorFinancials[doctorName] || (doctorFinancials[doctorName] = { visits: 0, coveredVisits: 0, totalFee: 0, claimAmount: 0, insuredCopay: 0, nonCoveredAmount: 0 });
        doctorFinance.visits += 1;
        if (!doctorPatientSets[doctorName]) doctorPatientSets[doctorName] = new Set();
        if (!doctorClinicDateSets[doctorName]) doctorClinicDateSets[doctorName] = new Set();
        doctorPatientSets[doctorName].add(pid);
        doctorClinicDateSets[doctorName].add(date);
        if (hasFinancialValue) doctorFinance.coveredVisits += 1;
        for (const field of Object.keys(financialTotals)) {
          const amount = Number(entry[field]);
          if (Object.prototype.hasOwnProperty.call(entry, field) && Number.isFinite(amount)) doctorFinance[field] += amount;
        }
      }
      const diagnosisCode = normalizeSearchText(entry.diagnosisCode).toUpperCase();
      if (diagnosisCode) {
        const diagnosisName = normalizeSearchText(entry.chiefComplaint || record.chiefComplaint);
        const diagnosis = diagnosisCounts[diagnosisCode] || (diagnosisCounts[diagnosisCode] = { code: diagnosisCode, name: diagnosisName, count: 0 });
        diagnosis.count += 1;
        if (!diagnosis.name && diagnosisName) diagnosis.name = diagnosisName;
        const category = diagnosisCode.charAt(0) || '기타';
        diagnosisCategoryCounts[category] = (diagnosisCategoryCounts[category] || 0) + 1;
        if (!diagnosisTrend[key]) diagnosisTrend[key] = {};
        diagnosisTrend[key][diagnosisCode] = (diagnosisTrend[key][diagnosisCode] || 0) + 1;
      }
      if (isPrescription) {
        prescriptionVisits += 1;
        prescriptionPatientSet.add(pid);
        trendBucket.prescriptionPatientIds.add(pid);
      } else {
        matchedCore = true;
        coreVisits += 1;
        const visitOrdinal = visitOrdinalForDate(record, date);
        if (visitOrdinal === 1) visitStageCounts.first += 1;
        else if (visitOrdinal === 2) visitStageCounts.second += 1;
        else if (visitOrdinal === 3) visitStageCounts.third += 1;
        else if (visitOrdinal >= 4) visitStageCounts.fourthPlus += 1;
        clinicDateSet.add(date);
        trendBucket.coreVisits += 1;
        trendBucket.patientIds.add(pid);
        trendBucket.clinicDates.add(date);
      }
      let countedPharma = false;
      let countedChuna = false;
      let countedSimpleChuna = false;
      let countedComplexChuna = false;
      const comboParts = [];
      for (const rawTreatment of treatments) {
        const treatment = normalizeTreatmentStatName(rawTreatment);
        if (!treatment) continue;
        treatmentCounts[treatment] = (treatmentCounts[treatment] || 0) + 1;
        comboParts.push(treatment);
        if (!isPrescription && isSimpleChunaTreatment(treatment) && !countedSimpleChuna) {
          simpleChunaTotal += 1;
          simpleChunaPatientSet.add(pid);
          trendBucket.simpleChunaTotal += 1;
          countedSimpleChuna = true;
        }
        if (!isPrescription && isComplexChunaTreatment(treatment) && !countedComplexChuna) {
          complexChunaTotal += 1;
          complexChunaPatientSet.add(pid);
          trendBucket.complexChunaTotal += 1;
          countedComplexChuna = true;
        }
        if (!isPrescription && (isSimpleChunaTreatment(treatment) || isComplexChunaTreatment(treatment)) && !countedChuna) {
          chunaTotal += 1;
          chunaPatientSet.add(pid);
          trendBucket.chunaTotal += 1;
          trendBucket.chunaPatientIds.add(pid);
          countedChuna = true;
        }
        if (isPharmaTreatment(treatment)) {
          if (!isPrescription) {
            pharmaPatientSet.add(pid);
            if (!pharmaTypesByPatient.has(pid)) pharmaTypesByPatient.set(pid, new Set());
            pharmaTypesByPatient.get(pid).add(treatment);
            trendBucket.pharmaPatientIds.add(pid);
          }
          if (!countedPharma) {
            pharmaTotal += 1;
            trendBucket.pharmaTotal += 1;
            countedPharma = true;
          }
        }
      }
      const combo = [...new Set(comboParts)].sort((a, b) => a.localeCompare(b, "ko")).join(" + ");
      if (combo) treatmentComboCounts[combo] = (treatmentComboCounts[combo] || 0) + 1;
      if (doctorName) doctorCounts[doctorName] = (doctorCounts[doctorName] || 0) + 1;
    }

    if (matchedCore) patientSet.add(pid);
    const packagePurchaseDates = packagePurchaseDatesInRange(record, start, end);
    if (packagePurchaseDates.length) pharmaPackagePurchasePatientSet.add(pid);
    packagePurchaseDates.forEach(date => {
      const key = periodKey(date, chartUnit);
      getStatsTrendBucket(trendBuckets, key).pharmaPackagePurchasePatientIds.add(pid);
    });

    for (const firstDate of newVisitDatesOf(record)) {
      if (!inRange(firstDate) || isPrescriptionVisit(record, firstDate)) continue;
      const firstEntry = getVisitRecord(record, firstDate);
      const firstDoctor = normalizeSearchText(firstEntry.doctorName || record.doctorName);
      if (docFilter && firstDoctor !== docFilter) continue;
      newPatients += 1;
      newPatientSet.add(pid);
      const key = periodKey(firstDate, chartUnit);
      if (trendBuckets[key]) trendBuckets[key].newPatients += 1;
      const nonPrescriptionDates = nonPrescriptionVisitDatesOf(record);
      // Freeze historical rates at this requested period's end date.
      const followupVisitCount = visitsWithinDays(nonPrescriptionDates, firstDate, 21, end);
      const isReturning = followupVisitCount >= 2;
      const isThirdVisit = followupVisitCount >= 3;
      const firstTreatments = Array.isArray(firstEntry.treatments) ? firstEntry.treatments.map(normalizeTreatmentStatName).filter(Boolean) : [];
      const hasChuna = firstTreatments.some(treatment => isSimpleChunaTreatment(treatment) || isComplexChunaTreatment(treatment));
      const hasPharma = firstTreatments.some(isPharmaTreatment);
      const treatmentGroup = hasChuna && hasPharma ? '추나+약침' : hasChuna ? '추나' : hasPharma ? '약침' : '일반진료';
      if (hasFullFollowupWindow(firstDate, end, 21)) {
        const treatmentCohort = treatmentRetention[treatmentGroup] || (treatmentRetention[treatmentGroup] = { eligible: 0, returning: 0, third: 0 });
        treatmentCohort.eligible += 1;
        if (isReturning) treatmentCohort.returning += 1;
        if (isThirdVisit) treatmentCohort.third += 1;
      }
      const doctorCohortName = firstDoctor || '미지정';
      const doctorCohort = doctorRetention[doctorCohortName] || (doctorRetention[doctorCohortName] = { visits: 0, newPatients: 0, eligible: 0, returning: 0, third: 0 });
      doctorCohort.newPatients += 1;
      doctorCohort.eligible += 1;
      if (isReturning) doctorCohort.returning += 1;
      if (isThirdVisit) doctorCohort.third += 1;
      const firstDiagnosisCode = normalizeSearchText(firstEntry.diagnosisCode).toUpperCase();
      if (firstDiagnosisCode) {
        initialDiagnosisCounts[firstDiagnosisCode] = (initialDiagnosisCounts[firstDiagnosisCode] || 0) + 1;
        const diagnosisCohort = diagnosisRetention[firstDiagnosisCode] || (diagnosisRetention[firstDiagnosisCode] = { eligible: 0, returning: 0, third: 0 });
        diagnosisCohort.eligible += 1;
        if (isReturning) diagnosisCohort.returning += 1;
        if (isThirdVisit) diagnosisCohort.third += 1;
      }
      if (trendBuckets[key]) {
        if (isReturning) trendBuckets[key].returningPatients += 1;
        if (isThirdVisit) trendBuckets[key].thirdVisitPatients += 1;
      }
      followupEligibleNewPatients += 1;
      if (isReturning) returningPatients += 1;
      if (isThirdVisit) thirdVisitPatients += 1;
      if (hasFullFollowupWindow(firstDate, end, 21)) {
        matureFollowupEligibleNewPatients += 1;
        if (isReturning) matureReturningPatients += 1;
        if (isThirdVisit) matureThirdVisitPatients += 1;
      }
      if (hasFullFollowupWindow(firstDate, end, 21)) {
        matureCohortEligibleNewPatients += 1;
        if (isReturning) matureCohortReturningPatients += 1;
        if (isThirdVisit) matureCohortThirdVisitPatients += 1;
        const followupEnd = addDays(firstDate, 20);
        const cohortDates = nonPrescriptionDates.filter(date => date >= firstDate && date <= followupEnd && date <= end);
        matureFollowupVisitTotal += cohortDates.length;
        if (cohortDates.length >= 4) matureFourthVisitPatients += 1;
        for (const cohortDate of cohortDates) {
          const cohortEntry = getVisitRecord(record, cohortDate);
          matureFollowupCombinedFeeTotal += Number(cohortEntry.totalFee || 0) + Number(cohortEntry.nonCoveredAmount || 0);
        }
      }
      if (trendBuckets[key]) trendBuckets[key].followupEligibleNewPatients += 1;
    }
  }

  Object.keys(weekdayCounts).forEach(day => {
    const clinicDays = Math.max(1, weekdayDateSets[day]?.size || 0);
    weekdayCounts[day] = weekdayCounts[day] / clinicDays;
  });

  const trendStats = Object.values(trendBuckets)
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(bucket => {
      const clinicDays = Math.max(1, bucket.clinicDates.size || bucket.dates.size);
      const uniquePatients = bucket.patientIds.size;
      const chunaTypeTotal = bucket.simpleChunaTotal + bucket.complexChunaTotal;
      const financeBucket = financialTrend[bucket.key] || {};
      return {
        key: bucket.key,
        clinicDays,
        actualClinicDays: bucket.dates.size,
        avgDailyPatients: docFilter && bucket.dates.size ? bucket.visits / bucket.dates.size : null,
        visits: bucket.visits,
        newPatients: bucket.newPatients,
        followupEligibleNewPatients: bucket.followupEligibleNewPatients,
        returningPatients: bucket.returningPatients,
        thirdVisitPatients: bucket.thirdVisitPatients,
        avgVisitsPerDay: bucket.coreVisits / clinicDays,
        avgNewPatientsPerDay: bucket.newPatients / clinicDays,
        avgPrescriptionPatientsPerDay: bucket.prescriptionPatientIds.size / clinicDays,
        avgChunaPerDay: bucket.chunaTotal / clinicDays,
        chunaPatientRate: uniquePatients ? bucket.chunaPatientIds.size / uniquePatients : 0,
        simpleChunaRate: chunaTypeTotal ? bucket.simpleChunaTotal / chunaTypeTotal : 0,
        complexChunaRate: chunaTypeTotal ? bucket.complexChunaTotal / chunaTypeTotal : 0,
        pharmaPatientRate: uniquePatients ? bucket.pharmaPatientIds.size / uniquePatients : 0,
        avgPharmaPatientsPerDay: bucket.pharmaTotal / clinicDays,
        avgPharmaPackagePurchasePatientsPerDay: bucket.pharmaPackagePurchasePatientIds.size / clinicDays,
        avgCombinedFeePerDay: financeBucket.coveredVisits ? (Number(financeBucket.totalFee || 0) + Number(financeBucket.nonCoveredAmount || 0)) / clinicDays : null,
        avgCombinedFeePerVisit: Number(financeBucket.coveredVisits || 0) ? (Number(financeBucket.totalFee || 0) + Number(financeBucket.nonCoveredAmount || 0)) / Number(financeBucket.coveredVisits || 0) : null,
        avgTotalFeePerDay: Number(financeBucket.totalFee || 0) / clinicDays,
        avgNonCoveredFeePerDay: financeBucket.noncoveredVisits ? Number(financeBucket.nonCoveredAmount || 0) / clinicDays : null,
        avgAutoFeePerDay: financeBucket.hasAutoAmount ? financeBucket.autoAmount / bucket.dates.size : null,
        returnRate: bucket.newPatients ? bucket.returningPatients / bucket.newPatients : 0,
        thirdVisitRate: bucket.newPatients ? bucket.thirdVisitPatients / bucket.newPatients : 0
      };
    });
  const clinicDays = Math.max(1, clinicDateSet.size);
  const actualClinicDays = new Set(Object.values(trendBuckets).flatMap(bucket => [...bucket.dates])).size;
  const chunaPatientRate = patientSet.size ? chunaPatientSet.size / patientSet.size : 0;
  const chunaTypeTotal = simpleChunaTotal + complexChunaTotal;
  const simpleChunaRate = chunaTypeTotal ? simpleChunaTotal / chunaTypeTotal : 0;
  const complexChunaRate = chunaTypeTotal ? complexChunaTotal / chunaTypeTotal : 0;
  const pharmaPatientRate = patientSet.size ? pharmaPatientSet.size / patientSet.size : 0;
  const prescriptionOnlyPatients = [...prescriptionPatientSet].filter(pid => !patientSet.has(pid)).length;
  const newUniquePatients = [...newPatientSet].filter(pid => patientSet.has(pid)).length;
  const simpleOnlyChunaPatients = [...simpleChunaPatientSet].filter(pid => !complexChunaPatientSet.has(pid)).length;
  const pharmaPatientTypeCounts = {};
  for (const types of pharmaTypesByPatient.values()) {
    const label = types.size >= 2 ? "약침 2종 이상" : [...types][0];
    if (label) pharmaPatientTypeCounts[label] = (pharmaPatientTypeCounts[label] || 0) + 1;
  }
  for (const [doctorName, count] of Object.entries(doctorCounts)) {
    const cohort = doctorRetention[doctorName] || (doctorRetention[doctorName] = { visits: 0, newPatients: 0, eligible: 0, returning: 0, third: 0 });
    cohort.visits = count;
  }
  for (const doctorName of new Set([...Object.keys(doctorCounts), ...Object.keys(doctorFinancials)])) {
    const doctorFinance = doctorFinancials[doctorName] || (doctorFinancials[doctorName] = { visits: 0, coveredVisits: 0, totalFee: 0, claimAmount: 0, insuredCopay: 0, nonCoveredAmount: 0 });
    const uniquePatients = doctorPatientSets[doctorName]?.size || 0;
    const doctorClinicDays = doctorClinicDateSets[doctorName]?.size || 0;
    doctorFinance.uniquePatients = uniquePatients;
    doctorFinance.clinicDays = doctorClinicDays;
    doctorFinance.avgVisitsPerDay = doctorClinicDays ? Number(doctorFinance.visits || 0) / doctorClinicDays : 0;
    doctorFinance.avgVisitsPerPatient = uniquePatients ? Number(doctorFinance.visits || 0) / uniquePatients : 0;
  }

  const retentionRows = source => Object.entries(source).map(([name, row]) => ({
    name,
    ...row,
    returnRate: row.eligible ? row.returning / row.eligible : 0,
    thirdVisitRate: row.eligible ? row.third / row.eligible : 0
  })).sort((a, b) => b.eligible - a.eligible || a.name.localeCompare(b.name, 'ko'));

  return {
    recordCount: records.length,
    uniquePatients: patientSet.size,
    totalPatients: patientSet.size + prescriptionOnlyPatients,
    visits,
    coreVisits,
    prescriptionVisits,
    prescriptionPatients: prescriptionPatientSet.size,
    prescriptionOnlyPatients,
    newPatients,
    newUniquePatients,
    followupEligibleNewPatients,
    revisitPatients: Math.max(0, patientSet.size - newPatientSet.size),
    returnRate: followupEligibleNewPatients ? returningPatients / followupEligibleNewPatients : 0,
    thirdVisitRate: followupEligibleNewPatients ? thirdVisitPatients / followupEligibleNewPatients : 0,
    matureReturnRate: matureFollowupEligibleNewPatients ? matureReturningPatients / matureFollowupEligibleNewPatients : 0,
    matureThirdVisitRate: matureFollowupEligibleNewPatients ? matureThirdVisitPatients / matureFollowupEligibleNewPatients : 0,
    cohortFunnel: {
      eligible: matureCohortEligibleNewPatients,
      second: matureCohortReturningPatients,
      third: matureCohortThirdVisitPatients,
      fourthPlus: matureFourthVisitPatients
    },
    matureFollowupVisitTotal,
    matureFollowupCombinedFeeTotal,
    avgMatureFollowupVisits: matureCohortEligibleNewPatients ? matureFollowupVisitTotal / matureCohortEligibleNewPatients : 0,
    avgMatureFollowupCombinedFee: matureCohortEligibleNewPatients ? matureFollowupCombinedFeeTotal / matureCohortEligibleNewPatients : 0,
    avgVisitsPerPatient: patientSet.size ? coreVisits / patientSet.size : 0,
    pharmaTotal,
    chunaTotal,
    simpleChunaTotal,
    complexChunaTotal,
    chunaPatients: chunaPatientSet.size,
    simpleOnlyChunaPatients,
    complexChunaPatients: complexChunaPatientSet.size,
    chunaPatientRate,
    simpleChunaRate,
    complexChunaRate,
    pharmaPatients: pharmaPatientSet.size,
    pharmaPatientTypeCounts,
    pharmaPatientRate,
    avgChunaPerDay: chunaTotal / clinicDays,
    avgPharmaPatientsPerDay: pharmaTotal / clinicDays,
    pharmaPackagePurchasePatients: pharmaPackagePurchasePatientSet.size,
    clinicDays,
    actualClinicDays,
    avgDailyPatients: docFilter && actualClinicDays ? visits / actualClinicDays : null,
    avgAutoFeePerDay: hasDoctorAutoAmount ? doctorAutoAmount / actualClinicDays : null,
    treatmentCounts,
    doctorCounts,
    weekdayCounts,
    treatmentComboCounts,
    visitStageCounts,
    hourlyPatientCounts,
    hourlyPatientCountsByDayType,
    weekdayHourlyStats: {
      counts: weekdayHourlyCounts,
      clinicDays: Object.fromEntries(Object.entries(weekdayDateSets).map(([day, dates]) => [day, dates.size]))
    },
    unknownTimeVisits,
    nurseAssignmentsByDate,
    financialTotals,
    financialCoverage,
    financialTrend: Object.values(financialTrend).sort((a, b) => a.key.localeCompare(b.key)),
    doctorFinancials,
    diagnosisCounts,
    diagnosisCategoryCounts,
    initialDiagnosisCounts,
    diagnosisRetention: retentionRows(diagnosisRetention),
    diagnosisTrend: Object.entries(diagnosisTrend).sort((a, b) => a[0].localeCompare(b[0])).map(([key, counts]) => ({ key, counts })),
    treatmentRetention: retentionRows(treatmentRetention),
    doctorRetention: retentionRows(doctorRetention),
    trendStats
  };
}

function shiftReportDate(date, days) {
  return addDays(date, Number(days) || 0);
}

function visitOrdinalForDate(record = {}, targetDate = "") {
  const dates = nonPrescriptionVisitDatesOf(record).filter(date => date <= targetDate);
  if (!dates.includes(targetDate)) return 0;
  const initials = newVisitDatesOf(record).filter(date => date <= targetDate);
  const courseStart = initials.filter(date => date <= targetDate).at(-1) || dates[0] || targetDate;
  return dates.filter(date => date >= courseStart && date <= targetDate).length;
}

function createFollowupGroup(label) {
  return { label, patients: 0, returned: 0, thirdVisit: 0 };
}

function finishFollowupGroup(group) {
  return {
    ...group,
    returnRate: group.patients ? group.returned / group.patients : 0,
    thirdVisitRate: group.patients ? group.thirdVisit / group.patients : 0,
    returnToThirdRate: group.returned ? group.thirdVisit / group.returned : 0
  };
}

function weeklyStatsSummary(stats = {}, includeBreakdowns = true) {
  const summary = {
    coreVisits: Number(stats.coreVisits || 0),
    uniquePatients: Number(stats.uniquePatients || 0),
    newPatients: Number(stats.newPatients || 0),
    revisitPatients: Number(stats.revisitPatients || 0),
    prescriptionPatients: Number(stats.prescriptionPatients || 0),
    clinicDays: Number(stats.clinicDays || 0),
    chunaTotal: Number(stats.chunaTotal || 0),
    chunaPatientRate: Number(stats.chunaPatientRate || 0),
    pharmaTotal: Number(stats.pharmaTotal || 0),
    pharmaPatients: Number(stats.pharmaPatients || 0),
    pharmaPatientRate: Number(stats.pharmaPatientRate || 0),
    pharmaPackagePurchasePatients: Number(stats.pharmaPackagePurchasePatients || 0),
    avgVisitsPerPatient: Number(stats.avgVisitsPerPatient || 0)
  };
  if (includeBreakdowns) {
    summary.treatmentCounts = stats.treatmentCounts || {};
    summary.doctorCounts = stats.doctorCounts || {};
    summary.weekdayCounts = stats.weekdayCounts || {};
  }
  return summary;
}

function computePeriodClinicReport(start, end) {
  if (!isValidReportDate(start) || !isValidReportDate(end) || start > end) {
    throw new Error("start and end must be valid YYYY-MM-DD dates");
  }
  const rangeDays = Math.max(1, Math.round((new Date(`${end}T00:00:00`) - new Date(`${start}T00:00:00`)) / 86400000) + 1);
  if (rangeDays > 366) throw new Error("period report range must be 366 days or less");
  const previousStart = shiftReportDate(start, -rangeDays);
  const previousEnd = shiftReportDate(end, -rangeDays);
  const cohortStart = shiftReportDate(start, -21);
  const cohortEnd = shiftReportDate(end, -21);
  const previousCohortStart = shiftReportDate(previousStart, -21);
  const previousCohortEnd = shiftReportDate(previousEnd, -21);
  const stats = computeClinicStats({ start, end, chartUnit: "day" });
  const previousStats = computeClinicStats({ start: previousStart, end: previousEnd, chartUnit: "day" });
  const stagePatientSets = { first: new Set(), second: new Set(), third: new Set(), fourthPlusVisits: 0 };
  const previousStagePatientSets = { first: new Set(), second: new Set(), third: new Set(), fourthPlusVisits: 0 };
  const groups = {
    all: createFollowupGroup("전체"),
    chuna: createFollowupGroup("추나 시행"),
    noChuna: createFollowupGroup("추나 미시행"),
    simple: createFollowupGroup("단추"),
    complex: createFollowupGroup("복추")
  };
  const previousGroups = {
    all: createFollowupGroup("전체"),
    chuna: createFollowupGroup("추나 시행"),
    noChuna: createFollowupGroup("추나 미시행"),
    simple: createFollowupGroup("단추"),
    complex: createFollowupGroup("복추")
  };

  for (const record of listPatients()) {
    const pid = String(record.patientId || record.chartNo || record.name || "");
    if (!pid) continue;
    const addVisitStage = (date, targetSets) => {
      const ordinal = visitOrdinalForDate(record, date);
      if (ordinal === 1) targetSets.first.add(pid);
      else if (ordinal === 2) targetSets.second.add(pid);
      else if (ordinal === 3) targetSets.third.add(pid);
      else if (ordinal >= 4) targetSets.fourthPlusVisits += 1;
    };
    for (const date of nonPrescriptionVisitDatesOf(record).filter(date => date >= start && date <= end)) {
      addVisitStage(date, stagePatientSets);
    }
    for (const date of nonPrescriptionVisitDatesOf(record).filter(date => date >= previousStart && date <= previousEnd)) {
      addVisitStage(date, previousStagePatientSets);
    }

    const addFollowup = (firstDate, targetGroups) => {
      if (isPrescriptionVisit(record, firstDate)) return;
      const entry = getVisitRecord(record, firstDate);
      const treatments = Array.isArray(entry.treatments) ? entry.treatments : [];
      const hasSimple = treatments.some(isSimpleChunaTreatment);
      const hasComplex = treatments.some(isComplexChunaTreatment);
      const hasChuna = hasSimple || hasComplex;
      const followupCount = visitsWithinDays(nonPrescriptionVisitDatesOf(record), firstDate, 21);
      const returned = followupCount >= 2;
      const thirdVisit = followupCount >= 3;
      const selectedGroups = [targetGroups.all, hasChuna ? targetGroups.chuna : targetGroups.noChuna];
      if (hasSimple) selectedGroups.push(targetGroups.simple);
      if (hasComplex) selectedGroups.push(targetGroups.complex);
      selectedGroups.forEach(group => {
        group.patients += 1;
        if (returned) group.returned += 1;
        if (thirdVisit) group.thirdVisit += 1;
      });
    };
    for (const firstDate of newVisitDatesOf(record).filter(date => date >= cohortStart && date <= cohortEnd)) {
      addFollowup(firstDate, groups);
    }
    for (const firstDate of newVisitDatesOf(record).filter(date => date >= previousCohortStart && date <= previousCohortEnd)) {
      addFollowup(firstDate, previousGroups);
    }
  }

  return {
    start,
    end,
    previousStart,
    previousEnd,
    cohortStart,
    cohortEnd,
    previousCohortStart,
    previousCohortEnd,
    generatedAt: new Date().toISOString(),
    stats: weeklyStatsSummary(stats, true),
    previousStats: weeklyStatsSummary(previousStats, false),
    visitStages: {
      first: stagePatientSets.first.size,
      second: stagePatientSets.second.size,
      third: stagePatientSets.third.size,
      fourthPlus: stagePatientSets.fourthPlusVisits
    },
    previousVisitStages: {
      first: previousStagePatientSets.first.size,
      second: previousStagePatientSets.second.size,
      third: previousStagePatientSets.third.size,
      fourthPlus: previousStagePatientSets.fourthPlusVisits
    },
    followup: Object.fromEntries(Object.entries(groups).map(([key, group]) => [key, finishFollowupGroup(group)])),
    previousFollowup: Object.fromEntries(Object.entries(previousGroups).map(([key, group]) => [key, finishFollowupGroup(group)])),
    followupNeeds: {
      noReturn: Math.max(0, groups.all.patients - groups.all.returned),
      noThirdVisit: Math.max(0, groups.all.returned - groups.all.thirdVisit),
      chunaNoReturn: Math.max(0, groups.chuna.patients - groups.chuna.returned),
      chunaNoThirdVisit: Math.max(0, groups.chuna.returned - groups.chuna.thirdVisit),
      noChunaNoReturn: Math.max(0, groups.noChuna.patients - groups.noChuna.returned),
      noChunaNoThirdVisit: Math.max(0, groups.noChuna.returned - groups.noChuna.thirdVisit)
    },
    previousFollowupNeeds: {
      noReturn: Math.max(0, previousGroups.all.patients - previousGroups.all.returned),
      noThirdVisit: Math.max(0, previousGroups.all.returned - previousGroups.all.thirdVisit),
      chunaNoReturn: Math.max(0, previousGroups.chuna.patients - previousGroups.chuna.returned),
      chunaNoThirdVisit: Math.max(0, previousGroups.chuna.returned - previousGroups.chuna.thirdVisit),
      noChunaNoReturn: Math.max(0, previousGroups.noChuna.patients - previousGroups.noChuna.returned),
      noChunaNoThirdVisit: Math.max(0, previousGroups.noChuna.returned - previousGroups.noChuna.thirdVisit)
    }
  };
}

const AI_PERIOD_PRESETS = { week: 7, month: 30, quarter: 90, year: 365 };
const AI_PERIOD_LABELS = { week: "주간", month: "30일", quarter: "90일", year: "연간 누계" };

// CHART_METRICS(stats.html)와 동일한 지표 목록 — 기간 추이·기간 비교에서 동일하게 사용
const AI_TREND_METRICS = [
  { key: "avgVisitsPerDay", label: "진료환자(일평균)", rate: false },
  { key: "avgNewPatientsPerDay", label: "초진(일평균)", rate: false },
  { key: "avgPrescriptionPatientsPerDay", label: "약환(일평균)", rate: false },
  { key: "avgChunaPerDay", label: "추나(일평균)", rate: false },
  { key: "avgPharmaPatientsPerDay", label: "약침(일평균)", rate: false },
  { key: "avgPharmaPackagePurchasePatientsPerDay", label: "약침패키지(일평균)", rate: false },
  { key: "returnRate", label: "재진율", rate: true },
  { key: "thirdVisitRate", label: "삼진율", rate: true },
  { key: "chunaPatientRate", label: "추나비율", rate: true },
  { key: "complexChunaRate", label: "복추비율", rate: true },
  { key: "pharmaPatientRate", label: "약침비율", rate: true }
];

function aiPeriodRange(period) {
  const normalizedPeriod = AI_PERIOD_PRESETS[period] ? period : "week";
  const today = new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Seoul",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  if (normalizedPeriod === "week") {
    const todayDate = new Date(`${today}T00:00:00`);
    const daysSinceMonday = (todayDate.getDay() + 6) % 7;
    const end = addDays(today, -(daysSinceMonday + 1));
    const start = addDays(end, -6);
    return { period: normalizedPeriod, start, end, days: 7 };
  }
  const end = addDays(today, -1); // 주간 외 기간은 오늘 제외 → 어제까지
  if (normalizedPeriod === "year") {
    const start = `${end.slice(0, 4)}-01-01`; // 연간 요약: 올해 1월 1일부터 조회 시점(어제)까지
    const days = Math.round((new Date(`${end}T00:00:00`) - new Date(`${start}T00:00:00`)) / 86400000) + 1;
    return { period: normalizedPeriod, start, end, days };
  }
  const days = AI_PERIOD_PRESETS[normalizedPeriod];
  const start = addDays(end, -(days - 1));
  return { period: normalizedPeriod, start, end, days };
}

function aiTrendRangeStart(period, end) {
  const endDate = new Date(`${end}T00:00:00`);
  if (period === "week") {
    const monday = new Date(endDate);
    monday.setDate(endDate.getDate() - ((endDate.getDay() + 6) % 7) - 77);
    return ymd(monday); // 현재 주를 포함한 최근 12주
  }
  if (period === "month") return ymd(new Date(endDate.getFullYear(), endDate.getMonth() - 11, 1));
  if (period === "quarter") {
    const quarterStartMonth = Math.floor(endDate.getMonth() / 3) * 3;
    return ymd(new Date(endDate.getFullYear(), quarterStartMonth - 21, 1)); // 현재 분기를 포함한 최근 8분기
  }
  return ymd(new Date(endDate.getFullYear(), endDate.getMonth() - 35, 1)); // 연간 요약도 최근 36개월을 월 단위로 분석
}

// stats.html의 periodAverageValue()와 동일한 계산식 — 기간 비교(현재/직전/1년전 평균값)에 사용
function periodAverageValueServer(stats = {}, key) {
  const clinicDays = Number(stats.clinicDays || 0);
  if (key === "avgVisitsPerDay") return clinicDays ? Number(stats.coreVisits || 0) / clinicDays : 0;
  if (key === "avgNewPatientsPerDay") return clinicDays ? Number(stats.newPatients || 0) / clinicDays : 0;
  if (key === "avgPrescriptionPatientsPerDay") return clinicDays ? Number(stats.prescriptionPatients || 0) / clinicDays : 0;
  if (key === "avgChunaPerDay") return Number(stats.avgChunaPerDay || 0);
  if (key === "avgPharmaPatientsPerDay") return Number(stats.avgPharmaPatientsPerDay || 0);
  if (key === "avgPharmaPackagePurchasePatientsPerDay") return clinicDays ? Number(stats.pharmaPackagePurchasePatients || 0) / clinicDays : 0;
  return Number(stats[key] || 0);
}

function buildPeriodDataExport(period, useDaily = true) {
  const { period: normalizedPeriod, start, end, days } = aiPeriodRange(period);
  const previousEnd = normalizedPeriod === "year" ? shiftYear(end, -1) : addDays(start, -1);
  const previousStart = normalizedPeriod === "year" ? shiftYear(start, -1) : addDays(previousEnd, -(days - 1));
  const yearAgoStart = shiftYear(start, -1);
  const yearAgoEnd = shiftYear(end, -1);
  const chartUnit = normalizedPeriod === "week" ? "week"
    : normalizedPeriod === "month" ? "month"
    : normalizedPeriod === "quarter" ? "quarter"
    : "month";
  const trendStart = aiTrendRangeStart(normalizedPeriod, end);
  const baselineCount = normalizedPeriod === "week" ? 4 : normalizedPeriod === "month" ? 3 : normalizedPeriod === "quarter" ? 4 : 0;
  const baselinePeriodRanges = baselineCount ? Array.from({ length: baselineCount }, (_, index) => {
    const rangeEnd = addDays(start, -(index * days + 1));
    return { start: addDays(rangeEnd, -(days - 1)), end: rangeEnd };
  }) : [];
  const baselineRange = baselinePeriodRanges.length ? {
    start: baselinePeriodRanges.at(-1).start,
    end: baselinePeriodRanges[0].end,
    label: normalizedPeriod === "week" ? "직전 4주 기준" : normalizedPeriod === "month" ? "직전 3개 30일 기준" : "직전 4개 90일 기준"
  } : null;
  const annualBaselineRanges = normalizedPeriod === "year"
    ? [1, 2, 3].map(years => ({ start: shiftYear(start, -years), end: shiftYear(end, -years) }))
    : [];

  const doctors = ["허진혁", "김상준"];
  const scopeNames = ["전체", ...doctors];
  const scopes = {};
  // 통합 요약은 전체 통계 안의 doctorRetention/doctorFinancials를 사용하므로 원장별 전체 재집계를 반복하지 않는다.
  for (const scopeName of ["전체"]) {
    const docFilter = "";
    scopes[scopeName] = {
      current: computeClinicStats({ useDaily, start, end, chartUnit, docFilter }),
      previous: computeClinicStats({ useDaily, start: previousStart, end: previousEnd, chartUnit, docFilter }),
      yearAgo: computeClinicStats({ useDaily, start: yearAgoStart, end: yearAgoEnd, chartUnit, docFilter }),
      baseline: null,
      baselinePeriods: baselinePeriodRanges.map(range => computeClinicStats({ useDaily, start: range.start, end: range.end, chartUnit, docFilter })),
      annualBaseline: annualBaselineRanges.map(range => computeClinicStats({ useDaily, start: range.start, end: range.end, chartUnit, docFilter })),
      trend: computeClinicStats({ useDaily, start: trendStart, end, chartUnit, docFilter })
    };
  }

  const contextRanges = normalizedPeriod === "week"
    ? [
        { label: "최근 30일", start: addDays(end, -29), end },
        { label: "최근 90일", start: addDays(end, -89), end },
        { label: "올해 누계", start: `${end.slice(0, 4)}-01-01`, end }
      ]
    : normalizedPeriod === "month"
      ? [
          { label: "최근 90일", start: addDays(end, -89), end },
          { label: "올해 누계", start: `${end.slice(0, 4)}-01-01`, end }
        ]
      : normalizedPeriod === "quarter"
        ? [{ label: "올해 누계", start: `${end.slice(0, 4)}-01-01`, end }]
        : [];
  const contextStats = contextRanges.map(range => ({ ...range, stats: computeClinicStats({ useDaily, start: range.start, end: range.end, chartUnit: "month", docFilter: "" }) }));
  const detailUnit = normalizedPeriod === "month" ? "week" : normalizedPeriod === "quarter" ? "month" : "";
  const detailStats = detailUnit ? computeClinicStats({ useDaily, start, end, chartUnit: detailUnit, docFilter: "" }) : null;

  return {
    useDaily,
    period: normalizedPeriod,
    range: { start, end },
    previousRange: { start: previousStart, end: previousEnd },
    yearAgoRange: { start: yearAgoStart, end: yearAgoEnd },
    baselineRange,
    baselinePeriodRanges,
    annualBaselineRanges,
    trendRange: { start: trendStart, end },
    chartUnit,
    contextStats,
    detailUnit,
    detailStats,
    scopeNames,
    scopes
  };
}

function pct(value) {
  return `${(Number(value || 0) * 100).toFixed(1)}%`;
}

function formatPeriodSummarySection(scopeName, current, previous) {
  const stages = current.visitStageCounts || {};
  const prescriptionVisits = Number(current.prescriptionVisits ?? (Number(current.visits || 0) - Number(current.coreVisits || 0)));
  const prescriptionOnlyPatients = Number(current.prescriptionOnlyPatients ?? current.prescriptionPatients ?? 0);
  const newUniquePatients = Number(current.newUniquePatients ?? current.newPatients ?? 0);
  const revisitUniquePatients = Math.max(0, Number(current.uniquePatients || 0) - newUniquePatients);
  const clinicPatients = Number(current.uniquePatients || 0);
  const complexChunaPatients = Math.min(clinicPatients, Number(current.complexChunaPatients || 0));
  const simpleChunaPatients = Math.max(0, Math.min(clinicPatients - complexChunaPatients, Number(current.simpleOnlyChunaPatients ?? (Number(current.chunaPatients || 0) - complexChunaPatients))));
  const regularChunaPatients = Math.max(0, clinicPatients - simpleChunaPatients - complexChunaPatients);
  const pharmaPatients = Math.min(clinicPatients, Number(current.pharmaPatients || 0));
  const regularPharmaPatients = Math.max(0, clinicPatients - pharmaPatients);
  const pharmaTypeText = Object.entries(current.pharmaPatientTypeCounts || {})
    .filter(([, count]) => Number(count) > 0)
    .map(([name, count]) => `${name} ${count}명`)
    .join(", ") || "(없음)";

  return `## 기간 요약 - ${scopeName} (이번 기간 / 직전 기간)
- 진료일: ${current.clinicDays} / ${previous.clinicDays}
- 진료 건수: ${current.visits} / ${previous.visits}
- 환자 수: ${current.totalPatients} / ${previous.totalPatients}
- 약환: ${current.prescriptionPatients} / ${previous.prescriptionPatients}
- 진료 환자 수(약환 제외): ${current.uniquePatients} / ${previous.uniquePatients}
- 초진: ${current.newPatients} / ${previous.newPatients}
- 재진 환자: ${current.revisitPatients} / ${previous.revisitPatients}
- 약침 건수: ${current.pharmaTotal} / ${previous.pharmaTotal}
- 추나 건수: ${current.chunaTotal} / ${previous.chunaTotal}
- 약침패키지 결제 환자수: ${current.pharmaPackagePurchasePatients} / ${previous.pharmaPackagePurchasePatients}
- 재진율(21일 추적): ${pct(current.returnRate)} / ${pct(previous.returnRate)}
- 삼진율(21일 추적): ${pct(current.thirdVisitRate)} / ${pct(previous.thirdVisitRate)}
- 총 진료 건수 구성(이번 기간): 약환 ${prescriptionVisits}건, 1회차 ${stages.first || 0}건, 2회차 ${stages.second || 0}건, 3회차 ${stages.third || 0}건, 4회차 이상 ${stages.fourthPlus || 0}건
- 총 환자 수 구성(이번 기간): 약환 ${prescriptionOnlyPatients}명, 초진 ${newUniquePatients}명, 재진 ${revisitUniquePatients}명
- 추나 환자 구성(진료 환자 ${clinicPatients}명 중, 이번 기간): 일반 ${regularChunaPatients}명, 단순추나 ${simpleChunaPatients}명, 복합추나 ${complexChunaPatients}명
- 약침 환자 구성(진료 환자 ${clinicPatients}명 중, 이번 기간): 일반 ${regularPharmaPatients}명, 약침 시행 ${pharmaPatients}명 (${pharmaTypeText})`;
}

const AI_CHART_UNIT_LABELS = { day: "일", week: "주", month: "월", quarter: "분기", year: "년" };

function formatPeriodTrendSection(scopeName, current, chartUnit) {
  const rows = current.trendStats || [];
  const unitLabel = AI_CHART_UNIT_LABELS[chartUnit] || "일";
  if (!rows.length) return `## 기간 추이 (단위: ${unitLabel}) - ${scopeName}\n(데이터 없음)`;
  const header = ["구간", ...AI_TREND_METRICS.map(metric => metric.label)].join(" | ");
  const lines = rows.map(row => {
    const cells = AI_TREND_METRICS.map(metric => {
      const value = Number(row[metric.key] || 0);
      return metric.rate ? pct(value) : value.toFixed(1);
    });
    return [row.key, ...cells].join(" | ");
  });
  return `## 기간 추이 (단위: ${unitLabel}) - ${scopeName}\n${header}\n${lines.join("\n")}`;
}

function formatPeriodComparisonSection(scopeName, bundle, scope) {
  const { current, previous, yearAgo, baseline, annualBaseline = [] } = scope;
  const lines = AI_TREND_METRICS.map(metric => {
    const currentValue = periodAverageValueServer(current, metric.key);
    const previousValue = periodAverageValueServer(previous, metric.key);
    const yearAgoValue = periodAverageValueServer(yearAgo, metric.key);
    const fmt = value => metric.rate ? pct(value) : value.toFixed(1);
    if (bundle.period === "year") {
      const values = annualBaseline.map(stats => periodAverageValueServer(stats, metric.key));
      const threeYearAverage = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
      return `- ${metric.label}: 올해 누계 ${fmt(currentValue)} / 전년 동일 누계 ${fmt(previousValue)} / 최근 3개년 동일 누계 평균 ${fmt(threeYearAverage)}`;
    }
    if (baseline) {
      const baselineValue = periodAverageValueServer(baseline, metric.key);
      return `- ${metric.label}: 현재 ${fmt(currentValue)} / ${bundle.baselineRange.label} ${fmt(baselineValue)} / 1년전 ${fmt(yearAgoValue)} / 직전 ${fmt(previousValue)}(참고)`;
    }
    return `- ${metric.label}: 현재 ${fmt(currentValue)} / 직전 ${fmt(previousValue)} / 1년전 ${fmt(yearAgoValue)}`;
  });
  const heading = bundle.period === "week" ? "현재/직전 4주 기준/1년전/직전"
    : bundle.period === "month" ? "현재/직전 3개월 기준/1년전/직전"
    : bundle.period === "year" ? "올해 누계/전년 동일 누계/최근 3개년 평균"
    : "현재/직전/1년전";
  return `## 기간 비교 (${heading}) - ${scopeName}\n${lines.join("\n")}`;
}

function formatHourlyPatientSection(scopeName, current) {
  const byType = current.hourlyPatientCountsByDayType || {};
  const weekdayText = Object.entries(byType.weekday || {})
    .filter(([hour]) => Number(hour) >= 9 && Number(hour) <= 18)
    .map(([hour, count]) => `${Number(hour)}시 ${count}명`)
    .join(", ") || "(데이터 없음)";
  const saturdayText = Object.entries(byType.saturday || {})
    .filter(([hour]) => Number(hour) >= 9 && Number(hour) <= 14)
    .map(([hour, count]) => `${Number(hour)}시 ${count}명`)
    .join(", ") || "(데이터 없음)";
  return `## 시간대별 환자 수 - ${scopeName}\n- 평일(09~18시): ${weekdayText}\n- 토요일(09~14시): ${saturdayText}`;
}

function formatNurseAssignmentSection(current) {
  const assignments = current.nurseAssignmentsByDate || {};
  const dates = Object.keys(assignments).sort();
  if (!dates.length) return `## 날짜별 간호사 배정 - 전체\n(데이터 없음)`;
  const nurses = [...new Set(dates.flatMap(date => Object.keys(assignments[date] || {})))]
    .sort((a, b) => a === "미지정" ? 1 : b === "미지정" ? -1 : a.localeCompare(b, "ko"));
  const header = ["날짜", ...nurses, "합계"].join(" | ");
  const lines = dates.map(date => {
    const counts = nurses.map(name => Number(assignments[date]?.[name] || 0));
    const rowTotal = counts.reduce((sum, value) => sum + value, 0);
    return [date, ...counts, rowTotal].join(" | ");
  });
  return `## 날짜별 간호사 배정 - 전체\n${header}\n${lines.join("\n")}`;
}

function formatCountsSection(title, counts = {}, unit = "건") {
  const entries = Object.entries(counts || {}).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return `## ${title} - 전체\n(데이터 없음)`;
  return `## ${title} - 전체\n${entries.map(([name, count]) => `- ${name}: ${count}${unit}`).join("\n")}`;
}

function formatWeekdaySection(current) {
  const order = ["월", "화", "수", "목", "금", "토", "일"];
  const counts = current.weekdayCounts || {};
  const lines = order.filter(day => counts[day] !== undefined).map(day => `- ${day}: ${Number(counts[day] || 0).toFixed(1)}건`);
  if (!lines.length) return `## 요일별 평균 진료 건수 - 전체\n(데이터 없음)`;
  return `## 요일별 평균 진료 건수 - 전체\n${lines.join("\n")}`;
}

const AI_WEEKLY_METRICS = [
  { label: "진료 건수(일평균)", value: stats => Number(stats.visits || 0) / Math.max(1, Number(stats.clinicDays || 0)), digits: 1 },
  { label: "진료 환자(일평균)", value: stats => Number(stats.coreVisits || 0) / Math.max(1, Number(stats.clinicDays || 0)), digits: 1 },
  { label: "약환(일평균)", value: stats => Number(stats.prescriptionPatients || 0) / Math.max(1, Number(stats.clinicDays || 0)), digits: 1 },
  { label: "초진(일평균)", value: stats => Number(stats.newPatients || 0) / Math.max(1, Number(stats.clinicDays || 0)), digits: 1 },
  { label: "환자당 방문", value: stats => Number(stats.avgVisitsPerPatient || 0), digits: 2, suffix: "회", baseline: false },
  { label: "재진율(21일 완료)", value: stats => Number(stats.matureReturnRate ?? stats.returnRate ?? 0), rate: true },
  { label: "삼진율(21일 완료)", value: stats => Number(stats.matureThirdVisitRate ?? stats.thirdVisitRate ?? 0), rate: true },
  { label: "추나 이용률", value: stats => Number(stats.chunaPatientRate || 0), rate: true },
  { label: "약침 이용률", value: stats => Number(stats.pharmaPatientRate || 0), rate: true },
  { label: "약침패키지 결제(일평균)", value: stats => Number(stats.pharmaPackagePurchasePatients || 0) / Math.max(1, Number(stats.clinicDays || 0)), digits: 1 }
];

function formatWeeklyMetricValue(metric, stats) {
  const value = metric.value(stats || {});
  return metric.rate ? pct(value) : `${value.toFixed(metric.digits ?? 1)}${metric.suffix || ""}`;
}

function averageMetricText(metric, statsList = []) {
  if (metric.baseline === false || !statsList.length) return "-";
  const average = statsList.reduce((sum, stats) => sum + metric.value(stats || {}), 0) / statsList.length;
  return metric.rate ? pct(average) : `${average.toFixed(metric.digits ?? 1)}${metric.suffix || ""}`;
}

function baselineStatsFor(bundle, scope) {
  return bundle.period === "year" ? (scope.annualBaseline || []) : (scope.baselinePeriods || []);
}

function periodComparisonLabels(period) {
  if (period === "week") return { current: "이번 주", previous: "직전 주", baseline: "직전 4주 평균", yearAgo: "전년 동기" };
  if (period === "month") return { current: "최근 30일", previous: "이전 30일", baseline: "직전 3개 30일 평균", yearAgo: "전년 동기" };
  if (period === "quarter") return { current: "최근 90일", previous: "이전 90일", baseline: "직전 4개 90일 평균", yearAgo: "전년 동기" };
  return { current: "올해 누계", previous: "전년 동일 누계", baseline: "최근 3개년 동일 누계 평균", yearAgo: "" };
}

function formatWeeklyCoreKpis(bundle, scope) {
  const labels = periodComparisonLabels(bundle.period);
  const baselineStats = baselineStatsFor(bundle, scope);
  const header = bundle.period === "year"
    ? `지표 | ${labels.current} | ${labels.previous} | ${labels.baseline}`
    : `지표 | ${labels.current} | ${labels.previous} | ${labels.baseline} | ${labels.yearAgo}`;
  const lines = AI_WEEKLY_METRICS.map(metric => {
    const cells = [metric.label, formatWeeklyMetricValue(metric, scope.current), formatWeeklyMetricValue(metric, scope.previous), averageMetricText(metric, baselineStats)];
    if (bundle.period !== "year") cells.push(formatWeeklyMetricValue(metric, scope.yearAgo));
    return cells.join(" | ");
  });
  return `## 핵심 운영 지표 - 전체\n${header}\n${lines.join("\n")}`;
}

function formatExportManualPatients(bundle, scope) {
 if(!bundle.useDaily)return "";
 const labels=periodComparisonLabels(bundle.period),items=[[labels.current,scope.current],[labels.previous,scope.previous]];if(bundle.period!=="year")items.push([labels.yearAgo,scope.yearAgo]);
 return `## 수기 환자수 (개별 환자 전환 지표와 별도)
구분 | 내원 연인원 (수기 우선·서버 보충) | 수기 당일환자 등록합계 | 수기 신규 등록합계 | 당일환자 유효 등록일 | 신규 유효 등록일
${items.map(([label,stats])=>{const p=stats.dailyMetrics?.patients||{},value=k=>p[k]?.days?p[k].value.toLocaleString()+"명":"자료 없음";return [label,Number(stats.dailyMetrics?.perVisitCount??stats.visits??0).toLocaleString()+"명",value("patientCount"),value("newPatientCount"),p.patientCount?.days||0,p.newPatientCount?.days||0].join(" | ");}).join("\n")}
- 수기 신규 공란은 합계에 포함하지 않습니다. 등록일수와 진료일수를 함께 확인하십시오. 수기 신규는 서버 초진(재초진 포함 가능)과 정의가 다릅니다.`;
}

function formatWeeklyDataQuality(current) {
  const visits = Number(current.visits || 0);
  const financialCovered = Number(current.financialCoverage?.totalFee || 0);
  const diagnosisCovered = Object.values(current.diagnosisCounts || {}).reduce((sum, row) => sum + Number(row.count || 0), 0);
  const coverage = count => visits ? `${(count / visits * 100).toFixed(1)}%` : "0.0%";
  return `## 데이터 품질 (서버 개별 진료기록)
- 진료비 데이터: ${financialCovered} / ${visits}건 (${coverage(financialCovered)})
- 상병코드 데이터: ${diagnosisCovered} / ${visits}건 (${coverage(diagnosisCovered)})
- 진료시간 미확인: ${Number(current.unknownTimeVisits || 0)}건
- 금액 평균: 수기 반영 시 수기 금액과 당일환자수 우선·공란은 서버 보충, 미반영 시 진료비 기록이 있는 진료 기준입니다.
- 재진·삼진·4회 이상 전환은 21일 관찰이 완료된 초진 코호트를 우선 해석하십시오.`;
}

function formatWeeklyCohort(current) {
  const funnel = current.cohortFunnel || {};
  const eligible = Number(funnel.eligible || 0);
  const rate = value => eligible ? `${(Number(value || 0) / eligible * 100).toFixed(1)}%` : "-";
  const treatmentLines = (current.treatmentRetention || []).map(row => {
    const lowSample = Number(row.eligible || 0) < 10 ? " · 표본 적음" : "";
    return `- ${row.name}: 추적 완료 초진 ${Number(row.eligible || 0)}명, 재진 ${pct(row.returnRate)}, 삼진 ${pct(row.thirdVisitRate)}${lowSample}`;
  });
  return `## 초진 전환 퍼널
- 21일 추적 완료 초진: ${eligible}명
- 재진 도달: ${Number(funnel.second || 0)}명 (${rate(funnel.second)})
- 삼진 도달: ${Number(funnel.third || 0)}명 (${rate(funnel.third)})
- 4회 이상 도달: ${Number(funnel.fourthPlus || 0)}명 (${rate(funnel.fourthPlus)})
- 초진 1명당 21일 평균 후속 방문: ${Number(current.avgMatureFollowupVisits || 0).toFixed(1)}회
- 초진 1명당 21일 평균 후속 진료비: ${Math.round(Number(current.avgMatureFollowupCombinedFee || 0)).toLocaleString()}원

## 초진 당일 치료별 전환
${treatmentLines.length ? treatmentLines.join("\n") : "(데이터 없음)"}`;
}

function exportMoney(value) { return value === null || value === undefined ? "자료 없음" : Math.round(value).toLocaleString()+"원"; }
function exportRate(value) { return value === null || value === undefined ? "자료 없음" : pct(value); }
function weeklyFinancialValues(stats = {}, totalDivisor = 1) {
  const totals = stats.financialTotals || {}, coverage = stats.financialCoverage || {};
  const available = stats.financialAggregate ? (stats.financialTrend || []).some(row=>row.hasCombinedFinance) : Object.values(coverage).some(v=>Number(v)>0);
  const nonAvailable = stats.financialAggregate ? (stats.financialTrend || []).some(row=>row.hasNoncoveredFinance) : Number(coverage.nonCoveredAmount||0)>0;
  const totalFee = available ? Number(totals.totalFee||0) : null;
  const nonCovered = nonAvailable ? Number(totals.nonCoveredAmount||0) : null;
  const combined = available ? Number(totals.totalFee||0)+Number(totals.nonCoveredAmount||0) : null;
  const visits = Number(stats.financialAggregate ? stats.dailyMetrics?.perVisitCount : coverage.totalFee||0),days=Number(stats.dailyMetrics?.financeDays||stats.clinicDays||0),patients=Number(stats.totalPatients||0);
  return {combined:combined===null?null:combined/totalDivisor,totalFee,nonCovered,claim:available?Number(totals.claimAmount||0):null,copay:available?Number(totals.insuredCopay||0):null,auto:stats.financialAggregate&&available?Number(totals.autoAmount||0):null,perDay:combined!==null&&days?combined/days:null,perVisit:combined!==null&&visits?combined/visits:null,perPatient:combined!==null&&patients?combined/patients:null,nonCoveredRate:combined&&nonCovered!==null?nonCovered/combined:null};
}
function averageFinancialValues(statsList = []) {
 const values=statsList.map(stats=>weeklyFinancialValues(stats));return Object.fromEntries(["combined","perDay","perVisit","perPatient","nonCoveredRate","claim","copay","nonCovered","auto"].map(key=>{const valid=values.map(r=>r[key]).filter(v=>v!==null&&v!==undefined);return [key,valid.length?valid.reduce((s,v)=>s+v,0)/valid.length:null];}));
}
function formatWeeklyFinancial(bundle, scope) {
 const labels=periodComparisonLabels(bundle.period),rows=[[labels.current,weeklyFinancialValues(scope.current)],[labels.previous,weeklyFinancialValues(scope.previous)],[labels.baseline,averageFinancialValues(baselineStatsFor(bundle,scope))]];if(bundle.period!=="year")rows.push([labels.yearAgo,weeklyFinancialValues(scope.yearAgo)]);
 return `## 진료비
구분 | 총진료비 | 본인부담 | 공단청구 | 비급여 | 자보 | 진료일당 | 내원 1건당 | 고유 환자 1명당 | 비급여 비율
${rows.map(([label,f])=>[label,...["combined","copay","claim","nonCovered","auto","perDay","perVisit","perPatient"].map(k=>exportMoney(f[k])),exportRate(f.nonCoveredRate)].join(" | ")).join("\n")}
- 자보는 수기 반영 시 별도 집계합니다. 수기 미반영 시 서버의 총진료비에 포함될 수 있으며 별도 자보값은 자료 없음으로 표시합니다.
- 자료 없음은 0원과 구분합니다. 기준 평균은 값이 있는 비교 기간만 사용합니다.
- 내원 1건당: 수기 반영 시 일별 당일환자수 우선·공란은 서버 방문 건수, 미반영 시 금액 보유 진료 건수 기준입니다.`;
}

function aiDiagnosisRegion(row = {}) {
  const code = String(row.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const name = String(row.name || "").replace(/\s+/g, "");
  const has = pattern => pattern.test(name);
  if (has(/경추|경부|목|후경부/) || /^(M50|S13)/.test(code)) return "목";
  if (has(/요추|요통|허리|좌골|천장|골반|둔부/) || /^(M51|S33)/.test(code)) return "허리·골반";
  if (has(/어깨|견관절|회전근개|견갑/) || /^(M75|S43|S46)/.test(code)) return "어깨";
  if (has(/무릎|슬관절|반월상/) || /^(M17|S83)/.test(code)) return "무릎";
  if (has(/발목|족관절|족부|발가락|아킬레스|발/) || /^(S93|M76)/.test(code)) return "발목·발";
  if (has(/팔꿈치|주관절/) || /^S53/.test(code)) return "팔꿈치";
  if (has(/손목|수근|손가락|수부/) || /^S63/.test(code)) return "손목·손";
  if (has(/흉추|흉부|등통증|늑골|갈비/) || /^S23/.test(code)) return "흉추·흉부";
  if (has(/고관절|대퇴|종아리|하퇴/) || /^(M16|S73)/.test(code)) return "고관절·하지";
  if (has(/두통|편두통|안면|어지럼|현훈|신경통/) || /^(G43|G44|R42)/.test(code)) return "두부·신경";
  if (has(/소화|위염|복통|장염|변비|설사|역류|식체/) || /^K/.test(code)) return "소화기";
  if (has(/불면|수면|스트레스|불안/) || /^(G47|F4)/.test(code)) return "수면·스트레스";
  if (has(/감기|비염|기침|호흡|인후|기관지/) || /^J/.test(code)) return "호흡기";
  if (/^[MS]/.test(code)) return "기타 근골격·손상";
  return "기타·전신";
}

function formatWeeklyDiagnosis(current) {
  const diagnoses = Object.values(current.diagnosisCounts || {}).sort((a, b) => Number(b.count || 0) - Number(a.count || 0));
  const covered = diagnoses.reduce((sum, row) => sum + Number(row.count || 0), 0);
  const retention = Object.fromEntries((current.diagnosisRetention || []).map(row => [row.name, row]));
  const initials = current.initialDiagnosisCounts || {};
  const regions = {};
  for (const row of diagnoses) {
    const region = aiDiagnosisRegion(row);
    const item = regions[region] || (regions[region] = { count: 0, initial: 0, eligible: 0, returning: 0, third: 0 });
    const cohort = retention[row.code] || {};
    item.count += Number(row.count || 0);
    item.initial += Number(initials[row.code] ?? cohort.eligible ?? 0);
    item.eligible += Number(cohort.eligible || 0);
    item.returning += Number(cohort.returning || 0);
    item.third += Number(cohort.third || 0);
  }
  const regionLines = Object.entries(regions).sort((a, b) => b[1].count - a[1].count).map(([name, row]) => `- ${name}: ${row.count}건 (${covered ? (row.count / covered * 100).toFixed(1) : "0.0"}%), 초진 ${row.initial}명, 재진율 ${row.eligible ? pct(row.returning / row.eligible) : "-"}, 삼진율 ${row.eligible ? pct(row.third / row.eligible) : "-"}`);
  const groupMap = {};
  diagnoses.forEach(row => { const key = String(row.code || "").slice(0, 3) || "기타"; const group = groupMap[key] || (groupMap[key] = { count: 0, name: row.name || "-" }); group.count += Number(row.count || 0); });
  const groupLines = Object.entries(groupMap).sort((a, b) => b[1].count - a[1].count).slice(0, 10).map(([code, row]) => `- ${code} · ${row.name}: ${row.count}건 (${covered ? (row.count / covered * 100).toFixed(1) : "0.0"}%)`);
  return `## 상병 부위별
${regionLines.length ? regionLines.join("\n") : "(데이터 없음)"}

## 주요 상병군 Top 10
${groupLines.length ? groupLines.join("\n") : "(데이터 없음)"}`;
}

function formatWeeklyDoctors(current) {
  const retention = Object.fromEntries((current.doctorRetention || []).map(row => [row.name, row]));
  const names = [...new Set([...Object.keys(current.doctorCounts || {}), ...Object.keys(current.doctorFinancials || {})])];
  const lines = names.map(name => {
    const row = { ...(retention[name] || {}), ...(current.doctorFinancials?.[name] || {}) };
    const combined = Number(row.totalFee || 0) + Number(row.nonCoveredAmount || 0);
    const lowSample = Number(row.eligible || 0) < 10 ? " · 표본 적음" : "";
    return `${name} | ${Number(row.visits || 0)} | ${Number(row.avgVisitsPerDay || 0).toFixed(1)} | ${Number(row.avgVisitsPerPatient || 0).toFixed(2)}회 | ${Number(row.eligible || 0)} | ${pct(row.returnRate)} | ${pct(row.thirdVisitRate)} | ${Math.round(combined).toLocaleString()}원 | ${pct(combined ? Number(row.nonCoveredAmount || 0) / combined : 0)} | ${Math.round(Number(row.coveredVisits || 0) ? combined / Number(row.coveredVisits) : 0).toLocaleString()}원${lowSample}`;
  });
  return `## 원장별 데이터
원장 | 진료 | 일평균 | 환자당 방문 | 추적완료 초진 | 재진율 | 삼진율 | 총진료비 | 비급여 비율 | 건당 평균
${lines.length ? lines.join("\n") : "(데이터 없음)"}`;
}

function formatWeeklyOperations(current) {
  const weekday = formatWeekdaySection(current).replace("## 요일별 평균 진료 건수 - 전체\n", "");
  return `## 요일·시간대 운영
- 요일별 진료일당 평균
${weekday}
- 평일 및 토요일 시간대 환자
${formatHourlyPatientSection("전체", current).replace("## 시간대별 환자 수 - 전체\n", "")}`;
}

function formatWeeklyLongTrend(bundle, trend) {
  const rows = trend.trendStats || [];
  const unit = bundle.period === "week" ? "주" : bundle.period === "month" || bundle.period === "year" ? "월" : "분기";
  const title = bundle.period === "week" ? "최근 12주 추이" : bundle.period === "month" ? "최근 12개월 추이" : bundle.period === "quarter" ? "최근 8분기 추이" : "최근 36개월 추이";
  const header = `${unit} | 진료환자 일평균 | 초진 일평균 | 재진율 | 삼진율 | 총진료비 일평균 | 건당 평균 진료비 | 비급여 일평균 | 추나비율 | 약침비율`;
  const lines = rows.map(row => `${row.key} | ${Number(row.avgVisitsPerDay || 0).toFixed(1)} | ${Number(row.avgNewPatientsPerDay || 0).toFixed(1)} | ${pct(row.returnRate)} | ${pct(row.thirdVisitRate)} | ${exportMoney(row.avgCombinedFeePerDay)} | ${exportMoney(row.avgCombinedFeePerVisit)} | ${exportMoney(row.avgNonCoveredFeePerDay)} | ${pct(row.chunaPatientRate)} | ${pct(row.pharmaPatientRate)}`);
  return `## ${title}
${header}
${lines.length ? lines.join("\n") : "(데이터 없음)"}`;
}

function formatHigherPeriodContext(bundle, current) {
  if (!bundle.contextStats?.length) return "";
  const labels = periodComparisonLabels(bundle.period);
  const columns = [[labels.current, current], ...bundle.contextStats.map(item => [item.label, item.stats])];
  const metricRows = [
    ["진료환자 일평균", stats => periodAverageValueServer(stats, "avgVisitsPerDay").toFixed(1)],
    ["초진 일평균", stats => periodAverageValueServer(stats, "avgNewPatientsPerDay").toFixed(1)],
    ["재진율", stats => pct(stats.returnRate)],
    ["삼진율", stats => pct(stats.thirdVisitRate)],
    ["총진료비 일평균", stats => exportMoney(weeklyFinancialValues(stats).perDay)],
    ["건당 평균 진료비", stats => exportMoney(weeklyFinancialValues(stats).perVisit)],
    ["비급여 비율", stats => exportRate(weeklyFinancialValues(stats).nonCoveredRate)],
    ["추나 이용률", stats => pct(stats.chunaPatientRate)],
    ["약침 이용률", stats => pct(stats.pharmaPatientRate)]
  ];
  const header = ["지표", ...columns.map(([label]) => label)].join(" | ");
  const lines = metricRows.map(([label, value]) => [label, ...columns.map(([, stats]) => value(stats))].join(" | "));
  return `## 상위 기간 문맥
${header}
${lines.join("\n")}

현재 기간의 변화가 더 긴 기간과 같은 방향인지, 일시적 변동인지 구분하는 참고 자료입니다.`;
}

function formatInnerPeriodFlow(bundle) {
  const rows = bundle.detailStats?.trendStats || [];
  if (!rows.length) return "";
  const unitLabel = bundle.detailUnit === "week" ? "주차" : "월";
  const title = bundle.detailUnit === "week" ? "30일 내 주차별 흐름" : "90일 내 월별 흐름";
  const lines = rows.map(row => `${row.key} | ${Number(row.avgVisitsPerDay || 0).toFixed(1)} | ${Number(row.avgNewPatientsPerDay || 0).toFixed(1)} | ${pct(row.returnRate)} | ${pct(row.thirdVisitRate)} | ${exportMoney(row.avgCombinedFeePerDay)} | ${exportMoney(row.avgCombinedFeePerVisit)} | ${pct(row.chunaPatientRate)} | ${pct(row.pharmaPatientRate)}`);
  return `## ${title}
${unitLabel} | 진료환자 일평균 | 초진 일평균 | 재진율 | 삼진율 | 총진료비 일평균 | 건당 평균 진료비 | 추나비율 | 약침비율
${lines.join("\n")}`;
}

function formatLongTermDbInsights(bundle) {
  const { start, end } = bundle.range;
  const patients = listPatients();
  const patientHistoryRows = [];
  const activeRows = [];
  const ageBands = { "0~19세": 0, "20~39세": 0, "40~64세": 0, "65세 이상": 0, "연령 미확인": 0 };
  const genderCounts = {};
  const insuranceCounts = {};
  const lifecycle = { newPatients: 0, reinitialPatients: 0, continuingPatients: 0 };
  const coverageDates = { visit: "", treatment: "", diagnosis: "", fee: "", package: "", appointment: "" };
  const packagePatients = new Set();
  const packageUsagePatients = new Set();
  let packagePurchases = 0;
  let packagePurchaseQty = 0;
  let packageUsages = 0;
  let packageUsageQty = 0;
  const rememberDate = (key, date) => {
    const value = String(date || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
    if (!coverageDates[key] || value < coverageDates[key]) coverageDates[key] = value;
  };

  for (const patient of patients) {
    const coreDates = nonPrescriptionVisitDatesOf(patient);
    patientHistoryRows.push({ patient, coreDates, newDates: newVisitDatesOf(patient) });
    coreDates.forEach(date => {
      rememberDate("visit", date);
      const entry = getVisitRecord(patient, date);
      if (Array.isArray(entry.treatments) && entry.treatments.length) rememberDate("treatment", date);
      if (String(entry.diagnosisCode || "").trim()) rememberDate("diagnosis", date);
      if ([entry.totalFee, entry.claimAmount, entry.insuredCopay, entry.nonCoveredAmount].some(value => Number(value || 0) !== 0)) rememberDate("fee", date);
    });
    Object.keys(patient.appointmentHistory || {}).forEach(date => rememberDate("appointment", date));

    const rangeDates = coreDates.filter(date => date >= start && date <= end);
    if (rangeDates.length) {
      const firstRangeDate = rangeDates[0];
      const previousDate = coreDates.filter(date => date < firstRangeDate).at(-1) || "";
      if (!previousDate) lifecycle.newPatients += 1;
      else if (firstRangeDate > addDays(previousDate, 90)) lifecycle.reinitialPatients += 1;
      else lifecycle.continuingPatients += 1;
      activeRows.push(patient);

      const age = Number(patient.age || 0);
      const ageKey = !age ? "연령 미확인" : age < 20 ? "0~19세" : age < 40 ? "20~39세" : age < 65 ? "40~64세" : "65세 이상";
      ageBands[ageKey] += 1;
      const gender = String(patient.gender || "").trim() || "성별 미확인";
      genderCounts[gender] = (genderCounts[gender] || 0) + 1;
      const insurance = getPatientInsuranceType(patient) || "보험 미확인";
      insuranceCounts[insurance] = (insuranceCounts[insurance] || 0) + 1;
    }

    const packages = patient.packages && typeof patient.packages === "object" ? patient.packages : {};
    Object.entries(packages).forEach(([key, pkg]) => {
      if (!String(key).startsWith("p")) return;
      for (const entry of Array.isArray(pkg?.purchases) ? pkg.purchases : []) {
        const date = String(entry?.date || "").trim();
        const qty = Number(entry?.qty ?? entry?.totalQty ?? 0) || 0;
        if (qty > 0) rememberDate("package", date);
        if (qty <= 0 || entry?.kind === "bonus" || date < start || date > end) continue;
        packagePatients.add(patient.patientId || patient.chartNo);
        packagePurchases += 1;
        packagePurchaseQty += qty;
      }
      for (const entry of Array.isArray(pkg?.usages) ? pkg.usages : []) {
        const date = String(entry?.date || "").trim();
        const qty = Number(entry?.qty ?? entry?.totalQty ?? 0) || 0;
        if (qty > 0) rememberDate("package", date);
        if (qty <= 0 || date < start || date > end) continue;
        packageUsagePatients.add(patient.patientId || patient.chartNo);
        packageUsages += 1;
        packageUsageQty += qty;
      }
    });
  }

  const cohortLines = [30, 90, 180].map(days => {
    const cohortStart = addDays(start, -days);
    const cohortEnd = addDays(end, -days);
    let eligible = 0;
    let second = 0;
    let third = 0;
    let fourth = 0;
    let totalVisits = 0;
    let totalFee = 0;
    for (const { patient, coreDates: dates, newDates } of patientHistoryRows) {
      for (const firstDate of newDates.filter(date => date >= cohortStart && date <= cohortEnd && !isPrescriptionVisit(patient, date))) {
        eligible += 1;
        const followupEnd = addDays(firstDate, days - 1);
        const cohortDates = dates.filter(date => date >= firstDate && date <= followupEnd);
        totalVisits += cohortDates.length;
        if (cohortDates.length >= 2) second += 1;
        if (cohortDates.length >= 3) third += 1;
        if (cohortDates.length >= 4) fourth += 1;
        cohortDates.forEach(date => {
          const entry = getVisitRecord(patient, date);
          totalFee += Number(entry.totalFee || 0) + Number(entry.nonCoveredAmount || 0);
        });
      }
    }
    const rate = value => eligible ? `${(value / eligible * 100).toFixed(1)}%` : "-";
    return `- ${days}일 완료 코호트 (${cohortStart} ~ ${cohortEnd} 초진·재초진): ${eligible}명, 재진 ${second}명(${rate(second)}), 삼진 ${third}명(${rate(third)}), 4회 이상 ${fourth}명(${rate(fourth)}), 1명당 방문 ${eligible ? (totalVisits / eligible).toFixed(1) : "-"}회, 1명당 누적 진료비 ${eligible ? Math.round(totalFee / eligible).toLocaleString() : "-"}원`;
  });
  const countLines = counts => Object.entries(counts).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]).map(([label, count]) => `${label} ${count}명`).join(", ") || "(데이터 없음)";
  const coverageLine = (label, key) => `- ${label}: ${coverageDates[key] || "확인 불가"}부터 확인됨`;

  return `## 장기 DB 보강 지표
### 현재 기간 환자 생애주기
- 진료 환자 ${activeRows.length}명: 완전 신규 ${lifecycle.newPatients}명, 90일 초과 후 복귀(재초진) ${lifecycle.reinitialPatients}명, 지속 내원 ${lifecycle.continuingPatients}명

### 완료 코호트 장기 전환·가치
${cohortLines.join("\n")}
- 서로 다른 관찰기간의 완료 코호트이므로 30일·90일·180일 수치를 같은 환자군의 연속 변화로 오해하지 마십시오.

### 현재 기간 환자 구성
- 연령: ${countLines(ageBands)}
- 성별: ${countLines(genderCounts)}
- 보험: ${countLines(insuranceCounts)}

### 현재 기간 약침 패키지 흐름
- 결제: ${packagePatients.size}명, ${packagePurchases}건, ${packagePurchaseQty}회 등록
- 실제 차감: ${packageUsagePatients.size}명, ${packageUsages}건, ${packageUsageQty}회 사용
- 결제와 차감은 같은 환자·같은 패키지 코호트를 직접 연결한 전환율이 아니라 기간 내 흐름입니다.

### 장기 데이터 확인 시작일
${coverageLine("방문", "visit")}
${coverageLine("치료", "treatment")}
${coverageLine("상병코드", "diagnosis")}
${coverageLine("진료비", "fee")}
${coverageLine("패키지", "package")}
${coverageLine("예약", "appointment")}
- 시작일 이전의 0건은 실제 미발생이 아니라 미기록일 수 있으므로 장기 감소로 단정하지 마십시오.`;
}

function formatPeriodAnalysisRequest(bundle) {
  const periodLabel = AI_PERIOD_LABELS[bundle.period] || "기간";
  const commonContext = `
분석 대상 한의원은 부산광역시 사하구 다대동, 다대포해수욕장 인근의 경희홍익한의원입니다.
고정 진료 일정상 허진혁 원장은 월~금 전일 및 토요일 진료하며, 김상준 원장은 화요일 전일 휴진입니다. 원장별 진료량·초진 유입·진료비를 비교할 때 단순 총량만 비교하지 말고 실제 진료일 수와 진료 가능 시간 차이를 반드시 보정하십시오. 공휴일이나 임시 휴진이 고정 휴진일과 겹친 경우 중복해서 영향으로 계산하지 마십시오.
내부 지표뿐 아니라 해당 기간의 확인 가능한 외부 환경도 함께 고려하십시오. 외부 환경에는 기온·강수·폭염·한파·태풍·미세먼지 등 날씨, 공휴일·명절·방학·개학, 다대포 지역 행사와 관광객 변화, 지하철·도로·주차 등 접근성, 감염병 유행, 주요 사회 일정과 소비 환경이 포함됩니다. 원장 휴진·진료시간 변경·직원 결원·대기시간·예약 여력·홍보·문자 발송·가격 및 행사 변경 등 병원 내부 운영 사건도 가능한 영향 요인으로 구분해 살펴보십시오.
확인되지 않은 외부 상황을 만들어내지 말고, 자료가 없으면 ‘확인 필요’로 표시하십시오. 시점과 변화 방향이 일치하더라도 인과관계로 단정하지 말고 내부 요인, 외부 요인, 데이터 품질 문제를 구분하십시오.
총진료비 변화는 환자 수, 실제 진료일 수, 진료일당 환자, 건당 진료비, 비급여 금액과 비율로 나누어 해석하십시오. 단순 수치 나열을 피하고 서로 관련된 지표를 연결하십시오. 표본이 작거나 데이터 보유율이 낮으면 단정하지 마십시오.`;

  if (bundle.period === "week") {
    return `# 주간 경영 분석 요청

아래 데이터로 최근 완료된 7일 진료 기간의 단기 운영 변화를 분석하십시오.

분석 우선순위:
1. 환자 수와 초진 유입이 직전 주, 직전 4주 평균, 전년 동기와 비교해 실제로 달라졌는지
2. 실제 진료일 수, 진료일당 환자, 원장별 진료량, 요일·시간대 혼잡과 예약 운영 병목
3. 총진료비, 건당 진료비, 비급여 금액·비율 및 환자당 가치 변화
4. 추나·약침 이용률과 치료 구성 변화
5. 상병 부위·상병군 구성의 단기 변화
6. 날씨·공휴일·지역 행사·접근성·병원 내부 운영 사건과 변화 시점의 일치 여부

선택한 7일에 유입된 초진은 21일 추적이 끝나지 않았으므로 그 주의 재진·삼진·4회 이상 전환 성과를 평가하지 마십시오. 전환 지표는 21일 관찰이 완료된 과거 초진 코호트만 별도의 참고 신호로 해석하고, 완료 표본이 10명 미만이면 결론을 내리지 마십시오.
${commonContext}
마지막에 핵심 평가, 가능한 원인, 다음 주 실행·확인 항목 3~5개와 각 항목에서 확인할 지표를 제안하십시오.`;
  }

  if (bundle.period === "month") {
    return `# 30일 경영 분석 요청

아래 데이터로 최근 30일의 운영 및 환자 흐름 변화를 분석하십시오.

분석 우선순위:
1. 환자 수, 초진 유입, 진료일당 환자의 주차별 흐름과 직전 30일·직전 3개 30일 평균·전년 동기 비교
2. 21일 추적 완료 초진의 재진·삼진·4회 이상 전환과 초진 당일 치료별 차이
3. 총진료비, 건당 진료비, 비급여 금액·비율 및 환자당 가치 변화
4. 추나·약침 이용률과 패키지 결제 변화
5. 상병 부위·상병군 및 원장별 진료량·전환율·진료비 차이
6. 요일·시간대 병목과 예약 운영
7. 날씨·공휴일·지역 행사·접근성·병원 내부 운영 사건이 주차별 변화와 겹치는지

최근 21일에 유입된 초진은 추적 중이므로 완료 코호트와 섞어 전환 성과를 평가하지 마십시오. 완료 코호트의 표본 크기와 데이터 보유율을 함께 제시하십시오.
${commonContext}
마지막에 핵심 평가, 가능한 원인, 다음 30일 실행·확인 항목 3~5개와 각 항목에서 확인할 지표를 제안하십시오.`;
  }

  if (bundle.period === "quarter") {
    return `# 90일 경영 분석 요청

아래 데이터로 최근 90일의 중기 변화와 구조적 신호를 분석하십시오.

분석 우선순위:
1. 환자 수, 초진 유입, 진료일당 환자의 월별 흐름과 직전 90일·직전 4개 90일 평균·전년 동기 비교
2. 21일 추적 완료 초진의 재진·삼진·4회 이상 전환, 초진 당일 치료·상병군·원장별 차이
3. 총진료비, 건당 진료비, 비급여 금액·비율 및 환자당 가치 변화
4. 추나·약침 이용률, 치료 구성 및 패키지 결제 변화
5. 상병 부위·상병군 구성과 계절적 변화
6. 원장별 진료량·전환율·진료비 차이
7. 요일·시간대 운영 병목과 예약 여력
8. 계절 날씨·연휴·지역 행사·접근성·감염병·병원 내부 정책 변화와 월별 지표의 연관성

전환 분석은 21일 추적 완료 코호트를 기준으로 하되 최근 미완료 초진은 분리하십시오. 관찰된 차이가 일시적 변동인지 반복되는 추세인지 장기 흐름과 비교하십시오.
${commonContext}
마지막에 핵심 평가, 가능한 원인, 다음 분기 실행·확인 항목 3~5개와 각 항목에서 확인할 지표를 제안하십시오.`;
  }

  return `# 연간 누계 경영 분석 요청

아래 데이터로 올해 누계의 장기 성과와 구조 변화를 분석하십시오.

분석 우선순위:
1. 환자 수, 초진 유입, 진료일당 환자의 월별 추세와 전년 동일 누계·최근 3개년 동일 누계 평균 비교
2. 21일 추적 완료 초진의 재진·삼진·4회 이상 전환과 연중 변화
3. 총진료비, 건당 진료비, 비급여 금액·비율 및 환자당 가치의 구조 변화
4. 추나·약침 이용률, 치료 구성 및 패키지 결제의 장기 변화
5. 상병 부위·상병군의 계절성과 환자 구성 변화
6. 원장별 진료량·전환율·진료비 및 환자 구성 차이
7. 월별 운영 병목과 진료일·휴진·인력·예약 여력 변화
8. 계절 날씨, 명절·방학·지역 관광과 행사, 감염병, 접근성, 가격·홍보·운영 정책 변경의 영향 가능성

개별 며칠의 날씨나 사건으로 연간 변화를 설명하지 말고 월별 반복성, 전년 동기 및 장기 추세가 함께 뒷받침되는지 확인하십시오. 연중 최근 21일의 미완료 초진은 전환 평가에서 분리하십시오.
${commonContext}
마지막에 핵심 평가, 가능한 원인, 남은 연도의 실행·확인 항목 3~5개와 각 항목에서 확인할 지표를 제안하십시오.`;
}

function formatWeeklyDataExportText(bundle) {
  const scope = bundle.scopes["전체"];
  const doctors = bundle.scopeNames.filter(name => name !== "전체");
  const periodLabel = AI_PERIOD_LABELS[bundle.period] || "기간";
  const labels = periodComparisonLabels(bundle.period);
  const baselineLine = bundle.period === "year"
    ? `- ${labels.baseline}: 전년도부터 3년 전까지 각각 ${bundle.range.start.slice(5)} ~ ${bundle.range.end.slice(5)} 동일 누계 기간`
    : `- ${labels.baseline}: ${bundle.baselineRange.start} ~ ${bundle.baselineRange.end} 범위의 독립된 동일 길이 구간별 평균`;
  const yearAgoLine = bundle.period === "year" ? "" : `\n- 전년 동기: ${bundle.yearAgoRange.start} ~ ${bundle.yearAgoRange.end}`;
  return [formatPeriodAnalysisRequest(bundle),
  `## 집계 기준
- ${labels.current}: ${bundle.range.start} ~ ${bundle.range.end}
- ${labels.previous}: ${bundle.previousRange.start} ~ ${bundle.previousRange.end}${yearAgoLine}
${baselineLine}
- 장기 추이: ${bundle.trendRange.start} ~ ${bundle.trendRange.end}
- 진료일: ${labels.current} ${scope.current.clinicDays}일 / ${labels.previous} ${scope.previous.clinicDays}일
- 수기 반영: ${bundle.useDaily ? "사용 (엑셀·구글 등록값 우선, 공란은 서버 보충)" : "미사용 (진료보드 원자료)"}
- 수기 환자수·신규는 개별 환자의 초진·재진 코호트와 별도 집계합니다. 원장별·환자별 전환 분석은 서버 진료기록 기준입니다.
- 원장: ${doctors.join(", ") || "(등록된 원장 없음)"}
- 환자 이름·연락처 등 개인정보는 포함되어 있지 않습니다.`,
  formatWeeklyDataQuality(scope.current),
  formatWeeklyCoreKpis(bundle, scope),
  formatExportManualPatients(bundle, scope),
  formatLongTermDbInsights(bundle),
  formatHigherPeriodContext(bundle, scope.current),
  formatInnerPeriodFlow(bundle),
  formatWeeklyCohort(scope.current),
  formatWeeklyFinancial(bundle, scope),
  formatWeeklyDiagnosis(scope.current),
  formatWeeklyDoctors(scope.current),
  formatWeeklyOperations(scope.current),
  formatCountsSection("치료별 횟수", scope.current.treatmentCounts, "건"),
  formatCountsSection("치료조합 Top 10", Object.fromEntries(Object.entries(scope.current.treatmentComboCounts || {}).sort((a, b) => b[1] - a[1]).slice(0, 10)), "건"),
  formatWeeklyLongTrend(bundle, scope.trend)].filter(Boolean).join("\n\n");
}

function formatPeriodDataExportText(bundle) {
  return formatWeeklyDataExportText(bundle);
}

function getPatientById(patientId) {
  ensurePatientCache();
  return patientCache.get(normalizeSearchText(patientId)) || null;
}

function getPatientsByChartNo(chartNo) {
  const normalized = normalizeChartNo(chartNo);
  if (!normalized) return [];
  ensurePatientCache();
  return [...(patientChartIndex.get(normalized) || [])]
    .map(patientId => patientCache.get(patientId))
    .filter(Boolean)
    .sort(patientSort);
}

function getPatient(chartNo) {
  return getPatientsByChartNo(chartNo)[0] || null;
}

function getPatients(chartNos) {
  const records = [];
  for (const chartNo of chartNos) {
    const normalized = normalizeChartNo(chartNo);
    if (!normalized) continue;
    records.push(...getPatientsByChartNo(normalized));
  }
  return records;
}

function getRecentPatientVisitDetails(record = {}, limit = 4) {
  const today = getLocalDateKey();
  const visitHistory = record.visitHistory && typeof record.visitHistory === "object" ? record.visitHistory : {};
  const memo2History = record.memo2History && typeof record.memo2History === "object" ? record.memo2History : {};
  const dates = [...new Set([
    ...(Array.isArray(record.visitDates) ? record.visitDates : []),
    ...Object.keys(visitHistory),
    ...Object.keys(memo2History)
  ].map(value => String(value || "").trim()))]
    .filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && date < today)
    .sort((a, b) => b.localeCompare(a))
    .slice(0, Math.max(1, Math.min(4, Number(limit) || 4)));

  return dates.map(date => {
    const entry = visitHistory[date] && typeof visitHistory[date] === "object" ? visitHistory[date] : {};
    const treatments = Array.isArray(entry.treatments)
      ? entry.treatments.map(value => String(value || "").trim()).filter(Boolean)
      : [];
    return {
      date,
      doctorName: String(entry.doctorName || "").trim(),
      treatments,
      memo2: String(entry.memo2 ?? memo2History[date] ?? "").trim()
    };
  });
}

function assertExistingPatientChartNo(patientId, chartNo) {
  const normalizedPatientId = normalizeSearchText(patientId);
  const normalizedChartNo = normalizeChartNo(chartNo);
  if (!normalizedPatientId || !normalizedChartNo) return;
  const existing = getPatientById(normalizedPatientId);
  const existingChartNo = normalizeChartNo(existing?.chartNo);
  if (!existingChartNo || existingChartNo === normalizedChartNo) return;
  if (!/^\d+$/.test(existingChartNo)
    && /^\d+$/.test(normalizedChartNo)
    && existingChartNo.replace(/\D/g, "") === normalizedChartNo) return;

  const error = new Error(
    `환자 내부 ID ${normalizedPatientId}는 차트번호 ${existingChartNo}에 연결되어 있어 ${normalizedChartNo}로 저장할 수 없습니다.`
  );
  error.statusCode = 409;
  error.code = "PATIENT_CHART_IDENTITY_CONFLICT";
  throw error;
}

function resolvePatientId(record = {}) {
  const chartNo = normalizeChartNo(record?.chartNo);
  if (!chartNo) throw new Error("chartNo is required");
  const requestedId = normalizeSearchText(record.patientId || record.patient_id);
  if (requestedId) {
    assertExistingPatientChartNo(requestedId, chartNo);
    return requestedId;
  }

  const name = normalizePatientName(record.name);
  if (name) {
    const sameName = getPatientsByChartNo(chartNo).find(patient => normalizePatientName(patient.name) === name);
    if (sameName?.patientId) return sameName.patientId;
  }

  const existing = getPatientsByChartNo(chartNo);
  if (!existing.length) return chartNo;
  if (!name && existing.length === 1) return existing[0].patientId;
  return makeDuplicatePatientId(chartNo, name || `unknown-${Date.now()}`);
}

function isPlainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function isEmptyMergeValue(value) {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return !value.trim();
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.values(value).every(isEmptyMergeValue);
  return false;
}

function mergePreferNonEmpty(existing, incoming) {
  if (isPlainObject(existing) && isPlainObject(incoming)) {
    const merged = { ...existing };
    for (const key of Object.keys(incoming)) {
      // 치료 경과 점수는 칸을 섞지 않고 더 최근 기록을 통째로 고른다(지움 기록의 score null 포함).
      merged[key] = key === "outcome" && (isPlainObject(existing[key]) || isPlainObject(incoming[key]))
        ? outcomeScores.laterOutcome(existing[key], incoming[key])
        : mergePreferNonEmpty(existing[key], incoming[key]);
    }
    return merged;
  }
  if (Array.isArray(incoming)) {
    return incoming.length || isEmptyMergeValue(existing) ? incoming : existing;
  }
  return isEmptyMergeValue(incoming) && !isEmptyMergeValue(existing) ? existing : incoming;
}

const CLINICAL_SETTINGS_FIELDS = [
  "packages",
  "spineSettings",
  "p6",
  "p13",
  "p초음파6",
  "p초음파13",
  "p자하거",
  "p라인"
];

function mergePatientImportRecord(record = {}, preserveExistingSettings = false) {
  const chartNo = normalizeChartNo(record?.chartNo);
  if (!chartNo) throw new Error("chartNo is required");
  const patientId = resolvePatientId(record);
  const existing = getPatientById(patientId) || {};
  const merged = mergePreferNonEmpty(existing, { ...record, patientId, chartNo });
  if (preserveExistingSettings && existing.patientId) {
    for (const field of CLINICAL_SETTINGS_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(existing, field)) merged[field] = existing[field];
    }
  }
  return merged;
}

function mergePatientPutRecord(existing = {}, record = {}, identity = {}) {
  const merged = {
    ...existing,
    ...record,
    ...identity
  };
  const history = [];
  const historyKeys = new Set();
  for (const entry of [
    ...(Array.isArray(existing.appointmentHistory) ? existing.appointmentHistory : []),
    ...(Array.isArray(record.appointmentHistory) ? record.appointmentHistory : [])
  ]) {
    if (!entry || typeof entry !== "object") continue;
    const key = JSON.stringify([
      String(entry.confirmedDate || ""),
      String(entry.result || ""),
      Number(entry.processedAt || 0),
      Array.isArray(entry.requestedDates) ? entry.requestedDates : []
    ]);
    if (historyKeys.has(key)) continue;
    historyKeys.add(key);
    history.push(entry);
  }
  const confirmedDates = new Set(history
    .map(entry => String(entry.confirmedDate || "").trim())
    .filter(Boolean));
  const legacyDates = [...new Set([
    ...(Array.isArray(existing.appointmentDates) ? existing.appointmentDates : []),
    existing.appointmentDate || ""
  ].map(value => String(value || "").trim())
    .filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value)))];
  const migratedAt = Number(existing.appointmentConfirmedAt || 0) || Date.now();
  for (const date of legacyDates) {
    if (confirmedDates.has(date)) continue;
    history.push({
      requestedDates: [date],
      confirmedDate: date,
      result: "confirmed",
      processedAt: migratedAt,
      migratedFromCurrentAppointment: true
    });
    confirmedDates.add(date);
  }
  if (history.length) merged.appointmentHistory = history;
  return merged;
}

function savePatient(record) {
  const chartNo = normalizeChartNo(record?.chartNo);
  if (!chartNo) throw new Error("chartNo is required");
  assertValidChartNo(chartNo);
  const patientId = resolvePatientId(record);
  const now = new Date().toISOString();
  // 현재 베드의 경과 점수를 방문 저장에 함께 반영한다.
  // 다른 화면이 예전 사본을 통째로 저장해도 날짜별로 더 최근 점수와 삭제 상태를 지킨다.
  const normalized = outcomeScores.preserveVisitOutcomes(getPatientById(patientId),
    outcomeScores.withLiveOutcomes({ ...record, patientId, chartNo }, getBedsState()));
  statements.upsertPatient.run(
    patientId,
    chartNo,
    normalizeSearchText(normalized.name),
    getPatientPhone(normalized),
    getPatientInsuranceType(normalized),
    encrypt(JSON.stringify(normalized)),
    now
  );
  syncPatientVisitIndex(normalized);
  indexCachedPatient(normalized);
  return normalized;
}

function encryptedPatientBackup(records, reason) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  // .json.enc signals the file is AES-256-GCM encrypted, not plain JSON.
  // Decrypt with: node server/decrypt-backup.js <file.json.enc> [out.json]
  const file = path.join(BACKUP_DIR, `patients-${reason}-${stamp}.json.enc`);
  const body = encrypt(JSON.stringify(records, null, 2));
  fs.writeFileSync(file, body, "utf8");
  return { file, body };
}

function backupPatients(records, reason) {
  const { file } = encryptedPatientBackup(records, reason);
  return file;
}

function parseBackupTimestampFromName(name) {
  const match = name.match(/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{3}))?Z/);
  if (!match) return null;
  const [, day, hh, mm, ss, ms = "000"] = match;
  const date = new Date(`${day}T${hh}:${mm}:${ss}.${ms}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function pruneSlackTextBackups(retentionDays = 1095) {
  if (!fs.existsSync(SLACK_BACKUP_DIR)) return { scanned: 0, deleted: 0, deletes: [] };
  const now = Date.now();
  const retentionMs = retentionDays * 24 * 60 * 60 * 1000;
  const deletes = [];
  const files = fs.readdirSync(SLACK_BACKUP_DIR, { withFileTypes: true })
    .filter(dirent => dirent.isFile() && /^slack-text-backup-.*\.txt$/i.test(dirent.name));
  for (const dirent of files) {
    const filePath = path.join(SLACK_BACKUP_DIR, dirent.name);
    const time = parseBackupTimestampFromName(dirent.name) || fs.statSync(filePath).mtime;
    if (now - time.getTime() <= retentionMs) continue;
    fs.unlinkSync(filePath);
    deletes.push(dirent.name);
  }
  return { scanned: files.length, deleted: deletes.length, deletes };
}

async function slackApi(method, params = {}) {
  if (!SLACK_TOKEN) throw new Error("SLACK_TOKEN 환경변수가 설정되지 않았습니다.");
  const body = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") body.set(key, String(value));
  });
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${SLACK_TOKEN}`,
      "Content-Type": "application/x-www-form-urlencoded; charset=utf-8"
    },
    body
  });
  const data = await response.json();
  if (!response.ok || !data.ok) {
    throw new Error(`Slack API ${method} 실패: ${data?.error || response.status}`);
  }
  return data;
}

async function listSlackChannels() {
  const channels = [];
  let cursor = "";
  do {
    const data = await slackApi("conversations.list", {
      types: "public_channel",
      exclude_archived: false,
      limit: 1000,
      cursor
    });
    channels.push(...(Array.isArray(data.channels) ? data.channels : []));
    cursor = data.response_metadata?.next_cursor || "";
  } while (cursor);
  return channels;
}

async function listSlackChannelsByTypes(types) {
  const channels = [];
  let cursor = "";
  do {
    const data = await slackApi("conversations.list", {
      types,
      exclude_archived: false,
      limit: 1000,
      cursor
    });
    channels.push(...(Array.isArray(data.channels) ? data.channels : []));
    cursor = data.response_metadata?.next_cursor || "";
  } while (cursor);
  return channels;
}

function normalizeSlackChannelName(value) {
  return String(value || "").trim().replace(/^#/, "").toLowerCase();
}

async function findSlackChannelByName(channelName) {
  const target = normalizeSlackChannelName(channelName);
  const publicChannels = await listSlackChannels();
  const foundPublic = publicChannels.find(channel => normalizeSlackChannelName(channel.name) === target);
  if (foundPublic) return foundPublic;

  try {
    const privateChannels = await listSlackChannelsByTypes("private_channel");
    return privateChannels.find(channel => normalizeSlackChannelName(channel.name) === target) || null;
  } catch {
    return null;
  }
}

async function readSlackChannelMessages(channelId, options = {}) {
  const messages = [];
  let cursor = "";
  do {
    const data = await slackApi("conversations.history", {
      channel: channelId,
      limit: 1000,
      cursor,
      oldest: options.oldest,
      latest: options.latest,
      inclusive: options.inclusive
    });
    messages.push(...(Array.isArray(data.messages) ? data.messages : []));
    cursor = data.response_metadata?.next_cursor || "";
  } while (cursor);
  return messages;
}

async function readSlackThreadReplies(channelId, threadTs) {
  const replies = [];
  let cursor = "";
  do {
    const data = await slackApi("conversations.replies", {
      channel: channelId,
      ts: threadTs,
      limit: 1000,
      cursor
    });
    replies.push(...(Array.isArray(data.messages) ? data.messages : []));
    cursor = data.response_metadata?.next_cursor || "";
  } while (cursor);
  return replies.filter(message => message.ts !== threadTs);
}

function formatSlackTimestamp(ts) {
  const seconds = Number.parseFloat(ts || "0");
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const date = new Date(seconds * 1000);
  return ymd(date) + " " + date.toTimeString().slice(0, 8);
}

function slackMessageUser(message = {}) {
  return message.user || message.username || message.bot_id || "Unknown_User";
}

function slackMessageText(message = {}) {
  return String(message.text || message.blocks?.map(block => block.text?.text).filter(Boolean).join(" ") || "(내용 없음)").replace(/\r?\n/g, "\\n");
}

async function readOnlineManagementSlackMessages(days = 2) {
  const safeDays = Math.min(30, Math.max(1, Number.parseInt(days, 10) || 2));
  const channel = await findSlackChannelByName(ONLINE_MANAGEMENT_SLACK_CHANNEL);
  if (!channel) throw new Error(`Slack channel not found: #${ONLINE_MANAGEMENT_SLACK_CHANNEL}`);
  if (!channel.is_member && !channel.is_archived) {
    try {
      await slackApi("conversations.join", { channel: channel.id });
    } catch {
      // Private channels cannot be joined through this API. If the token is not
      // already a member, conversations.history will return the Slack error.
    }
  }

  const oldestDate = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);
  const oldest = String(Math.floor(oldestDate.getTime() / 1000));
  const messages = await readSlackChannelMessages(channel.id, { oldest, inclusive: true });
  const rows = [...messages].reverse().map(message => ({
    ts: message.ts || "",
    time: formatSlackTimestamp(message.ts),
    user: slackMessageUser(message),
    text: slackMessageText(message)
  }));
  return {
    ok: true,
    channel: channel.name || ONLINE_MANAGEMENT_SLACK_CHANNEL,
    channelId: channel.id,
    days: safeDays,
    since: oldestDate.toISOString(),
    messages: rows
  };
}

function parseSlackMonth(value) {
  const month = String(value || "").trim();
  const match = month.match(/^(\d{4})-(\d{2})$/);
  if (!match) throw new Error("month는 YYYY-MM 형식이어야 합니다.");
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (year < 2000 || monthIndex < 0 || monthIndex > 11) throw new Error("month 값이 올바르지 않습니다.");
  const start = new Date(year, monthIndex, 1, 0, 0, 0, 0);
  const end = new Date(year, monthIndex + 1, 1, 0, 0, 0, 0);
  return { month, start, end };
}

async function readSlackChannelMonthText(channelName, monthValue) {
  const safeChannelName = String(channelName || DOCTOR1_SLACK_CHANNEL).trim() || DOCTOR1_SLACK_CHANNEL;
  const { month, start, end } = parseSlackMonth(monthValue);
  const channel = await findSlackChannelByName(safeChannelName);
  if (!channel) throw new Error(`Slack channel not found: #${safeChannelName}`);
  if (!channel.is_member && !channel.is_archived) {
    try {
      await slackApi("conversations.join", { channel: channel.id });
    } catch {
      // Private channels cannot be joined through this API. conversations.history
      // will return the Slack error if the token has no access.
    }
  }

  const messages = await readSlackChannelMessages(channel.id, {
    oldest: String(Math.floor(start.getTime() / 1000)),
    latest: String(Math.floor(end.getTime() / 1000)),
    inclusive: true
  });
  const rows = [...messages].reverse();
  const repliesByThread = new Map();
  const threadErrors = [];
  let threadReplyCount = 0;
  for (const message of rows) {
    if (Number(message.reply_count || 0) <= 0 || !message.ts) continue;
    try {
      const replies = await readSlackThreadReplies(channel.id, message.ts);
      repliesByThread.set(message.ts, replies);
      threadReplyCount += replies.length;
    } catch (error) {
      threadErrors.push(`스레드 ${message.ts} 조회 실패: ${error.message}`);
      repliesByThread.set(message.ts, []);
    }
  }
  const lines = [
    `=== Slack Channel Export: #${channel.name || safeChannelName} ===`,
    `Month: ${month}`,
    `Range: ${ymd(start)} 00:00:00 ~ ${ymd(new Date(end.getTime() - 1))} 23:59:59`,
    `Channel messages: ${rows.length}`,
    `Thread replies: ${threadReplyCount}`,
    `Total messages: ${rows.length + threadReplyCount}`,
    `Exported: ${new Date().toLocaleString("ko-KR")}`,
    ""
  ];
  if (!rows.length) {
    lines.push("(조회된 메시지가 없습니다.)");
  } else {
    for (const message of rows) {
      lines.push(`[${formatSlackTimestamp(message.ts)}] ${slackMessageUser(message)}: ${slackMessageText(message)}`);
      for (const reply of repliesByThread.get(message.ts) || []) {
        lines.push(`  ↳ [${formatSlackTimestamp(reply.ts)}] ${slackMessageUser(reply)}: ${slackMessageText(reply)}`);
      }
    }
  }
  if (threadErrors.length) {
    lines.push("", "=== Thread Errors ===", ...threadErrors);
  }
  return {
    ok: true,
    channel: channel.name || safeChannelName,
    month,
    messages: rows.length + threadReplyCount,
    channelMessages: rows.length,
    threadReplies: threadReplyCount,
    threadErrors,
    text: lines.join("\r\n")
  };
}

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function readGoogleServiceAccount() {
  if (!fs.existsSync(GOOGLE_SERVICE_ACCOUNT_FILE)) {
    const error = new Error(`구글 인증 파일을 찾지 못했습니다: ${GOOGLE_SERVICE_ACCOUNT_FILE}. 기존 util 구글 연동과 같은 서비스 계정 JSON 파일의 실제 경로를 GOOGLE_SERVICE_ACCOUNT_FILE에 설정한 뒤 서버를 재시작하세요.`);
    error.statusCode = 503;
    throw error;
  }
  return JSON.parse(fs.readFileSync(GOOGLE_SERVICE_ACCOUNT_FILE, "utf8"));
}

let googleTokenCache = null;

async function googleAccessToken(scopes) {
  const now = Math.floor(Date.now() / 1000);
  if (googleTokenCache?.accessToken && googleTokenCache.expiresAt > now + 60) {
    return googleTokenCache.accessToken;
  }

  const account = readGoogleServiceAccount();
  if (!account.client_email || !account.private_key) {
    throw new Error("service_account.json is missing client_email or private_key");
  }

  const header = base64UrlJson({ alg: "RS256", typ: "JWT" });
  const payload = base64UrlJson({
    iss: account.client_email,
    scope: scopes.join(" "),
    aud: "https://oauth2.googleapis.com/token",
    exp: now + 3600,
    iat: now
  });
  const signingInput = `${header}.${payload}`;
  const signature = crypto
    .createSign("RSA-SHA256")
    .update(signingInput)
    .sign(account.private_key.replace(/\\n/g, "\n"))
    .toString("base64url");

  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: `${signingInput}.${signature}`
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_description || data.error || `Google token request failed (${res.status})`);
  googleTokenCache = {
    accessToken: data.access_token,
    expiresAt: now + Number(data.expires_in || 3600)
  };
  return googleTokenCache.accessToken;
}

async function googleApi(url, options = {}) {
  const token = await googleAccessToken([
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/drive"
  ]);
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const res = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(options.body ? { "Content-Type": "application/json; charset=utf-8" } : {}),
        ...(options.headers || {})
      }
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text || null; }
    if (res.ok) return data;

    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < maxAttempts) {
      const retryAfterSeconds = Number(res.headers.get("retry-after") || 0);
      const delayMs = retryAfterSeconds > 0
        ? Math.min(retryAfterSeconds * 1000, 10000)
        : 350 * (2 ** (attempt - 1));
      console.warn(`[google] ${res.status} response; retrying in ${delayMs}ms (${attempt}/${maxAttempts})`);
      await new Promise(resolve => setTimeout(resolve, delayMs));
      continue;
    }

    const message = data?.error?.message || data?.error_description || data?.error || `Google API failed (${res.status})`;
    const error = new Error(typeof message === "string" ? message : JSON.stringify(message));
    error.statusCode = retryable ? 503 : res.status;
    throw error;
  }
}

function quoteSheetName(title) {
  return `'${String(title || "").replace(/'/g, "''")}'`;
}

function columnName(index) {
  let n = index + 1;
  let name = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function cellA1(rowIndex, colIndex) {
  return `${columnName(colIndex)}${rowIndex + 2}`;
}

function parseThirdVisitSheetDate(value) {
  const text = String(value || "").trim();
  const match = text.match(/^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})$/);
  if (!match) return "";
  return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
}

function formatThirdVisitSheetDate(value) {
  const text = String(value || "").trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return "";
  return `${Number(match[1])}. ${Number(match[2])}. ${Number(match[3])}`;
}

function compareIsoDate(a, b) {
  return String(a || "").localeCompare(String(b || ""));
}

function ensureSheetRow(values, rowIndex, columnCount) {
  while (values.length <= rowIndex) values.push(Array(columnCount).fill(""));
  while (values[rowIndex].length < columnCount) values[rowIndex].push("");
}

function thirdVisitInsuranceType(visitType) {
  return String(visitType || "").includes("자보") ? "자보" : "건보";
}

function buildThirdVisitUpdates(sheetValues, visits) {
  if (!sheetValues.length) throw new Error("선택한 워크시트가 비어 있습니다.");
  const headers = [...(sheetValues[0] || [])];
  while (headers.length <= 20) headers.push("");

  const rows = sheetValues.slice(1).map(row => {
    const next = [...row];
    while (next.length < headers.length) next.push("");
    return next;
  });
  const originalRows = rows.map(row => [...row]);
  const existingFirstDates = rows.map(row => String(row[18] || "").trim()).filter(Boolean);
  if (!existingFirstDates.length) throw new Error("기존 시트의 19번째 컬럼에서 마지막 진료일을 찾지 못했습니다.");
  const lastDate = parseThirdVisitSheetDate(existingFirstDates[existingFirstDates.length - 1]);
  if (!lastDate) throw new Error(`기존 시트의 마지막 진료일 형식을 읽지 못했습니다: ${existingFirstDates[existingFirstDates.length - 1]}`);
  const existingFirstVisitKeys = new Set(rows
    .map(row => {
      const name = String(row[1] || "").trim();
      const firstDate = parseThirdVisitSheetDate(row[18]);
      return name && firstDate ? `${name}\u0000${firstDate}` : "";
    })
    .filter(Boolean));
  const existingRevisitVisitKeys = new Set(rows.flatMap(row => {
    const name = String(row[1] || "").trim();
    if (!name) return [];
    return [parseThirdVisitSheetDate(row[19]), parseThirdVisitSheetDate(row[20])]
      .filter(Boolean)
      .map(date => `${name}\u0000${date}`);
  }));

  const periodRows = visits
    .filter(row => row.name && compareIsoDate(row.visitDate, lastDate) >= 0)
    .map(row => ({
      name: String(row.name || "").trim(),
      doctorName: String(row.doctorName || "").trim(),
      visitType: String(row.visitType || "").trim(),
      chiefComplaint: String(row.chiefComplaint || "").trim(),
      visitDate: row.visitDate,
      sheetDate: formatThirdVisitSheetDate(row.visitDate)
    }))
    .filter(row => row.name && row.sheetDate);

  const newRows = periodRows
    .filter(row => normalizeVisitType(row.visitType) === "초진" && !isPrescriptionChiefComplaint(row.chiefComplaint))
    .filter(row => !existingFirstVisitKeys.has(`${row.name}\u0000${row.visitDate}`))
    .sort((a, b) => compareIsoDate(a.visitDate, b.visitDate));

  let lastFirstDateIndex = -1;
  rows.forEach((row, index) => {
    if (String(row[18] || "").trim()) lastFirstDateIndex = index;
  });

  const changedRows = new Set();
  newRows.forEach((row, index) => {
    const rowIndex = lastFirstDateIndex + 1 + index;
    ensureSheetRow(rows, rowIndex, headers.length);
    const values = [
      "",
      row.name,
      row.doctorName,
      thirdVisitInsuranceType(row.visitType),
      ...Array(14).fill(""),
      row.sheetDate
    ];
    for (let col = 0; col < values.length; col += 1) rows[rowIndex][col] = values[col];
    changedRows.add(rowIndex);
  });

  rows.forEach(row => { row[1] = String(row[1] || "").trim(); });

  const revisitRows = periodRows
    .filter(row => normalizeVisitType(row.visitType) === "재진" && !isPrescriptionChiefComplaint(row.chiefComplaint))
    .filter(row => !existingRevisitVisitKeys.has(`${row.name}\u0000${row.visitDate}`))
    .sort((a, b) => compareIsoDate(a.visitDate, b.visitDate));
  const existingRevisitNames = new Set(rows.filter(row => revisitRows.some(visit => visit.name === row[1])).map(row => row[1]));
  const missingRevisitNames = [...new Set(revisitRows.map(row => row.name).filter(name => !existingRevisitNames.has(name)))].sort();

  for (const row of revisitRows) {
    const rowIndex = rows.map((sheetRow, index) => sheetRow[1] === row.name ? index : -1).filter(index => index >= 0).pop();
    if (rowIndex === undefined) continue;

    const firstDate = parseThirdVisitSheetDate(rows[rowIndex][18]);
    if (!firstDate) continue;
    if (compareIsoDate(row.visitDate, firstDate) <= 0) continue;
    if (compareIsoDate(row.visitDate, addDays(firstDate, 21)) > 0) continue;

    if (!String(rows[rowIndex][19] || "").trim()) {
      rows[rowIndex][19] = row.sheetDate;
      changedRows.add(rowIndex);
      continue;
    }
    if (rows[rowIndex][19] === row.sheetDate) continue;

    const secondDate = parseThirdVisitSheetDate(rows[rowIndex][19]);
    if (!String(rows[rowIndex][20] || "").trim() && secondDate && compareIsoDate(secondDate, row.visitDate) < 0) {
      rows[rowIndex][20] = row.sheetDate;
      changedRows.add(rowIndex);
    }
  }

  const updateCols = [1, 2, 3, 18, 19, 20];
  const updates = [];
  for (const rowIndex of [...changedRows].sort((a, b) => a - b)) {
    for (const colIndex of updateCols) {
      updates.push({
        rowIndex,
        colIndex,
        range: cellA1(rowIndex, colIndex),
        previousValue: originalRows[rowIndex]?.[colIndex] || "",
        nextValue: rows[rowIndex][colIndex] || "",
        values: [[rows[rowIndex][colIndex] || ""]]
      });
    }
  }

  return {
    lastDate: formatThirdVisitSheetDate(lastDate),
    totalVisits: periodRows.length,
    newPatients: newRows.length,
    revisitPatients: revisitRows.length,
    missingRevisitNames,
    changedRows: [...changedRows].sort((a, b) => a - b),
    updates,
    sheetValues: [headers, ...rows]
  };
}

async function runThirdVisitGoogleSheetSync() {
  const spreadsheet = await googleApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(THIRD_VISIT_SPREADSHEET_ID)}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties`);
  const sheet = spreadsheet.sheets?.[THIRD_VISIT_WORKSHEET_INDEX]?.properties;
  if (!sheet?.title) throw new Error(`구글 시트에 ${THIRD_VISIT_WORKSHEET_INDEX + 1}번째 워크시트가 없습니다.`);

  const range = `${quoteSheetName(sheet.title)}!A:ZZ`;
  const valueData = await googleApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(THIRD_VISIT_SPREADSHEET_ID)}/values/${encodeURIComponent(range)}?majorDimension=ROWS`);
  const lastCol19Values = (valueData.values || []).slice(1).map(row => row?.[18]).filter(Boolean);
  const lastDate = parseThirdVisitSheetDate(lastCol19Values[lastCol19Values.length - 1]);
  if (!lastDate) throw new Error("기존 시트의 마지막 진료일을 읽지 못했습니다.");

  const visits = statements.listVisitsAfterDate.all(lastDate).map(row => ({
    name: row.name || "",
    doctorName: row.doctor_name || "",
    visitType: row.visit_type || "",
    chiefComplaint: row.chief_complaint || "",
    visitDate: row.visit_date || ""
  }));
  const result = buildThirdVisitUpdates(valueData.values || [], visits);
  if (result.updates.length) {
    await googleApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(THIRD_VISIT_SPREADSHEET_ID)}/values:batchUpdate`, {
      method: "POST",
      body: JSON.stringify({
        valueInputOption: "USER_ENTERED",
        data: result.updates.map(update => ({
          range: `${quoteSheetName(sheet.title)}!${update.range}`,
          values: update.values
        }))
      })
    });
  }

  return {
    ok: true,
    sourceSpreadsheetId: THIRD_VISIT_SPREADSHEET_ID,
    sourceSpreadsheetUrl: spreadsheet.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${THIRD_VISIT_SPREADSHEET_ID}/edit`,
    worksheetTitle: sheet.title,
    worksheetIndex: THIRD_VISIT_WORKSHEET_INDEX,
    savedToSource: true,
    updatedCells: result.updates.length,
    generatedAt: new Date().toISOString(),
    ...result
  };
}

async function runDailyMetricsGoogleSheetSync(date) {
  const targetDate = String(date || "").trim();
  if (!isValidReportDate(targetDate)) {
    const error = new Error("date must be YYYY-MM-DD");
    error.statusCode = 400;
    throw error;
  }

  const spreadsheet = await googleApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(DAILY_METRICS_SPREADSHEET_ID)}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties`);
  const sheet = spreadsheet.sheets?.find(item => Number(item?.properties?.sheetId) === DAILY_METRICS_WORKSHEET_ID)?.properties;
  if (!sheet?.title) throw new Error(`구글 시트에서 워크시트 ID ${DAILY_METRICS_WORKSHEET_ID}를 찾지 못했습니다.`);

  const lookupRange = `${quoteSheetName(sheet.title)}!B:AQ`;
  const valueData = await googleApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(DAILY_METRICS_SPREADSHEET_ID)}/values/${encodeURIComponent(lookupRange)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`);
  const sheetRows = Array.isArray(valueData.values) ? valueData.values : [];
  const matchingRows = [];
  sheetRows.forEach((row, index) => {
    if (String(row?.[0] || "").trim() === targetDate) matchingRows.push({ row, rowNumber: index + 1 });
  });
  if (!matchingRows.length) {
    const error = new Error(`${targetDate} 날짜를 구글 시트에서 찾지 못했습니다.`);
    error.statusCode = 404;
    throw error;
  }
  const aggregateRow = matchingRows.find(item => String(item.row?.[41] || "").trim().toUpperCase() === "Y");
  if (!aggregateRow) throw new Error(`${targetDate}의 일간 합계행(AQ=Y)을 찾지 못했습니다.`);

  const source = statements.getDailyGoogleSheetMetrics.get(targetDate) || {};
  const appointmentSummary = listUpcomingAppointments(targetDate, targetDate)
    .find(item => item.date === targetDate) || { count: 0, visitedCount: 0 };
  const appointmentCount = Number(appointmentSummary.count || 0);
  const appointmentAttendedCount = Number(appointmentSummary.visitedCount || 0);
  const age65PatientCount = listPatients().filter(patient =>
    Number(patient.age) >= 65 && visitDatesOf(patient).includes(targetDate)
  ).length;
  const metrics = {
    patientCount: Number(source.patient_count || 0),
    newPatientCount: Number(source.new_patient_count || 0),
    reinitialPatientCount: Number(source.reinitial_patient_count || 0),
    age65PatientCount,
    appointmentCount,
    appointmentAttendedCount,
    appointmentNoShowCount: Math.max(0, appointmentCount - appointmentAttendedCount),
    insuredCopay: Number(source.insured_copay || 0),
    claimAmount: Number(source.claim_amount || 0),
    noncoveredAmount: Number(source.noncovered_amount || 0),
    autoAmount: Number(source.auto_amount || 0)
  };
  const dailyNoncoveredVisits = statements.listDailyNoncoveredVisits.all(targetDate);
  const noncoveredBreakdown = buildNoncoveredBreakdown(
    dailyNoncoveredVisits,
    patientId => getPatientById(patientId),
    targetDate
  );
  if (Math.abs(noncoveredBreakdown.totalAmount - metrics.noncoveredAmount) > 0.01) {
    throw new Error(
      `${targetDate} 비급여 상세 합계(${noncoveredBreakdown.totalAmount})와 AC 비급여 매출(${metrics.noncoveredAmount})이 일치하지 않습니다.`
    );
  }

  const detailRows = matchingRows.filter(item => item.rowNumber !== aggregateRow.rowNumber);
  const firstPaymentRows = new Map();
  const firstPaymentDetailRows = [];
  const repeatPaymentRows = [];
  detailRows.forEach(item => {
    const firstPaymentLabel = String(item.row?.[31] || "").trim(); // AG (B:AQ 범위의 32번째 값)
    const firstPaymentCategory = sheetCategoryKey(firstPaymentLabel);
    if (firstPaymentLabel) firstPaymentDetailRows.push(item);
    if (firstPaymentCategory && !firstPaymentRows.has(firstPaymentCategory)) {
      firstPaymentRows.set(firstPaymentCategory, item);
    }
    if (String(item.row?.[36] || "").trim()) repeatPaymentRows.push(item); // AL
  });
  const otherRow = firstPaymentRows.get(NONCOVERED_CATEGORY_KEYS.OTHER);
  if (!otherRow) throw new Error(`${targetDate}의 비급여 상세행에서 '기타' 항목을 찾지 못했습니다.`);

  const sheetBreakdown = [];
  const firstPaymentAmounts = new Map();
  Object.entries(noncoveredBreakdown.amounts).forEach(([category, amount]) => {
    const targetRow = firstPaymentRows.get(category) || otherRow;
    firstPaymentAmounts.set(targetRow.rowNumber, (firstPaymentAmounts.get(targetRow.rowNumber) || 0) + amount);
  });
  firstPaymentRows.forEach((item, category) => {
    sheetBreakdown.push({
      category,
      label: String(item.row?.[31] || "").trim(),
      rowNumber: item.rowNumber,
      amount: Number(firstPaymentAmounts.get(item.rowNumber) || 0),
      visitCount: Number(noncoveredBreakdown.visitCounts[category] || 0)
    });
  });
  sheetBreakdown.sort((a, b) => a.rowNumber - b.rowNumber);
  const sheetCategoryLabels = new Map(sheetBreakdown.map(item => [item.category, item.label]));
  const dailyIndicatorVisitMap = new Map(
    statements.listDailyIndicatorVisits.all(targetDate).map(visit => [visit.patient_id, visit])
  );
  // 비급여 조회 결과를 다시 합쳐 보험·추나 조건과 무관하게 누락되지 않도록 한다.
  dailyNoncoveredVisits.forEach(visit => {
    const existing = dailyIndicatorVisitMap.get(visit.patient_id);
    dailyIndicatorVisitMap.set(visit.patient_id, existing
      ? { ...existing, noncovered_amount: visit.noncovered_amount }
      : visit);
  });
  const dailyIndicatorVisits = [...dailyIndicatorVisitMap.values()];
  const noncoveredDetails = dailyIndicatorVisits.map(visit => {
    const patient = getPatientById(visit.patient_id) || {};
    const visitEntry = patient.visitHistory?.[targetDate] || {};
    const category = classifyNoncoveredVisit({ patient, visit, date: targetDate });
    const treatments = Array.isArray(visitEntry.treatments)
      ? visitEntry.treatments.map(value => String(value || "").trim()).filter(Boolean)
      : [];
    const insuranceType = getPatientInsuranceType(patient);
    const isAutoInsurance = insuranceType.includes("자동차") || insuranceType.includes("자보");
    const insuranceClass = insuranceType.includes("2종")
      ? "2종"
      : insuranceType.includes("1종")
        ? "1종"
        : "";
    const chunaTypes = [...new Set(treatments.flatMap(treatment => {
      if (treatment === "복추" || treatment.includes("복잡추나")) return ["복추"];
      if (treatment === "단추" || treatment === "추나" || treatment.includes("단순추나")) return ["단추"];
      return [];
    }))];
    const isAge65OrOlder = Number(patient.age || 0) >= 65;
    const hasPharmaTreatment = treatments.some(isPharmaTreatment);
    const hasPackageDeduction = hasPharmaTreatment && hasPharmaPackageUsage(patient, targetDate);
    const previousVisitDate = visitDatesOf(patient)
      .filter(visitDate => visitDate < targetDate)
      .sort()
      .at(-1) || "";
    const isNewPatient = !previousVisitDate;
    const isReinitialPatient = Boolean(previousVisitDate) && targetDate > addDays(previousVisitDate, 90);
    const notes = [...new Set([
      ...treatments,
      visitEntry.memo2,
      visitEntry.chiefComplaint,
      visit.chief_complaint
    ].map(value => String(value || "").trim()).filter(Boolean))];
    return {
      patientId: patient.patientId || visit.patient_id || "",
      chartNo: patient.chartNo || "",
      name: patient.name || "환자",
      category,
      categoryLabel: sheetCategoryLabels.get(category) || "기타",
      amount: Number(visit.noncovered_amount || 0),
      insuredCopay: Number(visit.insured_copay || 0),
      patientPayment: Number(visit.insured_copay || 0) + Number(visit.noncovered_amount || 0),
      insuranceLabel: [isAutoInsurance ? "자동차보험" : "", insuranceClass].filter(Boolean).join(" · "),
      chunaLabel: chunaTypes.join(" · "),
      isAge65OrOlder,
      isNewPatient,
      isReinitialPatient,
      hasPharmaTreatment,
      hasPharmaPackageUsage: hasPackageDeduction,
      visitTimestamp: Number(visitEntry.timestamp || 0),
      visitOrder: Number(visit.visit_order || 0),
      reference: notes.join(" · ")
    };
  }).filter(item => item.patientPayment > 0 || item.amount > 0 || item.insuranceLabel || item.chunaLabel
    || item.isAge65OrOlder || item.isNewPatient || item.isReinitialPatient
    || item.hasPharmaTreatment || item.hasPharmaPackageUsage)
    .sort((a, b) => {
      if (a.visitTimestamp && b.visitTimestamp) return a.visitTimestamp - b.visitTimestamp;
      if (a.visitTimestamp) return -1;
      if (b.visitTimestamp) return 1;
      return a.visitOrder - b.visitOrder || String(a.name).localeCompare(String(b.name), "ko");
    });

  const rowNumber = aggregateRow.rowNumber;
  const updates = [
    { range: `D${rowNumber}`, values: [[metrics.patientCount]] },
    { range: `E${rowNumber}`, values: [[metrics.newPatientCount]] },
    { range: `G${rowNumber}`, values: [[metrics.reinitialPatientCount]] },
    { range: `M${rowNumber}`, values: [[metrics.age65PatientCount]] },
    { range: `Q${rowNumber}`, values: [[metrics.appointmentCount]] },
    { range: `S${rowNumber}:T${rowNumber}`, values: [[metrics.appointmentAttendedCount, metrics.appointmentNoShowCount]] },
    { range: `AA${rowNumber}:AD${rowNumber}`, values: [[metrics.insuredCopay, metrics.claimAmount, metrics.noncoveredAmount, metrics.autoAmount]] },
    ...firstPaymentDetailRows.map(item => ({
      range: `AK${item.rowNumber}`,
      values: [[Number(firstPaymentAmounts.get(item.rowNumber) || 0)]]
    })),
    ...repeatPaymentRows.map(item => ({
      range: `AP${item.rowNumber}`,
      values: [[0]]
    }))
  ];
  await googleApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(DAILY_METRICS_SPREADSHEET_ID)}/values:batchUpdate`, {
    method: "POST",
    body: JSON.stringify({
      valueInputOption: "USER_ENTERED",
      data: updates.map(update => ({
        range: `${quoteSheetName(sheet.title)}!${update.range}`,
        values: update.values
      }))
    })
  });

  return {
    ok: true,
    date: targetDate,
    spreadsheetTitle: spreadsheet.properties?.title || "",
    sourceSpreadsheetUrl: spreadsheet.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${DAILY_METRICS_SPREADSHEET_ID}/edit#gid=${DAILY_METRICS_WORKSHEET_ID}`,
    worksheetTitle: sheet.title,
    worksheetId: sheet.sheetId,
    rowNumber,
    updatedCells: 11 + firstPaymentDetailRows.length + repeatPaymentRows.length,
    metrics,
    noncoveredBreakdown: sheetBreakdown,
    noncoveredDetails,
    noncoveredVisitCount: noncoveredBreakdown.visitCount
  };
}

function getDailyPatientDetails(date) {
  const targetDate = String(date || "").trim();
  if (!isValidReportDate(targetDate)) {
    const error = new Error("date must be YYYY-MM-DD");
    error.statusCode = 400;
    throw error;
  }
  const categoryLabels = {
    [NONCOVERED_CATEGORY_KEYS.DEER_HERBAL]: "녹용한약",
    [NONCOVERED_CATEGORY_KEYS.GENERAL_HERBAL]: "일반한약",
    [NONCOVERED_CATEGORY_KEYS.DIET_HERBAL]: "다이어트한약",
    [NONCOVERED_CATEGORY_KEYS.PHARMA_SINGLE]: "약침(1회성)",
    [NONCOVERED_CATEGORY_KEYS.PHARMA_PACKAGE]: "약침패키지",
    [NONCOVERED_CATEGORY_KEYS.PREMIUM_PILLS]: "경옥고·공진단",
    [NONCOVERED_CATEGORY_KEYS.OTHER]: "기타"
  };
  const details = statements.listDailyIndicatorVisits.all(targetDate).map(visit => {
    const patient = getPatientById(visit.patient_id) || {};
    const visitEntry = patient.visitHistory?.[targetDate] || {};
    const treatments = Array.isArray(visitEntry.treatments)
      ? visitEntry.treatments.map(value => String(value || "").trim()).filter(Boolean)
      : [];
    const insuranceType = getPatientInsuranceType(patient);
    const chunaTypes = [...new Set(treatments.flatMap(treatment => {
      if (isComplexChunaTreatment(treatment)) return ["복추"];
      if (isSimpleChunaTreatment(treatment)) return ["단추"];
      return [];
    }))];
    const isAutoInsurance = insuranceType.includes("자동차") || insuranceType.includes("자보");
    const insuranceClass = insuranceType.includes("2종") ? "2종" : insuranceType.includes("1종") ? "1종" : "";
    const hasPharmaTreatment = treatments.some(isPharmaTreatment);
    const previousVisitDate = visitDatesOf(patient)
      .filter(visitDate => visitDate < targetDate)
      .sort()
      .at(-1) || "";
    const category = classifyNoncoveredVisit({ patient, visit, date: targetDate });
    return {
      name: patient.name || "환자",
      chartNo: patient.chartNo || visit.chart_no || "",
      amount: Number(visit.noncovered_amount || 0),
      insuredCopay: Number(visit.insured_copay || 0),
      claimAmount: Number(visit.claim_amount || 0),
      categoryLabel: categoryLabels[category] || "기타",
      insuranceLabel: [isAutoInsurance ? "자동차보험" : "", insuranceClass].filter(Boolean).join(" · "),
      chunaLabel: chunaTypes.join(" · "),
      isAge65OrOlder: Number(patient.age || 0) >= 65,
      isNewPatient: !previousVisitDate,
      isReinitialPatient: Boolean(previousVisitDate) && targetDate > addDays(previousVisitDate, 90),
      hasPharmaTreatment,
      hasPharmaPackageUsage: hasPharmaTreatment && hasPharmaPackageUsage(patient, targetDate),
      visitTimestamp: Number(visitEntry.timestamp || 0),
      visitOrder: Number(visit.visit_order || 0)
    };
  }).sort((a, b) => {
      if (a.visitTimestamp && b.visitTimestamp) return a.visitTimestamp - b.visitTimestamp;
      if (a.visitTimestamp) return -1;
      if (b.visitTimestamp) return 1;
      return a.visitOrder - b.visitOrder || String(a.name).localeCompare(String(b.name), "ko");
    });
  return { ok: true, date: targetDate, details };
}

async function backupSlackText() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(SLACK_BACKUP_DIR, `slack-text-backup-${stamp}.txt`);
  const lines = [
    "=== Slack Text Backup ===",
    `Backup time: ${new Date().toLocaleString("ko-KR")}`,
    ""
  ];
  const errors = [];
  let messageCount = 0;
  let threadReplyCount = 0;
  const channels = await listSlackChannels();

  for (const channel of channels) {
    const channelName = channel.name || channel.id;
    try {
      if (!channel.is_member && !channel.is_archived) {
        try {
          await slackApi("conversations.join", { channel: channel.id });
        } catch (error) {
          errors.push(`#${channelName} join 실패: ${error.message}`);
        }
      }
      const messages = await readSlackChannelMessages(channel.id);
      const repliesByThread = new Map();
      for (const message of messages) {
        if (Number(message.reply_count || 0) <= 0 || !message.ts) continue;
        try {
          const replies = await readSlackThreadReplies(channel.id, message.ts);
          repliesByThread.set(message.ts, replies);
          threadReplyCount += replies.length;
        } catch (error) {
          errors.push(`#${channelName} 스레드 ${message.ts} 백업 실패: ${error.message}`);
          repliesByThread.set(message.ts, []);
        }
      }
      const channelReplyCount = [...repliesByThread.values()].reduce((sum, replies) => sum + replies.length, 0);
      messageCount += messages.length + channelReplyCount;
      lines.push("==========================================");
      lines.push(`채널: #${channelName} (기본 메시지 ${messages.length}개 · 스레드 답글 ${channelReplyCount}개)`);
      lines.push("==========================================");
      if (!messages.length) {
        lines.push("(대화 내용이 없습니다.)", "");
        continue;
      }
      for (const message of [...messages].reverse()) {
        lines.push(`[${formatSlackTimestamp(message.ts)}] ${slackMessageUser(message)}: ${slackMessageText(message)}`);
        const replies = repliesByThread.get(message.ts) || [];
        for (const reply of replies) {
          lines.push(`  ↳ [${formatSlackTimestamp(reply.ts)}] ${slackMessageUser(reply)}: ${slackMessageText(reply)}`);
        }
      }
      lines.push("");
    } catch (error) {
      errors.push(`#${channelName} 백업 실패: ${error.message}`);
      lines.push("==========================================");
      lines.push(`채널: #${channelName}`);
      lines.push(`백업 실패: ${error.message}`);
      lines.push("");
    }
  }

  if (errors.length) {
    lines.push("=== Errors ===");
    errors.forEach(error => lines.push(error));
    lines.push("");
  }
  fs.writeFileSync(file, lines.join("\r\n"), "utf8");
  const retention = pruneSlackTextBackups(1095);
  return {
    ok: true,
    file,
    filename: path.basename(file),
    channels: channels.length,
    messages: messageCount,
    threadReplies: threadReplyCount,
    errors,
    retention
  };
}

function parsePatientImportPayload(payload) {
  const records = Array.isArray(payload) ? payload : payload?.patients;
  const mode = Array.isArray(payload) ? "merge" : (payload?.mode || "merge");
  const shouldBackup = Array.isArray(payload) ? true : payload?.backup !== false;
  const preserveExistingSettings = !Array.isArray(payload) && payload?.preserveExistingSettings === true;
  const blockNameConflicts = !Array.isArray(payload) && payload?.blockNameConflicts === true;
  if (!Array.isArray(records)) throw new Error("JSON array or { patients: [] } is required");
  if (mode !== "merge") {
    const error = new Error("일반 환자 import는 merge만 허용됩니다. 전체 교체는 관리자 복원 절차를 사용하세요.");
    error.statusCode = 403;
    error.code = "PATIENT_IMPORT_REPLACE_BLOCKED";
    throw error;
  }
  return { records, mode, shouldBackup, preserveExistingSettings, blockNameConflicts };
}

function importPatients(records, mode = "merge", shouldBackup = true, preserveExistingSettings = false, blockNameConflicts = false) {
  if (shouldBackup) {
    const before = mode === "replace"
      ? listPatients()
      : getPatients([...new Set(records.map(record => normalizeChartNo(record?.chartNo)).filter(Boolean))]);
    if (before.length) backupPatients(before, mode === "replace" ? "before-replace-import" : "before-import");
  }
  if (mode === "replace") {
    statements.deleteAllPatients.run();
    statements.deleteAllPatientVisits.run();
    clearPatientCache();
  }
  let saved = 0;
  let blockedNameConflicts = 0;
  // 전체를 단일 트랜잭션에 넣으면 WAL이 한 번에 수십 MB로 부푼다.
  // 일정 건수마다 커밋해 WAL을 작게 유지한다.
  const BATCH_SIZE = 500;
  try {
    db.exec("BEGIN");
    for (const record of records) {
      const chartNo = normalizeChartNo(record?.chartNo);
      if (!chartNo) continue;
      if (blockNameConflicts) {
        const incomingName = normalizePatientName(record?.name);
        const existingForChart = getPatientsByChartNo(chartNo);
        const hasSameName = incomingName && existingForChart.some(patient => normalizePatientName(patient?.name) === incomingName);
        if (existingForChart.length && !hasSameName) {
          blockedNameConflicts += 1;
          continue;
        }
      }
      savePatient(mode === "merge" ? mergePatientImportRecord(record, preserveExistingSettings) : record);
      saved += 1;
      if (saved % BATCH_SIZE === 0) {
        db.exec("COMMIT");
        db.exec("BEGIN");
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* no active transaction */ }
    invalidatePatientCache();
    throw error;
  }
  // 삭제(replace)로 생긴 빈 페이지 회수 + WAL 정리
  runDbMaintenance();
  return { ok: true, mode, saved, skipped: records.length - saved, blockedNameConflicts };
}

function normalizeStateKey(value) {
  return String(value || "").trim().replace(/^\/+|\/+$/g, "");
}

function getStateValue(key) {
  const stateKey = normalizeStateKey(key);
  if (stateValueCache.has(stateKey)) return stateValueCache.get(stateKey);
  const row = statements.getState.get(stateKey);
  const value = row ? JSON.parse(decrypt(row.data_json)) : null;
  stateValueCache.set(stateKey, value);
  return value;
}

function setStateValue(key, value) {
  const stateKey = normalizeStateKey(key);
  if (!stateKey) throw new Error("state key is required");
  const saved = value ?? null;
  statements.upsertState.run(stateKey, encrypt(JSON.stringify(saved)), new Date().toISOString());
  stateValueCache.set(stateKey, saved);
  return saved;
}

function resetNurseVacationsForNewDay(now = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(now);
  const markerKey = "settings/nurseVacationResetDate";
  const previousDate = getStateValue(markerKey);
  if (previousDate === today) return;
  // On first installation, keep today's existing manual checks.
  if (previousDate && previousDate < today) {
    const nurses = getStateValue("staff/nurses") || {};
    const next = { ...nurses };
    let changed = false;
    for (const [id, nurse] of Object.entries(nurses)) {
      if (!nurse?.vacation) continue;
      next[id] = { ...nurse, vacation: false };
      changed = true;
    }
    if (changed) {
      setStateValue("staff/nurses", next);
      sseBroadcastState("staff/nurses", next);
    }
  }
  setStateValue(markerKey, today);
}

function patchObject(base, patch) {
  if (!base || typeof base !== "object" || Array.isArray(base)) base = {};
  return { ...base, ...(patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {}) };
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function stateEquals(a, b) {
  return stableJson(a ?? null) === stableJson(b ?? null);
}

function cloneJson(value) {
  if (value === null || value === undefined) return value;
  return JSON.parse(JSON.stringify(value));
}

// --- Authentication (shared password + HttpOnly session cookie) ---------------

// Constant-time string compare to avoid leaking the password via timing.
function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ""), "utf8");
  const bb = Buffer.from(String(b ?? ""), "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// Sessions live in memory for fast per-request checks and are persisted to the
// (encrypted) app_state table so devices stay logged in across server restarts.
const sessions = new Map(); // sid -> expiry epoch ms
const SESSION_STATE_KEY = "__sessions";

(function hydrateSessions() {
  const stored = getStateValue(SESSION_STATE_KEY);
  if (stored && typeof stored === "object") {
    const now = Date.now();
    for (const [sid, expiry] of Object.entries(stored)) {
      if (typeof expiry === "number" && expiry > now) sessions.set(sid, expiry);
    }
  }
})();

function persistSessions() {
  const obj = {};
  for (const [sid, expiry] of sessions) obj[sid] = expiry;
  setStateValue(SESSION_STATE_KEY, obj);
}

function createSession() {
  const sid = crypto.randomBytes(32).toString("hex");
  sessions.set(sid, Date.now() + SESSION_TTL_MS);
  persistSessions();
  return sid;
}

function destroySession(sid) {
  if (sid && sessions.delete(sid)) persistSessions();
}

function isValidSession(sid) {
  if (!sid) return false;
  const expiry = sessions.get(sid);
  if (!expiry) return false;
  if (expiry < Date.now()) {
    sessions.delete(sid);
    persistSessions();
    return false;
  }
  return true;
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function getSid(req) {
  return parseCookies(req)[SESSION_COOKIE];
}

function loginPageHtml() {
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>로그인</title>
<style>
  body { font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f4f5f7; }
  form { background: #fff; padding: 32px 28px; border-radius: 12px; box-shadow: 0 6px 24px rgba(0,0,0,.08); width: 280px; }
  h1 { font-size: 18px; margin: 0 0 18px; text-align: center; }
  input { width: 100%; box-sizing: border-box; padding: 12px; font-size: 16px; border: 1px solid #ccc; border-radius: 8px; }
  button { width: 100%; margin-top: 14px; padding: 12px; font-size: 16px; border: 0; border-radius: 8px; background: #2563eb; color: #fff; cursor: pointer; }
  .err { color: #dc2626; font-size: 14px; margin-top: 10px; min-height: 18px; text-align: center; }
</style>
</head>
<body>
<form id="f">
  <h1>비밀번호 입력</h1>
  <input id="pw" type="password" autocomplete="current-password" autofocus />
  <button type="submit">로그인</button>
  <div class="err" id="err"></div>
</form>
<script>
  const f = document.getElementById('f'), pw = document.getElementById('pw'), err = document.getElementById('err');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
    if (res.ok) { location.href = '/'; }
    else { err.textContent = '비밀번호가 올바르지 않습니다.'; pw.value = ''; pw.focus(); }
  });
</script>
</body>
</html>`;
}

// --- Realtime bed state (SSE push + atomic updates + CAS transactions) -------
// `beds` lives in app_state (encrypted). Node runs one request handler at a
// time, so each read-merge-write below is atomic without locking. Cross-device
// updates are pushed live over Server-Sent Events. Transactions use an optimistic
// version check (compare-and-set) so conflicting writes can be retried.

const sseClients = new Set();
let sseNextClientId = 1;
const SSE_BACKPRESSURE_TIMEOUT_MS = Number(process.env.SSE_BACKPRESSURE_TIMEOUT_MS || 15000);
const SSE_MAX_QUEUE_BYTES = Number(process.env.SSE_MAX_QUEUE_BYTES || 1024 * 1024);
const sseTotals = {
  opened: 0,
  closed: 0,
  bedsFrames: 0,
  bedUpdateFrames: 0,
  bedRemoveFrames: 0,
  bedsNoopWrites: 0,
  stateFrames: 0,
  stateChildFrames: 0,
  pingFrames: 0,
  pingSkipped: 0,
  backpressureEvents: 0,
  backpressureDrains: 0,
  backpressureTimeoutCloses: 0,
  backpressureQueueCloses: 0,
  maxFrameBytes: 0,
  backpressureCloses: 0
};

function sseFrame(event, payload) {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function isRegularFixedBedNo(bedNo) {
  return Number.isInteger(bedNo) && bedNo >= 1 && bedNo <= 15 && bedNo !== 7;
}

function isDoctorRoomRelevantBed(client, bedNo, bed) {
  if (!client || client.role !== "doctor-room") return true;
  if (Number(client.bedNo) === Number(bedNo)) return true;
  if (!bed || typeof bed !== "object") return false;
  // Pending completion acknowledgments also participate in the doctor queue.
  return Boolean(bed.doctorId && !bed.complete);
}

function isFixedBedRelevantBed(client, bedNo, bed) {
  if (!client || client.role !== "fixed-bed" || !isRegularFixedBedNo(client.bedNo)) return true;
  if (Number(client.bedNo) === Number(bedNo)) return true;
  if (!bed || typeof bed !== "object") return false;
  // Fixed-bed screens calculate the shared doctor queue locally. Keep running
  // beds in their snapshot so an upcoming short procedure can move ahead of a
  // waiting chuna/exam when its local countdown reaches two minutes.
  // Include cleanup waits too: the queue may promote them while chuna waits.
  return Boolean(bed.doctorId && !bed.complete);
}

function getBedsPayloadForClient(client, beds = getBedsState()) {
  if (client?.role === "doctor-room") {
    return Object.fromEntries(
      Object.entries(beds || {}).filter(([bedNo, bed]) => isDoctorRoomRelevantBed(client, Number(bedNo), bed))
    );
  }
  if (client?.role === "fixed-bed" && isRegularFixedBedNo(client.bedNo)) {
    return Object.fromEntries(
      Object.entries(beds || {}).filter(([bedNo, bed]) => isFixedBedRelevantBed(client, Number(bedNo), bed))
    );
  }
  return beds || {};
}

function sseClientAllowsBed(client, bedNo) {
  if(client?.role === "reservations") return false;
  if (!client || client.role !== "fixed-bed" || !isRegularFixedBedNo(client.bedNo)) return true;
  const beds = getBedsState();
  return isFixedBedRelevantBed(client, Number(bedNo), beds?.[String(bedNo)]);
}

function sseClientAllowsState(client, key) {
  if (key === 'settings/fixedBedLock' && ['fixed-bed','doctor-room'].includes(client?.role)) return true;
  if(client?.role === "reservations") return ["appointmentsRevision","appointmentPlansRevision","settings/reservationCongestionFull","appointmentsSyncHealth"].includes(key);
  if (!client || !["fixed-bed", "doctor-room"].includes(client.role)) return true;
  if (client.role === "doctor-room") {
    return key === "settings/treatmentMinutes"
      || key === "settings/treatmentWaitThresholds"
      || key === "settings/doctorAlertManualOrder"
      || key === "staff/doctors"
      || key === "staff/nurses"
      || key === "bedAssignmentAlerts";
  }
  return key === "settings/treatmentMinutes"
    || key === "settings/treatmentWaitThresholds"
    || key === "settings/doctorAlertManualOrder"
    || key === "staff/doctors"
    || key === "staff/nurses"
    || key === "bedAssignmentAlerts"
    || /^dischargedPatients\/\d{4}-\d{2}-\d{2}$/.test(key);
}

function stateValueForClient(client, key, value) {
  // Every tablet computes the shared doctor queue, including arrival gates.
  // Reuse the same frame; arrival changes remain event-driven, not timer ticks.
  return value;
}

function stateChildAllowsClient(client, key, value) {
  return true;
}

function clearSseBackpressureWait(client) {
  if (!client) return;
  if (client.backpressureTimer) clearTimeout(client.backpressureTimer);
  client.backpressureTimer = null;
  if (client.drainHandler && client.res) client.res.off("drain", client.drainHandler);
  client.drainHandler = null;
}

function closeSseForBackpressure(client, reason) {
  if (!client || client.backpressureClosing) return;
  client.backpressureClosing = true;
  client.backpressureCloseReason = reason;
  clearSseBackpressureWait(client);
  sseTotals.backpressureCloses += 1;
  if (reason === "drain-timeout") sseTotals.backpressureTimeoutCloses += 1;
  if (reason === "queue-limit") sseTotals.backpressureQueueCloses += 1;
  try { client.res.destroy(); } catch {}
}

function waitForSseDrain(client) {
  if (!client || client.backpressured || client.backpressureClosing) return;
  client.backpressured = true;
  sseTotals.backpressureEvents += 1;
  client.drainHandler = () => {
    clearSseBackpressureWait(client);
    if (!client.res || client.res.destroyed || client.res.writableEnded) return;
    client.backpressured = false;
    sseTotals.backpressureDrains += 1;
    flushSseQueue(client);
  };
  client.res.once("drain", client.drainHandler);
  client.backpressureTimer = setTimeout(() => {
    closeSseForBackpressure(client, "drain-timeout");
  }, SSE_BACKPRESSURE_TIMEOUT_MS);
}

function writeSseFrame(client, frame, countFrame) {
  if (!client?.res || client.res.destroyed || client.res.writableEnded || client.backpressureClosing) return false;
  const bytes = Buffer.byteLength(frame);
  sseTotals.maxFrameBytes = Math.max(sseTotals.maxFrameBytes, bytes);
  const ok = client.res.write(frame);
  if (countFrame) client.frames = (client.frames || 0) + 1;
  client.lastWriteAt = Date.now();
  if (!ok) {
    client.lastBackpressureAt = Date.now();
    client.lastBackpressureFrameBytes = bytes;
    client.lastBackpressureWritableLength = client.res.writableLength || 0;
    client.lastBackpressureHighWaterMark = client.res.writableHighWaterMark || 0;
    client.lastBackpressureEvent = frame.startsWith("event: ")
      ? frame.slice(7, frame.indexOf("\n")).trim()
      : (frame.startsWith(":") ? "ping" : "retry");
    waitForSseDrain(client);
  }
  return ok;
}

function flushSseQueue(client) {
  while (!client.backpressured && client.pendingFrames?.length) {
    const pending = client.pendingFrames.shift();
    client.pendingBytes = Math.max(0, (client.pendingBytes || 0) - pending.bytes);
    writeSseFrame(client, pending.frame, pending.countFrame);
  }
}

function sseSendFrame(client, frame, { countFrame = true } = {}) {
  if (!client?.res || client.res.destroyed || client.res.writableEnded || client.backpressureClosing) return false;
  if (!client.backpressured) return writeSseFrame(client, frame, countFrame);

  const bytes = Buffer.byteLength(frame);
  if ((client.pendingBytes || 0) + bytes > SSE_MAX_QUEUE_BYTES) {
    closeSseForBackpressure(client, "queue-limit");
    return false;
  }
  client.pendingFrames.push({ frame, bytes, countFrame });
  client.pendingBytes += bytes;
  return false;
}

// Push a generic app_state key change to all connected clients (staff, settings,
// etc.). This is the local server equivalent of realtime state subscriptions.
function sseBroadcastState(key, value) {
  const sharedFrame = sseFrame("state", { key, value });
  sseTotals.stateFrames += 1;
  for (const client of sseClients) {
    if (!sseClientAllowsState(client, key)) continue;
    try {
      const clientValue = stateValueForClient(client, key, value);
      const frame = clientValue === value ? sharedFrame : sseFrame("state", { key, value: clientValue });
      sseSendFrame(client, frame);
    } catch { sseClients.delete(client); }
  }
}

function sseBroadcastStateChild(key, op, childKey, value, filterValue = value) {
  const frame = sseFrame("state-child", { key, op, childKey, value });
  sseTotals.stateChildFrames += 1;
  for (const client of sseClients) {
    if (!sseClientAllowsState(client, key)) continue;
    if (!stateChildAllowsClient(client, key, filterValue)) continue;
    try { sseSendFrame(client, frame); } catch { sseClients.delete(client); }
  }
}

function getBedsState() {
  return getStateValue("beds") || {};
}

function getBedsVersion() {
  const v = getStateValue("__bedsVersion");
  return typeof v === "number" ? v : 0;
}

function diffBeds(previousBeds = {}, nextBeds = {}) {
  const updates = [];
  const removes = [];
  const keys = new Set([...Object.keys(previousBeds || {}), ...Object.keys(nextBeds || {})]);
  for (const key of keys) {
    const had = Object.prototype.hasOwnProperty.call(previousBeds || {}, key);
    const has = Object.prototype.hasOwnProperty.call(nextBeds || {}, key);
    if (had && !has) {
      removes.push(Number(key));
    } else if (has && (!had || !stateEquals(previousBeds[key], nextBeds[key]))) {
      updates.push({ bedNo: Number(key), bed: nextBeds[key] });
    }
  }
  return { updates, removes };
}

function sseBroadcastBedsDelta(version, updates = [], removes = [], previousBeds = {}) {
  const updateFrames = new Map(updates.map(item => [
    String(item.bedNo),
    sseFrame("bed-update", { version, bedNo: item.bedNo, bed: item.bed })
  ]));
  const removeFrames = new Map(removes.map(bedNo => [
    String(bedNo),
    sseFrame("bed-remove", { version, bedNo })
  ]));
  sseTotals.bedUpdateFrames += updates.length;
  sseTotals.bedRemoveFrames += removes.length;
  for (const client of sseClients) {
    try {
      for (const item of updates) {
        if (client.role === "doctor-room") {
          const previousRelevant = isDoctorRoomRelevantBed(client, item.bedNo, previousBeds?.[String(item.bedNo)]);
          const nextRelevant = isDoctorRoomRelevantBed(client, item.bedNo, item.bed);
          if (nextRelevant) sseSendFrame(client, updateFrames.get(String(item.bedNo)));
          else if (previousRelevant) sseSendFrame(client, removeFrames.get(String(item.bedNo)) || sseFrame("bed-remove", { version, bedNo: item.bedNo }));
        } else if (client.role === "fixed-bed" && isRegularFixedBedNo(client.bedNo)) {
          const previousRelevant = isFixedBedRelevantBed(client, item.bedNo, previousBeds?.[String(item.bedNo)]);
          const nextRelevant = isFixedBedRelevantBed(client, item.bedNo, item.bed);
          if (nextRelevant) sseSendFrame(client, updateFrames.get(String(item.bedNo)));
          else if (previousRelevant) sseSendFrame(client, removeFrames.get(String(item.bedNo)) || sseFrame("bed-remove", { version, bedNo: item.bedNo }));
        } else if (sseClientAllowsBed(client, item.bedNo)) {
          sseSendFrame(client, updateFrames.get(String(item.bedNo)));
        }
      }
      for (const bedNo of removes) {
        if (client.role === "doctor-room") {
          if (isDoctorRoomRelevantBed(client, bedNo, previousBeds?.[String(bedNo)])) sseSendFrame(client, removeFrames.get(String(bedNo)));
        } else if (client.role === "fixed-bed" && isRegularFixedBedNo(client.bedNo)) {
          if (isFixedBedRelevantBed(client, bedNo, previousBeds?.[String(bedNo)])) sseSendFrame(client, removeFrames.get(String(bedNo)));
        } else if (sseClientAllowsBed(client, bedNo)) {
          sseSendFrame(client, removeFrames.get(String(bedNo)));
        }
      }
    } catch { sseClients.delete(client); }
  }
}

function commitBeds(beds, previousBeds = null, deferredNotifications = null) {
  const previous = previousBeds ? cloneJson(previousBeds) : cloneJson(getBedsState());
  const next = stampBedStageTimes(previous || {}, beds || {});
  setStateValue("beds", next);
  const previousAlerts = getStateValue("bedAssignmentAlerts") || {};
  const nextAlerts = reconcileAssignmentAlerts(previousAlerts, next);
  const alertsChanged = !stateEquals(previousAlerts, nextAlerts);
  if (alertsChanged) setStateValue("bedAssignmentAlerts", nextAlerts);
  const existingCalls = getStateValue("signageCalls");
  const nextCalls = signageState.onAssignment(Array.isArray(existingCalls) ? existingCalls : [], previous || {}, next, Date.now(), () => crypto.randomUUID());
  if (!stateEquals(existingCalls || [], nextCalls)) setStateValue("signageCalls", nextCalls);
  const version = getBedsVersion() + 1;
  setStateValue("__bedsVersion", version);
  const { updates, removes } = diffBeds(previous || {}, next);
  const notify = () => {
    sseBroadcastBedsDelta(version, updates, removes, previous);
    if (alertsChanged) sseBroadcastState("bedAssignmentAlerts", nextAlerts);
  };
  if (deferredNotifications) deferredNotifications.push(notify);
  else notify();
  return version;
}

async function handleApi(req, res, pathname) {
  if (await adminAccess.handle(req,res,pathname)) return true;
  if (await fixedBedLock.handle(req,res,pathname)) return true;
  if (pathname === "/api/events" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const requestedRole = requestUrl.searchParams.get("role");
    const role = ["fixed-bed", "doctor-room", "reservations"].includes(requestedRole) ? requestedRole : "full";
    const bedNo = Number(requestUrl.searchParams.get("bed") || 0);
    const room = Number(requestUrl.searchParams.get("room") || 0);
    const client = {
      id: sseNextClientId++,
      role,
      bedNo: Number.isInteger(bedNo) ? bedNo : 0,
      room: Number.isInteger(room) ? room : 0,
      res,
      connectedAt: Date.now(),
      frames: 0,
      lastWriteAt: Date.now(),
      backpressured: false,
      pendingFrames: [],
      pendingBytes: 0
    };
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    sseClients.add(client);
    sseTotals.opened += 1;
    let ping = null;
    req.on("close", () => {
      if (ping) clearInterval(ping);
      clearSseBackpressureWait(client);
      client.pendingFrames.length = 0;
      client.pendingBytes = 0;
      if (sseClients.delete(client)) sseTotals.closed += 1;
    });
    sseSendFrame(client, "retry: 3000\n\n", { countFrame: false });
    if(role !== "reservations") sseSendFrame(client, sseFrame("beds", { version: getBedsVersion(), beds: getBedsPayloadForClient(client) }));
    sseTotals.bedsFrames += 1;
    ping = setInterval(() => {
      try {
        if (client.backpressured) {
          sseTotals.pingSkipped += 1;
          return;
        }
        sseTotals.pingFrames += 1;
        sseSendFrame(client, ": ping\n\n", { countFrame: false });
      } catch { /* closed */ }
    }, 25000);
    return true;
  }

  if (pathname === "/api/sse-stats" && req.method === "GET") {
    const now = Date.now();
    const clients = [...sseClients].map(client => ({
      id: client.id,
      role: client.role,
      bedNo: client.bedNo || 0,
      room: client.room || 0,
      connectedSeconds: Math.round((now - client.connectedAt) / 1000),
      idleSeconds: Math.round((now - (client.lastWriteAt || client.connectedAt)) / 1000),
      frames: client.frames || 0,
      backpressured: Boolean(client.backpressured),
      pendingFrames: client.pendingFrames?.length || 0,
      pendingBytes: client.pendingBytes || 0,
      writableLength: client.res?.writableLength || 0,
      writableHighWaterMark: client.res?.writableHighWaterMark || 0,
      lastBackpressureSecondsAgo: client.lastBackpressureAt
        ? Math.round((now - client.lastBackpressureAt) / 1000)
        : null,
      lastBackpressureEvent: client.lastBackpressureEvent || null,
      lastBackpressureFrameBytes: client.lastBackpressureFrameBytes || 0,
      lastBackpressureWritableLength: client.lastBackpressureWritableLength || 0,
      lastBackpressureHighWaterMark: client.lastBackpressureHighWaterMark || 0,
      destroyed: Boolean(client.res?.destroyed || client.res?.writableEnded)
    }));
    jsonResponse(res, 200, {
      clientCount: clients.length,
      roleCounts: clients.reduce((acc, client) => {
        acc[client.role] = (acc[client.role] || 0) + 1;
        return acc;
      }, {}),
      totals: sseTotals,
      clients
    });
    return true;
  }

  if (pathname === "/api/beds" && req.method === "GET") {
    jsonResponse(res, 200, { version: getBedsVersion(), beds: getBedsState() });
    return true;
  }

  if (pathname === "/api/treatment-desk-alerts/acknowledge" && req.method === "POST") {
    const { patientKey, version } = (await readJson(req)) || {};
    const alerts = { ...(getStateValue("treatmentDeskAlerts") || {}) };
    const current = alerts[patientKey];
    const next = acknowledgeTreatmentChange(current, version);
    if (next !== current) {
      alerts[patientKey] = next;
      setStateValue("treatmentDeskAlerts", alerts);
      sseBroadcastState("treatmentDeskAlerts", alerts);
    }
    jsonResponse(res, 200, { ok: true });
    return true;
  }

  if (pathname === "/api/beds/update" && req.method === "POST") {
    const { bedNo, patch, treatmentChangeSource } = (await readJson(req)) || {};
    assertValidChartNoRecord(patch);
    const previousBeds = cloneJson(getBedsState());
    const beds = cloneJson(previousBeds) || {};
    const key = String(bedNo);
    const previous = beds[key] || {};
    const nextBed = { ...previous, ...(patch || {}) };
    if (!Object.keys(patch || {}).length || stateEquals(previous, nextBed)) {
      sseTotals.bedsNoopWrites += 1;
      jsonResponse(res, 200, { ok: true, noop: true, version: getBedsVersion() });
      return true;
    }
    beds[key] = nextBed;
    let treatmentAlerts = null;
    if (treatmentChangeSource === "treatment-room" && Array.isArray(patch?.treatments) && previous.patientKey && previous.patientKey === nextBed.patientKey) {
      const alerts = getStateValue("treatmentDeskAlerts") || {};
      const current = alerts[previous.patientKey];
      const next = accumulateTreatmentChange(current, previous, nextBed, bedNo);
      if (next !== current) {
        treatmentAlerts = { ...alerts };
        if (next) treatmentAlerts[previous.patientKey] = next;
        else delete treatmentAlerts[previous.patientKey];
      }
    }
    // Both writes complete in the same synchronous transaction; movement/CAS
    // never enters this treatment-edit path and cannot reactivate an alert.
    const cacheBefore = new Map(stateValueCache);
    let version;
    const notifications = [];
    db.exec("BEGIN IMMEDIATE");
    try {
      if (treatmentAlerts) setStateValue("treatmentDeskAlerts", treatmentAlerts);
      version = commitBeds(beds, previousBeds, notifications);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      stateValueCache.clear();
      for (const [cacheKey, value] of cacheBefore) stateValueCache.set(cacheKey, value);
      throw error;
    }
    notifications.forEach(notify => notify());
    if (treatmentAlerts) sseBroadcastState("treatmentDeskAlerts", treatmentAlerts);
    jsonResponse(res, 200, { ok: true, version });
    return true;
  }

  if (pathname === "/api/beds/update-child" && req.method === "POST") {
    const { bedNo, childKey, patch } = (await readJson(req)) || {};
    assertValidChartNoRecord(patch);
    const previousBeds = cloneJson(getBedsState());
    const beds = cloneJson(previousBeds) || {};
    const key = String(bedNo);
    if (!beds[key]) { jsonResponse(res, 200, { ok: false, reason: "no-bed" }); return true; }
    const previous = beds[key][childKey] || {};
    const nextChild = { ...previous, ...(patch || {}) };
    if (!Object.keys(patch || {}).length || stateEquals(previous, nextChild)) {
      sseTotals.bedsNoopWrites += 1;
      jsonResponse(res, 200, { ok: true, noop: true, version: getBedsVersion() });
      return true;
    }
    beds[key][childKey] = nextChild;
    jsonResponse(res, 200, { ok: true, version: commitBeds(beds, previousBeds) });
    return true;
  }

  if (pathname === "/api/beds/remove" && req.method === "POST") {
    const { bedNo } = (await readJson(req)) || {};
    const previousBeds = cloneJson(getBedsState());
    const beds = cloneJson(previousBeds) || {};
    if (!Object.prototype.hasOwnProperty.call(beds, String(bedNo))) {
      sseTotals.bedsNoopWrites += 1;
      jsonResponse(res, 200, { ok: true, noop: true, version: getBedsVersion() });
      return true;
    }
    delete beds[String(bedNo)];
    jsonResponse(res, 200, { ok: true, version: commitBeds(beds, previousBeds) });
    return true;
  }

  // Compare-and-set: client sends the whole next beds tree + the version it read.
  // Rejected (409) with the current state if another device wrote first, so the
  // client can re-run its mutator and retry (= runTransaction).
  if (pathname === "/api/beds/cas" && req.method === "POST") {
    const { expectedVersion, beds } = (await readJson(req)) || {};
    assertValidChartNoCollection(beds);
    const current = getBedsVersion();
    if (typeof expectedVersion === "number" && expectedVersion !== current) {
      jsonResponse(res, 409, { ok: false, conflict: true, version: current, beds: getBedsState() });
      return true;
    }
    const nextBeds = beds || {};
    const previousBeds = cloneJson(getBedsState());
    if (stateEquals(previousBeds, nextBeds)) {
      sseTotals.bedsNoopWrites += 1;
      jsonResponse(res, 200, { ok: true, noop: true, version: current });
      return true;
    }
    jsonResponse(res, 200, { ok: true, version: commitBeds(nextBeds, previousBeds) });
    return true;
  }

  // Atomic child operations on a collection-style app_state key (staff, settings,
  // alerts, patients). Node runs one handler at a time, so read-merge-write here
  // is atomic — multiple devices editing different children won't lose updates,
  // unlike a client-side whole-map read-modify-write. Broadcasts the new map.
  const childMatch = pathname.match(/^\/api\/state-child\/(merge|push|delete)$/);
  if (childMatch && req.method === "POST") {
    const op = childMatch[1];
    const body = (await readJson(req)) || {};
    const key = normalizeStateKey(body.key);
    if (key === 'settings/fixedBedLock') {jsonResponse(res,403,{error:'전용 잠금 설정을 이용해주세요.'});return true;}
    if (!key || key.startsWith("__")) { jsonResponse(res, 400, { error: "bad key" }); return true; }
    const map = getStateValue(key) || {};
    let childKey = body.childKey;
    let previousChild = childKey ? map[childKey] : null;
    if (op === "merge") {
      const patch = { ...(body.patch || {}) };
      if (key === "patients" || key.startsWith("dischargedPatients/")) assertValidChartNoRecord(patch);
      if (key === "patients" && (patch.credit === null || patch.credit === undefined)) delete patch.credit;
      const previous = map[childKey] || {};
      const next = { ...previous, ...patch };
      if (!Object.keys(patch).length || JSON.stringify(previous) === JSON.stringify(next)) {
        jsonResponse(res, 200, { ok: true, key, childKey, noop: true });
        return true;
      }
      map[childKey] = next;
    } else if (op === "push") {
      if (key === "patients" || key.startsWith("dischargedPatients/")) assertValidChartNoRecord(body.value);
      childKey = `loc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      previousChild = null;
      map[childKey] = body.value ?? null;
    } else if (op === "delete") {
      if(!Object.prototype.hasOwnProperty.call(map,childKey)){
        jsonResponse(res,200,{ok:true,key,childKey,noop:true});return true;
      }
      delete map[childKey];
    }
    setStateValue(key, map);
    if(key === "bedAssignmentAlerts" && op === "delete" && body.confirmed === true && previousChild){
      const examBeds = startInitialExamOnConfirmation(getBedsState(), previousChild);
      if (examBeds) commitBeds(examBeds);
      const calls=getStateValue("signageCalls")||[];
      const nextCalls=signageState.onConfirmation(calls,getBedsState(),previousChild,Date.now(),()=>crypto.randomUUID());
      if(!stateEquals(calls,nextCalls))setStateValue("signageCalls",nextCalls);
    }
    sseBroadcastStateChild(
      key,
      op,
      childKey,
      op === "delete" ? null : map[childKey],
      op === "merge" ? [previousChild, map[childKey]] : (op === "delete" ? previousChild : map[childKey])
    );
    jsonResponse(res, 200, { ok: true, key, childKey });
    return true;
  }

  if (pathname === "/api/discharged-patients/cleanup" && req.method === "POST") {
    const body = (await readJson(req)) || {};
    const keepDate = String(body.keepDate || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(keepDate)) {
      jsonResponse(res, 400, { error: "bad keepDate" });
      return true;
    }
    const keepKey = normalizeStateKey(`dischargedPatients/${keepDate}`);
    const result = statements.deleteOldDischargedPatientStates.run(keepKey);
    jsonResponse(res, 200, { ok: true, keepKey, deleted: result.changes || 0 });
    return true;
  }

  if (pathname === "/api/login" && req.method === "POST") {
    const payload = await readJson(req);
    if (!safeEqual(payload?.password || "", LOGIN_PASSWORD)) {
      jsonResponse(res, 401, { error: "Invalid password" });
      return true;
    }
    const sid = createSession();
    res.writeHead(200, {
      "Set-Cookie": `${SESSION_COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (pathname === "/api/logout" && req.method === "POST") {
    destroySession(getSid(req));
    res.writeHead(200, {
      "Set-Cookie": `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (pathname === "/api/health" && req.method === "GET") {
    jsonResponse(res, 200, { ok: true, dbPath: DB_PATH, count: countPatients() });
    return true;
  }

  if (pathname === "/api/patients/count" && req.method === "GET") {
    jsonResponse(res, 200, { count: countPatients() });
    return true;
  }

  if (pathname === '/api/bogam-sync/status' && req.method === 'GET') {
    try { jsonResponse(res, 200, getBogamCoordinator().status()); }
    catch { jsonResponse(res, 503, { code: 'SOURCE_NOT_CONFIGURED' }); }
    return true;
  }
  if (pathname === '/api/bogam-sync/refresh' && req.method === 'POST') {
    // Same authentication gate as existing imports. Reject cross-site form/fetch.
    const origin = req.headers.origin;
    if (req.headers['sec-fetch-site'] === 'cross-site' || (origin && new URL(origin).host !== req.headers.host)
        || !String(req.headers['content-type'] || '').startsWith('application/json')) {
      jsonResponse(res, 403, { code: 'FORBIDDEN' }); return true;
    }
    try { jsonResponse(res, 200, await getBogamCoordinator().run(await readJson(req))); }
    catch (error) { jsonResponse(res, error.statusCode || 503, { code: error.code || 'SOURCE_NOT_CONFIGURED',
      ...(bogamSync.safeDetail(error.detail) ? { detail: bogamSync.safeDetail(error.detail) } : {}) }); }
    return true;
  }

  if (pathname === '/api/appointments/week/active' && req.method === 'POST') {
    const origin=req.headers.origin;
    if (req.headers['sec-fetch-site']==='cross-site' || (origin && new URL(origin).host!==req.headers.host)
        || !String(req.headers['content-type'] || '').startsWith('application/json')) {
      jsonResponse(res,403,{code:'FORBIDDEN'});return true;
    }
    bogamBookingScheduler.touch();
    jsonResponse(res,200,{ok:true});return true;
  }

  if (pathname === '/api/appointments/plan' && req.method === 'POST') {
    const origin=req.headers.origin;
    if(req.headers['sec-fetch-site']==='cross-site' || (origin && new URL(origin).host!==req.headers.host)
      || !String(req.headers['content-type'] || '').startsWith('application/json')) {
      jsonResponse(res,403,{code:'FORBIDDEN'});return true;
    }
    try {
      const result=appointmentPlans.update(await readJson(req));
      sseBroadcastState('appointmentPlansRevision',{revision:crypto.randomUUID()});
      jsonResponse(res,200,result);
    }
    catch(error) {jsonResponse(res,error.statusCode || 500,{code:error.statusCode ? error.message : 'PLAN_SAVE_FAILED'});}
    return true;
  }

  if (pathname === '/api/appointments/week' && req.method === 'GET') {
    const calendar = require('../clinic-calendar');
    const days = calendar.includingTodaySix(calendar.seoul().date);
    const groups = appointmentPlans.enrich(appointmentStore.list(days[0], days[5]));
    jsonResponse(res, 200, { days, groups, congestionFull: getStateValue('settings/reservationCongestionFull') ?? 12,
      bookingSync: getStateValue('appointmentsSyncHealth') || null });
    return true;
  }

  if (pathname === "/api/appointments/upcoming" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    jsonResponse(res, 200, listUpcomingAppointments(
      requestUrl.searchParams.get("start") || "",
      requestUrl.searchParams.get("end") || ""
    ));
    return true;
  }

  if (pathname === '/api/appointments/import/preview' && req.method === 'POST') {
    const body = (await readJson(req)) || {};
    try { jsonResponse(res, 200, appointmentStore.preview(body)); }
    catch (error) { jsonResponse(res, error.statusCode || 400, { error: error.message }); }
    return true;
  }

  if (pathname === '/api/appointments/import/apply' && req.method === 'POST') {
    const body = (await readJson(req)) || {};
    const result = appointmentStore.commit(body.token);
    const revision = { importedAt: result.importedAt, revision: crypto.randomUUID() };
    setStateValue('appointmentsRevision', revision);
    sseBroadcastState('appointmentsRevision', revision);
    jsonResponse(res, 200, result);
    return true;
  }

  if (pathname === "/api/patients/recent-visit-details" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const patientId = normalizeSearchText(requestUrl.searchParams.get("patientId") || "");
    const chartNo = normalizeChartNo(requestUrl.searchParams.get("chartNo") || "");
    const name = normalizeSearchText(requestUrl.searchParams.get("name") || "");
    const patientRow = patientId ? statements.getPatientById.get(patientId) : null;
    let patient = patientRow ? parsePatientRow(patientRow) : null;
    if (!patient && chartNo) {
      const matches = statements.listPatientsByChartNo.all(chartNo).map(parsePatientRow).filter(Boolean);
      patient = (name ? matches.find(record => normalizeSearchText(record.name) === name) : null) || matches[0] || null;
    }
    if (!patient) jsonResponse(res, 404, { error: "Patient not found" });
    else jsonResponse(res, 200, { visits: getRecentPatientVisitDetails(patient, 4) });
    return true;
  }

  if (pathname === "/api/stats/doctors" && req.method === "GET") {
    jsonResponse(res, 200, collectStatsDoctors());
    return true;
  }

  if (pathname === "/api/dashboard/weekly" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    jsonResponse(res, 200, getDeskWeeklyWidget(requestUrl.searchParams.get("days"), requestUrl.searchParams.get("doctor")));
    return true;
  }

  if (pathname === "/api/stats/followup" && req.method === "GET") {
    const params = new URL(req.url, `http://${req.headers.host || "localhost"}`).searchParams;
    const start = params.get("start") || "";
    const end = params.get("end") || "";
    const doctor = params.get("doctor") || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) {
      jsonResponse(res, 400, { error: "Invalid date range" });
      return true;
    }
    ensurePatientCache();
    if (followupCacheRevision !== patientDataRevision) {
      followupCache.clear();
      followupCacheRevision = patientDataRevision;
    }
    const key = JSON.stringify([start, end, doctor, ymd(new Date())]);
    if (!followupCache.has(key)) {
      const result = computeFollowupAnalysis(patientCache.values(), start, end, doctor);
      if (followupCache.size >= 24) followupCache.delete(followupCache.keys().next().value);
      followupCache.set(key, result);
    }
    jsonResponse(res, 200, followupCache.get(key));
    return true;
  }

  if (pathname === "/api/daily-metrics" && req.method === "POST") {
    const body=await readJson(req);
    try {jsonResponse(res,200,saveDailyMetrics(body.rows,body.sourceFile));}
    catch(e){e.statusCode=400;throw e;}
    return true;
  }
  if (pathname === "/api/daily-metrics" && req.method === "GET") {
    const url=new URL(req.url,`http://${req.headers.host||"localhost"}`);
    jsonResponse(res,200,{rows:readDailyMetrics(url.searchParams.get("start")||"0000-01-01",url.searchParams.get("end")||"9999-12-31")});return true;
  }
  if (pathname === "/api/stats/recent-revenue" && req.method === "GET") {
    const today = new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Seoul",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    const months = recentRevenue.months(today);
    const start = `${Number(months[0].slice(0,4))-2}${months[0].slice(4)}-01`;
    const imports = new Map(readDailyMetrics(start,today).map(row=>[row.date,row]));
    const board = db.prepare(`SELECT pv.visit_date date, COUNT(*) boardVisits,
      SUM(COALESCE(pv.insured_copay,0)) insuredCopay, SUM(COALESCE(pv.noncovered_amount,0)) nonCoveredAmount,
      SUM(CASE WHEN COALESCE(p.insurance_type,'') LIKE '%자동차%' OR COALESCE(p.insurance_type,'') LIKE '%자보%' THEN 0 ELSE COALESCE(pv.claim_amount,0) END) claimAmount,
      SUM(CASE WHEN COALESCE(p.insurance_type,'') LIKE '%자동차%' OR COALESCE(p.insurance_type,'') LIKE '%자보%' THEN COALESCE(pv.total_fee,0) ELSE 0 END) autoAmount
      FROM patient_visits pv LEFT JOIN patients p ON p.patient_id=pv.patient_id WHERE pv.visit_date BETWEEN ? AND ? GROUP BY pv.visit_date`).all(start,today);
    const wanted = new Set(months.flatMap(m=>[0,1,2].map(back=>`${Number(m.slice(0,4))-back}${m.slice(4)}`)));
    const rows = board.filter(r=>wanted.has(r.date.slice(0,7))).map(base=>{
      const raw=imports.get(base.date)||{};
      const row={date:base.date,boardVisits:base.boardVisits,patients:raw.patientCount??base.boardVisits,newPatients:raw.newPatientCount??null};
      for(const key of recentRevenue.money)row[key]=raw[key]??base[key]??0;
      row.nonCoveredBreakdown=raw.nonCoveredBreakdown??null;
      row.revenue=recentRevenue.money.reduce((sum,key)=>sum+row[key],0);
      return row;
    });
    jsonResponse(res,200,{today,rows});return true;
  }
  if (pathname === "/api/stats" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const start = requestUrl.searchParams.get("start") || "";
    const end = requestUrl.searchParams.get("end") || "";
    const docFilter = requestUrl.searchParams.get("doctor") || "";
    const chartUnit = requestUrl.searchParams.get("unit") || "week";
    jsonResponse(res, 200, computeClinicStats({ start, end, docFilter, chartUnit, useDaily: true }));
    return true;
  }

  if (pathname === "/api/reports/period" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const start = requestUrl.searchParams.get("start") || "";
    const end = requestUrl.searchParams.get("end") || "";
    jsonResponse(res, 200, computePeriodClinicReport(start, end));
    return true;
  }

  if (pathname === "/api/ai/period-summary-prompt" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const period = AI_PERIOD_PRESETS[requestUrl.searchParams.get("period")] ? requestUrl.searchParams.get("period") : "week";
    const bundle = buildPeriodDataExport(period, requestUrl.searchParams.get("useDaily") !== "0");
    const prompt = formatPeriodDataExportText(bundle);
    jsonResponse(res, 200, {
      ok: true,
      period,
      useDaily: bundle.useDaily,
      range: bundle.range,
      previousRange: bundle.previousRange,
      yearAgoRange: bundle.yearAgoRange,
      baselineRange: bundle.baselineRange,
      trendRange: bundle.trendRange,
      prompt
    });
    return true;
  }

  if (pathname === "/api/stats/no-followup" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    jsonResponse(res, 200, await noFollowupNewPatientsReport({
      days: requestUrl.searchParams.get("days") || 20,
      includeSlack: requestUrl.searchParams.get("slack") !== "0"
    }));
    return true;
  }

  if (pathname === "/api/patients/search" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    jsonResponse(res, 200, searchPatients(requestUrl.searchParams.get("q") || "", requestUrl.searchParams.get("limit") || 50));
    return true;
  }

  if (pathname === "/api/patients/batch" && req.method === "POST") {
    const payload = await readJson(req);
    const chartNos = Array.isArray(payload) ? payload : payload?.chartNos;
    if (!Array.isArray(chartNos)) throw new Error("JSON array or { chartNos: [] } is required");
    jsonResponse(res, 200, getPatients([...new Set(chartNos.map(normalizeChartNo).filter(Boolean))]));
    return true;
  }

  if (pathname === "/api/patients/random" && req.method === "POST") {
    const payload = (await readJson(req)) || {};
    jsonResponse(res, 200, randomPatients(payload.count || 10, payload.excludeChartNos || []));
    return true;
  }

  if (pathname === "/api/patients/visits/month" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    jsonResponse(res, 200, patientsByVisitMonth(requestUrl.searchParams.get("month") || ""));
    return true;
  }

  if (pathname === "/api/patients/visits/recent-contacts" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    jsonResponse(res, 200, recentVisitContactsReport(requestUrl.searchParams.get("months") || 6));
    return true;
  }

  if (pathname === "/api/patients/settings-history" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    jsonResponse(res, 200, patientSettingsHistoryReport(
      requestUrl.searchParams.get("period") || "week",
      requestUrl.searchParams.get("start") || "",
      requestUrl.searchParams.get("end") || ""
    ));
    return true;
  }

  if (pathname === "/api/patients" && req.method === "GET") {
    jsonResponse(res, 200, listPatients());
    return true;
  }

  if (pathname === "/api/patients" && req.method === "POST") {
    const record = await readJson(req);
    jsonResponse(res, 200, savePatient(record));
    return true;
  }

  if (pathname === "/api/patients" && req.method === "DELETE") {
    const payload = await readJson(req);
    if (!adminAccess.requirePassword(req,res,payload?.password)) return true;
    const before = listPatients();
    if (before.length) backupPatients(before, "delete-all");
    statements.deleteAllPatients.run();
    statements.deleteAllPatientVisits.run();
    clearPatientCache();
    runDbMaintenance();
    jsonResponse(res, 200, { ok: true, deleted: before.length });
    return true;
  }

  // 치료 경과 여러 명 한 번에 조회 (완료환자 팝업): GET ?ids=a,b,c → { outcomes: { [patientId]: [...] } }
  // 읽기만 한다. 없는 환자는 빈 목록으로 돌려준다.
  if (pathname === "/api/patients/outcomes" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const ids = [...new Set(String(requestUrl.searchParams.get("ids") || "").split(",").map(id => id.trim()).filter(Boolean))].slice(0, 200);
    const beds = getBedsState();
    const outcomes = {};
    const visitDates = {};
    for (const id of ids) {
      const patient = getPatientById(normalizeSearchText(id));
      const record = patient ? outcomeScores.withLiveOutcomes(patient, beds, true) : null;
      outcomes[id] = record ? outcomeScores.listOutcomes(record) : [];
      visitDates[id] = record ? outcomeScores.listOutcomeVisitDates(record, beds) : [];
    }
    jsonResponse(res, 200, { outcomes, visitDates });
    return true;
  }

  // 치료 후 경과 점수: GET 목록 / POST { date, score(1~5|null), source }
  const outcomeMatch = pathname.match(/^\/api\/patients\/id\/([^/]+)\/outcomes$/);
  if (outcomeMatch) {
    const patient = getPatientById(normalizeSearchText(decodeURIComponent(outcomeMatch[1])));
    if (!patient) { jsonResponse(res, 404, { error: "환자를 찾지 못했습니다." }); return true; }
    if (req.method === "GET") {
      const beds = getBedsState();
      const record = outcomeScores.withLiveOutcomes(patient, beds, true);
      jsonResponse(res, 200, { patientId: patient.patientId, outcomes: outcomeScores.listOutcomes(record), visitDates: outcomeScores.listOutcomeVisitDates(record, beds) });
      return true;
    }
    if (req.method === "POST") {
      const body = await readJson(req) || {};
      // body를 기다리는 동안 베드 이동/퇴실이 가능하므로 최신 현재 상태를 다시 읽는다.
      const currentPatient = getPatientById(patient.patientId);
      if (!currentPatient) { jsonResponse(res, 404, { error: "환자를 찾지 못했습니다." }); return true; }
      const date = String(body.date || "");
      const previousBeds = cloneJson(getBedsState()) || {};
      const liveBeds = outcomeScores.liveBedsForPatient(currentPatient, previousBeds)
        .filter(([, bed]) => outcomeScores.liveVisitDate(bed) === date);
      if (liveBeds.length && date === getLocalDateKey()) {
        const beds = { ...previousBeds };
        try {
          const at = new Date().toISOString();
          for (const [key, bed] of liveBeds) beds[key] = outcomeScores.setLiveOutcome(bed, date, body.score, { at, source: body.source, by: body.by });
        } catch (e) { jsonResponse(res, 400, { error: e.message }); return true; }
        commitBeds(beds, previousBeds);
        const record = outcomeScores.withLiveOutcomes(currentPatient, beds, true);
        jsonResponse(res, 200, { patientId: currentPatient.patientId, outcomes: outcomeScores.listOutcomes(record), visitDates: outcomeScores.listOutcomeVisitDates(record, beds) });
        return true;
      }
      let next;
      try {
        next = outcomeScores.setOutcomeScore(currentPatient, date, body.score, { source: body.source, by: body.by });
      } catch (e) { jsonResponse(res, e.code === "NO_VISIT" ? 409 : 400, { error: e.message, code: e.code || "" }); return true; }
      const saved = savePatient(next);
      jsonResponse(res, 200, { patientId: saved.patientId, outcomes: outcomeScores.listOutcomes(saved), visitDates: outcomeScores.listOutcomeVisitDates(saved, getBedsState()) });
      return true;
    }
  }

  const patientIdMatch = pathname.match(/^\/api\/patients\/id\/([^/]+)$/);
  if (patientIdMatch) {
    const patientId = normalizeSearchText(decodeURIComponent(patientIdMatch[1]));
    if (req.method === "GET") {
      const patient = getPatientById(patientId);
      if (!patient) jsonResponse(res, 404, { error: "Patient not found" });
      else jsonResponse(res, 200, patient);
      return true;
    }
    if (req.method === "PUT") {
      const record = await readJson(req);
      const existing = getPatientById(patientId) || {};
      const chartNo = normalizeChartNo(record?.chartNo || existing.chartNo);
      jsonResponse(res, 200, savePatient(mergePatientPutRecord(existing, record, { patientId, chartNo })));
      return true;
    }
    if (req.method === "DELETE") {
      const payload=await readJson(req);
      if (!adminAccess.requirePassword(req,res,payload?.password)) return true;
      const before = getPatientById(patientId);
      if (before) backupPatients([before], `delete-${before.chartNo || patientId}`);
      statements.deletePatient.run(patientId);
      statements.deletePatientVisits.run(patientId);
      removeCachedPatient(patientId);
      jsonResponse(res, 200, { ok: true, deleted: Boolean(before), patientId });
      return true;
    }
  }

  const patientMatch = pathname.match(/^\/api\/patients\/([^/]+)$/);
  if (patientMatch) {
    const chartNo = normalizeChartNo(decodeURIComponent(patientMatch[1]));
    if (req.method === "GET") {
      const patient = getPatient(chartNo);
      if (!patient) jsonResponse(res, 404, { error: "Patient not found" });
      else jsonResponse(res, 200, patient);
      return true;
    }
    if (req.method === "PUT") {
      const record = await readJson(req);
      const requested = { ...record, chartNo: normalizeChartNo(record?.chartNo || chartNo) };
      const patientId = resolvePatientId(requested);
      const existing = getPatientById(patientId) || {};
      jsonResponse(res, 200, savePatient(mergePatientPutRecord(existing, requested, { patientId, chartNo: requested.chartNo })));
      return true;
    }
    if (req.method === "DELETE") {
      const payload=await readJson(req);
      if (!adminAccess.requirePassword(req,res,payload?.password)) return true;
      const matches = getPatientsByChartNo(chartNo);
      if (matches.length > 1) {
        jsonResponse(res, 409, { error: "Multiple patients share this chartNo. Delete by patientId.", chartNo, count: matches.length });
        return true;
      }
      const before = matches[0] || null;
      if (before) backupPatients([before], `delete-${chartNo}`);
      if (before?.patientId) {
        statements.deletePatient.run(before.patientId);
        statements.deletePatientVisits.run(before.patientId);
        removeCachedPatient(before.patientId);
      }
      jsonResponse(res, 200, { ok: true, deleted: Boolean(before), chartNo });
      return true;
    }
  }

  if (pathname === "/api/import/patients" && req.method === "POST") {
    const payload = await readJson(req);
    const { records, mode, shouldBackup, preserveExistingSettings, blockNameConflicts } = parsePatientImportPayload(payload);
    jsonResponse(res, 200, importPatients(records, mode, shouldBackup, preserveExistingSettings, blockNameConflicts));
    return true;
  }

  if (pathname === "/api/import/patients-encrypted" && req.method === "POST") {
    const raw = await readBody(req, LARGE_BODY_LIMIT_BYTES);
    const payload = JSON.parse(decrypt(raw));
    const { records, mode, shouldBackup, preserveExistingSettings, blockNameConflicts } = parsePatientImportPayload(payload);
    jsonResponse(res, 200, importPatients(records, mode, shouldBackup, preserveExistingSettings, blockNameConflicts));
    return true;
  }

  if (pathname === "/api/export/patients" && req.method === "GET") {
    const records = listPatients();
    const { file, body } = encryptedPatientBackup(records, "manual-export");
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="patientChartDB-patients-${new Date().toISOString().slice(0, 10)}.json.enc"`,
      "X-Backup-File": path.basename(file)
    });
    res.end(body);
    return true;
  }

  if (pathname === "/api/backup/slack-text" && req.method === "POST") {
    jsonResponse(res, 200, await backupSlackText());
    return true;
  }

  if (pathname === "/api/slack/online-management" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    jsonResponse(res, 200, await readOnlineManagementSlackMessages(requestUrl.searchParams.get("days")));
    return true;
  }

  if (pathname === "/api/slack/channel-month-text" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const result = await readSlackChannelMonthText(DOCTOR1_SLACK_CHANNEL, requestUrl.searchParams.get("month"));
    const filename = `slack-${result.channel}-${result.month}.txt`;
    const fallbackFilename = filename.replace(/[^\x20-\x7E]+/g, "_");
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": Buffer.byteLength(result.text),
      "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="${fallbackFilename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    });
    res.end(result.text);
    return true;
  }

  if (pathname === "/api/google/third-visit-test-sync" && req.method === "POST") {
    jsonResponse(res, 200, await runThirdVisitGoogleSheetSync());
    return true;
  }

  if (pathname === "/api/google/daily-metrics-import-preview" && req.method === "POST") {
    const body=await readJson(req)||{};
    try{googleDailyImport.range(body.start,body.end);}catch(e){e.statusCode=400;throw e;}
    const meta=await googleApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(DAILY_METRICS_SPREADSHEET_ID)}?fields=spreadsheetUrl,properties.title,sheets.properties`);
    const sheet=meta.sheets?.find(s=>Number(s.properties?.sheetId)===DAILY_METRICS_WORKSHEET_ID)?.properties;
    if(!sheet?.title)throw Error('일간 지표 워크시트를 찾지 못했습니다.');
    const values=await googleApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(DAILY_METRICS_SPREADSHEET_ID)}/values/${encodeURIComponent(quoteSheetName(sheet.title)+'!A:DT')}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
    const XLSX=await import('../vendor/xlsx/0.18.5/xlsx.mjs');
    const parsed=googleDailyImport.parse(values.values||[],sheet.title,XLSX,body.start,body.end);
    const existing=readDailyMetrics(body.start,body.end),comparison=googleDailyImport.preview(parsed.rows,existing);
    for(const [key,value] of dailyImportPreviews)if(value.expires<Date.now())dailyImportPreviews.delete(key);
    if(dailyImportPreviews.size>=20)dailyImportPreviews.delete(dailyImportPreviews.keys().next().value);
    const previewId=crypto.randomUUID(),sourceFile=`구글시트: ${meta.properties?.title||'일간 지표'} / ${sheet.title}`;
    dailyImportPreviews.set(previewId,{rows:parsed.rows,existing,sourceFile,expires:Date.now()+10*60*1000});
    jsonResponse(res,200,{previewId,sourceFile,sourceUrl:meta.spreadsheetUrl,warnings:parsed.warnings,comparison,expiresInMinutes:10});return true;
  }
  if (pathname === "/api/google/daily-metrics-import" && req.method === "POST") {
    const body=await readJson(req)||{},preview=dailyImportPreviews.get(body.previewId);
    if(!preview||preview.expires<Date.now()){jsonResponse(res,409,{error:'미리보기가 만료됐습니다. 다시 조회하세요.'});return true;}
    if(!Array.isArray(body.dates)||!body.dates.length){jsonResponse(res,400,{error:'저장할 날짜를 선택하세요.'});return true;}
    const selected=new Set(body.dates),rows=preview.rows.filter(r=>selected.has(r.date));
    if(rows.length!==selected.size){jsonResponse(res,400,{error:'미리보기에 없는 날짜입니다.'});return true;}
    const original=new Map(preview.existing.map(r=>[r.date,r]));
    for(const row of rows){const current=readDailyMetrics(row.date,row.date)[0];if(JSON.stringify(current)!==JSON.stringify(original.get(row.date))){jsonResponse(res,409,{error:`${row.date} 등록값이 변경됐습니다. 미리보기를 다시 조회하세요.`});return true;}}
    const result=saveDailyMetrics(rows,preview.sourceFile,true);dailyImportPreviews.delete(body.previewId);
    jsonResponse(res,200,result);return true;
  }
  if (pathname === "/api/handwritten-reconcile/status" && req.method === "GET") {
    const dates = String(new URL(req.url, "http://localhost").searchParams.get("dates") || "")
      .split(",").map(value => value.trim()).filter(isValidReportDate).slice(0, 800);
    const applied = dates
      .map(date => ({ date, ...(getStateValue(`handwrittenReconcile/${date}`) || {}) }))
      .filter(item => item.appliedAt);
    jsonResponse(res, 200, { applied });
    return true;
  }
  if (pathname === "/api/handwritten-reconcile/preview" && req.method === "POST") {
    const body = await readJson(req) || {};
    const date = String(body.date || "").trim();
    if (!isValidReportDate(date)) { jsonResponse(res, 400, { error: "날짜를 선택하세요." }); return true; }
    let parsed, preview;
    try {
      parsed = handwrittenReconcile.parseCsv(body.csv);
      if (parsed.errors.length) throw new Error(parsed.errors.slice(0, 10).join("\n"));
      const dayPatients = [...new Set(statements.listDailyIndicatorVisits.all(date).map(visit => visit.patient_id))]
        .map(getPatientById).filter(Boolean);
      const rows = handwrittenReconcile.applyRowFixes(parsed.rows, body.fixes && typeof body.fixes === "object" ? body.fixes : {});
      preview = handwrittenReconcile.buildPreview({ date, rows, dayPatients, lookupChart: getPatientsByChartNo });
    } catch (e) { jsonResponse(res, 400, { error: e.message }); return true; }
    for (const [key, value] of handwrittenPreviews) if (value.expires < Date.now()) handwrittenPreviews.delete(key);
    if (handwrittenPreviews.size >= 20) handwrittenPreviews.delete(handwrittenPreviews.keys().next().value);
    const previewId = crypto.randomUUID();
    handwrittenPreviews.set(previewId, { date, preview, expires: Date.now() + 30 * 60 * 1000 });
    jsonResponse(res, 200, { previewId, ...preview, appliedBefore: getStateValue(`handwrittenReconcile/${date}`) || null });
    return true;
  }
  if (pathname === "/api/handwritten-reconcile/apply" && req.method === "POST") {
    const body = await readJson(req) || {};
    const stored = handwrittenPreviews.get(body.previewId);
    if (!stored || stored.expires < Date.now()) { jsonResponse(res, 409, { error: "미리보기가 만료됐습니다. 다시 조회하세요." }); return true; }
    const decisions = Array.isArray(body.decisions) ? body.decisions : [];
    if (!decisions.length) { jsonResponse(res, 400, { error: "반영할 행을 선택하세요." }); return true; }
    const { date, preview } = stored;
    const itemsByKey = new Map(preview.items.map(item => [item.key, item]));
    const appliedAt = new Date().toISOString();
    const updates = new Map();
    try {
      for (const decision of decisions) {
        const item = itemsByKey.get(String(decision.key));
        if (!item || item.blocked) throw new Error(`노트 ${decision.key}번은 반영할 수 없습니다.`);
        const current = updates.get(item.patientId) || getPatientById(item.patientId);
        if (!current) throw new Error(`노트 ${item.key}번 환자를 찾지 못했습니다.`);
        if (!updates.has(item.patientId)
          && JSON.stringify(handwrittenReconcile.entryStats(current.visitHistory?.[date])) !== JSON.stringify(item.before)) {
          const error = new Error(`노트 ${item.key}번(${item.name}) 서버 값이 미리보기 이후 바뀌었습니다. 다시 조회하세요.`);
          error.statusCode = 409; throw error;
        }
        updates.set(item.patientId, handwrittenReconcile.applyDecision(current, date, item, decision, appliedAt));
      }
    } catch (e) { jsonResponse(res, e.statusCode || 400, { error: e.message }); return true; }
    const originals = [...updates.keys()].map(getPatientById).filter(Boolean);
    const backupFile = backupPatients(originals, `handwritten-${date}`);
    updates.forEach(record => savePatient(record));
    const previous = getStateValue(`handwrittenReconcile/${date}`) || {};
    const rows = [...new Set([...(previous.rows || []), ...decisions.map(decision => String(decision.key))])]
      .sort((a, b) => Number(a) - Number(b));
    setStateValue(`handwrittenReconcile/${date}`, { appliedAt, count: rows.length, rows });
    handwrittenPreviews.delete(body.previewId);
    jsonResponse(res, 200, { ok: true, date, applied: decisions.length, patients: updates.size, backupFile: path.basename(backupFile) });
    return true;
  }
  if (pathname === "/api/google/daily-metrics-sync" && req.method === "POST") {
    const body = await readJson(req) || {};
    jsonResponse(res, 200, await runDailyMetricsGoogleSheetSync(body.date));
    return true;
  }

  if (pathname === "/api/daily-patient-details" && req.method === "GET") {
    const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    jsonResponse(res, 200, getDailyPatientDetails(requestUrl.searchParams.get("date")));
    return true;
  }

  const stateMatch = pathname.match(/^\/api\/state\/(.+)$/);
  if (stateMatch) {
    const key = decodeURIComponent(stateMatch[1]);
    if (normalizeStateKey(key) === 'settings/fixedBedLock' && req.method !== 'GET') {
      jsonResponse(res,403,{error:'전용 잠금 설정을 이용해주세요.'});return true;
    }
    // Keys starting with "__" are reserved for internal use (e.g. sessions) and
    // must never be reachable through the public state API.
    if (normalizeStateKey(key).startsWith("__")) {
      jsonResponse(res, 403, { error: "Reserved key" });
      return true;
    }
    if (req.method === "GET") {
      const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const requestedRole = requestUrl.searchParams.get("role");
      const client = {
        role: ["fixed-bed", "doctor-room", "reservations"].includes(requestedRole) ? requestedRole : "full",
        bedNo: Number(requestUrl.searchParams.get("bed") || 0),
        room: Number(requestUrl.searchParams.get("room") || 0)
      };
      const stateKey = normalizeStateKey(key);
      jsonResponse(res, 200, { key: stateKey, value: stateValueForClient(client, stateKey, getStateValue(key)) });
      return true;
    }
    if (req.method === "PUT") {
      const payload = await readJson(req);
      const value = Object.prototype.hasOwnProperty.call(payload || {}, "value") ? payload.value : payload;
      const stateKey = normalizeStateKey(key);
      if (stateKey === "patients" || stateKey === "beds" || stateKey.startsWith("dischargedPatients/")) {
        assertValidChartNoCollection(value);
      }
      const saved = setStateValue(key, value);
      sseBroadcastState(normalizeStateKey(key), saved);
      jsonResponse(res, 200, { key: normalizeStateKey(key), value: saved });
      return true;
    }
    if (req.method === "PATCH") {
      const payload = await readJson(req);
      const patch = Object.prototype.hasOwnProperty.call(payload || {}, "value") ? payload.value : payload;
      const stateKey = normalizeStateKey(key);
      if (stateKey === "patients" || stateKey === "beds" || stateKey.startsWith("dischargedPatients/")) {
        assertValidChartNoCollection(patch);
      }
      const value = patchObject(getStateValue(key), patch);
      const saved = setStateValue(key, value);
      sseBroadcastState(normalizeStateKey(key), saved);
      jsonResponse(res, 200, { key: normalizeStateKey(key), value: saved });
      return true;
    }
    if (req.method === "DELETE") {
      statements.deleteState.run(normalizeStateKey(key));
      stateValueCache.set(normalizeStateKey(key), null);
      sseBroadcastState(normalizeStateKey(key), null);
      jsonResponse(res, 200, { ok: true, key: normalizeStateKey(key) });
      return true;
    }
  }

  return false;
}

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json; charset=utf-8"
};

const STATIC_MEMORY_CACHE_MAX_BYTES = 2 * 1024 * 1024;
const staticFileCache = new Map();

function cacheStaticFile(safePath) {
  const filePath = path.resolve(ROOT_DIR, "." + safePath);
  if (!filePath.startsWith(ROOT_DIR)) return null;
  const stat = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
  if (!stat || stat.isDirectory() || stat.size > STATIC_MEMORY_CACHE_MAX_BYTES) return null;
  const ext = path.extname(filePath).toLowerCase();
  const entry = {
    body: fs.readFileSync(filePath),
    contentType: contentTypes[ext] || "application/octet-stream",
    size: stat.size,
    mtimeMs: stat.mtimeMs
  };
  staticFileCache.set(safePath, entry);
  return entry;
}

function getStaticFileEntry(safePath, filePath, stat) {
  if (stat.size <= STATIC_MEMORY_CACHE_MAX_BYTES) {
    const cached = staticFileCache.get(safePath);
    // 파일이 수정되면 캐시를 버린다. (옛 본문 + 새 Content-Length 조합 방지)
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached;
    return cacheStaticFile(safePath);
  }
  return null;
}

function serveStatic(res, pathname) {
  const safePath = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  const filePath = path.resolve(ROOT_DIR, "." + safePath);
  if (!filePath.startsWith(ROOT_DIR)) {
    textResponse(res, 403, "Forbidden");
    return;
  }
  const stat = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
  if (!stat || stat.isDirectory()) {
    textResponse(res, 404, "Not found");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const cacheControl = safePath.startsWith("/vendor/") || safePath.startsWith("/assets/")
    ? "public, max-age=31536000, immutable"
    : "no-store";
  const cached = getStaticFileEntry(safePath, filePath, stat);
  res.writeHead(200, {
    "Content-Type": cached?.contentType || contentTypes[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": cacheControl
  });
  if (cached) {
    res.end(cached.body);
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

for (const safePath of ["/index.html", "/db-viewer.html", "/stats.html", "/util.html", "/sw.js"]) {
  try { cacheStaticFile(safePath); } catch (error) { console.warn(`[static] cache failed ${safePath}: ${error.message}`); }
}

const SLOW_REQUEST_MS = Number(process.env.SLOW_REQUEST_MS || 500);
const EVENT_LOOP_LAG_MS = Number(process.env.EVENT_LOOP_LAG_MS || 300);

function logMemorySuffix() {
  const memory = process.memoryUsage();
  return `rss=${Math.round(memory.rss / 1024 / 1024)}MB heap=${Math.round(memory.heapUsed / 1024 / 1024)}MB`;
}

resetNurseVacationsForNewDay();
let lastLagCheck = Date.now();
setInterval(() => {
  try {
    resetNurseVacationsForNewDay();
  } catch (error) {
    console.error("[nurses] daily vacation reset failed", error);
  }
  const now = Date.now();
  const lag = now - lastLagCheck - 1000;
  lastLagCheck = now;
  if (lag > EVENT_LOOP_LAG_MS) {
    console.warn(`[perf] event-loop lag ${Math.round(lag)}ms ${logMemorySuffix()}`);
  }
}, 1000).unref();

const SHORT_LINKS = new Map([
  ["/desk", "/?view=desk"],
  ["/doctor", "/?view=doctor"],
  ["/settings", "/?view=settings"],
  ["/clinic", "/?view=clinic"],
  ["/notify", "/?view=notify"],
  ["/doctor1", "/?view=bed&bed=101"],
  ["/doctor2", "/?view=bed&bed=102"],
]);

for (const bedNo of [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15]) {
  SHORT_LINKS.set(`/bed${bedNo}`, `/?view=bed&bed=${bedNo}`);
}

function mergeShortLinkQuery(target, sourceSearchParams) {
  const redirectUrl = new URL(target, "http://localhost");
  for (const [key, value] of sourceSearchParams) {
    if (!redirectUrl.searchParams.has(key)) redirectUrl.searchParams.append(key, value);
  }
  return `${redirectUrl.pathname}${redirectUrl.search}`;
}

// 대기실 사이니지(/signage/)는 로그인 예외로 둔다. 모니터 내장 브라우저는 리모컨
// 로그인이 현실적으로 불가능하고 세션 쿠키도 유지되지 않는다.
// 정적 광고와 별도 집계/가린 이름 조회만 공개하며, 퍼센트 인코딩(%2e%2e)을 푼 뒤에도 실제 경로가
// signage 밖으로 나가지 않는지까지 확인한다.
const SIGNAGE_DIR = path.resolve(ROOT_DIR, "signage");

function isPublicSignagePath(pathname) {
  if (!pathname.startsWith("/signage/")) return false;
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  const resolved = path.resolve(ROOT_DIR, "." + decoded);
  return resolved.startsWith(SIGNAGE_DIR + path.sep);
}

const server = http.createServer(async (req, res) => {
  const startedAt = process.hrtime.bigint();
  const originalWriteHead = res.writeHead;
  let statusCode = 200;
  res.writeHead = function patchedWriteHead(status, ...args) {
    statusCode = Number(status) || statusCode;
    return originalWriteHead.call(this, status, ...args);
  };
  res.on("finish", () => {
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    if (elapsedMs >= SLOW_REQUEST_MS) {
      const length = res.getHeader("Content-Length") || "-";
      console.warn(`[perf] ${req.method} ${req.url} -> ${statusCode} ${Math.round(elapsedMs)}ms bytes=${length} ${logMemorySuffix()}`);
    }
  });
  try {
    resetNurseVacationsForNewDay();
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;
    if ((pathname === "/signage" || pathname === "/signage/") && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(302, { Location: "/signage/index.html" + url.search, "Cache-Control": "no-store" });
      res.end();
      return;
    }
    const shortLinkTarget = SHORT_LINKS.get(pathname.toLowerCase());
    if (shortLinkTarget && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(302, { Location: mergeShortLinkQuery(shortLinkTarget, url.searchParams) });
      res.end();
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (!AUTH_ENABLED && pathname === "/login" && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(302, { Location: "/" });
      res.end();
      return;
    }

    // Login page is reachable when device login is enabled.
    if (pathname === "/login" && (req.method === "GET" || req.method === "HEAD")) {
      const body = loginPageHtml();
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }

    // Speech requests resolve only current call groups; arbitrary text is not accepted.
    if(pathname === "/signage/speech" && req.method === "GET"){
      const calls=getStateValue("signageCalls");
      const status=signageState.publicStatus({},getBedsState(),{},Array.isArray(calls)?calls:[]);
      if(!status.active||url.searchParams.get('group')!==(status.active.groupId||status.active.id)){
        res.writeHead(404,{"Cache-Control":"no-store"});res.end();return;
      }
      try{
        const buffer=await getSignageSpeech(signageTts.announcement(status.activeCalls));
        res.writeHead(200,{"Content-Type":"audio/wav","Content-Length":buffer.length,"Cache-Control":"no-store"});res.end(buffer);
      }catch(error){res.writeHead(503,{"Cache-Control":"no-store"});res.end();}
      return;
    }
    // Full display names are included for signage announcements.
    if(pathname === "/signage/status" && req.method === "GET"){
      const calls=getStateValue("signageCalls");
      jsonResponse(res,200,signageState.publicStatus(getStateValue("patients")||{},getBedsState(),getStateValue("bedAssignmentAlerts")||{},Array.isArray(calls)?calls:[]));return;
    }
    // Authentication gate. Login/logout endpoints stay open so a user can sign
    // in; everything else requires a valid session.
    const isAuthEndpoint = pathname === "/api/login" || pathname === "/api/logout";
    const isSignageRequest = (req.method === "GET" || req.method === "HEAD")
      && isPublicSignagePath(pathname);
    if (AUTH_ENABLED && !isAuthEndpoint && !isSignageRequest && !isValidSession(getSid(req))) {
      if (pathname.startsWith("/api/")) {
        jsonResponse(res, 401, { error: "Unauthorized" });
        return;
      }
      // Pages redirect to the login screen; static assets (js/css/img/manifest)
      // load freely so the login page and PWA shell work.
      const ext = path.extname(pathname).toLowerCase();
      if (pathname === "/" || ext === ".html") {
        res.writeHead(302, { Location: "/login" });
        res.end();
        return;
      }
    }

    if (pathname.startsWith("/api/")) {
      const handled = await handleApi(req, res, pathname);
      if (!handled) jsonResponse(res, 404, { error: "API not found" });
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      textResponse(res, 405, "Method not allowed");
      return;
    }
    if (adminAccess.gate(req,res,url)) return;
    serveStatic(res, url.pathname);
  } catch (error) {
    const errorStatus = Number(error?.statusCode) || 500;
    if (errorStatus >= 500) console.error(error);
    else console.warn(`[api] ${req.method} ${req.url} -> ${errorStatus}: ${error?.message || String(error)}`);
    jsonResponse(res, errorStatus, {
      error: error?.message || String(error),
      code: error?.code || undefined
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Inhouse local server running`);
  console.log(`Local:   http://127.0.0.1:${PORT}/`);
  console.log(`Network: http://<this-pc-ip>:${PORT}/`);
  console.log(`DB:      ${DB_PATH}`);
  console.log(`Key:     ${KEY_PATH} (encryption at rest enabled)`);
  console.log(`Auth:    ${AUTH_ENABLED ? "login required" : "device login disabled"}`);
  if (AUTH_ENABLED && !process.env.CLINIC_PASSWORD) {
    console.warn("[auth] WARNING: CLINIC_REQUIRE_LOGIN=1 but CLINIC_PASSWORD is not set.");
  }
});

const bogamBookingScheduler = require('./bogam-scheduler').createBookingScheduler({
  read: () => getStateValue('bogamBookingAuto'),
  write: value => setStateValue('bogamBookingAuto', value),
  coordinator: getBogamCoordinator
});
const bogamBookingTimer = setInterval(() => { bogamBookingScheduler.tick().catch(() => {}); }, 15000);
bogamBookingTimer.unref();
