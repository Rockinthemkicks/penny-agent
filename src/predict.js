// The penny predictor. Same logic as the Chrome version, but every signal is saved as a
// "feature" so the learner can re-weigh them from real outcomes.

export const FEATURES = ['dept', 'store', 'family', 'elsewhere', 'bigstep', 'cheap', 'age', 'never',
  'histCat', 'histStore', 'pennedBefore'];

// Starting weights (the hand-tuned ones). learn.js replaces these once enough outcomes exist.
export const DEFAULT_WEIGHTS = {
  bias: 0, dept: 0.8, store: 0.5, family: 0.9, elsewhere: 2.0,
  bigstep: 0.5, cheap: 0.4, age: 0.4, never: -2.5,
  // Learned-from-history signals start neutral/mild; the learner sets them from outcomes.
  histCat: 0, histStore: 0, pennedBefore: 0.8,
};

const NEVER = /\b(battery|batteries|lithium|cordless|kit with battery|refrigerator(?! water)|washer|dryer|microwave|range hood|dishwasher|grill(?! cover)|paint\b(?! brush| roller| tray))/i;

const CATS = [
  ['lighting', /light|lamp|fixture|sconce|chandelier|flush mount|pendant|bulb|ceiling fan|fan remote|recessed|trim/i],
  ['bath', /vanity|faucet|sink|toilet|shower|tub|towel bar|towel ring|pedestal|bath/i],
  ['flooring', /plank|flooring|tile|carpet|mat\b|rug|underlayment|stair nose|reducer|t-molding/i],
  ['electrical', /breaker|load center|panel|outlet|receptacle|switch|wire|cord|conduit|gfci|dimmer|plug/i],
  ['tools', /blade|drill bit|\bbit\b|knife|wrench|screwdriver|plier|socket|ratchet|chisel|pry bar|hammer|level\b|saw\b/i],
  ['hardware', /screw|nail|bolt|anchor|hinge|hook|caster|bracket|fastener|washer\b|magnet/i],
  ['garden', /sprinkler|hose|nozzle|planter|\bpot\b|garden|mower|edging|seed|soil|mulch|trimmer line/i],
  ['bugs', /mosquito|insect|repellent|bug|zapper|pest|trap/i],
  ['storage', /shelf|shelving|storage|tote|bin\b|organizer|\blink\b|rack/i],
  ['cleaning', /detergent|cleaner|sponge|scrub|laundry|mop|broom|trash/i],
  ['doors', /door|window|screen|lock|deadbolt|knob|lever|strike/i],
  ['hvac', /filter|vent|register|duct|humidifier|heater|thermostat/i],
  ['outdoor', /patio|picnic|table|chair|cooler|umbrella|deck|railing|fence|gorilla outdoor/i],
  ['workwear', /glove|sleeve|vest|shirt|hat|boot|glasses/i],
];

export const isPenny = s => !!(s.pricing && s.pricing.newPrice <= 0.01);
export const catOf = it => { const n = it.name || ''; for (const [c, re] of CATS) if (re.test(n)) return c; return 'other'; };
const fam = it => (it.name || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/)
  .filter(w => w.length > 2 && !/^(in|ft|the|and|with|for)$/.test(w)).slice(0, 2).join(' ');
export const cleanAisle = s => ((s.location && s.location.aisle) || '').replace(/Aisle\s*/g, '').replace(/\s*-\s*$/, '').trim();

// Smoothed "how much better than average has this group done" on the log-odds scale.
function histLr(m, k, rate) {
  if (!rate || rate <= 0 || rate >= 1) return 0;
  const v = m[k] || [0, 0], w = 15;
  const r = (v[0] + w * rate) / (v[1] + w);
  return Math.log(r / (1 - r)) - Math.log(rate / (1 - rate));
}

