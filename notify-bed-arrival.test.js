const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('index.html', 'utf8');

function setup(mode = 'notify', pending = true) {
  let bed = { patientKey: 'patient-a' };
  let click;
  const confirmations = [];
  const menu = {
    setAttribute() {}, addEventListener(type, callback) { click = callback; },
    getBoundingClientRect: () => ({ width: 100, height: 100 }),
    style: {}, querySelector: () => ({ focus() {} })
  };
  const context = {
    window: { currentMode: ['desk','doctor'].includes(mode) ? 'input' : mode, innerWidth: 800, innerHeight: 600 },
    isDoctorReadOnlyPage: () => mode === 'doctor',
    document: { getElementById: () => null, createElement: () => menu, body: { appendChild() {} } },
    getBedData: () => bed, isCleaningBed: () => false,
    isFixedBedArrivalPending: () => pending,
    removeBedAssignmentAlertForBedPatient: async (...args) => confirmations.push(args)
  };
  vm.createContext(context);
  const start = source.indexOf('  function closeBedCardContextMenu()');
  vm.runInContext(source.slice(start, source.indexOf("  document.addEventListener('click', closeBedCardContextMenu)", start)), context);
  context.window.openBedCardContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: 10, clientY: 10 }, 1);
  return {
    menu, confirmations, replaceBed: value => { bed = value; },
    confirm: () => click({ target: { closest: () => ({ dataset: { bedMenuAction: 'arrival' } }) }, preventDefault() {}, stopPropagation() {} })
  };
}

test('notify pending bed offers arrival confirmation using shared tablet confirmation', async () => {
  const s = setup();
  assert.match(s.menu.innerHTML, /data-bed-menu-action="arrival">도착확인/);
  await s.confirm();
  assert.deepEqual(s.confirmations, [[1, 'patient-a']]);
});

test('desk confirms a pending arrival through the same action as notify', async () => {
  const s = setup('desk');
  assert.match(s.menu.innerHTML, /data-bed-menu-action="arrival">도착확인/);
  await s.confirm();
  assert.deepEqual(s.confirmations, [[1, 'patient-a']]);
});

test('arrival action is hidden outside desk and notify and after confirmation', () => {
  for (const s of [setup('doctor'), setup('receive'), setup('desk', false), setup('notify', false)]) {
    assert.doesNotMatch(s.menu.innerHTML, /data-bed-menu-action="arrival"/);
    assert.match(s.menu.innerHTML, /data-bed-menu-action="clear"/);
  }
});

test('an open menu cannot confirm a replacement patient', async () => {
  const s = setup();
  s.replaceBed({ patientKey: 'patient-b' });
  await s.confirm();
  assert.deepEqual(s.confirmations, []);
});
