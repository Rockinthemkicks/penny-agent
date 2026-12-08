// Learning: re-fit the predictor's weights from predictions whose outcomes are known,
// and mine timing/store/category patterns from every penny ever seen.
import { FEATURES, DEFAULT_WEIGHTS, sigmoid } from './predict.js';
import { MIN_ROWS_TO_LEARN } from './config.js';

const KEYS = ['bias', ...FEATURES];

function toExamples(predRows) {
  const ex = [];
  for (const r of predRows) {
    if (!r.features || !r.outcome || r.outcome === 'Gone') continue; // "Gone" is ambiguous (sold out vs pennied & pulled)
    let f; try { f = JSON.parse(r.features); } catch { continue; }
    ex.push({ f, y: r.outcome === 'Pennied' ? 1 : 0, date: r.predicted_on });
  }
  return ex.sort((a, b) => a.date.localeCompare(b.date));
}

const predictP = (w, f) => {
  let z = (w.bias || 0) + f.baseLogit;
  for (const k of FEATURES) z += (w[k] || 0) * (f[k] || 0);
  return sigmoid(z);
};
const logLoss = (w, ex) => ex.reduce((s, e) => {
  const p = Math.min(1 - 1e-6, Math.max(1e-6, predictP(w, e.f)));
  return s - (e.y ? Math.log(p) : Math.log(1 - p));
}, 0) / Math.max(1, ex.length);

// Logistic regression, pulled toward the hand-tuned weights (so small data can't wreck it).
function fit(ex, prior, { l2 = 1.0, iters = 600, lr = 0.3 } = {}) {
  const w = { ...prior };
  const n = ex.length;
  for (let t = 0; t < iters; t++) {
    const g = Object.fromEntries(KEYS.map(k => [k, 0]));
    for (const e of ex) {
      const err = predictP(w, e.f) - e.y;
      g.bias += err;
      for (const k of FEATURES) g[k] += err * (e.f[k] || 0);
    }
    for (const k of KEYS) w[k] -= lr * (g[k] / n + (l2 / n) * (w[k] - prior[k]));
  }
  return w;
}

export function learnWeights(predRows, current) {
  const ex = toExamples(predRows);
  if (ex.length < MIN_ROWS_TO_LEARN || !ex.some(e => e.y) || ex.every(e => e.y)) {
    return { weights: current || DEFAULT_WEIGHTS, note: `learning waits for ${MIN_ROWS_TO_LEARN}+ resolved rows with both outcomes (have ${ex.length})`, adopted: false };
  }
  // Time-ordered check: train on older 75%, test on newest 25%. Only adopt if it beats the starting weights.
  const cut = Math.floor(ex.length * 0.75);
  const train = ex.slice(0, cut), test = ex.slice(cut);
  const cand = fit(train, DEFAULT_WEIGHTS);
  const lossNew = logLoss(cand, test), lossOld = logLoss(DEFAULT_WEIGHTS, test);
  if (lossNew < lossOld) {
    const final = fit(ex, DEFAULT_WEIGHTS);
    for (const k of KEYS) final[k] = +final[k].toFixed(3);
    return { weights: final, adopted: true, note: `learned weights adopted (test loss ${lossNew.toFixed(3)} vs ${lossOld.toFixed(3)}, ${ex.length} rows)` };
  }
  return { weights: DEFAULT_WEIGHTS, adopted: false, note: `kept starting weights (learned ${lossNew.toFixed(3)} not better than ${lossOld.toFixed(3)})` };
}

export function hitRates(predRows) {
  const band = s => (s >= 60 ? '60+' : s >= 40 ? '40-59' : s < 30 ? '<30' : '30-39');
  const out = {};
  for (const r of predRows) {
    if (!r.outcome) continue;
    const b = band(+r.score);
    out[b] = out[b] || [0, 0];
    out[b][1]++; if (r.outcome === 'Pennied') out[b][0]++;
  }
  const fmt = b => (out[b] ? `${Math.round(100 * out[b][0] / out[b][1])}% (${out[b][0]}/${out[b][1]})` : 'n/a');
  return { raw: out, '60+': fmt('60+'), '40-59': fmt('40-59'), '<30': fmt('<30') };
}

// Wednesday check: categories that beat or lag their score band by >15 points on 20+ rows.
export function categoryDrift(predRows) {
  const band = s => (s >= 60 ? 'hi' : s >= 40 ? 'mid' : 'lo');
  const bandAgg = {}, catAgg = {};
  for (const r of predRows) {
    if (!r.outcome) continue;
    const b = band(+r.score), y = r.outcome === 'Pennied' ? 1 : 0;
    bandAgg[b] = bandAgg[b] || [0, 0]; bandAgg[b][0] += y; bandAgg[b][1]++;
    const k = r.category + '|' + b;
    catAgg[k] = catAgg[k] || [0, 0]; catAgg[k][0] += y; catAgg[k][1]++;
  }
  const notes = [];
  for (const [k, [h, n]] of Object.entries(catAgg)) {
    if (n < 20) continue;
    const [cat, b] = k.split('|');
    const diff = 100 * (h / n - bandAgg[b][0] / bandAgg[b][1]);
    if (Math.abs(diff) > 15) notes.push(`${cat} (${b} band) runs ${diff > 0 ? '+' : ''}${Math.round(diff)} pts vs band on ${n} rows`);
  }
  return notes;
}

// Timing and store patterns from every penny the agent has ever recorded.
export function minePatterns(pennyRows) {
  const count = (key) => {
    const m = {};
    for (const r of pennyRows) { const k = key(r); if (k !== '' && k !== undefined) m[k] = (m[k] || 0) + 1; }
    return Object.entries(m).sort((a, b) => b[1] - a[1]);
  };
  const n = pennyRows.length || 1;
  const pct = arr => arr.map(([k, v]) => [k, v, Math.round(100 * v / n)]);
  return {
    total: pennyRows.length,
    byWeekday: pct(count(r => r.markdown_weekday)),
    byHour: pct(count(r => r.markdown_hour)).slice(0, 5),
    byStore: pct(count(r => r.store)),
    byCategory: pct(count(r => r.category)).slice(0, 8),
  };
}
