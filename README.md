# Job ATS matcher (Playwright + TypeScript)

Reads job descriptions on **LinkedIn** and **Naukri**, keeps only jobs whose button says *Apply on company website* (LinkedIn) / *Apply on company site* (Naukri), scores each one against your resume like an ATS does, and writes one report with a link to every job. It can also build a tailored resume PDF per job.

**It never applies to anything.** You open the link and apply yourself. No AI or API is used while it runs: matching is keyword scoring and resumes come from a template.

## Setup (once)
1. Install Node.js 20+ and VS Code.
2. In this folder: `npm ci`, then `npx playwright install chromium`.
3. Copy `config/config.example.json` to `config/config.json` and edit it (titles, locations, experience years, `match.resumeSkills`, `match.alsoUsed`). If the file is missing the first run creates it from the example.
4. Copy `resume/profile.example.json` to `resume/profile.json` and fill in your real resume content (used only for tailored resumes).
5. Log in once. A browser window opens; you log in yourself (password / OTP are never typed by the bot):
   - `npm run login` for LinkedIn
   - `npm run login:naukri` for Naukri

## Commands
| Command | What it does |
|---|---|
| `npm run scan` | Read LinkedIn and Naukri, keep company-website jobs, score them, update the reports |
| `npm run scan -- --window=3d --max=25` | Posted within 6h, 24h, 3d, week, month or any; stop after 25 matches |
| `npm run scan -- --site=naukri` | One site only (`linkedin` or `naukri`) |
| `npm run scan -- --location="Bengaluru,Pune"` | Other locations (default India) |
| `npm run scan -- --titles="SDET,QA Engineer"` | Other job titles for this run |
| `npm run resumes` | One tailored resume PDF per shortlisted job in `resume/tailored/` |
| `npm run full-report` | Rebuild the report page and Excel file |
| `npm test` / `npm run typecheck` | Self-checks |

## Output
- `data/job-report.html`: ranked jobs, ATS score, skills you have / are missing, links, tailored resume links, why jobs were skipped
- `data/job-matches.xlsx`: the same list in Excel
- `resume/tailored/*.pdf`: tailored resumes
- `data/matches.json`: every job already read, so later scans only read new ones

## How scoring works
ATS score = share of the skills a job description asks for that are in your resume (`match.resumeSkills`, vocabulary in `src/core/ats.ts`). Jobs are first filtered by title keywords, your experience years, and a company blocklist (`filters` in `config/config.json`).
`match.alsoUsed` lists skills you have really used that are not on your base resume. Tailored resumes show the ones a job asks for under "Additional Tools & Technologies" and "Technologies". Only list skills you can discuss in an interview.

## Good to know
- LinkedIn and Naukri are read one after the other (Naukri first), in one browser window.
- If a site shows a login, CAPTCHA or access-denied page the scan waits for you or stops; it never works around it.
- Reading sites automatically may be against their terms of use. Keep it slow and personal.
- Your logins live in `.browser-profile`. Your answers, config, `.env`, resume and `data/` are git-ignored: never upload them.

## Uploading to GitHub
Use a **private** repository. Upload `src/`, `config/config.example.json`, `resume/profile.example.json`, `resume/.gitkeep`, `data/.gitkeep`, `package.json`, `package-lock.json`, `tsconfig.json`, `.gitignore`, `.env.example`, `README.md`. The web uploader ignores `.gitignore`, so pick files by hand and never upload `config/config.json`, `config/answers.json`, `.env`, `.browser-profile`, `node_modules`, `data/`, or anything in `resume/` except the example.
