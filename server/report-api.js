'use strict';
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { readDashboard, readFollowupWeeks, readRevenueMonths } = require('./report-stats');
const { dashboardRange } = require('../stats-periods');
// Fixed views take no options.
const views = { weeks: readFollowupWeeks, revenue: readRevenueMonths };
const routes = { '/api/reports/followup-weeks': 'weeks', '/api/reports/revenue-months': 'revenue' };
if (!isMainThread && workerData?.job === 'clinic-report') {
  const { view, ...options } = workerData.options;
  parentPort.postMessage(view ? views[view]() : readDashboard(options));
}

// Keep decryption, matching and cohort calculations off the board's event loop.
let running;
async function generate(options) {
  const key = JSON.stringify(options);
  while (running) {
    if (running.key === key) return running.promise;
    await running.promise.catch(() => {});
  }
  const promise = new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { job: 'clinic-report', options } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => reject(Error('집계 중단')));
  }).finally(() => {
    running = null;
  });
  running = { key, promise };
  return promise;
}
async function handle(req, res, pathname, { adminAccess, jsonResponse }) {
  const view = routes[pathname];
  if (!view && pathname !== '/api/reports/dashboard') return false;
  const send = (status, value) => {
    jsonResponse(res, status, value);
    return true;
  };
  res.setHeader('Cache-Control', 'no-store');
  if (!adminAccess.authorized(req)) return send(403, { error: '관리자 로그인이 필요합니다.' });
  if (req.method !== 'GET') return send(405, { error: '허용되지 않는 요청입니다.' });
  const params = new URL(req.url, 'http://localhost').searchParams;
  const allowed = view ? [] : ['period', 'anchor', 'start', 'end'];
  if ([...params.keys()].some((k) => !allowed.includes(k)))
    return send(400, { error: '조회 조건을 확인하세요.' });
  const opts = view ? { view } : Object.fromEntries(params);
  try {
    if (!view) dashboardRange(opts);
  } catch (e) {
    return send(400, { error: e.message });
  }
  try {
    return send(200, { report: await generate(opts) });
  } catch (error) {
    console.error('[report]', error.code || error.name);
    return send(500, { error: '통계를 집계하지 못했습니다. 자료를 확인하세요.' });
  }
}
module.exports = { handle };
