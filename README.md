# Penny agent

Runs on GitHub, no computer needed. Sun–Wed mornings it:

1. Signs into Turbo Search in a headless browser and opens today's Home Depot Local AI report (ZIP 80210), or runs one if none exists and fewer than 4 have been run this week.
2. Saves the full report to `data/snapshots/` (every run, forever, so new pattern ideas can be tested on old data).
3. Records every new penny in `data/pennies.csv` with the day and hour it was marked down.
4. Scores predictions that are 8+ days old (a full Mon–Tue drop cycle): **Pennied**, **Still clearance**, or **Gone**.
5. **Learns**: re-fits the scoring weights from all resolved predictions, and only switches to the learned weights if they beat the starting ones on the most recent outcomes. It also tracks its own hit rate by category and store, and whether an item has pennied before, and feeds those back into scores.
6. Adds the top 60 predictions at your 9 stores, plus 20 random low-score rows so it learns from the "no" cases too.
7. Writes a row to `data/agent_log.csv`, updates `data/patterns.json` (weekday / hour / store / category of pennies), and on Wednesdays checks for categories the model is mis-scoring.
8. Emails (and/or Telegrams) you a short summary. If a run fails, you get an email saying why.

## Files it keeps

| File | What's in it |
|---|---|
| `data/predictions.csv` | Every prediction and its outcome (same columns as the old Predictions tab, plus the signals behind each score) |
| `data/pennies.csv` | Every penny seen, with markdown weekday/hour |
| `data/agent_log.csv` | One row per run, with hit rates |
| `data/weights.json` | Current model weights and whether they're learned |
| `data/patterns.json` | When/where pennies land |
| `data/snapshots/*.json.gz` | Raw report per day |

## Setup (one time, about 10 minutes)

1. Create a **private** repo (e.g. `Rockinthemkicks/penny-agent`) and upload these files, keeping the `.github/workflows/penny.yml` path.
2. Repo → **Settings → Secrets and variables → Actions → New repository secret**:
   - `TURBO_EMAIL`, `TURBO_PASSWORD`: your Turbo Search login
   - `GMAIL_USER`, `GMAIL_APP_PASSWORD`: same Gmail + App Password as your forecast
   - `EMAIL_TO`: where the summary goes (defaults to `GMAIL_USER`)
   - Optional: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
3. **Actions** tab → *Penny agent* → **Run workflow** to test it now.
4. Optional, for on-time runs: GitHub's scheduler can be late. Add a cron-job.org job (like your forecast's) that POSTs to
   `https://api.github.com/repos/Rockinthemkicks/penny-agent/actions/workflows/penny.yml/dispatches`
   with body `{"ref":"main"}` and header `Authorization: Bearer <fine-grained token with Actions: write>`. Duplicate runs on the same day are skipped automatically.

## If a run fails

Open **Actions → the failed run → Artifacts → debug**. The screenshots show the exact page where it stopped (login form, a code prompt, a changed button). The Turbo steps were written without seeing the live site headlessly, so the first run or two may need a small selector fix in `src/turbo.js`.

If Turbo asks for a verification code or captcha on login, a password won't work. Instead, sign in once on a computer with Playwright and save the session as the `TURBO_STORAGE_STATE` secret:

```
npx playwright codegen --save-storage=turbo.json https://www.turbosearch.com
```

(sign in in the window that opens, close it, then paste the contents of `turbo.json` into the secret). Sessions expire eventually, and the failure email will tell you when to redo it.

## Settings

Stores, report budget, how many predictions to add: `src/config.js`.
Set repo variable `ALLOW_NEW_REPORT` to `false` (Settings → Secrets and variables → Actions → Variables) to never run new Turbo reports (only open ones that exist).

## Test without a browser

`npm run selftest` simulates 8 weeks of fake reports and checks that predictions resolve and the learner kicks in.
