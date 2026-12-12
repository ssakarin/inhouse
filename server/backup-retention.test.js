const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const now = new Date(2026, 11, 12, 12).getTime();
const day = 86400000;
const source = fs.readFileSync(path.join(__dirname, 'backup-patients.js'), 'utf8');

function backupFile(reason, age) {
  const time = new Date(now - age * day);
  return { name: `patients-${reason}-${time.toISOString().replace(/[:.]/g, '-')}.json.enc`, time, age, reason };
}

function prune(files) {
  const unlinks = [];
  const context = vm.createContext({
    require: name => name === 'node:fs' ? { unlinkSync: file => unlinks.push(file) }
      : name === 'node:path' ? path : {},
    __dirname, process: { argv: ['node', 'backup-patients.js', '--dry-run'], env: {} },
    Date: class extends Date { static now() { return now; } }, console
  });
  vm.runInContext(source.slice(0, source.lastIndexOf('\ntry {')), context);
  context.files = [...files].sort((a, b) => b.time - a.time);
  const result = vm.runInContext('listBackupFiles = () => files; pruneBackups()', context);
  assert.equal(unlinks.length, 0, 'dry-run must not delete files');
  return Array.from(result.deletes);
}

test('patient backup retention keeps all 7 days, weekly through 30, monthly through 365', () => {
  const ages = [0, 1, 1.5, 7, 8, 8.5, 9, 15, 16, 23, 24, 30, 30.5, 31, 32, 60, 61, 365, 366];
  const deletes = prune(ages.map(age => backupFile('scheduled', age)));
  const deleted = new Set(deletes.map(file => file.age));
  for (const age of [0, 1, 1.5, 7, 8, 15, 23, 30, 30.5, 60, 365]) assert.equal(deleted.has(age), false, `keep ${age}`);
  for (const age of [8.5, 9, 16, 24, 31, 32, 61, 366]) assert.equal(deleted.has(age), true, `prune ${age}`);
  assert.equal(deletes.find(file => file.age === 366).reason, 'older-than-retention');
});

test('partial backups never displace full backups and are kept until 365 days', () => {
  const ages = Array.from({ length: 120 }, (_, index) => index + 1);
  const full = ages.map(age => backupFile('scheduled', age));
  const partial = ['handwritten-2026-12-01', 'before-import', 'delete-14099', 'delete-all']
    .flatMap(reason => ages.map(age => backupFile(reason, age - 0.2)));
  const names = files => files.map(file => file.name).sort();
  const deletes = prune([...full, ...partial]);
  assert.deepEqual(names(deletes), names(prune(full)), 'the same full backups are pruned with or without partial ones');
  assert.ok(deletes.every(file => file.name.startsWith('patients-scheduled-')));
  assert.deepEqual(names(prune([backupFile('before-import', 364), backupFile('before-import', 366)])), [backupFile('before-import', 366).name]);
});
