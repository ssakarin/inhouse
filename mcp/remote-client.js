'use strict';
const https = require('node:https');
const path = require('node:path');
const fs = require('node:fs');
function request(config, tool, args, port = 8791) {
  return new Promise((resolve, reject) => {
    const { host, cert, token } = config;
    if (!require('node:net').isIPv4(host) || !cert || !/^[0-9a-f]{64}$/.test(token)) throw Error('invalid config');
    const body = JSON.stringify({ tool, args });
    const req = https.request(
      {
        host,
        port,
        path: '/v1/query',
        method: 'POST',
        agent: false,
        ca: cert,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => {
          raw += c;
        });
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(Error('HTTP ' + res.statusCode));
          try {
            resolve(JSON.parse(raw));
          } catch {
            reject(Error('invalid response'));
          }
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(50000, () => req.destroy(Error('timeout')));
    req.end(body);
  });
}
function query(tool, args) {
  const file = path.join(process.env.LOCALAPPDATA, 'ClinicReportsOffice', 'connection.json');
  return request(JSON.parse(fs.readFileSync(file, 'utf8')), tool, args);
}
if (require.main === module)
  Promise.resolve()
    .then(() =>
      process.argv[2]
        ? request(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), 'get_data_quality', { period: 'day' })
        : query('get_data_quality', { period: 'day' })
    )
    .then(() => console.log('HTTPS connection OK'))
    .catch((e) => {
      console.error('Connection failed', e.code || e.message);
      process.exitCode = 1;
    });
module.exports = { query, request };
