// Screenshot helper: drives the VM's headless Chromium over CDP and captures
// a JPEG of a page.
//   node shot.mjs <url> <out-file> [quality=80] [waitMs=1500] [width=1280] [height=900]
// The Chromium on this VM needs the Hatch WebGL policy switches to start.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const CHROME = '/opt/meta-chromium/chrome';
const POLICY = '/tmp/webgl-policy.txt';
const PORT = 9333;

const [url, out, qualityArg = '80', waitArg = '1500', widthArg = '1280', heightArg = '900'] = process.argv.slice(2);
if (!url || !out) {
  console.error('usage: node shot.mjs <url> <out-file> [quality] [waitMs] [width] [height]');
  process.exit(2);
}
const quality = Number(qualityArg);
const waitMs = Number(waitArg);
const width = Number(widthArg);
const height = Number(heightArg);

const policySha = createHash('sha256').update(readFileSync(POLICY)).digest('hex');
const profile = `/tmp/chrome-shot-${process.pid}`;
const child = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
  `--user-data-dir=${profile}`,
  `--hatch-webgl-allowed-domains-file=${POLICY}`,
  `--hatch-webgl-allowed-domains-sha256=${policySha}`,
  `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*',
  `--window-size=${width},${height}`, '--hide-scrollbars', 'about:blank',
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

try {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const target = await res.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 0;
  const waiting = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id !== undefined && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
    }
  };
  const call = (method, params = {}) => new Promise((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url });
  await sleep(waitMs);
  const shot = await call('Page.captureScreenshot', { format: 'jpeg', quality });
  if (!shot.result || !shot.result.data) throw new Error(`captureScreenshot returned no data: ${JSON.stringify(shot).slice(0, 300)}`);
  writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  console.log(`wrote ${out}`);
  ws.close();
} finally {
  child.kill();
  await sleep(500);
}
