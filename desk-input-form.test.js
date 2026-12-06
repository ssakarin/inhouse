const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('index.html', 'utf8');

test('classic input form can move waiting card through the module bridge', () => {
  const waiting = {}, alerts = {}, doctor = {};
  const detail = { children: [waiting, alerts], style: { removeProperty() {} },
    get firstElementChild() { return this.children[0]; },
    insertBefore(card, before) {
      bottom.children = bottom.children.filter(item => item !== card);
      this.children = this.children.filter(item => item !== card);
      this.children.splice(Math.max(0, this.children.indexOf(before)), 0, card);
    } };
  const bottom = { children: [doctor], appendChild(card) {
    detail.children = detail.children.filter(item => item !== card);
    this.children = this.children.filter(item => item !== card);
    this.children.push(card);
  } };
  const form = { style: { removeProperty() {} } };
  const panel = { classList: { toggle() {} }, querySelector(selector) {
    return { '.input-detail-column': detail, '.input-monitor-bottom': bottom, '.input-form-column': form }[selector];
  } };
  const context = { window: {}, getAppView: () => 'desk', document: { getElementById(id) {
    return id === 'inputPanel' ? panel : id === 'inputWaitingList' ? { closest: () => waiting } : null;
  } } };
  vm.createContext(context);
  const helperStart = source.indexOf('  function syncDeskWaitingCardPlacement(');
  const helperEnd = source.indexOf('  function setDeskInputFormOpen(', helperStart);
  vm.runInContext('(function(){' + source.slice(helperStart, helperEnd) + '})();', context);
  const classicStart = source.lastIndexOf('  function setInputFormOpen(');
  const classicEnd = source.indexOf('  function resetDeskInputToggles()', classicStart);
  vm.runInContext(source.slice(classicStart, classicEnd), context);
  for (let i = 0; i < 2; i++) {
    context.setInputFormOpen(true);
    assert.deepEqual(bottom.children, [doctor, waiting]);
    context.setInputFormOpen(false);
    assert.deepEqual(detail.children, [waiting, alerts]);
  }
});
