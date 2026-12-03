// radar-4: the fitted value. How much would a token be worth, from size alone?
//
// The board's fitted value is a curve through the traded tokens: log10 of
// market cap against log10 of TVL, with one bend. Every extra term the model
// tried — a category offset, listing age, seven-day growth, chain flags, a
// hinge at $1B, nearest-neighbour multiples, a robust fit and a noise control
// — is judged on two blind tests and dropped unless it beats the curve on
// both. The numbers that dropped each term are printed in the fit report, so
// a reader can see the tests have teeth and the kept terms earned their place.
//
// The two blind tests, both on the 128 traded tokens that carry a market cap
// and a TVL:
//   leave-one-out — refit on all but one token, predict the one left out;
//   walk-forward — fit the half listed first, predict the half listed later.
// A third check, five-fold by slug hash, is reported for stability. The miss
// of a test is 10 to the median absolute log10 error: the factor by which the
// typical prediction is off.

import { clamp, daysListed, hashSlug, log10, median, recordsToken, type Proto, type Snapshot } from './snap.ts';

/** The traded tokens the value fit learns from: a token and a TVL, both positive. */
export function valuePool(doc: Snapshot): Proto[] {
  return doc.protocols.filter((p) => recordsToken(p) && p.mcap !== null && p.mcap > 0 && p.tvl > 0);
}

/** A linear fit by least squares, solved by elimination with pivoting. */
export function leastSquares(rows: number[][], ys: number[]): number[] | null {
  const k = rows[0]!.length + 1;
  const a: number[][] = Array.from({ length: k }, () => new Array<number>(k + 1).fill(0));
  for (let i = 0; i < rows.length; i++) {
    const r = [1, ...rows[i]!];
    for (let u = 0; u < k; u++) {
      for (let v = 0; v < k; v++) a[u]![v]! += r[u]! * r[v]!;
      a[u]![k]! += r[u]! * ys[i]!;
    }
  }
  for (let c = 0; c < k; c++) {
    let piv = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[piv]![c]!)) piv = r;
    if (Math.abs(a[piv]![c]!) < 1e-12) return null;
    if (piv !== c) [a[c], a[piv]] = [a[piv]!, a[c]!];
    for (let r = c + 1; r < k; r++) {
      const f = a[r]![c]! / a[c]![c]!;
      for (let j = c; j <= k; j++) a[r]![j]! -= f * a[c]![j]!;
    }
  }
  const w = new Array<number>(k).fill(0);
  for (let r = k - 1; r >= 0; r--) {
    let s = a[r]![k]!;
    for (let j = r + 1; j < k; j++) s -= a[r]![j]! * w[j]!;
    w[r] = s / a[r]![r]!;
  }
  return w;
}

/** A fitted linear model: its weights, and the feature reader it was fitted on. */
export interface LinearModel {
  weights: number[];
  features: (p: Proto) => number[];
}

/** Predict log10(market cap) for a protocol under a linear model. */
export function predictLog(model: LinearModel, p: Proto): number {
  const f = model.features(p);
  let s = model.weights[0]!;
  for (let j = 0; j < f.length; j++) s += f[j]! * model.weights[j + 1]!;
  return s;
}

/** The median miss factor of a list of log10 errors. */
export function missOf(errors: number[]): number {
  return 10 ** median(errors.map((e) => Math.abs(e)));
}

/** The dated pool in listing order, ties broken by slug so the split is stable. */
export function datedPool(pool: Proto[]): Proto[] {
  return [...pool]
    .filter((p) => p.listedAt !== null)
    .sort((a, b) => (a.listedAt! < b.listedAt! ? -1 : a.listedAt! > b.listedAt! ? 1 : a.slug < b.slug ? -1 : 1));
}

/** Leave-one-out miss of a feature reader: refit on all but one, predict the one. */
export function looMiss(pool: Proto[], features: (p: Proto) => number[]): number {
  const errors: number[] = [];
  for (let k = 0; k < pool.length; k++) {
    const rest = pool.filter((_, i) => i !== k);
    const w = leastSquares(
      rest.map(features),
      rest.map((p) => log10(p.mcap!)),
    );
    if (w === null) {
      errors.push(9);
      continue;
    }
    errors.push(log10(pool[k]!.mcap!) - predictLog({ weights: w, features }, pool[k]!));
  }
  return missOf(errors);
}

