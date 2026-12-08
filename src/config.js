// All settings in one place. Secrets come from GitHub Actions secrets (env vars).
export const TZ = 'America/Denver';
export const ZIP = '80210';

// Store names exactly as Turbo Search shows them.
export const TRACKED_STORES = [
  'Greenwood Village', 'Littleton', 'Denver Sw', 'Santa Fe',
  'Stapleton',          // her "Quebec" store
  'Glendale,CO', 'Bear Valley', 'Lakewood, CO', 'Lakewood-North',
];

export const MAX_REPORTS_PER_WEEK = 4;   // of the 7 Turbo allows
export const TOP_N_PREDICTIONS = 60;
export const CALIBRATION_SAMPLE = 20;    // random low-score rows, so the model learns from "no" cases too
export const RESOLVE_AFTER_DAYS = 8;   // so every prediction gets a full Mon–Tue drop cycle before it is judged
export const MIN_ROWS_TO_LEARN = 40;     // resolved rows needed before learned weights replace the starting ones

export const DATA_DIR = process.env.PENNY_DATA_DIR || new URL('../data/', import.meta.url).pathname;

export const env = {
  turboEmail: process.env.TURBO_EMAIL || '',
  turboPassword: process.env.TURBO_PASSWORD || '',
  turboStorageState: process.env.TURBO_STORAGE_STATE || '', // optional: saved login cookies (JSON)
  gmailUser: process.env.GMAIL_USER || '',
  gmailAppPassword: process.env.GMAIL_APP_PASSWORD || '',
  emailTo: process.env.EMAIL_TO || process.env.GMAIL_USER || '',
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramChat: process.env.TELEGRAM_CHAT_ID || '',
  allowNewReport: (process.env.ALLOW_NEW_REPORT || 'true') !== 'false',
};
