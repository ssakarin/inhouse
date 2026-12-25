"use strict";

// 매일 자동 백업(patients-scheduled-*)이 잘 되고 있는지 판단한다. 설정 화면의 알림이 쓴다.
// 따로 끄지 않아도, 더 새로운 자동 백업이 생기면 정상으로 돌아온다.

const fs = require("node:fs");
const path = require("node:path");

const HOUR = 60 * 60 * 1000;
// 하루 한 번이므로 한 시간의 여유를 둔다.
const MAX_AGE_MS = 25 * HOUR;
// 쉬는 날 뒤에는 PC를 켠 다음 밀린 백업이 돈다. 서버를 켠 직후에는 기다린다.
const STARTUP_GRACE_MS = HOUR;

const errorFile = dataDir => path.join(dataDir, "backup-error.json");

// 오류 내용에는 경로 등이 섞일 수 있어 코드만 남긴다.
function recordBackupError(dataDir, error, now = new Date()) {
  fs.writeFileSync(errorFile(dataDir), JSON.stringify({ at: now.toISOString(), code: String(error?.code || "") }));
}

function readBackupError(dataDir) {
  try {
    const { at, code } = JSON.parse(fs.readFileSync(errorFile(dataDir), "utf8"));
    const time = Date.parse(at);
    return Number.isNaN(time) ? null : { time, code: String(code || "") };
  } catch {
    return null;
  }
}

function reasonText(code) {
  if (code === "ENOSPC") return "디스크 공간이 부족합니다.";
  if (["EPERM", "EACCES", "EBUSY", "EROFS"].includes(code)) return "백업 폴더에 파일을 쓸 수 없습니다.";
  if (code === "ENOENT") return "백업 폴더를 찾을 수 없습니다.";
  if (code === "ERR_SQLITE_ERROR") return "환자 DB를 읽지 못했습니다.";
  return "백업 도중 오류가 났습니다. 서버 PC의 server/logs/scheduled-backup.log를 확인해 주세요.";
}

function backupStatus({ times, error = null, now = Date.now(), uptimeMs = Infinity }) {
  const last = times.length ? Math.max(...times) : null;
  const result = (failed, reason = "") => ({ failed, reason, lastSuccess: last === null ? null : new Date(last).toISOString() });
  if (error && (last === null || error.time > last)) return result(true, reasonText(error.code));
  if (uptimeMs >= STARTUP_GRACE_MS && (last === null || now - last > MAX_AGE_MS)) {
    return result(true, "예정된 자동 백업이 실행되지 않았습니다. 서버 PC의 작업 스케줄러를 확인해 주세요.");
  }
  return result(false);
}

module.exports = { backupStatus, recordBackupError, readBackupError };
