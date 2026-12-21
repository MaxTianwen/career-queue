English | [简体中文](README.zh-CN.md)

# Career Queue

A local-first workspace for Canadian co-op and internship applications. It finds and filters public postings, merges in school postings you import yourself, helps prepare fact-checked materials, and records every application and what happened next. **It never submits an application for you.**

Stack: plain Node.js HTTP server, vanilla JavaScript/HTML/CSS, SQLite (`node:sqlite`), Python for document handling, and a browser extension. No React or Express, and no paid model API.

## Run

Requires Node.js 22.13+. From the project folder:

```sh
npm run start:v2
```

Open `http://127.0.0.1:4322/`. Create a local account with `npm run admin:v2`. If the background service is already running, just open the page. Since 3.0.0 the old v1 dashboard (port 4317) has been removed; this workspace is the only interface.

The running service backs up the database once a day into `private/v2-backups/` and keeps the newest seven automatic backups; manual backups from `npm run backup:v2` are never removed. The administrator panel shows the latest backup time.

The interface follows the system light or dark setting. Colors come from one set of CSS variables at the top of `web/v2/editorial.css`, with a dark-mode override block at the end.

Document parsing, generation, preview and the full integration tests need Python. Set `python` to the absolute path of an installed Python in the private file `private/v2-local/runtime.json`, for example `{"python":"C:/path/to/python.exe"}`. Install its packages with `python -m pip install -r scripts/requirements-test.txt`. Local Word generation and re-layout need Microsoft Word. The full test suite also covers the older document flow, which reads the same `python` field from `private/resume-templates/templates.json`. Neither file is committed; keep any other fields already in them.

## Features

**Discover postings**
- A refresh reads the public internship index plus about 260 employer job boards it links to (Workday, Greenhouse, Lever, Ashby). Sources are merged and de-duplicated, and failures are recorded.
- Current scope: postings that start in Summer or Fall 2027. Winter-only postings are hidden; postings that don't state a start term stay, marked for review.
- Filter by country (Canada by default), category (CS / Data & business analytics / Hardware & embedded), term, duration, posting date and location, in card or table view.
- Unknown facts stay unknown. Location or vague wording is never read as work authorization. Explicit citizenship or status requirements are excluded by account rules, with the source text kept as evidence.

**School postings**
- School postings are stored by school posting ID and merged with public postings when employer and title match.
- An explicit "Application Submitted" in the school portal becomes application history and leaves the to-apply list. Unknown dates stay blank, and it is not taken to mean the employer site was also used.

**Application records**
- Each application records company, title, official posting link, location, term, salary (when given) and the date applied.
- Track progress such as OA, interview, offer or rejection; after 30 days without news the record asks you to follow up.
- School-portal, employer-site and LinkedIn Easy Apply applications are recorded separately. Add a LinkedIn posting by hand with its link and it is tracked as LinkedIn Easy Apply; nothing is read from LinkedIn automatically.
- View records as cards, a table or a board (submitted / OA / interview / offer / ended). Dragging a card to OA, interview or offer records that stage for today. A "本周要做" (this week) panel lists deadlines in the next seven days, overdue ones first, plus applications waiting for a follow-up.
- Export everything to Excel (`.xlsx`): a "申请记录" (applications) sheet and a "进展时间线" (progress timeline) sheet.
- Optional one-way sync to Notion (administrator only): "同步到 Notion" creates or updates one Notion row per application, keyed by the local record. Only changed rows are pushed, and a record deleted locally has its Notion row moved to the Notion trash. Nothing is read back from Notion; the local database stays the source of truth. Setup: create a Notion integration, create an empty database and share it with the integration, then set `NOTION_TOKEN` and `NOTION_APPLICATIONS_DATABASE_ID` in `.env` (see `.env.example`). Missing columns are added on the first sync. Set `NOTION_AUTO_SYNC=1` to have the service push changed records every 10 minutes; off by default.

**Materials and files**
- Upload a resume under My Files, choose "设为基准简历" (set as baseline), check the extracted text, then enable it as the CS or Data baseline. Each posting is scored against the baseline that matches its duties.
- Prepare a resume, cover letter or application answers for a chosen posting. Prepared is not submitted; you confirm the final submission yourself.
- Deleted files go to a trash bin where they can be restored or permanently deleted. Files still used by application materials or submission history cannot be permanently deleted, so that history stays readable.
- Each account holds up to 20 files and 20 MB in total, trash included.

## Offline batch materials

1. Pick 1–5 postings in the discovery list plus a general cover letter in Word. Before export you can read the exact job description text that will be exported, its source link and fetch status; postings without description text can't be exported.
2. Download the task ZIP and work on it with any external AI or editing tool you choose. This is an offline exchange you run yourself; the app sends nothing out.
3. Upload the returned ZIP, review the check results for each posting, and choose which to import. A problem with one posting affects only that posting; packages containing macros, scripts or unsafe paths are rejected whole. Imported results still need your review and are not recorded as applications.

The import checks that each PDF is one page and renders, and that Word and PDF word order match. It does not prove the final layout, factual accuracy, eligibility or ATS results.

## Browser extension

Extension **0.3.0** reads the school posting detail page you have open. The result is previewed in the workspace and imported only after you confirm; it never opens pages or applies on its own. See the [extension guide](browser-extension/README.md).

## Testing

```sh
npm run test:serial
```

Current local full serial run: 1124 tests, 1120 pass, 0 fail, 4 skipped (real Word tests not enabled). GitHub Actions runs the same regression suite on Node 22 and 24 and skips Word-only tests on Linux. The UI scripts `scripts/test-*-ui.mjs` need Microsoft Edge on the local machine and run with isolated synthetic accounts.

To include real Word/PDF checks on Windows with Microsoft Word installed:

```powershell
$env:CQ_V2_TEST_PYTHON='C:\path\to\python.exe'
$env:CQ_V2_TEST_WORD='1'
npm run test:serial
```

There is no separate lint or typecheck command: run `node --check` on changed JS/MJS files and `git diff --check`. Network, Word, real-portal and simulated test results are reported separately.

## Data and safety

- `private/`, `output/`, `.env`, databases, school diagnostic exports, resumes and cover letters, and runtime backups are private to the local machine and never committed.
- Public docs contain no real school posting IDs, personal eligibility or contact details, application counts, raw school text or user folders. `SCHOOL-*` is a redaction label in docs, not a real ID.
- Before committing, check `git diff --cached` and `git diff --cached --name-only`. `.gitignore` does not remove files that are already tracked or in history.
- If a credential may have leaked, the owner revokes or rotates it first. See `.env.example` for settings; never put credentials in code or logs.
- Materials never invent experience, and the app makes no claims about ATS pass rates it hasn't verified.

## More docs

Detailed docs are in Chinese.

- [Current workflow](docs/current-workflow.md)
- [Changelog](CHANGELOG.md): changes by version since 2.11.
- [Historical documents](docs/archive/): v1/v2 roadmaps, specs and release verification notes, kept for reference.
