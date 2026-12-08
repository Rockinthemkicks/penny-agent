// Plain CSV + JSON files in data/. GitHub keeps every version, so history is never lost.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DATA_DIR, TZ } from './config.js';

export const PRED_COLS = ['predicted_on', 'data_from', 'store', 'internet_id', 'item', 'category', 'score',
  'was', 'now', 'stock', 'aisle', 'penny_elsewhere', 'days_since_markdown', 'sample', 'features',
  'outcome', 'outcome_date'];
export const LOG_COLS = ['date', 'report_items', 'penny_rows', 'new_pennies_today', 'new_pennies_since_last_run',
  'predictions_resolved', 'hit_rate_60plus', 'hit_rate_40_59', 'hit_rate_under30', 'model', 'notes'];
export const PENNY_COLS = ['first_seen', 'store', 'internet_id', 'item', 'category', 'was', 'aisle',
  'marked_down_at', 'markdown_weekday', 'markdown_hour'];

const file = n => path.join(DATA_DIR, n);
fs.mkdirSync(DATA_DIR, { recursive: true });

function esc(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

export function readCsv(name, cols) {
  const f = file(name);
  if (!fs.existsSync(f)) return [];
  const [header, ...rows] = parseCsv(fs.readFileSync(f, 'utf8'));
  const h = header || cols;
  return rows.filter(r => r.length > 1 || r[0]).map(r => Object.fromEntries(h.map((k, i) => [k, r[i] ?? ''])));
}

export function writeCsv(name, cols, rows) {
  const out = [cols.join(',')].concat(rows.map(r => cols.map(c => esc(r[c])).join(','))).join('\n') + '\n';
  fs.writeFileSync(file(name), out);
}

export function readJson(name, fallback) {
  const f = file(name);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : fallback;
}
export function writeJson(name, obj) {
  fs.writeFileSync(file(name), JSON.stringify(obj, null, 2) + '\n');
}

// Full raw report each run, gzipped, so patterns can be re-mined later with better ideas.
export function saveSnapshot(dateStr, items) {
  fs.mkdirSync(file('snapshots'), { recursive: true });
  fs.writeFileSync(file(`snapshots/${dateStr}.json.gz`), zlib.gzipSync(JSON.stringify(items)));
}
export function listSnapshots() {
  const d = file('snapshots');
  return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.json.gz')).sort() : [];
}
export function loadSnapshot(fname) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(file(`snapshots/${fname}`))).toString());
}

// ---- dates in Denver time ----
export function denverDate(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
}
export function denverWeekday(d = new Date()) {
  return new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(new Date(d));
}
export function denverHour(d) {
  return +new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date(d));
}
export function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);
}
// Monday-based week id, for the 4-reports-per-week budget.
export function weekId(dateStr) {
  const d = new Date(dateStr + 'T12:00:00Z');
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}
