English | [简体中文](README.zh-CN.md)

# Career Queue

A local-first workspace for Canadian co-op and internship applications. It finds and filters public postings, merges in school postings you import yourself, scores postings against your baseline resume, and records every application (including the resume and cover letter file names sent) and what happened next. Resumes and cover letters are tailored outside the app (for example with Claude); the app does not generate materials. **It never submits an application for you.**

Stack: plain Node.js HTTP server, vanilla JavaScript/HTML/CSS, SQLite (`node:sqlite`), and Python for document handling. No React or Express, and no paid model API.

## Run

Requires Node.js 22.13+. From the project folder:

```sh
npm run start:v2
```

Open `http://127.0.0.1:4322/`. Create a local account with `npm run admin:v2`; the page has no sign-up. Use `npm run recover:v2` if you forget the password. If the background service is already running, just open the page. Since 3.0.0 the old v1 dashboard (port 4317) has been removed; this workspace is the only interface.

The running service backs up the database once a day into `private/v2-backups/` and keeps the newest seven automatic backups; manual backups from `npm run backup:v2` are never removed. The administrator panel shows the latest backup time.

The interface follows the system light or dark setting. Colors come from one set of CSS variables at the top of `web/v2/style.css`, with a dark-mode override block at the end.

Resume text extraction, file preview and the full integration tests need Python. Set `python` to the absolute path of an installed Python in the private file `private/v2-local/runtime.json`, for example `{"python":"C:/path/to/python.exe"}`. Install its packages with `python -m pip install -r scripts/requirements-test.txt`. The file is not committed; keep any other fields already in it.

## Features

**Discover postings**
- A refresh reads the public internship index plus about 260 employer job boards it links to (Workday, Greenhouse, Lever, Ashby). Sources are merged and de-duplicated, and failures are recorded.
- Current scope: postings that start in Summer or Fall 2027. Winter-only postings are hidden; postings that don't state a start term stay, marked for review.
- One posting list with three views: all, saved and hidden (全部 / 已保存 / 已隐藏). Postings you add by hand are included; submitted ones stay under saved with a mark.
- Filter by country (Canada by default), category (CS / Data & business analytics / Hardware & embedded), term, duration, posting date, deadline and location; sort by posting date, match score or deadline; or show only the postings you have not looked at yet. Card and table views.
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

**Applying**
- "复制给 Claude" (copy for Claude) on a posting card or the posting page copies the company, title, link and full job description, so you can tailor a resume and cover letter outside the app and apply.
- After applying, "已投递？" on a posting card or "记录已投递" (record application) on the posting page takes the channel, date and the file names of the resume and cover letter you sent (type them or use "选择文件" to fill the name in). Only names are stored; files are not uploaded. The names appear in the records, the Excel export and Notion (Resume / Cover letter columns).
- Records can be corrected or withdrawn if marked by mistake; earlier values stay in the change history.

**Baseline resume and files**
- The baseline resume is only used for scoring: upload it under My Files, choose "设为基准简历" (set as baseline), check the extracted text, then enable it as the CS or Data baseline. Each posting is scored against the baseline that matches its duties; when the duties are mixed or unclear, both baselines are scored and the higher one is shown. Requirements the posting calls preferred or a plus count half. Scores based on very few recognised requirements are marked 依据不足 (not enough to go on).
- Deleted files go to a trash bin where they can be restored or permanently deleted. Files still referenced by history cannot be permanently deleted, so that history stays readable.
- Each account holds up to 20 files and 20 MB in total, trash included.

## Testing

```sh
npm run test:serial
```

Current local results are listed in the changelog. GitHub Actions runs the same regression suite on Node 22 and 24. The UI scripts `scripts/test-*-ui.mjs` need Microsoft Edge on the local machine and run with isolated synthetic accounts.

There is no separate lint or typecheck command: run `node --check` on changed JS/MJS files and `git diff --check`. Network, real-portal and simulated test results are reported separately.

## Data and safety

- `private/`, `output/`, `.env`, databases, school diagnostic exports, resumes and cover letters, and runtime backups are private to the local machine and never committed.
- Public docs contain no real school posting IDs, personal eligibility or contact details, application counts, raw school text or user folders. `SCHOOL-*` is a redaction label in docs, not a real ID.
- Before committing, check `git diff --cached` and `git diff --cached --name-only`. `.gitignore` does not remove files that are already tracked or in history.
- If a credential may have leaked, the owner revokes or rotates it first. See `.env.example` for settings; never put credentials in code or logs.

## More docs

Detailed docs are in Chinese.

- [Architecture](docs/architecture.md): modules, main data flows, tables and design reasons.
- [Current workflow](docs/current-workflow.md)
- [Changelog](CHANGELOG.md): changes by version since 2.11.
- [Historical documents](docs/archive/): v1/v2 roadmaps, specs and release verification notes, kept for reference.
