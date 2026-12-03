// radar-4: the launch odds. How often do protocols that look like this one
// have a token?
//
// A logistic model on the 442 genuine protocols — every protocol that is not
// a wrapped, staked or bridged product of a traded token — labelled by whether
// DefiLlama records a token for them. Its features are listing age, seven-day
// growth, five category flags, three chain features and the age-by-growth
// interaction. Each feature set is judged on two deterministic splits of the
// pool (by slug hash); a set is kept only when it beats the last kept set on
// both splits. The odds are a cross-sectional propensity, not a forecast: they
// say how often protocols that look like this one have a token, in this
// snapshot. The intercept is shifted after fitting so the mean predicted odds
// equal the base rate on the pool the weights were fitted on.

import { clamp, daysListed, hashSlug, isSetAside, log10, median, recordsToken, type Proto, type Snapshot } from './snap.ts';

/** The protocols the odds model learns from: not a derivative of a traded token. */
export function oddsPool(doc: Snapshot): Proto[] {
  return doc.protocols.filter((p) => !isSetAside(p));
}

/** The five category flags, by substring of the category. */
const CAT_FLAGS = ['lend', 'dex', 'yield', 'rwa', 'deriv'];

/** The median listing age of a set, for protocols with no listing date. */
function fallbackAge(doc: Snapshot, rows: Proto[]): number {
  const ages = rows.map((p) => daysListed(doc.asOf, p.listedAt)).filter((a): a is number => a !== null);
  return ages.length > 0 ? median(ages) : 365;
}

/**
 * One protocol's odds features. `set` names which terms the vector carries:
 * age (log10 of listing age in days), growth (clipped 7-day change), cats
 * (the five category flags), chains (log chain count, Ethereum, Solana),
 * ageGrowth (age times growth), tvl (log10 TVL) and noise (a slug-hash
 * feature, the control).
 */
export function oddsFeatures(doc: Snapshot, p: Proto, set: string[], fbAge: number): number[] {
  const age = daysListed(doc.asOf, p.listedAt) ?? fbAge;
  const growth = clamp(p.change7d ?? 0, -60, 120) / 100;
  const cat = (p.category ?? '').toLowerCase();
  const out = [1];
  if (set.includes('age')) out.push(log10(age + 1));
  if (set.includes('growth')) out.push(growth);
  if (set.includes('cats')) for (const flag of CAT_FLAGS) out.push(cat.includes(flag) ? 1 : 0);
  if (set.includes('chains')) {
    out.push(Math.log(p.chains.length + 1));
    out.push(p.chains.includes('Ethereum') ? 1 : 0);
    out.push(p.chains.includes('Solana') ? 1 : 0);
  }
  if (set.includes('ageGrowth')) out.push(log10(age + 1) * growth);
  if (set.includes('tvl')) out.push(log10(Math.max(1, p.tvl)));
  if (set.includes('noise')) out.push((hashSlug(p.slug) % 100) / 100 - 0.5);
  return out;
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-clamp(z, -30, 30)));

/** Batch gradient descent on the log loss, fixed steps, no randomness. */
export function trainLogit(vectors: number[][], labels: number[]): number[] {
  const k = vectors[0]!.length;
  const w = new Array<number>(k).fill(0);
  const n = vectors.length;
  for (let step = 0; step < 4000; step++) {
    const grad = new Array<number>(k).fill(0);
    for (let i = 0; i < n; i++) {
      const err = sigmoid(vectors[i]!.reduce((s, v, j) => s + v * w[j]!, 0)) - labels[i]!;
      for (let j = 0; j < k; j++) grad[j]! += err * vectors[i]![j]!;
    }
    for (let j = 0; j < k; j++) w[j]! -= (0.05 * grad[j]!) / n;
  }
  return w;
}

/** Shift the intercept so the mean predicted odds equal the given rate. */
export function recalibrate(w: number[], vectors: number[][], rate: number): void {
  const meanPred = vectors.reduce((s, v) => s + sigmoid(v.reduce((a, b, j) => a + b * w[j]!, 0)), 0) / vectors.length;
  w[0]! += Math.log(rate / (1 - rate)) - Math.log(meanPred / (1 - meanPred));
}

/** The Brier score of a weight vector on a set: mean squared error of the odds. */
export function brierOf(w: number[], vectors: number[][], labels: number[]): number {
  let total = 0;
  for (let i = 0; i < vectors.length; i++) {
    const pr = sigmoid(vectors[i]!.reduce((s, v, j) => s + v * w[j]!, 0));
    total += (pr - labels[i]!) ** 2;
  }
  return total / vectors.length;
}

/** The Brier score of always predicting the base rate. */
export function baseRateBrier(labels: number[]): number {
  const rate = labels.reduce((a, b) => a + b, 0) / labels.length;
  return labels.reduce((s, y) => s + (rate - y) ** 2, 0) / labels.length;
}

/** One odds feature set, and what the held-out splits say about it. */
export interface OddsReport {
  set: string[];
  label: string;
  brierA: number;
  brierB: number;
  brierC: number;
  baseA: number;
  baseB: number;
  baseC: number;
  kept: boolean;
  note: string;
}

