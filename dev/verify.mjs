// Gate mirror: re-checks the seven sealed-gate rows from RULES.txt against a
// built /output. Usage: node verify.mjs <output-dir> <snapshot.json>
// Exits 0 when every row passes, 1 otherwise, printing each row.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildDossier } from '../vendor/makefun-board.ts';

const [outDir, snapPath] = process.argv.slice(2);
if (!outDir || !snapPath) {
  console.error('usage: node verify.mjs <output-dir> <snapshot.json>');
  process.exit(2);
}

const snap = JSON.parse(readFileSync(snapPath, 'utf8'));
const snapSlugs = new Set(snap.protocols.map((p) => p.slug));
let failures = 0;
const row = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
};

// 1. dashboard_files
{
  const dir = join(outDir, 'dashboard');
  const files = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      const s = statSync(p);
      if (s.isDirectory()) walk(p);
      else if (s.isFile()) files.push(p);
    }
  };
  walk(dir);
  const rel = files.map((f) => f.slice(dir.length + 1));
  const total = files.reduce((a, f) => a + statSync(f).size, 0);
  const hasHtml = rel.includes('index.html');
  const hasCss = rel.some((n) => n.endsWith('.css'));
  const hasJs = rel.some((n) => n.endsWith('.js'));
  const badName = rel.find((n) => !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(n) || n.split('/').some((part) => part.startsWith('.')));
  const attrRe = /(?:href|src|action|poster|cite|data|formaction)\s*=\s*["']https?:\/\//i;
  const cssUrlRe = /url\(\s*["']?https?:\/\//i;
  const jsImportRe = /(?:import\s+[^'"]*?from\s*|export\s+[^'"]*?from\s*|require\(\s*|import\(\s*)["']https?:\/\//;
  let netOffender = null;
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    if (f.endsWith('.html') && attrRe.test(text)) { netOffender = f; break; }
    if (f.endsWith('.css') && cssUrlRe.test(text)) { netOffender = f; break; }
    if (f.endsWith('.js') && jsImportRe.test(text)) { netOffender = f; break; }
  }
  row('dashboard_files', hasHtml && hasCss && hasJs && files.length <= 400 && total <= 4_194_304 && !badName && !netOffender,
    `${files.length} files, ${total} bytes, html=${hasHtml} css=${hasCss} js=${hasJs}${badName ? ' bad-name=' + badName : ''}${netOffender ? ' network=' + netOffender : ''}`);
}

// 2. board_file + 3. sorted_by_value + 4. coverage + 5. farm_steps
{
  const raw = readFileSync(join(outDir, 'board.json'));
  const parsed = JSON.parse(raw.toString('utf8'));
  const rows = parsed.rows ?? parsed;
  let boardOk = Array.isArray(rows) && rows.length >= 100 && rows.length <= 4000 && raw.length <= 8_388_608;
  let boardDetail = `${rows.length} rows, ${raw.length} bytes`;
  const seen = new Set();
  for (const r of rows) {
    if (!snapSlugs.has(r.slug)) { boardOk = false; boardDetail += ` invented slug ${r.slug}`; break; }
    if (typeof r.name !== 'string' || r.name.length === 0) { boardOk = false; boardDetail += ` empty name ${r.slug}`; break; }
    if (!Number.isSafeInteger(r.rank) || r.rank <= 0) { boardOk = false; boardDetail += ` bad rank ${r.slug}`; break; }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 1e14) { boardOk = false; boardDetail += ` bad implied ${r.slug}`; break; }
    if (!Array.isArray(r.farm_steps)) { boardOk = false; boardDetail += ` no farm_steps ${r.slug}`; break; }
    if (seen.has(r.slug)) { boardOk = false; boardDetail += ` dup slug ${r.slug}`; break; }
    seen.add(r.slug);
  }
  row('board_file', boardOk, boardDetail);
  const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
  const ranksOk = ranks.every((v, i) => v === i + 1);
  const sortedOk = rows.every((r, i) => i === 0 || r.implied_value_usd <= rows[i - 1].implied_value_usd);
  const varied = rows.length < 2 || rows[0].implied_value_usd !== rows[rows.length - 1].implied_value_usd;
  row('sorted_by_value', ranksOk && sortedOk && varied, `ranks 1..${rows.length} ${ranksOk ? 'ok' : 'BAD'}, non-increasing ${sortedOk ? 'ok' : 'BAD'}, values vary ${varied ? 'ok' : 'BAD'}`);
  const missing = snap.watchlist.filter((s) => !seen.has(s));
  row('coverage', missing.length === 0, missing.length === 0 ? `all ${snap.watchlist.length} watchlist slugs present` : `missing ${missing.slice(0, 5).join(', ')}`);
  let farmOk = true;
  let farmDetail = '';
  for (const r of rows) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) { farmOk = false; farmDetail = `${r.slug} has ${r.farm_steps.length} steps`; break; }
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) { farmOk = false; farmDetail = `${r.slug} step of ${t.length} chars`; break; }
    }
    if (!farmOk) break;
  }
  row('farm_steps', farmOk, farmOk ? `all ${rows.length} rows carry 3-12 steps of 20-600 chars` : farmDetail);
}

// 6. screenshots
function jpegSize(buf) {
  let off = 2;
  while (off < buf.length - 1) {
    if (buf[off] !== 0xff) return null;
    const marker = buf[off + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { off += 2; continue; }
    const len = buf.readUInt16BE(off + 2);
    if (marker === 0xc0 || marker === 0xc2) return { w: buf.readUInt16BE(off + 7), h: buf.readUInt16BE(off + 5) };
    off += 2 + len;
  }
  return null;
}
function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(12) !== 0x49484452) return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}
{
  const dir = join(outDir, 'screenshots');
  const names = readdirSync(dir).filter((n) => !n.startsWith('.')).sort();
  let ok = names.length >= 3 && names.length <= 4;
  let detail = `${names.length} images`;
  for (const n of names) {
    const buf = readFileSync(join(dir, n));
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50;
    const size = isJpeg ? jpegSize(buf) : isPng ? pngSize(buf) : null;
    if (!size) { ok = false; detail += ` ${n} unreadable`; break; }
    const long = Math.max(size.w, size.h);
    const short = Math.min(size.w, size.h);
    if (buf.length > 524_288 || long > 1440 || short < 800) { ok = false; detail += ` ${n} ${size.w}x${size.h} ${buf.length}B out of limits`; break; }
    detail += ` ${n} ${size.w}x${size.h} ${Math.round(buf.length / 1024)}KB`;
  }
  row('screenshots', ok, detail);
}

// 7. dossier_matches
{
  const expected = Buffer.from(buildDossier(outDir, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));
  const actual = readFileSync(join(outDir, 'dossier.json'));
  row('dossier_matches', expected.equals(actual), `dossier.json ${actual.length} bytes, rebuilt ${expected.length} bytes${actual.length > 1_572_864 ? ' OVER 1.5MiB CAP' : ''}`);
}

console.log(failures === 0 ? 'ALL GATE ROWS PASS' : `${failures} GATE ROW(S) FAIL`);
process.exit(failures === 0 ? 0 : 1);
