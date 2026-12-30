const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(`${__dirname}/memo2-sources.js`, 'utf8') + fs.readFileSync(`${__dirname}/index.html`, 'utf8');
function extract(source, name) {
  const at = source.indexOf(`function ${name}(`);
  assert.ok(at >= 0, name);
  const rest = source.slice(at);
  for (const match of rest.matchAll(/^\s*}\r?$/gm)) {
    const code = rest.slice(0, match.index + match[0].length);
    try { new vm.Script(code); return code; } catch {}
  }
  throw Error(`Cannot extract ${name}`);
}
const names = [
  'toLocalDateInputValue', 'getVisitDateFromTimestamp', 'normalizeMemo2History', 'getMemo2ForDate',
  'normalizeMemo2Text', 'parseMemo2Lines', 'composeMemo2Lines', 'stripMemo2Marks', 'markMemo2Text',
  'getMemo2InputSource', 'withMemo2ForDate', 'getLatestMemo2Source', 'renderMemo2LinesHtml', 'escapeMemo2Html'
];
function load({ bedNo = 3, view = 'desk' } = {}) {
  const start = html.indexOf('const MEMO2_SOURCE_INFO');
  const end = html.indexOf('function normalizeMemo2Text', start);
  const context = { selectedBedNo: bedNo, getAppView: () => view, Date };
  vm.createContext(context);
  vm.runInContext(`${html.slice(start, end)}\n${names.map(name => extract(html, name)).join('\n')}\nthis.api = { ${names.join(', ')} };`, context);
  const plain = value => (value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value);
  return Object.fromEntries(Object.entries(context.api).map(([key, fn]) => [key, (...args) => plain(fn(...args))]));
}
const DAY = '2026-12-15';

test('환자관리에서 변경한 줄만 관으로 표시하고 다른 출처와 예전 줄을 보존한다', () => {
  const api = load();
  const before = '㉢접수\n㉥확인\n㉧치료\n예전';
  const after = api.markMemo2Text(before, '접수\n확인\n치료 수정\n예전\n<추가>', 'care');
  assert.equal(after, '㉢접수\n㉥확인\n㉠치료 수정\n예전\n㉠<추가>');
  assert.equal(api.getLatestMemo2Source(after), 'care');
  assert.equal(api.stripMemo2Marks(after), '접수\n확인\n치료 수정\n예전\n<추가>');
  const view = api.renderMemo2LinesHtml(api.parseMemo2Lines(after));
  assert.match(view, /memo2-line--care.*관<\/span>&lt;추가&gt;/);
  assert.doesNotMatch(view, /[㉢㉥㉧㉠]/);
});

test('예전 메모2(원문자 없음)는 손대지 않으면 그대로 저장되고 회색 줄로 보인다', () => {
  const api = load();
  const legacy = { memo2: '허리 통증\n찜질 X', memo2History: { [DAY]: '허리 통증\n찜질 X' } };
  const unchanged = api.withMemo2ForDate(legacy, '허리 통증\n찜질 X', DAY, 'bed');
  assert.equal(unchanged.memo2, '허리 통증\n찜질 X');
  const out = api.renderMemo2LinesHtml(api.parseMemo2Lines(unchanged.memo2));
  assert.equal((out.match(/memo2-line--legacy/g) || []).length, 2);
  assert.ok(!out.includes('memo2-src-tag'));
});

test('고친 줄만 입력한 곳의 원문자가 붙고, 원래 원문자는 그대로 남는다', () => {
  const doctor = load({ bedNo: 101 });
  const legacy = { memo2History: { [DAY]: '허리 통증' } };
  const afterDoctor = doctor.withMemo2ForDate(legacy, '허리 통증\r\n추나 추가  ', DAY, doctor.getMemo2InputSource('bed'));
  assert.equal(afterDoctor.memo2, '허리 통증\n㉧추나 추가');
  assert.equal(doctor.stripMemo2Marks(afterDoctor.memo2), '허리 통증\n추나 추가');

  const bed = load({ bedNo: 5 });
  const afterBed = bed.withMemo2ForDate(afterDoctor, '허리 통증\n추나 추가\n핫팩 약하게', DAY, bed.getMemo2InputSource('bed'));
  assert.equal(afterBed.memo2, '허리 통증\n㉧추나 추가\n㉥핫팩 약하게');
  assert.equal(bed.getLatestMemo2Source(afterBed.memo2), 'bed');

  const desk = load({ view: 'desk' });
  const afterDesk = desk.withMemo2ForDate(afterBed, '허리 통증\n추나 추가함\n핫팩 약하게', DAY, desk.getMemo2InputSource('desk'));
  assert.equal(afterDesk.memo2, '허리 통증\n㉢추나 추가함\n㉥핫팩 약하게');
  assert.deepEqual(desk.parseMemo2Lines(afterDesk.memo2).map(line => line.s), ['', 'desk', 'bed']);
  const out = desk.renderMemo2LinesHtml(desk.parseMemo2Lines(afterDesk.memo2));
  assert.match(out, /memo2-line--legacy/);
  assert.match(out, /memo2-line--desk/);
  assert.match(out, /memo2-line--bed/);
  assert.equal(afterDesk.memo2History[DAY], afterDesk.memo2);
});

test('이미 원문자가 붙은 글자를 넘기면(출처 없이 복사) 원문자를 그대로 둔다', () => {
  const api = load();
  const record = { memo2History: { [DAY]: '㉧추나 추가\n㉥핫팩' } };
  assert.equal(api.withMemo2ForDate(record, '㉧추나 추가\n㉥핫팩', DAY).memo2, '㉧추나 추가\n㉥핫팩');
  assert.equal(api.withMemo2ForDate(record, '추나 추가\n핫팩', DAY).memo2, '㉧추나 추가\n㉥핫팩');
});

test('같은 내용의 줄이 두 번 있어도 줄마다 원래 원문자를 하나씩 이어받는다', () => {
  const api = load({ view: 'desk' });
  const record = { memo2History: { [DAY]: '㉧확인\n㉥확인' } };
  assert.equal(api.withMemo2ForDate(record, '확인\n확인\n확인', DAY, 'desk').memo2, '㉧확인\n㉥확인\n㉢확인');
});

test('입력 위치: 베드 101~110은 원장실, 1~15는 베드, 데스크·접수는 데스크', () => {
  assert.equal(load({ bedNo: 101 }).getMemo2InputSource('bed'), 'doctor');
  assert.equal(load({ bedNo: 110 }).getMemo2InputSource('bed'), 'doctor');
  assert.equal(load({ bedNo: 15 }).getMemo2InputSource('bed'), 'bed');
  assert.equal(load({ view: 'desk' }).getMemo2InputSource('desk'), 'desk');
  assert.equal(load({ view: 'desk' }).getMemo2InputSource('receive'), 'desk');
});