/** The fitted odds model: its weights, its feature set, and its blind-test record. */
export interface OddsFit {
  weights: number[];
  features: string[];
  fbAge: number;
  brierHeldOut: number;
  brierBase: number;
  brierSplitB: number;
  brierSplitC: number;
  reports: OddsReport[];
}

/**
 * Every odds feature set the model tried, judged on three deterministic
 * splits of the genuine protocols (by slug hash: mod-10, parity and mod-3).
 * The sets are nested: each one adds terms to the one before it. A set is
 * kept only when it beats the last kept set on BOTH official splits (mod-10
 * and parity); the third split is reported as a stability check. The final
 * weights are fitted on all genuine protocols with the kept set.
 */
export function judgeOdds(doc: Snapshot): OddsFit {
  const pool = oddsPool(doc);
  const fbAge = fallbackAge(doc, pool);
  const labels = pool.map((p) => (recordsToken(p) ? 1 : 0));
  const splits = {
    a: { train: pool.filter((p) => hashSlug(p.slug) % 10 < 7), test: pool.filter((p) => hashSlug(p.slug) % 10 >= 7) },
    b: { train: pool.filter((p) => hashSlug(p.slug) % 2 === 0), test: pool.filter((p) => hashSlug(p.slug) % 2 === 1) },
    c: { train: pool.filter((p) => hashSlug(p.slug) % 3 !== 0), test: pool.filter((p) => hashSlug(p.slug) % 3 === 0) },
  };
  const candidates: { set: string[]; label: string }[] = [
    { set: ['age'], label: 'listing age alone' },
    { set: ['age', 'growth'], label: 'age + 7-day growth' },
    { set: ['age', 'growth', 'cats'], label: 'age + growth + category flags' },
    { set: ['age', 'growth', 'cats', 'chains'], label: 'age + growth + flags + chain features' },
    { set: ['age', 'growth', 'cats', 'chains', 'ageGrowth'], label: 'age + growth + flags + chains + age-by-growth' },
    { set: ['age', 'growth', 'cats', 'chains', 'ageGrowth', 'tvl'], label: 'the kept set + TVL' },
    { set: ['age', 'growth', 'cats', 'chains', 'ageGrowth', 'noise'], label: 'the kept set + noise control' },
  ];
  const reports: OddsReport[] = [];
  let lastKept: { brierA: number; brierB: number } | null = null;
  for (const { set, label } of candidates) {
    const run = (split: { train: Proto[]; test: Proto[] }): { brier: number; base: number } => {
      const trainX = split.train.map((p) => oddsFeatures(doc, p, set, fbAge));
      const trainY = split.train.map((p) => (recordsToken(p) ? 1 : 0));
      const testX = split.test.map((p) => oddsFeatures(doc, p, set, fbAge));
      const testY = split.test.map((p) => (recordsToken(p) ? 1 : 0));
      const w = trainLogit(trainX, trainY);
      const trainRate = trainY.reduce((a, b) => a + b, 0) / trainY.length;
      recalibrate(w, trainX, trainRate);
      return { brier: brierOf(w, testX, testY), base: baseRateBrier(testY) };
    };
    const a = run(splits.a);
    const b = run(splits.b);
    const c = run(splits.c);
    const prev = lastKept ?? { brierA: a.base, brierB: b.base };
    const kept = a.brier < prev.brierA && b.brier < prev.brierB;
    const note = kept
      ? `beats the previous set on both official splits (Brier ${a.brier.toFixed(3)} and ${b.brier.toFixed(3)} against ${prev.brierA.toFixed(3)} and ${prev.brierB.toFixed(3)}), so it is kept`
      : `does not beat the previous set on both official splits (Brier ${a.brier.toFixed(3)} and ${b.brier.toFixed(3)} against ${prev.brierA.toFixed(3)} and ${prev.brierB.toFixed(3)}), so it is dropped`;
    reports.push({ set, label, brierA: a.brier, brierB: b.brier, brierC: c.brier, baseA: a.base, baseB: b.base, baseC: c.base, kept, note });
    if (kept) lastKept = { brierA: a.brier, brierB: b.brier };
  }
  const keptSets = reports.filter((v) => v.kept);
  const chosen = keptSets.length > 0 ? keptSets[keptSets.length - 1]! : reports[0]!;
  const allX = pool.map((p) => oddsFeatures(doc, p, chosen.set, fbAge));
  const weights = trainLogit(allX, labels);
  const baseRate = labels.reduce((a, b) => a + b, 0) / labels.length;
  recalibrate(weights, allX, baseRate);
  return {
    weights,
    features: chosen.set,
    fbAge,
    brierHeldOut: chosen.brierA,
    brierBase: chosen.baseA,
    brierSplitB: chosen.brierB,
    brierSplitC: chosen.brierC,
    reports,
  };
}

/** A protocol's fitted launch odds under the model, clamped away from 0 and 1. */
export function launchOdds(doc: Snapshot, model: OddsFit, p: Proto): number {
  const v = oddsFeatures(doc, p, model.features, model.fbAge);
  const raw = sigmoid(v.reduce((s, x, j) => s + x * model.weights[j]!, 0));
  return clamp(raw, 0.01, 0.99);
}
