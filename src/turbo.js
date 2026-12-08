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
  if (!(await pw.isVisible({ timeout: 4000 }).catch(() => false))) {
    const login = page.getByRole('link', { name: /log ?in|sign ?in/i }).or(page.getByRole('button', { name: /log ?in|sign ?in/i })).first();
    if (!(await login.isVisible({ timeout: 3000 }).catch(() => false))) return; // already signed in
    await login.click();
  }
  if (!env.turboEmail || !env.turboPassword) throw new TurboError('Turbo Search asked for a login, but TURBO_EMAIL / TURBO_PASSWORD secrets are not set.');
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

async function openTodaysReport(page, dateStr) {
  const yours = page.getByText(/your reports/i).first();
  if (await yours.isVisible({ timeout: 5000 }).catch(() => false)) {
    await yours.click().catch(() => {});
    await page.waitForTimeout(2000);
  }
  for (const pat of todayPatterns(dateStr)) {
    const card = page.locator('a, button, [role="link"], li, div').filter({ hasText: /home depot/i }).filter({ hasText: pat }).last();
    if (await card.isVisible({ timeout: 1000 }).catch(() => false)) {
      await card.click();
      await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
      return true;
    }
  }
  return false;
}

async function runNewReport(page) {
  await page.goto(BASE, { waitUntil: 'networkidle' }).catch(() => {});
  await dismissPopups(page);
  await page.getByText(/local ai/i).first().click({ timeout: 15000 });
  await page.waitForTimeout(1500); await dismissPopups(page);
  await page.getByText(/^home depot$/i).first().click({ timeout: 15000 });
  await page.waitForTimeout(1500); await dismissPopups(page);
  await shot(page, '04-before-run');
  const run = page.getByRole('button', { name: /run.*report|generate|run/i }).first();
  await run.click({ timeout: 15000 });
  // Only ever confirm this one dialog. Never plans, billing or checkout.
  const yes = page.getByRole('button', { name: /yes, run my report/i }).first();
  await yes.click({ timeout: 15000 });
  // Reports can take a while to build.
  await page.locator('main img').first().waitFor({ timeout: 10 * 60 * 1000 });
  await page.waitForTimeout(5000);
}

export async function fetchReport({ dateStr, allowNew }) {
  const browser = await chromium.launch({ headless: true });
  const ctxOpts = { viewport: { width: 1400, height: 1000 }, timezoneId: 'America/Denver' };
  if (env.turboStorageState) ctxOpts.storageState = JSON.parse(env.turboStorageState);
  const context = await browser.newContext(ctxOpts);
  const page = await context.newPage();
  try {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 });
    await shot(page, '01-home');
    await signIn(page);
    await dismissPopups(page);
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