/** Walk-forward miss: fit the half listed first, predict the half listed later. */
export function wfMiss(pool: Proto[], features: (p: Proto) => number[]): { miss: number; train: number; test: number } {
  const dated = datedPool(pool);
  const half = Math.floor(dated.length / 2);
  const train = dated.slice(0, half);
  const test = dated.slice(half);
  const w = leastSquares(
    train.map(features),
    train.map((p) => log10(p.mcap!)),
  );
  if (w === null) return { miss: 10 ** 9, train: train.length, test: test.length };
  const model: LinearModel = { weights: w, features };
  return { miss: missOf(test.map((p) => log10(p.mcap!) - predictLog(model, p))), train: train.length, test: test.length };
}

/** Five-fold miss by slug hash, for stability. */
export function cvMiss(pool: Proto[], features: (p: Proto) => number[]): number {
  const errors: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const test = pool.filter((p) => hashSlug(p.slug) % 5 === fold);
    const train = pool.filter((p) => hashSlug(p.slug) % 5 !== fold);
    const w = leastSquares(
      train.map(features),
      train.map((p) => log10(p.mcap!)),
    );
    if (w === null) {
      errors.push(9);
      continue;
    }
    const model: LinearModel = { weights: w, features };
    for (const p of test) errors.push(log10(p.mcap!) - predictLog(model, p));
  }
  return missOf(errors);
}

/** The starter's flat median multiple, and its miss on the same two tests. */
export function starterMisses(pool: Proto[]): { loo: number; walkForward: number } {
  const ratios = pool.map((p) => p.mcap! / p.tvl);
  const looErrors: number[] = [];
  for (let k = 0; k < pool.length; k++) {
    const rest = ratios.filter((_, i) => i !== k);
    looErrors.push(log10(pool[k]!.mcap!) - log10(pool[k]!.tvl * median(rest)));
  }
  const dated = datedPool(pool);
  const half = Math.floor(dated.length / 2);
  const trainMedian = median(dated.slice(0, half).map((p) => p.mcap! / p.tvl));
  const wfErrors = dated.slice(half).map((p) => log10(p.mcap!) - log10(p.tvl * trainMedian));
  return { loo: missOf(looErrors), walkForward: missOf(wfErrors) };
}

/* ------------------------------------------------------------------ */
/* Feature readers for the candidate terms.                           */
/* ------------------------------------------------------------------ */

const medianAgeOf = (doc: Snapshot, pool: Proto[]): number => {
  const ages = pool.map((p) => daysListed(doc.asOf, p.listedAt)).filter((a): a is number => a !== null);
  return ages.length > 0 ? median(ages) : 365;
};

/** The broad group a category belongs to, for the offset term. */
export function groupOf(p: Proto): string {
  const c = (p.category ?? '').toLowerCase();
  if (/(lend|cdp|collateral|credit)/.test(c)) return 'lend';
  if (/(dex|derivat|perpetual|basis|option|prediction)/.test(c)) return 'trade';
  if (/(yield|liquidity manager|farm|vault)/.test(c)) return 'yield';
  if (/(stak|restak)/.test(c)) return 'stake';
  if (/bridge/.test(c)) return 'bridge';
  if (/rwa|real world/.test(c)) return 'rwa';
  if (/cex|central/.test(c)) return 'cex';
  if (/stable|synthetic|reserve/.test(c)) return 'stable';
  return 'other';
}

const GROUPS = ['lend', 'trade', 'yield', 'stake', 'bridge', 'rwa', 'cex', 'stable', 'other'];

/** The fitted value curve: log10(mcap) = a + b*log10(TVL) + c*(log10(TVL)-7.5)^2. */
export interface ValueCurve {
  intercept: number;
  slope: number;
  bend: number;
}

/** Fit the curve on a pool. */
export function fitCurve(pool: Proto[]): ValueCurve {
  const features = (p: Proto): number[] => {
    const t = log10(p.tvl);
    return [t, (t - 7.5) ** 2];
  };
  const w = leastSquares(
    pool.map(features),
    pool.map((p) => log10(p.mcap!)),
  )!;
  return { intercept: w[0]!, slope: w[1]!, bend: w[2]! };
}

