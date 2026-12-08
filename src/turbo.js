// Turbo Search in a headless browser: sign in, open (or run) today's Home Depot Local AI
// report, and pull every item. Screenshots of each step go to debug/ so a failed run
// shows exactly where it stopped (they're uploaded with the GitHub run, not committed).
import fs from 'node:fs';
import { chromium } from 'playwright';
import { env } from './config.js';

const BASE = 'https://www.turbosearch.com';
const DEBUG = new URL('../debug/', import.meta.url).pathname;
fs.mkdirSync(DEBUG, { recursive: true });

export class TurboError extends Error {}

// Accepts either a Playwright storage-state file or a Cookie-Editor "Export → JSON" list
// (copied from your normal Chrome while signed into Turbo Search).
const SAMESITE = { no_restriction: 'None', none: 'None', lax: 'Lax', strict: 'Strict' };
export function parseSavedLogin(text) {
  let v;
  try { v = JSON.parse(text.trim()); } catch { throw new TurboError('The TURBO_STORAGE_STATE secret isn\'t valid JSON. Re-copy it with Cookie-Editor → Export → JSON.'); }
  if (!Array.isArray(v)) return v; // already Playwright format
  const cookies = v.filter(c => c && c.name && /turbosearch/i.test(c.domain || '')).map(c => ({
    name: c.name, value: c.value ?? '', domain: c.domain, path: c.path || '/',
    expires: c.session || !c.expirationDate ? -1 : Math.floor(c.expirationDate),
    httpOnly: !!c.httpOnly, secure: !!c.secure,
    sameSite: SAMESITE[String(c.sameSite || '').toLowerCase()] || 'Lax',
  }));
  if (!cookies.length) throw new TurboError('The saved login has no turbosearch.com cookies. Export from Cookie-Editor while on turbosearch.com.');
  return { cookies, origins: [] };
}

async function shot(page, name) {
  try { await page.screenshot({ path: `${DEBUG}${name}.png`, fullPage: true }); } catch { /* ignore */ }
}

async function dismissPopups(page) {
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Escape').catch(() => {});
    const btn = page.getByRole('button', { name: /^(got it|close|skip|dismiss|no thanks)$/i }).first();
    if (await btn.isVisible({ timeout: 800 }).catch(() => false)) await btn.click().catch(() => {});
    else break;
  }
}

async function signIn(page) {
  const pw = page.locator('input[type="password"]').first();
  const discord = page.getByText(/(continue|sign in|log ?in|login) with discord/i).first();
  const loginBtn = page.getByRole('link', { name: /log ?in|sign ?in/i }).or(page.getByRole('button', { name: /log ?in|sign ?in/i })).first();
  const needsLogin = await pw.isVisible({ timeout: 4000 }).catch(() => false)
    || await loginBtn.isVisible({ timeout: 3000 }).catch(() => false)
    || await discord.isVisible({ timeout: 1000 }).catch(() => false);
  if (!needsLogin) return; // saved login worked
  await shot(page, '02-login-needed');
  // Discord sign-in can't be automated from a server (Discord asks to verify new locations),
  // so the agent runs on a saved Turbo login copied from your Chrome (Cookie-Editor export).
  if (env.turboStorageState) throw new TurboError('Your saved Turbo Search login has expired. In Chrome, open turbosearch.com (signed in), click Cookie-Editor → Export → JSON, and paste it into the TURBO_STORAGE_STATE secret (Update).');
  if (!env.turboEmail || !env.turboPassword) throw new TurboError('Turbo Search needs a saved login. In Chrome, open turbosearch.com (signed in), click Cookie-Editor → Export → JSON, and paste it into a TURBO_STORAGE_STATE secret.');
  if (!(await pw.isVisible({ timeout: 1000 }).catch(() => false))) await loginBtn.click().catch(() => {});
  await page.locator('input[type="email"], input[name*="email" i], input[autocomplete="username"]').first().fill(env.turboEmail);
  const pwField = page.locator('input[type="password"]').first();
  if (!(await pwField.isVisible({ timeout: 2000 }).catch(() => false))) {
    await page.getByRole('button', { name: /continue|next/i }).first().click(); // two-step login forms
  }
  await pwField.fill(env.turboPassword);
  await pwField.press('Enter');
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  await shot(page, '02-after-login');
  if (await page.locator('input[type="password"]').first().isVisible({ timeout: 2000 }).catch(() => false)) {
    throw new TurboError('Login did not go through (wrong password, captcha, or a code was requested). See debug/02-after-login.png.');
  }
  if (await page.getByText(/verification code|enter the code|captcha|verify you are human/i).first().isVisible({ timeout: 1500 }).catch(() => false)) {
    throw new TurboError('Turbo Search asked for a verification code or captcha, which a robot can\'t answer.');
  }
}

