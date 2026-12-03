// radar-4: the board, the ledger, and the dashboard's data.
//
// Every rankable pre-token protocol is scored by expected launch value —
// fitted value times launch odds — and ranked. The ledger accounts for all
// 758 protocols in one of four lanes. A seeded bootstrap over the traded
// tokens puts a rank range on every row, so the board says how sure it is,
// not just where a protocol sits. The dashboard's data carries the whole fit
// report with it: the value tests, the odds tests, the dropped terms and the
// economics, so a reader can audit a rank from the page alone.

import { canRank, daysListed, isSetAside, log10, median, recordsToken, setAsideWhy, usd, type Proto, type Snapshot } from './snap.ts';
import { curveDollars, curveLog, fitCurve, judgeValue, valuePool, type ValueCurve, type ValueFit } from './value.ts';
import { judgeOdds, launchOdds, oddsPool, type OddsFit } from './odds.ts';
import { FARM, judgePlan, planFor, renderStep, type FarmStep, type FarmVerdict } from './farm.ts';

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  fitted_value_usd: number;
  launch_odds: number;
  rank_lo: number;
  rank_hi: number;
  model: {
    curve_intercept: number;
    curve_slope: number;
    curve_bend: number;
    fitted_value_usd: number;
    launch_odds: number;
    expected_value_usd: number;
    age_days: number | null;
    growth_pct: number | null;
    tvl_double_usd: number;
    tvl_half_usd: number;
  };
  farm_steps: string[];
  farm: FarmVerdict;
  peers: { slug: string; name: string; tvl_usd: number; mcap_usd: number; multiple: number }[];
  explain: string;
}

/** One row of the dashboard's data: the board row in compact form. */
export interface DataRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  fitted_value_usd: number;
  launch_odds: number;
  expected_value_usd: number;
  rank_lo: number;
  rank_hi: number;
  verdict: 'farm' | 'thin' | 'skip';
  net_usd: number;
  net_per_hour_usd: number;
  tvl_double_usd: number;
  tvl_half_usd: number;
  farm: {
    steps: FarmStep[];
    capital_usd: number;
    hold_days: number;
    gas_usd: number;
    time_minutes: number;
    tx_count: number;
    expected_airdrop_usd: number;
    time_cost_usd: number;
    tbill_usd: number;
  };
  peers: { slug: string; name: string; tvl_usd: number; mcap_usd: number; multiple: number }[];
  explain: string;
}

/** One ledger entry: every protocol in the snapshot, in its lane. */
export interface LedgerRow {
  slug: string;
  name: string;
  category: string | null;
  lane: 'ranked' | 'set-aside' | 'live-priced' | 'live-unpriced';
  note: string;
  tvl_usd: number;
  mcap_usd: number | null;
  multiple: number | null;
  rank: number | null;
}

/** One live-token protocol for the dashboard's live view. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

/** Everything the dashboard renders. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  curve: { intercept: number; slope: number; bend: number };
  odds: { weights: number[]; features: string[]; fallback_age: number; brier_held_out: number; brier_base: number; brier_split_b: number; brier_split_c: number };
  value_tests: {
    loo: number;
    walk_forward: number;
    cv5: number;
    expanding_wf: number;
    r2: number;
    starter_loo: number;
    starter_walk_forward: number;
    terms: { term: string; loo: number; walk_forward: number; cv5: number; kept: boolean; why: string }[];
  };
  odds_tests: { label: string; brier_a: number; brier_b: number; brier_c: number; base_a: number; base_b: number; base_c: number; kept: boolean; note: string }[];
  economics: { farmer_allocation: number; assumed_wallets: number; time_value_usd_per_hour: number; tbill_rate: number };
  counts: { protocols: number; watchlist: number; board: number; ranked: number; set_aside: number; live_priced: number; live_unpriced: number; genuine: number };
  verdict_counts: { farm: number; thin: number; skip: number };
  rows: DataRow[];
  ledger: LedgerRow[];
  live: LiveRow[];
  fit_notes: string[];
  board_sha256: string;
  dossier_bytes: number;
}

/** The three traded tokens nearest in size to a protocol, with their multiples. */
export function nearestPeers(doc: Snapshot, p: Proto): { slug: string; name: string; tvl_usd: number; mcap_usd: number; multiple: number }[] {
  const pool = valuePool(doc);
  const target = log10(p.tvl);
  return pool
    .map((q) => ({ q, d: Math.abs(log10(q.tvl) - target) }))
    .sort((a, b) => a.d - b.d || (a.q.slug < b.q.slug ? -1 : 1))
    .slice(0, 3)
    .map(({ q }) => ({ slug: q.slug, name: q.name, tvl_usd: q.tvl, mcap_usd: q.mcap!, multiple: Math.round((q.mcap! / q.tvl) * 1e4) / 1e4 }));
}