export function buildHistory(predRows, pennyRows) {
  const cat = {}, store = {}; let h = 0, n = 0;
  for (const r of predRows) {
    if (!r.outcome || r.outcome === 'Gone') continue;
    const y = r.outcome === 'Pennied' ? 1 : 0;
    (cat[r.category] = cat[r.category] || [0, 0])[0] += y; cat[r.category][1]++;
    (store[r.store] = store[r.store] || [0, 0])[0] += y; store[r.store][1]++;
    h += y; n++;
  }
  return { cat, store, rate: n ? h / n : 0, pennedIds: new Set(pennyRows.map(p => String(p.internet_id))) };
}

export const sigmoid = z => 1 / (1 + Math.exp(-z));

export function scoreFeatures(f, w) {
  let z = (w.bias || 0) + f.baseLogit;
  for (const k of FEATURES) z += (w[k] || 0) * (f[k] || 0);
  return sigmoid(z);
}

// history = { cat: {name:[hits,n]}, store: {name:[hits,n]}, rate, pennedIds: Set }
// built from the agent's own resolved predictions and every penny it has seen before.
export function pennyPredict(items, { now = Date.now(), weights = DEFAULT_WEIGHTS, history = null } = {}) {
  weights = { ...DEFAULT_WEIGHTS, ...weights };
  const agg = key => {
    const m = {};
    for (const it of items) for (const s of it.stores) {
      const x = key(it, s); m[x] = m[x] || [0, 0];
      m[x][0] += isPenny(s) ? 1 : 0; m[x][1] += 1;
    }
    return m;
  };
  const all = agg(() => 'all').all || [0, 1];
  const base = Math.min(0.99, Math.max(0.001, all[0] / all[1]));
  const logit = r => Math.log(r / (1 - r));
  const rate = (m, k, w) => { const v = m[k] || [0, 0]; return (v[0] + w * base) / (v[1] + w); };
  const lr = r => logit(r) - logit(base);

  const dept = agg(it => catOf(it));
  const store = agg((it, s) => s.storeName);
  const famPenny = new Set();
  for (const it of items) if (it.stores.some(isPenny)) famPenny.add(fam(it));

  const rows = [];
  for (const it of items) {
    const pe = it.stores.filter(isPenny).map(s => s.storeName);
    for (const s of it.stores) {
      if (isPenny(s) || !(s.onHand > 0)) continue;
      const p = s.pricing || {};
      const step = p.oldPrice ? 1 - p.newPrice / p.oldPrice : 0;
      const days = s.markedDownAt ? (now - new Date(s.markedDownAt)) / 864e5 : null;
      const f = {
        baseLogit: logit(base),
        dept: lr(rate(dept, catOf(it), 20)),
        store: lr(rate(store, s.storeName, 30)),
        family: famPenny.has(fam(it)) ? 1 : 0,
        elsewhere: pe.length ? 1 : 0,
        bigstep: step >= 0.5 ? 1 : 0,
        cheap: p.newPrice <= 5 ? 1 : 0,
        age: days !== null && days >= 14 && days <= 60 ? 1 : 0,
        never: NEVER.test(it.name || '') ? 1 : 0,
        histCat: history ? histLr(history.cat, catOf(it), history.rate) : 0,
        histStore: history ? histLr(history.store, s.storeName, history.rate) : 0,
        pennedBefore: history && history.pennedIds.has(String(it.itemId)) ? 1 : 0,
      };
      rows.push({
        id: String(it.itemId), name: it.name, dept: catOf(it), store: s.storeName, aisle: cleanAisle(s),
        onHand: s.onHand, was: p.oldPrice, now: p.newPrice,
        days: days === null ? null : Math.round(days), pennyElsewhere: pe.join('/'),
        features: f, score: Math.round(scoreFeatures(f, weights) * 100),
      });
    }
  }
  rows.sort((a, b) => b.score - a.score || (b.was || 0) - (a.was || 0));
  return { rows, stats: { items: items.length, baseRate: +base.toFixed(3) } };
}
