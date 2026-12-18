'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { execFileSync } = require('node:child_process');
const { lanFilter, createListener } = require('../server/report-remote');
const { request } = require('./remote-client');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
test('LAN follows the server prefix, allowing DHCP changes only inside that subnet', () => {
  const address = '192.168.1.130';
  const allowed = lanFilter(address, { LAN: [{ address, cidr: address + '/25' }] });
  for (const ip of ['192.168.1.131', '192.168.1.250']) assert.ok(allowed(ip));
  for (const ip of ['192.168.1.127', '10.0.0.3', '100.64.1.4', '8.8.8.8', '::1']) assert.ok(!allowed(ip));
  assert.throws(() => lanFilter(address, {}));
  assert.throws(() => lanFilter(address, { LAN: [{ address, cidr: address + '/0' }] }));
});
test(
  'Windows office installation uses authenticated HTTPS with a separate database-free MCP client',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-test-'));
    const dir = path.join(tmp, 'ClinicReportsOffice');
    fs.mkdirSync(dir);
    const dbPath = path.join(tmp, 'test.db');
    const old = process.env.DB_PATH,
      key = process.env.CLINIC_KEY_HEX;
    t.after(() => {
      for (const [name, value] of Object.entries({ DB_PATH: old, CLINIC_KEY_HEX: key }))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
    });
    process.env.DB_PATH = dbPath;
    process.env.CLINIC_KEY_HEX = require('node:crypto').randomBytes(32).toString('hex');
    const db = new DatabaseSync(dbPath);
    db.exec(
      'CREATE TABLE patients(data_json TEXT); CREATE TABLE patient_visits(visit_date TEXT,total_fee REAL); CREATE TABLE daily_clinic_metrics(date TEXT,data_json TEXT); CREATE TABLE appointment_snapshots(date TEXT,data_json TEXT)'
    );
    for (let i = 0; i < 6; i++)
      db.prepare('INSERT INTO patients VALUES(?)').run(
        JSON.stringify({
          chartNo: String(i),
          name: 'PRIVATE',
          visitHistory: { '2026-12-11': { totalFee: 1000, doctorName: 'PRIVATE', note: 'SECRET' } }
        })
      );
    db.close();
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(__dirname, 'setup.ps1'),
      '-Mode',
      'Test',
      '-Folder',
      dir,
      '-Database',
      dbPath
    ]);
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'server.json')));
    fs.unlinkSync(path.join(dir, 'server.json'));
    const pair = JSON.parse(fs.readFileSync(path.join(dir, 'connection.json')));
    assert.ok(!Object.hasOwn(config, 'client'));
    const api = createListener({ ...config, client: '192.168.1.10' });
    const client = new Client({ name: 'office-test', version: '1' });
    try {
      await new Promise((ok, fail) => api.once('error', fail).listen(8791, '127.0.0.1', ok));
      await assert.rejects(request({ ...pair, token: '0'.repeat(64) }, 'get_data_quality', {}), /401/);
      await assert.rejects(request({ ...pair, cert: 'invalid' }, 'get_data_quality', {}));
      await assert.rejects(request(pair, 'unknown', {}), /400/);
      await assert.rejects(request(pair, 'get_data_quality', { sql: 'invalid' }), /400/);
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [require.resolve('./clinic-mcp'), '--remote'],
          env: { LOCALAPPDATA: tmp, DB_PATH: path.join(tmp, 'absent.db') }
        })
      );
      const tools = (await client.listTools()).tools;
      assert.equal(tools.length, 12);
      for (const tool of tools) {
        const r = await client.callTool({ name: tool.name, arguments: { period: 'day', anchor: '2026-12-11' } });
        assert.ok(!r.isError, tool.name);
        assert.doesNotMatch(JSON.stringify(r), /PRIVATE|SECRET|chartNo/);
        if (tool.name === 'get_period_report') assert.equal(r.structuredContent.current.money.total, 6000);
      }
    } finally {
      await client.close();
      api.close();
    }
  }
);
