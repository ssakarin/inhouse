const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { backupStatus, recordBackupError, readBackupError } = require("./backup-status");

const HOUR = 3600000;
const now = Date.parse("2026-12-25T06:00:00Z");

test("자동 백업이 하루 안에 있으면 정상이고, 끊기면 알린다", () => {
  assert.equal(backupStatus({ times: [now - 24 * HOUR, now - 90 * HOUR], now }).failed, false);
  const missed = backupStatus({ times: [now - 26 * HOUR], now });
  assert.equal(missed.failed, true);
  assert.equal(missed.lastSuccess, new Date(now - 26 * HOUR).toISOString());
  assert.deepEqual([backupStatus({ times: [], now }).failed, backupStatus({ times: [], now }).lastSuccess], [true, null]);
});

test("쉬는 날 뒤 서버를 막 켰을 때는 밀린 백업을 기다린다", () => {
  assert.equal(backupStatus({ times: [now - 45 * HOUR], now, uptimeMs: 5 * 60000 }).failed, false);
  assert.equal(backupStatus({ times: [now - 45 * HOUR], now, uptimeMs: HOUR }).failed, true);
});

test("실패 기록은 바로 알리고, 그 뒤 자동 백업이 성공하면 저절로 사라진다", () => {
  const error = { time: now - HOUR, code: "ENOSPC" };
  const failed = backupStatus({ times: [now - 2 * HOUR], error, now, uptimeMs: 0 });
  assert.equal(failed.failed, true);
  assert.match(failed.reason, /디스크 공간/);
  assert.equal(backupStatus({ times: [now - 2 * HOUR, now - 60000], error, now }).failed, false);
});

test("백업 스크립트가 실패하면 오류 내용 없이 기록하고, 성공하면 기록하지 않는다", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-status-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (dbDir, backupDir) => spawnSync(process.execPath, ["--no-warnings", path.join(__dirname, "backup-patients.js"), "--backup-dir", backupDir],
    { encoding: "utf8", env: { ...process.env, CLINIC_KEY_HEX: "ab".repeat(32), DB_PATH: path.join(dbDir, "clinic.db") } });
  new DatabaseSync(path.join(dir, "clinic.db")).close();
  fs.writeFileSync(path.join(dir, "not-a-folder"), "");
  const result = run(dir, path.join(dir, "not-a-folder"));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /FAILED/);
  assert.ok(Math.abs(readBackupError(dir).time - Date.now()) < 60000);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, "backup-error.json"), "utf8"))), ["at", "code"]);
  recordBackupError(dir, Object.assign(new Error("비밀 경로"), { code: "EPERM" }));
  assert.equal(readBackupError(dir).code, "EPERM");
  fs.writeFileSync(path.join(dir, "backup-error.json"), "깨진 내용");
  assert.equal(readBackupError(dir), null);
});
