# Inhouse Local Server

This is the first local-server version for sharing the app on the same Wi-Fi.

오늘 치료 경과 신호등은 입실 중인 환자의 현재 베드 `outcome`과 `outcomeDate`에 저장하고 베드 SSE로 동기화합니다. desk·bed·fixed bed가 같은 저장 API를 사용하며, 오늘 방문 이력이 아직 없어도 입력할 수 있습니다. 베드 비우기의 기존 방문 저장 경로(`createChartVisitEntry` → `saveChartPatient`)에서 `visitHistory[내원일].outcome`으로 함께 저장합니다. 서버도 현재 베드의 최신 값을 병합해 오래된 클라이언트의 저장으로 점수나 삭제 상태가 되돌아가지 않도록 합니다. 베드가 없는 과거 방문의 점수는 기존처럼 해당 방문 이력에 저장합니다.

## Start

From the project root:

```powershell
.\start-server.bat
```

Then open:

```text
http://127.0.0.1:8787/
http://127.0.0.1:8787/db-viewer.html
http://127.0.0.1:8787/stats.html
```

Other PCs on the same Wi-Fi can open:

```text
http://SERVER_PC_IP:8787/
```

`/doctor` opens the desk layout with an **전체 / 원장** selector populated from
staff settings. The selected doctor scopes the waiting list, alerts, discharged
patient count and details, and the 진료·추나·삼진 widget. All beds and their patient
information remain visible regardless of the selected doctor. Other doctors' beds
use grayscale styling and cannot be clicked; only the selected doctor's patient
information viewer opens. Selecting 전체 enables viewers for all patients. When a doctor is
selected, today's discharged count and appointment badge also show the overall totals.
The doctor page is read-only: patient cards open an information viewer, and
bed movement, editing, automatic assignment, timer completion and nightly cleanup
do not run from this page. HTTP mutation requests are blocked in the doctor UI.
This is a UI restriction, not an authentication or server authorization boundary.
Selection is saved on the device and can also be shared as
`/doctor?doctor=STAFF_ID` (`doctor=` explicitly selects 전체).

Weekly doctor metrics use each visit's recorded doctor. Return/third-visit
cohorts belong to the doctor who saw the initial visit, matching the overall
widget's follow-up definition. `/api/dashboard/weekly?days=14&doctor=원장이름`
returns the scoped metrics; omitting `doctor` returns the overall metrics.

Windows Firewall may ask for permission. Allow private network access.

### 대기 알림

설정의 **대기 알림**에서 **대기 우선 기준(기본 15분)**을 저장합니다.
1~120분의 정수이며 기존 초기 15분·1차 10분 기준은 사용하지 않습니다.
기존 두 단계 설정의 20분 기준(urgent)은 유지하며, 새 설정이 없거나 유효하지 않으면 15분을 적용합니다.
대기실과 모든 치료 시작 대기에 같은 기준을 적용하며, 기준 이상이면 `n분대기` 배지가 주황색으로 점멸합니다.
같은 원장의 시행 가능한 시술은 **시간 체크 → 설정 기준 이상 대기 → 약침1·약침2 → 건부항·습부항·왕뜸·전자뜸 단독 → 침·전침 및 기타 → 준비 중 → 준비 예정 → 진찰·추나 계열·약침4** 순으로 표시합니다.
현재 치료단계만 분류하며, 같은 순위는 대기 시작 시각이 빠른 순(동일하면 베드 번호순)입니다.
준비 중·2분 이하 준비 예정 알림은 일반 시술 뒤, 진찰·추나 계열·약침4 앞에 표시합니다. 준비 예정끼리는 남은 시간이 짧은 순입니다. 진찰·추나 계열·약침4도 시간 체크·대기 기준에 따른 승격은 적용합니다.
준비 중·준비 예정은 대기 기준이나 시간 체크로 승격하지 않으며, 같은 원장의 진찰·추나 대기가 있을 때만 표시합니다.