// Same React-props collector as the Chrome version, run inside the page.
const COLLECT = async () => {
  const getItems = () => {
    const out = new Map();
    for (const img of document.querySelectorAll('main img')) {
      let el = img;
      for (let i = 0; i < 10 && el; i++) {
        const k = Object.keys(el).find(k => k.startsWith('__reactFiber'));
        let got = false;
        if (k) { let f = el[k]; for (let j = 0; j < 8 && f; j++) { const p = f.memoizedProps; if (p && p.item && p.item.itemId) { out.set(p.item.itemId, p.item); got = true; break; } f = f.return; } }
        if (got) break; el = el.parentElement;
      }
    }
    return [...out.values()];
  };
  const all = new Map(); const sleep = ms => new Promise(r => setTimeout(r, ms));
  for (let p = 0; p < 60; p++) {
    for (const it of getItems()) all.set(it.itemId, it);
    const b = [...document.querySelectorAll('main button')].find(b => b.getAttribute('aria-label') === 'Next page');
    if (!b || b.disabled) break;
    b.click(); await sleep(1500);
  }
  for (const it of getItems()) all.set(it.itemId, it);
  return [...all.values()];
};

function todayPatterns(dateStr) {
  const d = new Date(dateStr + 'T12:00:00Z');
  const mon = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const month = d.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
  const day = d.getUTCDate(), m = d.getUTCMonth() + 1, y = d.getUTCFullYear();
  return [`${mon} ${day}`, `${month} ${day}`, `${m}/${day}/${y}`, `${m}/${day}/${String(y).slice(2)}`, dateStr, 'Today'];
}

// Home → Local AI tab → Home Depot.
async function gotoHomeDepot(page) {
  await page.getByText(/^local ai$/i).first().click({ timeout: 15000 });
  await page.waitForTimeout(2000); await dismissPopups(page);
  const hd = page.getByText(/^home depot$/i).first();
  if (await hd.isVisible({ timeout: 5000 }).catch(() => false)) {
    await hd.click();
    await page.waitForTimeout(2000); await dismissPopups(page);
  }
  await shot(page, '03-home-depot');
}

async function waitForItems(page) {
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  await page.locator('main img').first().waitFor({ timeout: 10 * 60 * 1000 });
  await page.waitForTimeout(4000);
}

async function openTodaysReport(page, dateStr) {
  // Main path: the big "Open today's report" button on the Home Depot page.
  const btn = page.getByRole('button', { name: /open today.?s report/i })
    .or(page.getByRole('link', { name: /open today.?s report/i })).first();
  if (await btn.isVisible({ timeout: 5000 }).catch(() => false)) {
    await btn.click();
    await waitForItems(page);
    return true;
  }
  // Fallback: a card in "Your reports" dated today.
  for (const pat of todayPatterns(dateStr)) {
    const card = page.locator('div, li').filter({ hasText: pat }).filter({ hasText: /open report/i }).last();
    if (await card.isVisible({ timeout: 800 }).catch(() => false)) {
      await card.getByText(/open report/i).first().click();
      await waitForItems(page);
      return true;
    }
  }
  return false;
}

// Runs a new report from the Home Depot page. Only ever confirms the
// "Yes, run my report" dialog — never plans, billing or checkout.
async function runNewReport(page) {
  await shot(page, '04-before-run');
  const run = page.getByRole('button', { name: /^(run( a)?( new)?( my)? report|run now|generate( report)?)$/i }).first();
  if (!(await run.isVisible({ timeout: 8000 }).catch(() => false))) {
    throw new TurboError('No report for today and no "Run report" button found (Turbo may say you can run one later). See debug/04-before-run.png.');
  }
  await run.click();
  await page.getByRole('button', { name: /yes, run my report/i }).first().click({ timeout: 15000 });
  await waitForItems(page);
}

export async function fetchReport({ dateStr, allowNew }) {
  const browser = await chromium.launch({ headless: true });
  const ctxOpts = { viewport: { width: 1400, height: 1000 }, timezoneId: 'America/Denver' };
  if (env.turboStorageState) ctxOpts.storageState = parseSavedLogin(env.turboStorageState);
  const context = await browser.newContext(ctxOpts);
  const page = await context.newPage();
  try {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 });
    await shot(page, '01-home');
    await signIn(page);
    await dismissPopups(page);
    await gotoHomeDepot(page);
    let usedNew = false;
    if (!(await openTodaysReport(page, dateStr))) {
      if (!allowNew) throw new TurboError('No report for today, and this week\'s budget of new reports is used up.');
      await runNewReport(page);
      usedNew = true;
    }
    await dismissPopups(page);
    await shot(page, '05-report');
    const items = await page.evaluate(COLLECT);
    if (!items.length) throw new TurboError('Opened the report but found 0 items (page layout may have changed). See debug/05-report.png.');
    return { items, usedNew };
  } catch (e) {
    await shot(page, '99-error');
    throw e;
  } finally {
    await browser.close();
  }
}
