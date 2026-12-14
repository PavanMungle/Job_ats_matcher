import type { BrowserContext } from 'playwright';
import { loadConfig } from './core/config.js';
import { launch } from './core/browser.js';
import { loadPlugins } from './plugins/index.js';
import { Runner } from './runner.js';
import { log } from './core/logger.js';
import { askLine } from './core/prompt.js';
import { writeMatchesReport } from './core/match.js';
import { NaukriScan } from './pages/NaukriScan.js';
import { writeTailoredResumes } from './core/tailor.js';
import { writeFullReport } from './core/fullreport.js';

const [cmd = 'help', ...flags] = process.argv.slice(2);
if (flags.includes('--verbose')) log.setLevel('debug');

/** Value of the last --name=value flag, or undefined. */
const flag = (name: string): string | undefined => [...flags].reverse().find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);

/** If the saved LinkedIn session is not logged in, wait for you to log in in this same window (the tool never types credentials). */
async function ensureLoggedIn(ctx: BrowserContext): Promise<void> {
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded' });
  const onFeed = () => /linkedin\.com\/(feed|jobs|in\/)/.test(page.url());
  if (onFeed()) return log.info('Already logged in to LinkedIn.');
  log.info('Not logged in to LinkedIn. Please log in in the browser window (incl. 2FA); the scan continues automatically (10 min limit).');
  await page.waitForURL(/linkedin\.com\/(feed|jobs|in\/)/, { timeout: 600_000 });
  log.info('Login detected, continuing.');
}

async function main() {
  if (cmd === 'login') {
    const ctx = await launch(false);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto('https://www.linkedin.com/login');
    log.info('Log in to LinkedIn yourself in the opened browser (including any 2FA). Close the window when done.');
    await new Promise<void>((r) => ctx.on('close', () => r()));
  } else if (cmd === 'login-naukri') {
    const ctx = await launch(false);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto('https://www.naukri.com/nlogin/login');
    log.info('Log in to Naukri yourself in the opened browser (password / OTP are yours to enter). Close the window when you are logged in.');
    await new Promise<void>((r) => ctx.on('close', () => r()));
  } else if (cmd === 'scan') {
    const cfg = loadConfig();
    // One-run overrides (config/config.json is not changed). Flags win; otherwise ask in the terminal (Enter keeps the saved value).
    const titles = flag('titles')?.split(',').map((s) => s.trim()).filter(Boolean);
    if (titles?.length) cfg.search.keywords = titles;
    const ask = !!process.stdin.isTTY && !flags.includes('--no-prompt');
    let win = flag('window');
    if (!win && ask) win = await askLine('Posted within? (e.g. 6h, 12h, 24h, 3d, week, month, any)', cfg.search.postedWithin);
    if (win && /^(any|week|month|\d+h|\d+d)$/i.test(win)) cfg.search.postedWithin = win.toLowerCase();
    else if (win) throw new Error(`Unknown window "${win}". Use any, week, month, or a number of hours/days like 6h, 12h, 48h, 3d.`);
    let locs = flag('location') ?? flag('locations');
    if (!locs && ask) locs = await askLine('Locations, comma-separated (e.g. Delhi, Bangalore, Noida)', cfg.search.locations.join(', '));
    const locList = locs?.split(',').map((s) => s.trim()).filter(Boolean);
    if (locList?.length) cfg.search.locations = locList;
    const site = flag('site') ?? 'all';
    if (!['linkedin', 'naukri', 'all'].includes(site)) throw new Error(`Unknown site "${site}". Use linkedin, naukri or all.`);
    const max = Number(flag('max')) || cfg.limits.maxMatchesPerRun;
    log.info(`Scan settings: window=${cfg.search.postedWithin}  locations=${cfg.search.locations.join(' | ')}  titles=${cfg.search.keywords.length}  site=${site}  max=${max} matches per site (read-only, never applies)`);
    const ctx = await launch(flags.includes('--headless'));
    try {
      // Naukri first, then LinkedIn, in the same browser window
      if (site !== 'linkedin') await new NaukriScan(ctx, cfg, loadPlugins(cfg), max).run();
      if (site !== 'naukri') {
        await ensureLoggedIn(ctx);
        await new Runner(ctx, cfg, loadPlugins(cfg), max).run();
      }
    } finally {
      await ctx.close();
      // keep the reports current after every scan (also after an error)
      writeMatchesReport();
      writeFullReport();
    }
  } else if (cmd === 'resumes') {
    const cfg = loadConfig();
    const min = Number(flag('min')) || 0;
    const done = await writeTailoredResumes(cfg.match.alsoUsed, min);
    writeFullReport();
    console.log(`\n${done.length} tailored resume(s) in resume/tailored/`);
    done.forEach((d) => console.log(`  ${d.covered}/${d.total} skills | ${d.job.title} @ ${d.job.company} | ${d.job.url}`));
  } else if (cmd === 'report') {
    writeMatchesReport();
    writeFullReport();
  } else {
    console.log(`Usage (see README.md):
  npm run login            log in to LinkedIn yourself (once)
  npm run login:naukri     log in to Naukri yourself (once)
  npm run scan [-- --window=3d --location="Pune,Delhi" --titles="SDET,QA Engineer" --site=linkedin|naukri --max=25 --no-prompt]
  npm run resumes [-- --min=60]
  npm run report`);
  }
}
main().catch((e) => { log.error(e.message); process.exit(1); });