/** One sentence saying why a row ranks where it does, from its own numbers. */
export function explainRow(p: Proto, fitted: number, odds: number, expected: number, verdict: FarmVerdict, age: number | null, rankLo: number, rankHi: number): string {
  const agePart = age === null ? 'no listing date on record' : `${age} days since listing`;
  return (
    `${p.name} is worth ${usd(expected)} expected: a ${usd(fitted)} fitted value at ${odds.toFixed(2)} launch odds. ` +
    `The fitted value comes from the size curve on ${usd(p.tvl)} TVL; the odds from ${agePart}, ` +
    `${p.change7d === null ? 'no 7-day change reported' : `${p.change7d.toFixed(1)}% 7-day change`} and its category and chains. ` +
    `Farm verdict ${verdict.verdict}: an expected airdrop of ${usd(verdict.expectedAirdropUsd)} against ` +
    `${usd(verdict.gasUsd)} gas and ${usd(verdict.timeCostUsd)} of time, net ${usd(verdict.netUsd)}. ` +
    `Across 200 refits of the curve the rank sits between ${rankLo} and ${rankHi}.`
  );
}

/** A seeded generator, so the bootstrap is the same on every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Rank ranges from a bootstrap over the traded tokens: refit the curve on
 * 200 resamples of the pool, re-rank the board each time with the odds held
 * fixed, and take the 10th and 90th percentile of each row's rank. The odds
 * stay fixed because the value curve is where the sampling wobble lives.
 */
export function rankRanges(doc: Snapshot, scored: { p: Proto; fitted: number; odd: number; expected: number }[]): Map<string, { lo: number; hi: number }> {
  const pool = valuePool(doc);
  const rand = seeded(20261114);
  const n = scored.length;
  const ranks = new Map<string, number[]>();
  for (const s of scored) ranks.set(s.p.slug, []);
  for (let b = 0; b < 200; b++) {
    const sample: Proto[] = [];
    for (let i = 0; i < pool.length; i++) sample.push(pool[Math.floor(rand() * pool.length)]!);
    const boot = fitCurve(sample);
    const order = scored
      .map((s) => ({ slug: s.p.slug, expected: Math.max(1, Math.round(curveDollars(boot, s.p.tvl) * s.odd)) }))
      .sort((a, b2) => b2.expected - a.expected || (a.slug < b2.slug ? -1 : 1));
    order.forEach((o, i) => ranks.get(o.slug)!.push(i + 1));
  }
  const out = new Map<string, { lo: number; hi: number }>();
  for (const [slug, rs] of ranks) {
    const sorted = [...rs].sort((a, b) => a - b);
    out.set(slug, { lo: sorted[Math.floor(0.1 * (sorted.length - 1))]!, hi: sorted[Math.floor(0.9 * (sorted.length - 1))]! });
  }
  return out;
}

