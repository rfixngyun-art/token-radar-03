// Page check: load each dashboard view in headless Chromium over CDP,
// collect console errors and exceptions, and report the strip text and row
// counts. Usage: node check-page.mjs <base-file-url>
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const CHROME = '/opt/meta-chromium/chrome';
const POLICY = '/tmp/webgl-policy.txt';
const PORT = 9334;
const base = process.argv[2];
if (!base) {
  console.error('usage: node check-page.mjs <base-file-url>');
  process.exit(2);
}

const policySha = createHash('sha256').update(readFileSync(POLICY)).digest('hex');
const profile = `/tmp/chrome-check-${process.pid}`;
const child = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
  `--user-data-dir=${profile}`,
  `--hatch-webgl-allowed-domains-file=${POLICY}`,
  `--hatch-webgl-allowed-domains-sha256=${policySha}`,
  `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*',
  '--window-size=1280,900', '--hide-scrollbars', 'about:blank',
], { stdio: ['ignore', 'ignore', 'inherit'] });
child.on('error', (e) => console.error('spawn error', e.message));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let version = null;
for (let i = 0; i < 40; i++) {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    if (res.ok) { version = await res.json(); break; }
  } catch { /* not up yet */ }
  await sleep(250);
}
if (!version) {
  console.error('chrome did not start');
  child.kill();
  process.exit(1);
}

const views = ['', '#view=ledger', '#view=live', '#view=method', '#p=steakhouse-financial', '#verdict=farm', '#p=veda'];
let problems = 0;
try {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(base)}`, { method: 'PUT' });
  const target = await res.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 0;
  const waiting = new Map();
  const consoleEvents = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id !== undefined && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
    } else if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) {
      consoleEvents.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      consoleEvents.push(`exception: ${msg.params.exceptionDetails.text} ${msg.params.exceptionDetails.exception?.description ?? ''}`);
    }
  };
  const call = (method, params = {}) => new Promise((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  for (const view of views) {
    consoleEvents.length = 0;
    await call('Page.navigate', { url: base + view });
    await sleep(1200);
    const probe = await call('Runtime.evaluate', {
      expression: `(() => {
        const strip = (document.getElementById('strip') || {}).innerText || '';
        const rows = document.querySelectorAll('#boardWrap tbody tr').length;
        const detail = (document.getElementById('detailWrap') || {}).innerText || '';
        const ledger = document.querySelectorAll('#ledgerWrap tbody tr').length;
        const live = document.querySelectorAll('#liveWrap tbody tr').length;
        return JSON.stringify({ strip: strip.slice(0, 120), rows, detailLen: detail.length, ledger, live });
      })()`,
      returnByValue: true,
    });
    const info = JSON.parse(probe.result?.result?.value ?? '{}');
    const errs = consoleEvents.filter((e) => e.startsWith('error') || e.startsWith('exception'));
    if (errs.length > 0) problems++;
    console.log(`${errs.length === 0 ? 'PASS' : 'FAIL'}  view '${view || '(board)'}' — ${JSON.stringify(info)}${errs.length ? ' ERRORS: ' + errs.slice(0, 3).join(' | ') : ''}`);
  }
  ws.close();
} finally {
  child.kill();
  await sleep(500);
}
console.log(problems === 0 ? 'ALL VIEWS CLEAN' : `${problems} VIEW(S) WITH ERRORS`);
process.exit(problems === 0 ? 0 : 1);