최초 대기실 환자는 접수 시각부터 대기를 표시하며 첫 베드 배정·이름 팝업 확인 후에도
그 시간을 유지합니다. 수동으로 대기실에 복귀할 때 현재 치료단계·남은 시간·대기 시작을
보관하고, 같은 치료목록으로 재배정하면 복원합니다. 진행 중인 치료를 대기로 보내면
그 시점부터 새 대기를 시작합니다. 치료목록을 바꾼 경우에는 첫 단계부터 배정합니다.
이후 대기는 현재 치료단계 진입 시각(`stageEnteredAt`)으로 계산하며, 같은 치료단계의
베드 이동·정보 수정·완료알림 확인 시 유지합니다. 원장실/스파인실 이동 대기에도
배지를 표시하지만, 실제 방에 입실하기 전에는 원장 시술 순서에 넣지 않습니다.
진찰·추나·약침·적외선·테이핑·벤치처럼 타이머가 없는 치료는 **시행 시작**을 누르면 대기를
종료하고 시작 대기 알림에서 빠지며 **시행완료**로 다음 단계에 진행합니다. 시작은 선택 사항이며,
누르지 않고 바로 **시행완료**를 눌러도 다음 단계(마지막이면 전체 완료)로 진행합니다. 시작을 생략하면
완료까지 해당 단계의 경과시간을 대기로 계산합니다. 원장 조회 페이지는 조회 전용입니다.

초기 배정의 첫 치료가 **진찰·베드진찰**이면 fixed bed의 이름 팝업 확인과 동시에
시행 시작을 자동 기록합니다. 사이니지 호출은 유지하며, 확인 후 완료까지 장기대기에서
제외됩니다. 침·핫팩 등 타이머 치료와 그 외 무타이머 치료는 자동 시작하지 않습니다.
대기실 수동 복귀 후 진행단계를 복원한 환자도 이 초기 자동 시작 대상에서 제외합니다.

치료 중간의 이동 대기에서 원장실 또는 스파인실로 배정될 때도 이름 팝업을 생성합니다.
복귀 팝업에는 대상 치료단계를 기록하며, 확인 시 그 단계가 그대로인 경우 무타이머
치료(추나·약침4·벤치추나 등)를 시행 중으로 처리합니다. 수동 대기 복귀 후 재배정도
같이 적용합니다. 일반 베드에서 원장실·스파인실로 직접 이동하거나 교환 입실한 경우도
대상 치료단계를 기록하여 같은 자동 시행 시작 처리를 적용합니다. 스파인·SW 등 타이머 치료는 팝업 확인으로 시작하지 않으며,
기존 시작 버튼으로 수동 시작합니다. 중간 자동 이동은 새 사이니지 호출을 만들지 않습니다.

설정은 `settings/treatmentWaitThresholds`의 `{ urgent }`로 한 번에 저장하여 모든 데스크·원장실·베드 화면에 SSE로
전파합니다. 경과시간은 기존 화면 타이머에서 계산하므로 매초 서버에 저장하지 않습니다.
타이머 시작 시 해당 치료단계의 시작 상태를 저장하므로, 이후 일시정지는 새 치료를
기다리는 상태로 취급하지 않습니다. 다음 치료단계에서는 이 상태를 지우고 새 대기를 계산합니다.

## Data

SQLite DB:

```text
server/data/clinic.db
```

Automatic safety backups:

```text
C:\backup\server
```

Slack text backups:

```text
C:\backup\slack
```

These files are intentionally ignored by git.