/** The ranked board: every rankable pre-token protocol, by expected launch value. */
export function scoreBoard(doc: Snapshot, value: ValueFit, odds: OddsFit): { board: BoardRow[]; plans: Map<string, FarmStep[]> } {
  const rankable = doc.protocols.filter(canRank);
  const scored = rankable.map((p) => {
    const age = daysListed(doc.asOf, p.listedAt);
    const fitted = curveDollars(value.curve, p.tvl);
    const odd = launchOdds(doc, odds, p);
    const expected = Math.max(1, Math.round(fitted * odd));
    return { p, age, fitted, odd, expected };
  });
  const ranges = rankRanges(doc, scored);
  const plans = new Map<string, FarmStep[]>();
  scored.sort((a, b) => b.expected - a.expected || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const board = scored.map((s, i) => {
    const { plan, verdict } = judgePlan(doc, s.p, s.fitted, s.odd);
    plans.set(s.p.slug, plan);
    const range = ranges.get(s.p.slug)!;
    // Round the money once, here, so the stored sentence, the stored farm
    // block and the dashboard's recomputation all read the same numbers.
    const v: FarmVerdict = {
      ...verdict,
      expectedAirdropUsd: Math.round(verdict.expectedAirdropUsd * 100) / 100,
      timeCostUsd: Math.round(verdict.timeCostUsd * 100) / 100,
      tbillUsd: Math.round(verdict.tbillUsd * 100) / 100,
      netUsd: Math.round(verdict.netUsd),
      netPerHourUsd: Math.round(verdict.netPerHourUsd * 100) / 100,
    };
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl,
      change_7d: s.p.change7d,
      mcap_usd: s.p.mcap,
      listed_at: s.p.listedAt,
      gecko_id: s.p.gecko,
      symbol: s.p.symbol,
      token_status: 'pre-token' as const,
      age_days: s.age,
      implied_value_usd: s.expected,
      fitted_value_usd: s.fitted,
      launch_odds: s.odd,
      rank_lo: range.lo,
      rank_hi: range.hi,
      model: {
        curve_intercept: Math.round(value.curve.intercept * 1e4) / 1e4,
        curve_slope: Math.round(value.curve.slope * 1e4) / 1e4,
        curve_bend: Math.round(value.curve.bend * 1e4) / 1e4,
        fitted_value_usd: s.fitted,
        launch_odds: Math.round(s.odd * 100) / 100,
        expected_value_usd: s.expected,
        age_days: s.age,
        growth_pct: s.p.change7d,
        tvl_double_usd: curveDollars(value.curve, s.p.tvl * 2),
        tvl_half_usd: curveDollars(value.curve, s.p.tvl / 2),
      },
      farm_steps: plan.map(renderStep),
      farm: v,
      peers: nearestPeers(doc, s.p),
      explain: explainRow(s.p, s.fitted, s.odd, s.expected, v, s.age, range.lo, range.hi),
    };
  });
  return { board, plans };
}

/** The ledger: all 758 protocols, each in one named lane with its reason. */
export function ledgerOf(doc: Snapshot, board: BoardRow[]): LedgerRow[] {
  const rankOf = new Map(board.map((r) => [r.slug, r.rank]));
  const entries: LedgerRow[] = [];
  for (const p of doc.protocols) {
    if (rankOf.has(p.slug)) {
      entries.push({ slug: p.slug, name: p.name, category: p.category, lane: 'ranked', note: `ranked #${rankOf.get(p.slug)} by expected launch value`, tvl_usd: p.tvl, mcap_usd: p.mcap, multiple: null, rank: rankOf.get(p.slug)! });
    } else if (!recordsToken(p)) {
      entries.push({ slug: p.slug, name: p.name, category: p.category, lane: 'set-aside', note: `pre-token but set aside: ${setAsideWhy(p) ?? 'not rankable'}`, tvl_usd: p.tvl, mcap_usd: p.mcap, multiple: null, rank: null });
    } else if (p.mcap !== null && p.mcap > 0 && p.tvl > 0) {
      entries.push({ slug: p.slug, name: p.name, category: p.category, lane: 'live-priced', note: 'already trading, priced by the market', tvl_usd: p.tvl, mcap_usd: p.mcap, multiple: Math.round((p.mcap / p.tvl) * 1e4) / 1e4, rank: null });
    } else {
      entries.push({ slug: p.slug, name: p.name, category: p.category, lane: 'live-unpriced', note: 'already trading, no market cap recorded', tvl_usd: p.tvl, mcap_usd: p.mcap, multiple: null, rank: null });
    }
  }
  return entries;
}