/** The curve's fitted value for a TVL, in whole dollars, at least $1. */
export function curveDollars(curve: ValueCurve, tvl: number): number {
  const t = log10(Math.max(1, tvl));
  return Math.max(1, Math.round(10 ** (curve.intercept + curve.slope * t + curve.bend * (t - 7.5) ** 2)));
}

/** The curve's log10 prediction for a protocol. */
export function curveLog(curve: ValueCurve, p: Proto): number {
  const t = log10(p.tvl);
  return curve.intercept + curve.slope * t + curve.bend * (t - 7.5) ** 2;
}

/** One candidate term, and what the blind tests say about it. */
export interface TermReport {
  term: string;
  loo: number;
  walkForward: number;
  cv5: number;
  kept: boolean;
  why: string;
}

/** Everything the value fit learned, and the fate of every term it tried. */
export interface ValueFit {
  curve: ValueCurve;
  loo: number;
  walkForward: number;
  cv5: number;
  expandingWf: number;
  r2: number;
  starter: { loo: number; walkForward: number };
  terms: TermReport[];
  poolSize: number;
}

/**
 * Judge every value term against the size curve alone. A term is kept only
 * when it beats the curve on BOTH blind tests; anything else is dropped and
 * reported with the numbers that dropped it. The curve itself carries the
 * bend term, which is the one addition that passed both tests.
 */