환자 데이터 백업(`backup-patients.js`)은 최근 7일 전체, 7일 초과~30일은 주별 최신 1개,
30일 초과~365일은 월별 최신 1개를 보관하고 365일 초과는 삭제합니다.
주는 서버 현지 시간의 월요일 시작 기준이며 각 보관 구간에서 별도로 최신 파일을 선택합니다.
주별·월별 정리는 매일 만드는 전체 백업(`patients-scheduled-*`)끼리만 비교합니다. 가져오기·수기차트 대조·삭제 직전에
만든 백업은 일부 환자만 담고 있을 수 있어 비교에서 빼고 365일까지 그대로 둡니다.
정리는 백업 스크립트 실행 시 적용됩니다. `--dry-run`은 파일 생성·삭제 없이 확인하며,
`--keep-all-days`, `--keep-weekly-days`, `--keep-monthly-days`로 각 경계를 조정할 수 있습니다.
정기 백업과 서버 DB 뷰어의 수동 백업은 하나의 암호화 파일에 환자, 일별 경영 통계, 예약 명단과 수동 치료계획,
두 자료의 가져오기 이력, 기존 예약 기준일, 수기차트 대조 이력, 한약 처방과 환자관리 기록을 함께 저장합니다.
정기 백업이 실패하거나 25시간 넘게 새로 만들어지지 않으면 설정 화면 맨 위에 알림이 뜨고, 다음 정기 백업이 성공하면 사라집니다. 수동 백업으로는 사라지지 않습니다.
한약 상세정보의 사진은 백업하지 않습니다. 사진까지 옮기려면 서버를 끄고 `server/data` 폴더를 통째로 복사해야 합니다.
운영 설정과 세션은 제외합니다. 로그의 app_state 건수는 수기차트 대조 이력만 뜻합니다.
두 PC 모두 서버와 DB 뷰어를 업데이트하고 서버를 재시작합니다. 기존 스케줄러와 경로는 유지합니다.
환자 전체 삭제 직전에는 통합 백업(`patients-delete-all-*`)을 남기고, 한약 처방도 함께 지웁니다. 사진은 DB에 남아 그 백업을 복원하면 다시 붙습니다. 개별 삭제 등 부분 백업은 환자 배열 형식을 유지합니다.

#### 통합 백업 복원

1. 현장 DB 뷰어에서 백업을 누르거나 업데이트 이후의 정기 백업을 사용합니다.
2. 원본과 같은 암호화 키를 사용하는 대상 서버에서 DB 뷰어를 열고 기존 자료를 삭제하지 않고 복원을 누릅니다.
3. 암호화된 원본 파일을 선택하고 예약 마지막 날짜와 건수를 확인한 후 관리자 비밀번호를 입력합니다.
   통합 복원은 기존 자료를 `patients-before-clinic-restore-*`로 백업하고 선택 범위 전체를 교체합니다.
   파일에 없는 날짜도 제거됩니다. 실패하면 DB 변경을 취소합니다. 운영 설정은 유지합니다.
   한약 사진은 파일에 없으므로 서버에 있는 사진을 그대로 둡니다. 한약 기록이 없던 때의 파일이면 지금 한약 기록도 그대로 둡니다.
4. 구형 환자 배열은 환자만 병합합니다. 구형 파일에 없는 예약과 통계는 현장에서 새로 백업해야 합니다.

#### 추가 자료만 별도 복원할 때

새 복구용 DB를 서버로 초기화한 뒤 서버를 중지하고 아래 명령을 프로젝트 루트에서 실행합니다.
운영 중인 DB에는 실행하지 마세요. 위 통합 복원을 했다면 별도 실행할 필요가 없습니다.

```powershell
node server/backup-extras.js "C:\backup\server\patients-scheduled-날짜.json.enc" "C:\recovery\clinic.db"
```

복원할 테이블에 기존 자료가 있으면 전체 추가 자료 복원을 취소합니다.
app_state에서는 수기차트 대조 자료만 검사합니다. 새 형식은 복호화한 JSON의
`patients`에 환자 배열, `tables`에 추가 자료를 담으며 DB 내부 암호화 열은 그대로 보관합니다.

### Appointment imports

Desk's **오늘 N명 → 예약 불러오기** reads the complete Donguibogam `.xls` / `.xlsx`
appointment export. The preview shows date totals and added, removed and changed
patients. Applying replaces only the dates present in the file; export the full
roster for each date. To clear a date with no bookings, select it explicitly in
the import popup and apply its zero-patient preview.

Bookings are stored as encrypted daily snapshots in `appointment_snapshots`,
separately from bed date requests and patient clinical records. Counts deduplicate
patients by chart number and name while preserving all time/doctor slots. The
calendar is read-only and shows the source filename and last import time.
Other desks refresh over the existing SSE connection. Concurrent changes reject
outdated previews; previous snapshots are retained encrypted in
`appointment_import_log` for recovery.

