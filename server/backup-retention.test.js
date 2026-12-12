const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('patient backup retention keeps all 7 days, weekly through 30, monthly through 365', () => {
  const source = fs.readFileSync(path.join(__dirname, 'backup-patients.js'), 'utf8');
  const now = new Date(2026, 11, 12, 12).getTime();
  const day = 86400000;
  const ages = [0, 1, 1.5, 7, 8, 8.5, 9, 15, 16, 23, 24, 30, 30.5, 31, 32, 60, 61, 365, 366];
  const files = ages.map(age => ({ name: String(age), time: new Date(now - age * day) }));
  const unlinks = [];
  const context = vm.createContext({
    require: name => name === 'node:fs' ? { unlinkSync: file => unlinks.push(file) }
      : name === 'node:path' ? path : {},
    __dirname, process: { argv: ['node', 'backup-patients.js', '--dry-run'], env: {} },
    Date: class extends Date { static now() { return now; } }, console
  });
  vm.runInContext(source.slice(0, source.lastIndexOf('\ntry {')), context);
  context.files = files;
  const result = vm.runInContext('listBackupFiles = () => files; pruneBackups()', context);
  const deleted = new Set(result.deletes.map(file => Number(file.name)));
  for (const age of [0, 1, 1.5, 7, 8, 15, 23, 30, 30.5, 60, 365]) assert.equal(deleted.has(age), false, `keep ${age}`);
  for (const age of [8.5, 9, 16, 24, 31, 32, 61, 366]) assert.equal(deleted.has(age), true, `prune ${age}`);
  assert.equal(unlinks.length, 0, 'dry-run must not delete files');
  assert.equal(result.deletes.find(file => file.name === '366').reason, 'older-than-retention');
});
