// One full agent run. Called by GitHub Actions on a schedule.
import {
  TRACKED_STORES, MAX_REPORTS_PER_WEEK, TOP_N_PREDICTIONS, CALIBRATION_SAMPLE, RESOLVE_AFTER_DAYS, env,
} from './config.js';
import {
  PRED_COLS, LOG_COLS, PENNY_COLS, readCsv, writeCsv, readJson, writeJson, saveSnapshot,
  denverDate, denverWeekday, denverHour, daysBetween, weekId,
} from './store.js';
import { pennyPredict, buildHistory, isPenny, catOf, cleanAisle, DEFAULT_WEIGHTS } from './predict.js';
import { learnWeights, hitRates, categoryDrift, minePatterns } from './learn.js';
import { notify } from './notify.js';

const tracked = new Set(TRACKED_STORES);
const money = v => (v === undefined || v === null || v === '' ? '?' : '$' + Number(v).toFixed(2));

function seededRandom(seed) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}

export async function runAgent({ items: injectedItems, today, force = false } = {}) {
  const dateStr = today || denverDate();
  const dow = denverWeekday(dateStr + 'T12:00:00-07:00');
  const state = readJson('state.json', { reportsUsed: {}, lastRunDate: null });
  const week = weekId(dateStr);

  if (state.lastRunDate === dateStr && !force && !process.env.FORCE_RUN) {
    console.log(`Already ran for ${dateStr}; skipping (set FORCE_RUN=1 to override).`);
    return { skipped: true };
  }

  // 1-3. Get today's report
  let items = injectedItems, usedNew = false;
  if (!items) {
    const { fetchReport } = await import('./turbo.js');
    const used = state.reportsUsed[week] || 0;
    const allowNew = env.allowNewReport && used < MAX_REPORTS_PER_WEEK;
    ({ items, usedNew } = await fetchReport({ dateStr, allowNew }));
  }
  if (usedNew) state.reportsUsed[week] = (state.reportsUsed[week] || 0) + 1;
  saveSnapshot(dateStr, items);
  const byKey = new Map();
  for (const it of items) for (const s of it.stores) byKey.set(`${it.itemId}|${s.storeName}`, { it, s });

  // Pennies: every penny ever seen, with timing, is the raw material for pattern-learning.
  const pennies = readCsv('pennies.csv', PENNY_COLS);
  const priorPennies = pennies.slice();
  const seen = new Set(pennies.map(p => `${p.internet_id}|${p.store}`));
  const newPennies = [];
  for (const [key, { it, s }] of byKey) {
    if (!isPenny(s) || seen.has(key)) continue;
    const md = s.markedDownAt || null;
    const row = {
      first_seen: dateStr, store: s.storeName, internet_id: String(it.itemId), item: it.name, category: catOf(it),
      was: s.pricing?.oldPrice ?? '', aisle: cleanAisle(s), marked_down_at: md || '',
      markdown_weekday: md ? denverWeekday(md) : '', markdown_hour: md ? denverHour(md) : '',
    };
    pennies.push(row); newPennies.push(row);
  }
  writeCsv('pennies.csv', PENNY_COLS, pennies);
  const pennyRows = [...byKey.values()].filter(({ s }) => isPenny(s)).length;
  const newToday = newPennies.filter(p => p.marked_down_at && denverDate(p.marked_down_at) === dateStr);
  const newTracked = newPennies.filter(p => tracked.has(p.store));

  // 5. Score past predictions (6+ days old only)
  const preds = readCsv('predictions.csv', PRED_COLS);
  let resolved = 0;
  for (const r of preds) {
    if (r.outcome || daysBetween(r.predicted_on, dateStr) < RESOLVE_AFTER_DAYS) continue;
    const hit = byKey.get(`${r.internet_id}|${r.store}`);
    if (!hit) { r.outcome = 'Gone'; r.outcome_date = dateStr; }
    else if (isPenny(hit.s)) { r.outcome = 'Pennied'; r.outcome_date = hit.s.markedDownAt ? denverDate(hit.s.markedDownAt) : dateStr; }
    else { r.outcome = 'Still clearance'; r.outcome_date = dateStr; }
    resolved++;
  }

  // Learn from everything resolved so far
  const prevW = readJson('weights.json', null);
  const learned = learnWeights(preds, prevW?.weights || DEFAULT_WEIGHTS);
  writeJson('weights.json', { updated: dateStr, adopted: learned.adopted, note: learned.note, weights: learned.weights });

  // 4 & 6. Predict with current weights, append new rows
  const history = buildHistory(preds, priorPennies);
  const pred = pennyPredict(items, { now: Date.parse(dateStr + 'T17:00:00Z'), weights: learned.weights, history });
  const open = new Set(preds.filter(r => !r.outcome).map(r => `${r.internet_id}|${r.store}`));
  const toRow = (p, sample) => ({
    predicted_on: dateStr, data_from: dateStr, store: p.store, internet_id: p.id, item: p.name, category: p.dept,
    score: p.score, was: p.was ?? '', now: p.now ?? '', stock: p.onHand, aisle: p.aisle,
    penny_elsewhere: p.pennyElsewhere, days_since_markdown: p.days ?? '', sample,
    features: JSON.stringify(Object.fromEntries(Object.entries(p.features).map(([k, v]) => [k, +v.toFixed(4)]))),
    outcome: '', outcome_date: '',
  });
  const cand = pred.rows.filter(p => tracked.has(p.store) && !open.has(`${p.id}|${p.store}`));
  const top = cand.slice(0, TOP_N_PREDICTIONS);
  const topKeys = new Set(top.map(p => `${p.id}|${p.store}`));
  const low = cand.filter(p => p.score < 30 && !topKeys.has(`${p.id}|${p.store}`));
  const rnd = seededRandom(dateStr);
  for (let i = low.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [low[i], low[j]] = [low[j], low[i]]; }
  const added = [...top.map(p => toRow(p, 'top')), ...low.slice(0, CALIBRATION_SAMPLE).map(p => toRow(p, 'calibration'))];
  preds.push(...added);
  writeCsv('predictions.csv', PRED_COLS, preds);

  // 7-8. Agent log + patterns
  const hr = hitRates(preds);
  const notes = [learned.note];
  if (dow === 'Wed') {
    const drift = categoryDrift(preds);
    notes.push(drift.length ? 'Category check: ' + drift.join('; ') : 'Category check: no category off by >15 pts on 20+ rows');
  }
  const patterns = minePatterns(pennies);
  writeJson('patterns.json', { updated: dateStr, ...patterns });
  const log = readCsv('agent_log.csv', LOG_COLS);
  log.push({
    date: dateStr, report_items: items.length, penny_rows: pennyRows, new_pennies_today: newToday.length,
    new_pennies_since_last_run: newPennies.length, predictions_resolved: resolved,
    hit_rate_60plus: hr['60+'], hit_rate_40_59: hr['40-59'], hit_rate_under30: hr['<30'],
    model: learned.adopted ? 'learned' : 'starting', notes: notes.join(' | '),
  });
  writeCsv('agent_log.csv', LOG_COLS, log);
  state.lastRunDate = dateStr;
  writeJson('state.json', state);

  // 9. Summary
  const lead = dow === 'Sun' ? 'Watch list for Monday open' : ['Mon', 'Tue', 'Wed'].includes(dow) ? 'Pennies live now' : 'Penny update';
  const topNew = [...newTracked].sort((a, b) => (+b.was || 0) - (+a.was || 0)).slice(0, 5);
  const best = added.filter(r => r.sample === 'top').slice(0, 5);
  const storesHit = [...new Set(newTracked.map(p => p.store))];
  const wk = patterns.byWeekday.slice(0, 2).map(([d, , pc]) => `${d} ${pc}%`).join(', ');
  const lines = [
    `${lead} — ${dow} ${dateStr}`,
    '',
    `New pennies: ${newToday.length} marked today, ${newPennies.length} since last run (${newTracked.length} at your stores${storesHit.length ? ': ' + storesHit.join(', ') : ''}).`,
    ...(topNew.length ? ['', 'Top new pennies (by last price):', ...topNew.map(p => `• ${p.item} — ${p.store}, aisle ${p.aisle || '?'} (was ${money(p.was)})`)] : []),
    '',
    best.length ? 'Best new predictions:' : 'No new predictions added.',
    ...best.map(r => `• ${r.item} — ${r.store}, aisle ${r.aisle || '?'}, score ${r.score}, now ${money(r.now)}`),
    '',
    `Hit rates: 60+ ${hr['60+']} · 40–59 ${hr['40-59']} · <30 ${hr['<30']}`,
    `Model: ${learned.note}`,
    ...(wk ? [`Pattern so far: pennies land ${wk} (${patterns.total} seen)`] : []),
    ...(dow === 'Wed' ? ['', notes[1]] : []),
    ...(usedNew ? [`(Ran a new Turbo report: ${state.reportsUsed[week]}/${MAX_REPORTS_PER_WEEK} this week)`] : []),
  ];
  const text = lines.join('\n');
  console.log(text);
  if (!injectedItems) await notify(`${lead}: ${newTracked.length} new at your stores`, text);
  return { text, added: added.length, resolved, newPennies: newPennies.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runAgent().catch(async e => {
    const msg = `Penny agent stopped: ${e.message}\n\nNothing was lost; the next run tries again. Screenshots of where it stopped are attached to the GitHub run (Actions → latest run → Artifacts → debug).`;
    console.error(e);
    try { await notify('Penny agent: run failed', msg); } catch { /* ignore */ }
    process.exit(1);
  });
}