Dates without an imported snapshot continue to show existing manual bookings.
An imported snapshot replaces the roster for its date only, including an explicit
zero-patient snapshot. Patient visit history and the old manual booking fields are
preserved. Existing `appointment_settings.cutoverDate` values are no longer used.

### On-demand Donguibogam refresh

Desk's **오늘 n/m명** popup includes **동의보감 새로고침** with separate visit and
appointment date ranges. It contacts a local SELECT-only bridge on the Donguibogam
desk PC only when clicked. The default is disabled/unconfigured, and both bridge
and server default to dry-run until on-site checks are complete. Manual Excel
imports remain available. See [installation, verification and stop instructions](../bogam-bridge/README.md).

Configure the server with `BOGAM_SYNC_CONFIG` pointing to a private external JSON
file; never place bridge credentials or certificates with private keys in this
repository. No SQL Server ports, accounts, permissions or settings are changed.

### Scheduled backups

Patient DB daily backup:

```powershell
.\register-daily-backup-task.ps1
```

Slack backup every 3 months, deleting Slack text backups older than 3 years:

```powershell
.\register-slack-backup-task.ps1
```

Slack backup requires `SLACK_TOKEN` in the user or system environment.

## Encryption at rest

Patient records (`data_json`), `app_state`, and every backup file are encrypted
with AES-256-GCM before being written to disk. Backups are saved as
`*.json.enc`, so the JSON pushed to Google Drive is ciphertext, not plaintext.

The 32-byte key is read from (in order):

1. `CLINIC_KEY_HEX` env var (64 hex chars), if set
2. `CLINIC_KEY_PATH` env var, if set
3. `C:\clinic-secret\key.bin` (default; auto-generated on first run)

IMPORTANT:

- The key must NOT live in the backup folder or any cloud-synced directory
  (OneDrive / Google Drive). Keep it on the local machine only.
- Back the key up separately (offline USB / password manager). If it is lost,
  all encrypted backups and DB rows become permanently unrecoverable.
- Existing plaintext rows are encrypted automatically on server startup.

### Restoring / reading a backup

```powershell
node server/decrypt-backup.js C:\backup\server\patients-<...>.json.enc out.json
```

`out.json` is plaintext PII ??delete it once you are done.

## Authentication

Device login is disabled by default, so tablets/desks can open the app directly.
To re-enable shared-password login, set both env vars before starting the server:

- `CLINIC_REQUIRE_LOGIN=1`
- `CLINIC_PASSWORD` - login password

Delete-all confirmation is separate and remains protected:

- There is no built-in default. When no password is saved, open any management page on the server PC itself (`http://localhost:8787/care.html`) and set one. Other devices cannot set it.
- `CLINIC_DELETE_PASSWORD` - optional initial password for unattended setup, used only when no saved password exists. Once saved, the database value takes precedence, including after restarts.

Settings → **관리 페이지 비밀번호** changes the common password for util, stats,
DB viewer, and deletion confirmations. Enter the current password and the new
password twice. Passwords are salted hashes in reserved encrypted server state;
the browser no longer compares a hardcoded password or trusts `khh_authed`.
Management login uses an HttpOnly cookie valid for 12 hours. A password change
invalidates other browser sessions; already-open management pages check again
when focused and every 30 seconds.

Settings → **fixed bed 화면 잠금** has an independent password and ON/OFF switch.
The first password can be set directly. Changing an existing password requires
the current fixed-bed password; changing only ON/OFF preserves the password.
Save to push the change immediately to connected fixed-bed and doctor-room
screens. Ordinary bed tabs are unaffected. Unlocking applies to the current
page until reload, manual relock, or a new lock-setting revision. Turning the
setting OFF opens all connected fixed screens. New installation requires one
server restart and one tablet refresh; subsequent settings changes are live.

> Note: traffic is plain HTTP. If shared-password login is re-enabled, use HTTPS or a trusted local network.

## Local mode

When `index.html` is opened through this local server:

- Patient DB screens (`db-viewer.html`, `stats.html`) read/write the local SQLite DB.
- Real-time bed state is stored in encrypted `app_state`.
- Timer and bed-state changes are pushed to connected clients through SSE.

