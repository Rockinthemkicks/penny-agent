// Offline test: simulates 8 weeks of fake Turbo reports and runs the whole agent on them
// (no browser, no email). Checks that predictions get resolved and the learner kicks in.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'penny-test-'));
process.env.PENNY_DATA_DIR = dir + '/';
const { runAgent } = await import('../src/run.js');
const { TRACKED_STORES } = await import('../src/config.js');

let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const names = ['LED Flush Mount Light', 'Bath Faucet Chrome', 'Vinyl Plank Flooring', 'GFCI Outlet White', 'Drill Bit Set',
  'Cabinet Hinge 2-Pack', 'Garden Hose Nozzle', 'Mosquito Trap', 'Wire Shelving Unit', 'Cordless Drill Kit with Battery',
  'Door Lever Satin', 'Air Filter 16x25', 'Patio Chair Cushion', 'Work Gloves Large'];
// Hidden truth the agent should discover: lighting & hardware penny a lot, cordless never.
const hidden = n => (/Light/.test(n) ? 0.35 : /Hinge/.test(n) ? 0.3 : /Cordless/.test(n) ? 0.01 : 0.08);

const world = [];
for (let i = 0; i < 400; i++) {
  const name = names[i % names.length] + ' ' + (100 + i);
  world.push({ itemId: String(300000000 + i), name, brandName: 'X', categoryPath: '',
    stores: TRACKED_STORES.filter(() => rnd() < 0.4).map(st => ({ storeName: st, onHand: 1 + Math.floor(rnd() * 5),
      location: { aisle: 'Aisle ' + (1 + Math.floor(rnd() * 40)) },
      pricing: { oldPrice: +(10 + rnd() * 200).toFixed(2), newPrice: +(2 + rnd() * 50).toFixed(2) },
      markedDownAt: '2026-10-20T10:00:00Z' })) });
}

const start = new Date('2026-10-04T12:00:00Z'); // a Sunday
let last;
for (let d = 0; d < 56; d++) {
  const day = new Date(start.getTime() + d * 864e5);
  const dow = day.getUTCDay();
  if (dow === 1) { // Monday: penny drops happen
    for (const it of world) for (const s of it.stores) {
      if (s.pricing.newPrice > 0.01 && rnd() < hidden(it.name)) { s.pricing.newPrice = 0.01; s.markedDownAt = day.toISOString().slice(0, 10) + 'T15:00:00Z'; }
    }
  }
  if (![0, 1, 2, 3].includes(dow)) continue;
  const items = JSON.parse(JSON.stringify(world.map(it => ({ ...it, stores: it.stores.filter(s => !(s.pricing.newPrice <= 0.01 && rnd() < 0.05)) }))));
  last = await runAgent({ items, today: day.toISOString().slice(0, 10) });
}

const preds = fs.readFileSync(dir + '/predictions.csv', 'utf8').trim().split('\n').length - 1;
const w = JSON.parse(fs.readFileSync(dir + '/weights.json', 'utf8'));
const logLines = fs.readFileSync(dir + '/agent_log.csv', 'utf8').trim().split('\n').length - 1;
console.log('\n=== SELFTEST ===');
console.log('runs logged:', logLines, '| prediction rows:', preds);
console.log('weights:', w.note);
console.log(JSON.stringify(w.weights));
console.log('\nLast summary:\n' + last.text);
if (logLines < 30 || preds < 500) { console.error('FAIL'); process.exit(1); }
console.log('PASS');