/** The priced live tokens, by market cap, for the dashboard's live view. */
export function liveOf(doc: Snapshot): LiveRow[] {
  return doc.protocols
    .filter((p) => recordsToken(p) && p.mcap !== null && p.mcap > 0 && p.tvl > 0)
    .sort((a, b) => b.mcap! - a.mcap! || b.tvl - a.tvl)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl, mcap_usd: p.mcap!, multiple: Math.round((p.mcap! / p.tvl) * 1e4) / 1e4 }));
}

/** The dashboard's data, from the snapshot and the fitted models. */
export function buildData(doc: Snapshot): { board: BoardRow[]; data: RadarData } {
  const value = judgeValue(doc);
  const odds = judgeOdds(doc);
  const { board, plans } = scoreBoard(doc, value, odds);
  const ledger = ledgerOf(doc, board);
  const live = liveOf(doc);
  const verdictCounts = { farm: 0, thin: 0, skip: 0 };
  for (const r of board) verdictCounts[r.farm.verdict]++;
  const laneCounts = { ranked: 0, 'set-aside': 0, 'live-priced': 0, 'live-unpriced': 0 };
  for (const e of ledger) laneCounts[e.lane]++;
  const data: RadarData = {
    as_of: doc.asOf,
    source: doc.source,
    floor_usd: doc.floorUsd,
    model_version: FARM.modelVersion,
    curve: { intercept: value.curve.intercept, slope: value.curve.slope, bend: value.curve.bend },
    odds: {
      weights: odds.weights,
      features: odds.features,
      fallback_age: odds.fbAge,
      brier_held_out: Math.round(odds.brierHeldOut * 1e4) / 1e4,
      brier_base: Math.round(odds.brierBase * 1e4) / 1e4,
      brier_split_b: Math.round(odds.brierSplitB * 1e4) / 1e4,
      brier_split_c: Math.round(odds.brierSplitC * 1e4) / 1e4,
    },
    value_tests: {
      loo: Math.round(value.loo * 100) / 100,
      walk_forward: Math.round(value.walkForward * 100) / 100,
      cv5: Math.round(value.cv5 * 100) / 100,
      expanding_wf: Math.round(value.expandingWf * 100) / 100,
      r2: Math.round(value.r2 * 1e3) / 1e3,
      starter_loo: Math.round(value.starter.loo * 100) / 100,
      starter_walk_forward: Math.round(value.starter.walkForward * 100) / 100,
      terms: value.terms.map((t) => ({ term: t.term, loo: Math.round(t.loo * 100) / 100, walk_forward: Math.round(t.walkForward * 100) / 100, cv5: Math.round(t.cv5 * 100) / 100, kept: t.kept, why: t.why })),
    },
    odds_tests: odds.reports.map((v) => ({
      label: v.label,
      brier_a: Math.round(v.brierA * 1e4) / 1e4,
      brier_b: Math.round(v.brierB * 1e4) / 1e4,
      brier_c: Math.round(v.brierC * 1e4) / 1e4,
      base_a: Math.round(v.baseA * 1e4) / 1e4,
      base_b: Math.round(v.baseB * 1e4) / 1e4,
      base_c: Math.round(v.baseC * 1e4) / 1e4,
      kept: v.kept,
      note: v.note,
    })),
    economics: { farmer_allocation: FARM.farmerAllocation, assumed_wallets: FARM.assumedWallets, time_value_usd_per_hour: FARM.timeValueUsdPerHour, tbill_rate: FARM.tbillRate },
    counts: {
      protocols: doc.protocols.length,
      watchlist: doc.watchlist.length,
      board: board.length,
      ranked: laneCounts.ranked,
      set_aside: laneCounts['set-aside'],
      live_priced: laneCounts['live-priced'],
      live_unpriced: laneCounts['live-unpriced'],
      genuine: oddsPool(doc).length,
    },
    verdict_counts: verdictCounts,
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      listed_at: r.listed_at,
      age_days: r.age_days,
      fitted_value_usd: r.fitted_value_usd,
      launch_odds: r.launch_odds,
      expected_value_usd: r.implied_value_usd,
      rank_lo: r.rank_lo,
      rank_hi: r.rank_hi,
      verdict: r.farm.verdict,
      net_usd: Math.round(r.farm.netUsd),
      net_per_hour_usd: Math.round(r.farm.netPerHourUsd * 100) / 100,
      tvl_double_usd: r.model.tvl_double_usd,
      tvl_half_usd: r.model.tvl_half_usd,
      farm: {
        steps: (plans.get(r.slug) ?? []).map((l) => ({ day: l.day, text: l.text, spendUsd: l.spendUsd, minutes: l.minutes, tx: l.tx })),
        capital_usd: r.farm.capitalUsd,
        hold_days: r.farm.holdDays,
        gas_usd: r.farm.gasUsd,
        time_minutes: r.farm.timeMinutes,
        tx_count: r.farm.txCount,
        expected_airdrop_usd: Math.round(r.farm.expectedAirdropUsd * 100) / 100,
        time_cost_usd: Math.round(r.farm.timeCostUsd * 100) / 100,
        tbill_usd: Math.round(r.farm.tbillUsd * 100) / 100,
      },
      peers: r.peers,
      explain: r.explain,
    })),
    ledger,
    live,
    fit_notes: [
      `The size curve is fitted on ${value.poolSize} traded tokens: log10(market cap) = ${value.curve.intercept.toFixed(4)} + ${value.curve.slope.toFixed(4)} x log10(TVL) + ${value.curve.bend.toFixed(4)} x (log10(TVL) - 7.5)^2.`,
      `Blind miss x${value.loo.toFixed(2)} leave-one-out and x${value.walkForward.toFixed(2)} walk-forward, against the starter's flat median multiple at x${value.starter.loo.toFixed(2)} and x${value.starter.walkForward.toFixed(2)}; five-fold x${value.cv5.toFixed(2)}, expanding walk-forward x${value.expandingWf.toFixed(2)}.`,
      `Launch odds are fitted on ${oddsPool(doc).length} genuine protocols (not a derivative of a traded token): held-out Brier ${odds.brierHeldOut.toFixed(3)} against a base-rate ${odds.brierBase.toFixed(3)} (second split ${odds.brierSplitB.toFixed(3)}, third split ${odds.brierSplitC.toFixed(3)}).`,
      `Every value term that did not beat the size curve on both blind tests was dropped; every odds set that did not beat the base rate on both official splits was dropped. The dropped terms are listed with their numbers in the fit report.`,
      `Rank ranges come from 200 seeded bootstrap refits of the size curve; the odds are held fixed. A row's range is where its rank sits in 80% of refits.`,
    ],
    board_sha256: '',
    dossier_bytes: 0,
  };
  return { board, data };
}

/** The dashboard's data as one script: no fetch, no network. */
export function dataScript(data: RadarData): string {
  return `window.RADAR4=${JSON.stringify(data)};\n`;
}

/** The gate's own shape, checked before anything is written: null when the board passes. */
export function boardProblem(board: BoardRow[], doc: Snapshot): string | null {
  if (board.length < 100) return `board holds ${board.length} rows, fewer than 100`;
  const seen = new Set<string>();
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `row ${r.slug} has rank ${r.rank}, expected ${i + 1}`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${r.slug} is worth more than the row above it`;
    if (seen.has(r.slug)) return `duplicate slug ${r.slug}`;
    seen.add(r.slug);
    if (!doc.protocols.some((p) => p.slug === r.slug)) return `invented slug ${r.slug}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `row ${r.slug} has a bad implied value`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `row ${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `row ${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  const missing = doc.watchlist.filter((s) => !seen.has(s));
  if (missing.length > 0) return `watchlist slugs missing from the board: ${missing.slice(0, 5).join(', ')}`;
  if (board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'every row is worth the same: not a ranking';
  return null;
}
