'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');

test('stdio exposes only read-only analytics, masks personal data and validates arguments', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-report-test-'));
  const file = path.join(tmp, 'sample.db');
  const db = new DatabaseSync(file);
  db.exec(
    'CREATE TABLE patients(data_json TEXT); CREATE TABLE patient_visits(visit_date TEXT,total_fee REAL); CREATE TABLE daily_clinic_metrics(date TEXT,data_json TEXT); CREATE TABLE appointment_snapshots(date TEXT,data_json TEXT)'
  );
  const day = '2026-12-11',
    record = { visitType: '초진', doctorName: 'PRIVATE', totalFee: 1000, note: 'SECRET' };
  for (let i = 0; i < 6; i++) {
    db.prepare('INSERT INTO patients VALUES(?)').run(
      JSON.stringify({ chartNo: String(i), name: 'PRIVATE', visitHistory: { [day]: record } })
    );
    db.prepare('INSERT INTO patient_visits VALUES(?,?)').run(day, 1000);
  }
  db.close();
  const key = randomBytes(32).toString('hex');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--no-warnings', require.resolve('./clinic-mcp.js')],
    env: { DB_PATH: file, CLINIC_KEY_HEX: key }
  });
  const client = new Client({ name: 'local-check', version: '1.0.0' });
  const call = (name, args) => client.callTool({ name, arguments: args });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 12);
    const args = { period: 'day', anchor: day };
    for (const tool of tools) {
      assert.equal(tool.annotations.readOnlyHint, true, tool.name);
      const result = await call(tool.name, args);
      assert.ok(!result.isError, tool.name);
      assert.doesNotMatch(JSON.stringify(result), /SECRET|PRIVATE|chartNo|patientId/);
    }
    const body = (await call('get_period_report', args)).structuredContent;
    assert.equal(body.current.money.total, 6000);
    assert.equal(body.current.outcome.suppressed, true);
    assert.equal((await call('get_clinic_summary', { sql: 'not allowed' })).isError, true);
    assert.equal((await call('get_data_quality', { start: day })).isError, true);
    assert.ok(!('reportId' in body));
    const verify = new DatabaseSync(file, { readOnly: true });
    assert.equal(verify.prepare('SELECT COUNT(*) n FROM patients').get().n, 6);
    verify.close();
  } finally {
    await client.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
});
