const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8').replace(/\r/g, '');
function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} not found`);
  return source.slice(start, source.indexOf('\n}\n', start) + 2);
}
const context = vm.createContext({});
vm.runInContext(['ymd', 'addDays', 'isPrescriptionChiefComplaint', 'normalizeVisitType', 'columnName', 'cellA1',
  'parseThirdVisitSheetDate', 'formatThirdVisitSheetDate', 'compareIsoDate', 'ensureSheetRow',
  'thirdVisitInsuranceType', 'buildThirdVisitUpdates'].map(extract).join('\n'), context);

function sheetRow(name, first) {
  const row = Array(21).fill('');
  row[1] = name;
  row[18] = first;
  return row;
}
const visit = (name, visitDate, visitType, chiefComplaint = '요통') => ({ name, doctorName: '원장', visitType, chiefComplaint, visitDate });

test('herbal-only visits are not written as first, second or third visits', () => {
  const result = context.buildThirdVisitUpdates([Array(21).fill('h'), sheetRow('가환자', '2026. 12. 1')], [
    visit('가환자', '2026-12-03', '재진', '- 처방 -'),
    visit('가환자', '2026-12-05', '재진'),
    visit('가환자', '2026-12-07', '재진', '처방'),
    visit('가환자', '2026-12-09', '재진'),
    visit('나환자', '2026-12-02', '초진', '- 처방 -'),
    visit('다환자', '2026-12-02', '초진'),
    visit('다환자', '2026-12-04', '재진', '- 처방 -'),
    visit('라환자', '2026-12-04', '재진', '- 처방 -')
  ]);
  const rows = Array.from(result.sheetValues).slice(1).map(row => [row[1], row[18], row[19], row[20]].join('|'));
  assert.deepEqual(rows, [
    '가환자|2026. 12. 1|2026. 12. 5|2026. 12. 9',
    '다환자|2026. 12. 2||'
  ]);
  assert.equal(result.newPatients, 1);
  assert.equal(result.revisitPatients, 2);
  assert.equal(result.missingRevisitNames.length, 0);
});