## 통계와 MCP 분석 (stats.html)

관리 로그인 후 종합 통계, 내원·예약, 치료 경과, 매출, 진료·상병에서 공통 조회 기간을 사용합니다. 기본은 어제까지 최근 30일입니다. 하루를 선택하면 당일 방문, 예약, 접수 시간 및 신호등 응답을 확인할 수 있습니다. 여러 날을 선택하면 추이와 장기 추적 결과가 표시됩니다. 최근 3개월 매출 비교와 예상 매출은 매출 메뉴에서 오늘 기준으로 별도 조회합니다.

`GET /api/reports/dashboard`는 선택한 기간의 집계를 조회합니다. 전체 기간을 선택하면 `GET /api/stats/visit-range`로 진료일 범위만 먼저 확인합니다. 원장 필터는 각 메뉴의 상세 자료에 적용됩니다. 로컬 Codex·Claude Desktop 도구는 [경영 리포트 안내](../mcp/README.md)를 참고하세요. 진료보드 서버만 쓸 때는 MCP 패키지 설치가 필요 없습니다.

## API

- `GET /api/health`
- `GET /api/patients`
- `POST /api/patients`
- `GET /api/patients/:chartNo`
- `PUT /api/patients/:chartNo`
- `DELETE /api/patients/:chartNo`
- `POST /api/import/patients`
- `GET /api/export/patients`
- `GET /api/state/:key`
- `PUT /api/state/:key`
- `DELETE /api/state/:key`

Import accepts either a JSON array or:

```json
{
  "mode": "merge",
  "patients": []
}
```

Use `"mode": "replace"` only when intentionally replacing all server patients.

## 수기차트 일별 통계

stats.html의 “수기차트 일별 자료”에서 기존 지표관리 XLS/XLSX 파일을 선택하고 기간·일수를 확인한 뒤 서버에 저장합니다. 일간데이터 합계행(AQ=Y)을 우선 읽고, 해당 시트가 없으면 Raw Data를 읽습니다.

저장 항목은 본인부담금, 공단청구금, 비급여, 자보, 예약 환자수, 정상 이행, 노쇼, 취소 및 유입경로뿐입니다. 환자 수·연령·상품별 매출 등 다른 항목은 저장하지 않습니다. 같은 날짜는 해당 날짜의 새 자료로 교체하며 공란은 진료보드 보충 대상, 명시된 0은 확정값입니다. 이전 날짜별 자료는 암호화된 가져오기 이력에 보존합니다.

전체 원장 조회의 매출과 금액 추이는 날짜별 자료를 우선 사용합니다. 원장별·환자별 분석 및 다른 보고서에는 환자 기록을 사용합니다. 날짜별 합계가 적용된 기간에는 환자당 금액을 계산하지 않습니다. 예약·유입경로 공란은 자료 없음이며 자동으로 0으로 바꾸지 않습니다.

서버 API: GET /api/daily-metrics?start=YYYY-MM-DD&end=YYYY-MM-DD, POST /api/daily-metrics ({rows, sourceFile}). SQLite의 daily_clinic_metrics에 날짜별 자료를 암호화 저장하며 daily_clinic_metrics_imports에 변경 이력을 남깁니다.

비급여 상세 가져오기: 엑셀 및 구글시트에서 `금액_최초결제`/`금액_재결제` 제목으로 금액 열을 찾고, 각 금액 열에서 4열 앞의 항목명(AG/AL)을 사용합니다. 날짜가 공란인 상세행은 직전 날짜에 속하며, 같은 항목명(공백 제거)의 최초·재결제 금액을 합산해 `nonCoveredBreakdown`에 암호화 저장합니다. 비급여 총액은 기존 `비급여매출` 값을 유지합니다. 구글 미리보기에는 항목별 변경을 표시하고 기존 상세의 공란 항목은 보존합니다.

실제 v26 양식의 금액 제목 `비급여 합계` 및 `비급여합계_재결제`도 지원합니다. 취합 Y 합계행은 상세 합산에서 제외하며, 재결제 항목명 끝의 `재결제`를 제거해 같은 항목으로 합산합니다.
