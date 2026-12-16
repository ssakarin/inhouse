'use strict';
// Read-only row check for INVALID_SOURCE_DATA. Runs the same fixed SELECTs as
// --check, then tests each row separately and prints only scope, date, time and
// the failing field names. No patient names, chart numbers or notes are printed.
// Usage (desk PC, same Windows user as the bridge):
//   $env:PSExecutionPolicyPreference='RemoteSigned'
//   $env:BOGAM_BRIDGE_CONFIG="$env:LOCALAPPDATA\InhouseBogamBridge\bridge.json"
//   node bogam-bridge\diagnose-rows.js 2026-12-03 2026-12-09
const fs = require('node:fs');
const { execute } = require('./bridge');
const { buildQuery } = require('./queries');
const sync = require('../server/bogam-sync');
const appointments = require('../appointment-import');

const text = value => appointments.text(value);
function rowProblems(row, period, isVisit) {
  const problems = [];
  const reason = sync.rowProblem(row, period, isVisit);
  if (reason) problems.push(reason);
  else if (isVisit) {
    try {
      // normalize skips a problem visit and reports why instead of throwing.
      const skipped = sync.normalize({ visits: [row], bookings: [] }, { scope: 'visits', visits: period, bookings: null }).invalidVisits || [];
      if (skipped.length) problems.push(skipped[0].split(' · ').pop());
    } catch (error) { problems.push(`기타(${error.code || 'ERROR'})`); }
  }
  const [date, time] = sync.rowLabel(row, isVisit).split(' ');
  return { date, time, problems };
}

async function main() {
  const [start, end] = process.argv.slice(2);
  const file = process.env.BOGAM_BRIDGE_CONFIG;
  if (!file || !start || !end) throw Error('Usage: node bogam-bridge\\diagnose-rows.js START END (with BOGAM_BRIDGE_CONFIG set)');
  const config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  const period = sync.range({ start, end });
  for (const scope of ['bookings', 'visits']) {
    const requested = sync.ranges({ scope, [scope]: period });
    const sets = await execute(buildQuery(requested, config), { diagnostics: true });
    const rows = sets[1] || [];
    const bad = rows.map(row => rowProblems(row, period, scope === 'visits')).filter(r => r.problems.length);
    console.log(`[${scope === 'bookings' ? '예약' : '진료'}] 전체 ${rows.length}건 · 문제 ${bad.length}건`);
    for (const r of bad) console.log(`  ${r.date} ${r.time} : ${r.problems.join(', ')}`);
    if (!bad.length) {
      try { sync.normalize(scope === 'bookings' ? { visits: [], bookings: rows.map(row => ({ ...row, doctorName: text(row.doctorName) })) } : { visits: rows, bookings: [] }, requested); }
      catch (error) { console.log(`  개별 행은 정상, 묶음 검사 실패: ${error.code || error.message}${error.detail ? ` (${error.detail})` : ''}`); }
    }
  }
}
main().catch(error => { console.error(`diagnose failed: ${error.code || error.message}`); process.exitCode = 1; });