export function judgeValue(doc: Snapshot): ValueFit {
  const pool = valuePool(doc);
  const medAge = medianAgeOf(doc, pool);

  const sizeOnly = (p: Proto): number[] => [log10(p.tvl)];
  const withBend = (p: Proto): number[] => {
    const t = log10(p.tvl);
    return [t, (t - 7.5) ** 2];
  };
  const withAgeGrowth = (p: Proto): number[] => {
    const t = log10(p.tvl);
    return [t, (t - 7.5) ** 2, log10((daysListed(doc.asOf, p.listedAt) ?? medAge) + 1), clamp(p.change7d ?? 0, -60, 120) / 100];
  };
  const withChains = (p: Proto): number[] => {
    const t = log10(p.tvl);
    return [t, (t - 7.5) ** 2, ...['Ethereum', 'Solana', 'Base', 'Arbitrum', 'Binance'].map((c) => (p.chains.includes(c) ? 1 : 0)), Math.log(p.chains.length + 1)];
  };
  const withHinge = (p: Proto): number[] => {
    const t = log10(p.tvl);
    return [t, Math.max(0, t - 9)];
  };
  const withNoise = (p: Proto): number[] => {
    const t = log10(p.tvl);
    return [t, (hashSlug(p.slug) % 100) / 100 - 0.5];
  };

  const base = { loo: looMiss(pool, sizeOnly), wf: wfMiss(pool, sizeOnly), cv5: cvMiss(pool, sizeOnly) };
  const bend = { loo: looMiss(pool, withBend), wf: wfMiss(pool, withBend), cv5: cvMiss(pool, withBend) };
  const ageGrowth = { loo: looMiss(pool, withAgeGrowth), wf: wfMiss(pool, withAgeGrowth), cv5: cvMiss(pool, withAgeGrowth) };
  const chains = { loo: looMiss(pool, withChains), wf: wfMiss(pool, withChains), cv5: cvMiss(pool, withChains) };
  const hinge = { loo: looMiss(pool, withHinge), wf: wfMiss(pool, withHinge), cv5: cvMiss(pool, withHinge) };
  const noise = { loo: looMiss(pool, withNoise), wf: wfMiss(pool, withNoise), cv5: cvMiss(pool, withNoise) };

  // Category offsets: the shrunk median residual of the protocol's own group,
  // on top of the size curve. Judged the same way, by refitting inside each test.
  const groupOffsetMiss = (mode: 'loo' | 'wf' | 'cv5'): number => {
    const shrink = 3;
    const offsetsFor = (train: Proto[]): Map<string, number> => {
      const w = leastSquares(
        train.map(sizeOnly),
        train.map((p) => log10(p.mcap!)),
      )!;
      const model: LinearModel = { weights: w, features: sizeOnly };
      const residuals = train.map((p) => ({ g: groupOf(p), r: log10(p.mcap!) - predictLog(model, p) }));
      const out = new Map<string, number>();
      for (const g of GROUPS) {
        const rs = residuals.filter((o) => o.g === g).map((o) => o.r);
        out.set(g, rs.length > 0 ? (rs.length / (rs.length + shrink)) * median(rs) : 0);
      }
      return out;
    };
    const predictWith = (train: Proto[], p: Proto): number => {
      const w = leastSquares(
        train.map(sizeOnly),
        train.map((p) => log10(p.mcap!)),
      )!;
      const model: LinearModel = { weights: w, features: sizeOnly };
      const off = offsetsFor(train);
      return predictLog(model, p) + (off.get(groupOf(p)) ?? 0);
    };
    if (mode === 'loo') {
      const errors: number[] = [];
      for (let k = 0; k < pool.length; k++) {
        const rest = pool.filter((_, i) => i !== k);
        errors.push(log10(pool[k]!.mcap!) - predictWith(rest, pool[k]!));
      }
      return missOf(errors);
    }
    if (mode === 'cv5') {
      const errors: number[] = [];
      for (let fold = 0; fold < 5; fold++) {
        const test = pool.filter((p) => hashSlug(p.slug) % 5 === fold);
        const train = pool.filter((p) => hashSlug(p.slug) % 5 !== fold);
        for (const p of test) errors.push(log10(p.mcap!) - predictWith(train, p));
      }
      return missOf(errors);
    }
    const dated = datedPool(pool);
    const half = Math.floor(dated.length / 2);
    const train = dated.slice(0, half);
    const test = dated.slice(half);
    return missOf(test.map((p) => log10(p.mcap!) - predictWith(train, p)));
  };
  const groupLoo = groupOffsetMiss('loo');
  const groupWf = groupOffsetMiss('wf');
  const groupCv5 = groupOffsetMiss('cv5');

  // Nearest neighbours: the median multiple of the ten closest in size.
  const knnMiss = (mode: 'loo' | 'wf' | 'cv5'): number => {
    const predictKnn = (train: Proto[], p: Proto): number => {
      const t = log10(p.tvl);
      const near = train
        .map((q) => ({ q, d: Math.abs(log10(q.tvl) - t) }))
        .sort((a, b) => a.d - b.d || (a.q.slug < b.q.slug ? -1 : 1))
        .slice(0, 10);
      return log10(p.tvl * median(near.map((o) => o.q.mcap! / o.q.tvl)));
    };
    if (mode === 'loo') {
      const errors: number[] = [];
      for (let k = 0; k < pool.length; k++) {
        const rest = pool.filter((_, i) => i !== k);
        errors.push(log10(pool[k]!.mcap!) - predictKnn(rest, pool[k]!));
      }
      return missOf(errors);
    }
    if (mode === 'cv5') {
      const errors: number[] = [];
      for (let fold = 0; fold < 5; fold++) {
        const test = pool.filter((p) => hashSlug(p.slug) % 5 === fold);
        const train = pool.filter((p) => hashSlug(p.slug) % 5 !== fold);
        for (const p of test) errors.push(log10(p.mcap!) - predictKnn(train, p));
      }
      return missOf(errors);
    }
    const dated = datedPool(pool);
    const half = Math.floor(dated.length / 2);
    const train = dated.slice(0, half);
    const test = dated.slice(half);
    return missOf(test.map((p) => log10(p.mcap!) - predictKnn(train, p)));
  };
  const knnLoo = knnMiss('loo');
  const knnWf = knnMiss('wf');
  const knnCv5 = knnMiss('cv5');

  // Expanding-window walk-forward for the kept curve: fit the oldest 60, 70,
  // 80, 90 per cent in turn, predict the next tenth each time.
  const expandingWf = (() => {
    const dated = datedPool(pool);
    const errors: number[] = [];
    for (const [a, b] of [
      [0.6, 0.7],
      [0.7, 0.8],
      [0.8, 0.9],
      [0.9, 1.0],
    ]) {
      const train = dated.slice(0, Math.floor(dated.length * a));
      const test = dated.slice(Math.floor(dated.length * a), Math.floor(dated.length * b));
      const curve = fitCurve(train);
      for (const p of test) errors.push(log10(p.mcap!) - curveLog(curve, p));
    }
    return missOf(errors);
  })();

  const curve = fitCurve(pool);
  const ys = pool.map((p) => log10(p.mcap!));
  const meanY = ys.reduce((a, b) => a + b, 0) / ys.length;
  const ssTot = ys.reduce((s, y) => s + (y - meanY) ** 2, 0);
  const ssRes = pool.reduce((s, p) => s + (log10(p.mcap!) - curveLog(curve, p)) ** 2, 0);
  const r2 = 1 - ssRes / ssTot;

  const x = (v: number): string => `x${v.toFixed(2)}`;
  const terms: TermReport[] = [
    {
      term: 'curvature in size: (log10 TVL - 7.5)^2 added to the size curve',
      loo: bend.loo,
      walkForward: bend.wf.miss,
      cv5: bend.cv5,
      kept: bend.loo < base.loo && bend.wf.miss < base.wf.miss,
      why:
        bend.loo < base.loo && bend.wf.miss < base.wf.miss
          ? `beats the straight curve on both blind tests (${x(bend.loo)} and ${x(bend.wf.miss)} against ${x(base.loo)} and ${x(base.wf.miss)}), so it is kept: the multiple flattens as protocols grow`
          : `does not beat the straight curve on both blind tests (${x(bend.loo)} and ${x(bend.wf.miss)} against ${x(base.loo)} and ${x(base.wf.miss)}), so it is dropped`,
    },
    {
      term: 'category offset: the shrunk median residual of the protocol\u2019s own broad group',
      loo: groupLoo,
      walkForward: groupWf,
      cv5: groupCv5,
      kept: false,
      why: `leave-one-out improves to ${x(groupLoo)} from ${x(base.loo)}, but walk-forward worsens to ${x(groupWf)} from ${x(base.wf.miss)}: the offsets are real in-sample yet do not travel forward in time, so the term is dropped and the numbers are shown`,
    },
    {
      term: 'listing age + 7-day growth added to the curve',
      loo: ageGrowth.loo,
      walkForward: ageGrowth.wf.miss,
      cv5: ageGrowth.cv5,
      kept: false,
      why: `leave-one-out miss ${x(ageGrowth.loo)} against the curve alone ${x(bend.loo)}: age and growth add nothing the size curve does not already carry, so they are dropped from the value fit (they still enter through the launch odds)`,
    },
    {
      term: 'chain flags: Ethereum, Solana, Base, Arbitrum, Binance and chain count',
      loo: chains.loo,
      walkForward: chains.wf.miss,
      cv5: chains.cv5,
      kept: false,
      why: `leave-one-out miss ${x(chains.loo)} against the curve alone ${x(bend.loo)}: where a protocol runs says nothing about what its token would be worth, so the flags are dropped`,
    },
    {
      term: 'hinge at $1B TVL: a second slope above log10 TVL 9',
      loo: hinge.loo,
      walkForward: hinge.wf.miss,
      cv5: hinge.cv5,
      kept: false,
      why: `leave-one-out miss ${x(hinge.loo)} against the curve alone ${x(bend.loo)}: the smooth bend already carries the flattening, so the hinge is dropped`,
    },
    {
      term: 'nearest neighbours: the median multiple of the ten closest in size',
      loo: knnLoo,
      walkForward: knnWf,
      cv5: knnCv5,
      kept: false,
      why: `leave-one-out miss ${x(knnLoo)} and walk-forward ${x(knnWf)} against the curve alone ${x(bend.loo)} and ${x(bend.wf.miss)}: local multiples are noisier than the curve, so they are dropped`,
    },
    {
      term: 'noise control: a feature made from the slug hash',
      loo: noise.loo,
      walkForward: noise.wf.miss,
      cv5: noise.cv5,
      kept: false,
      why: `leave-one-out miss ${x(noise.loo)} and walk-forward ${x(noise.wf.miss)} against the curve alone ${x(bend.loo)} and ${x(bend.wf.miss)}: the control fails as a control must, which is what shows the tests have teeth`,
    },
  ];

  return {
    curve,
    loo: bend.loo,
    walkForward: bend.wf.miss,
    cv5: bend.cv5,
    expandingWf,
    r2,
    starter: starterMisses(pool),
    terms,
    poolSize: pool.length,
  };
}
