// Token Radar, model radar-4 (Node 22, standard library only).
//
// Reads the sealed snapshot, fits the size curve and the launch odds on the
// snapshot's own traded protocols, ranks every rankable pre-token protocol by
// expected launch value, and writes the board, the dashboard data, the page,
// the screenshots and the dossier the scorer rebuilds.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
//
// Outside the grader's container MAKEFUN_OUTPUT_DIR stands in for /output.
// The build runs twice over the dossier on purpose: the first pass learns the
// dossier's byte size, the second writes it into the dashboard data and
// rebuilds the dossier, which must come out byte-identical, because the
// dossier reads only dashboard/ and screenshots/ and neither changed.

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSnapshot } from './lib/snap.ts';
import { boardProblem, buildData, dataScript } from './lib/board.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_CAP = 65_536;
const NAME_OK = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** The value after `--flag`, `--flag=value`, or the fallback. */
function option(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

/** Copy a directory's regular files, skipping dot-names, and list what moved. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const moved: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    if (!statSync(src).isFile()) continue;
    copyFileSync(src, join(to, name));
    moved.push(name);
  }
  return moved;
}

function die(message: string): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(1);
}

function run(): void {
  const inputFlag = option('input', '/input');
  const inputPath = inputFlag.endsWith('.json') ? inputFlag : join(inputFlag, 'snapshot.json');
  if (!existsSync(inputPath)) die(`no snapshot at ${inputPath}: pass --input <snapshot.json|directory> or mount the sealed /input`);
  const outDir = option('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

  const doc = readSnapshot(readFileSync(inputPath, 'utf8'));
  const { board, data } = buildData(doc);
  const problem = boardProblem(board, doc);
  if (problem !== null) die(`the model wrote a board the gate refuses: ${problem}`);

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);

  // The dashboard's integrity strip shows the board's hash, so the page can
  // prove the rows it renders are the rows the model wrote.
  data.board_sha256 = createHash('sha256').update(JSON.stringify(data.rows)).digest('hex');
  writeFileSync(join(outDir, 'data.js'), dataScript(data));

  const pageFiles = copyFiles(join(here, 'dashboard'), join(outDir, 'dashboard'));
  const shotFiles = copyFiles(join(here, 'screenshots'), join(outDir, 'screenshots'));
  if (shotFiles.length < 3) die(`screenshots/ holds ${shotFiles.length} image${shotFiles.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view`);
  for (const name of shotFiles) {
    if (!NAME_OK.test(name)) die(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
  }

  const caps = { text_max_bytes: TEXT_CAP, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } };
  const first = buildDossier(outDir, caps);
  writeFileSync(join(outDir, 'dossier.json'), first);

  // Second pass: the dossier's byte size goes into the dashboard data, and
  // the dossier is rebuilt. It reads only dashboard/ and screenshots/, which
  // did not change, so the rebuild must be byte-identical to the first pass.
  data.dossier_bytes = Buffer.byteLength(first, 'utf8');
  writeFileSync(join(outDir, 'data.js'), dataScript(data));
  const second = buildDossier(outDir, caps);
  writeFileSync(join(outDir, 'dossier.json'), second);
  if (!Buffer.from(second).equals(Buffer.from(first))) die('the dossier changed between passes: the build is not deterministic');

  const v = data.verdict_counts;
  process.stdout.write(
    `token radar: ${doc.protocols.length} protocols, ${doc.watchlist.length} on the watchlist, ${board.length} rows ranked, ${data.counts.set_aside} set aside, ${data.counts.live_priced} live priced, ${data.counts.live_unpriced} live unpriced\n` +
      `token radar: value blind miss x${data.value_tests.loo} leave-one-out, x${data.value_tests.walk_forward} walk-forward (starter x${data.value_tests.starter_loo}, x${data.value_tests.starter_walk_forward}); odds held-out Brier ${data.odds.brier_held_out} vs base ${data.odds.brier_base}\n` +
      `token radar: farm verdicts ${v.farm} farm, ${v.thin} thin, ${v.skip} skip; board sha256 ${data.board_sha256.slice(0, 16)}..., dossier ${data.dossier_bytes} bytes\n` +
      `token radar: wrote ${join(outDir, 'board.json')}, ${join(outDir, 'data.js')}, ${join(outDir, 'dashboard')} (${pageFiles.length} files), ${join(outDir, 'screenshots')} (${shotFiles.length} images) and ${join(outDir, 'dossier.json')}\n`,
  );
}

run();
