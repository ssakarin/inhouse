'use strict';
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { networkInterfaces } = require('node:os');
const { BlockList, isIPv4 } = require('node:net');
const { timingSafeEqual, createHash } = require('node:crypto');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { rangeFor, valid } = require('../stats-periods');
const { descriptions, projectReport } = require('../mcp/report-tools');

if (!isMainThread && workerData?.job === 'remote-report') {
  const { tool, args } = workerData;
  const report = require('./report-stats').readReport(args);
  parentPort.postMessage(projectReport(report, tool));
}
function local(ip) {
  return isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.0\.0\.1$)/.test(ip);
}
function lanFilter(host, interfaces = networkInterfaces()) {
  const cidr = Object.values(interfaces).flat().find((item) => item.address === host)?.cidr;
  const [address, bits] = (cidr || '').split('/');
  if (!local(host) || address !== host || !/^([1-9]|[12]\d|3[0-2])$/.test(bits))
    throw Error('Invalid LAN interface');
  const subnet = new BlockList();
  subnet.addSubnet(host, Number(bits), 'ipv4');
  return (ip) => local(ip) && subnet.check(ip, 'ipv4');
}
function validate({ tool, args }) {
  if (
    typeof tool !== 'string' ||
    !Object.hasOwn(descriptions, tool) ||
    !args ||
    Object.getPrototypeOf(args) !== Object.prototype
  )
    return false;
  for (const [k, v] of Object.entries(args)) {
    if (typeof v !== 'string') return false;
    if (['start', 'end', 'anchor'].includes(k)) {
      if (!valid(v)) return false;
    } else if (k === 'groupBy') {
      if (!['day', 'week', 'month'].includes(v)) return false;
    } else if (k === 'period') {
      if (!['day', 'week', 'month', 'quarter', 'year', 'custom'].includes(v)) return false;
    } else return false;
  }
  if (args.anchor && (args.start || args.end)) return false;
  rangeFor(args);
  return true;
}
function aggregate(tool, args) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { job: 'remote-report', tool, args } });
    const timer = setTimeout(() => worker.terminate(), 45000);
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => {
      clearTimeout(timer);
      reject(Error('worker stopped'));
    });
  });
}
function createListener(config) {
  const { host, tokenHash, pfx, passphrase } = config;
  const onLan = lanFilter(host);
  if (!/^([0-9a-f]{64})$/.test(tokenHash))
    throw Error('invalid server configuration');
  let busy = false;
  const api = https.createServer(
    {
      pfx: Buffer.from(pfx, 'base64'),
      passphrase,
      minVersion: 'TLSv1.2',
      requestTimeout: 10000,
      headersTimeout: 8000
    },
    async (req, res) => {
      const send = (code, body = {}) => {
        res.writeHead(code, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          Connection: 'close'
        });
        res.end(JSON.stringify(body));
      };
      if (!onLan(req.socket.remoteAddress) || req.headers.origin) return send(403);
      const key = req.headers.authorization || '';
      if (
        !/^Bearer [a-f0-9]{64}$/.test(key) ||
        !timingSafeEqual(createHash('sha256').update(key.slice(7)).digest(), Buffer.from(tokenHash, 'hex'))
      )
        return send(401);
      if (req.method !== 'POST' || req.url !== '/v1/query') return send(404);
      if (req.headers['content-type'] !== 'application/json' || !(Number(req.headers['content-length']) <= 2048))
        return send(400);
      let input;
      try {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        input = JSON.parse(raw);
        if (!validate(input)) return send(400);
      } catch {
        return send(400);
      }
      if (busy) return send(429);
      busy = true;
      try {
        send(200, await aggregate(input.tool, input.args));
      } catch {
        send(500);
      } finally {
        busy = false;
      }
    }
  );
  api.maxConnections = 8;
  return api;
}
function startConfigured(dbPath) {
  if (!process.env.LOCALAPPDATA) return;
  const file = path.join(process.env.LOCALAPPDATA, 'ClinicReportsServer', 'server.json');
  if (!fs.existsSync(file)) return;
  try {
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (path.resolve(config.dbPath).toLowerCase() !== path.resolve(dbPath).toLowerCase()) return;
    const api = createListener(config);
    api.on('error', (e) => console.error('[clinic_reports] HTTPS failed', e.code));
    api.listen(8791, config.host, () => console.log('[clinic_reports] HTTPS listening on port 8791'));
  } catch {
    console.error('[clinic_reports] Check server configuration');
  }
}
module.exports = { lanFilter, createListener, startConfigured };
