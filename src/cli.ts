import type { BrowserContext } from 'playwright';
import { loadConfig } from './core/config.js';
import { launch } from './core/browser.js';
import { loadPlugins } from './plugins/index.js';
import { Runner } from './runner.js';
import { Store } from './core/store.js';
import { AnswerResolver, QuestionBank } from './core/answers.js';
import { log } from './core/logger.js';
import { askLine } from './core/prompt.js';
import { writeMatchesReport } from './core/match.js';
import { NaukriScan } from './pages/NaukriScan.js';
import { writeTailoredResumes } from './core/tailor.js';
import { writeFullReport } from './core/fullreport.js';
import { sendMail } from './core/notify.js';
import { writeJobsReport, writeQuestionsReport } from './core/report.js';

const [cmd = 'help', ...flags] = process.argv.slice(2);
if (flags.includes('--verbose')) log.setLevel('debug');

/** Login is a pre-step of `apply`: if the saved session is not logged in, wait for a manual login in this same window. */
async function ensureLoggedIn(ctx: BrowserContext): Promise<void> {
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded' });
  const onFeed = () => /linkedin\.com\/(feed|jobs|in\/)/.test(page.url());
  if (onFeed()) return log.info('Already logged in.');
  log.info('Not logged in. Please log in in the browser window (incl. 2FA); the run continues automatically (10 min limit).');
  await page.waitForURL(/linkedin\.com\/(feed|jobs|in\/)/, { timeout: 600_000 });
  log.info('Login detected, continuing.');
}

async function main() {
  if (cmd === 'login') {
    const ctx = await launch(false);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto('https://www.linkedin.com/login');
    log.info('Log in manually in the opened browser (including any 2FA). Close the window when done.');
    await new Promise<void>((r) => ctx.on('close', () => r()));
  } else if (cmd === 'login-naukri') {
    const ctx = await launch(false);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto('https://www.naukri.com/nlogin/login');
    log.info('Log in to Naukri yourself in the opened browser (password / OTP are yours to enter). Close the window when you are logged in.');
    await new Promise<void>((r) => ctx.on('close', () => r()));
  } else if (cmd === 'apply' || cmd === 'scan') {
    const cfg = loadConfig();
    // one-run overrides (the saved config is not changed): --titles="A,B" --window=any|24h|week|month
    const titles = [...flags].reverse().find((f) => f.startsWith('--titles='))?.slice(9).split(',').map((s) => s.trim()).filter(Boolean);
    if (titles?.length) cfg.search.keywords = titles;
    // Run-time details: flags win; otherwise ask in the terminal (Enter keeps the saved value); no terminal -> saved value.
    const interactiveTty = !!process.stdin.isTTY && !flags.includes('--no-prompt');
    let win = [...flags].reverse().find((f) => f.startsWith('--window='))?.slice(9);
    if (!win && interactiveTty) win = await askLine('Posted within? (e.g. 6h, 12h, 24h, 3d, week, month, any)', cfg.search.postedWithin);
    if (win && /^(any|week|month|\d+h|\d+d)$/i.test(win)) cfg.search.postedWithin = win.toLowerCase();
    else if (win) throw new Error(`Unknown window "${win}". Use any, week, month, or a number of hours/days like 6h, 12h, 48h, 3d.`);
    let locs = [...flags].reverse().find((f) => f.startsWith('--location=') || f.startsWith('--locations='))?.split('=').slice(1).join('=');
    if (!locs && interactiveTty) locs = await askLine('Locations, comma-separated (e.g. Delhi, Bangalore, Noida)', cfg.search.locations.join(', '));
    const locList = locs?.split(',').map((s) => s.trim()).filter(Boolean);
    if (locList?.length) cfg.search.locations = locList;
    // LIVE is the default (submits applications). --dry fills the forms but never submits; --harvest never submits either.
    const scan = cmd === 'scan';
    const liveRun = !scan && !flags.includes('--dry') && !flags.includes('--harvest');
    log.info(`Run settings: window=${cfg.search.postedWithin}  locations=${cfg.search.locations.join(' | ')}  titles=${cfg.search.keywords.length}  mode=${scan ? 'SCAN (report only, never applies)' : liveRun ? 'LIVE' : 'dry run'}`);
    if (flags.includes('--ask-file')) process.env.ASK_FILE = '1';
    const site = [...flags].reverse().find((f) => f.startsWith('--site='))?.slice(7) ?? 'all'; // linkedin | naukri | all (scan only)
    const ctx = await launch(flags.includes('--headless'));
    try {
      if (scan && site !== 'linkedin') {
        const mx = Number([...flags].reverse().find((f) => f.startsWith('--max='))?.slice(6)) || cfg.limits.maxApplicationsPerRun;
        await new NaukriScan(ctx, cfg, loadPlugins(cfg), mx).run();
      }
      if (scan && site === 'naukri') return;
      await ensureLoggedIn(ctx);
      await new Runner(ctx, cfg, loadPlugins(cfg), { scan, live: liveRun, harvest: flags.includes('--harvest'), interactive: flags.includes('--ask') || flags.includes('--ask-file') || (!!process.stdin.isTTY && !flags.includes('--no-ask') && !flags.includes('--headless')), max: Number([...flags].reverse().find((f) => f.startsWith('--max='))?.slice(6)) || undefined }).run();
    } finally {
      await ctx.close();
      if (scan) { writeMatchesReport(); writeFullReport(); }
      else { writeJobsReport();
      writeQuestionsReport(); } // keep the Excel report current after every run (also after an error or Ctrl+C-free stop)
    }
  } else if (cmd === 'resumes') {
    const cfg = loadConfig();
    const min = Number([...flags].reverse().find((f) => f.startsWith('--min='))?.slice(6)) || 0;
    const done = await writeTailoredResumes(cfg.match.alsoUsed, min);
    writeFullReport();
    console.log(`\n${done.length} tailored resume(s) in resume/tailored/`);
    done.forEach((d) => console.log(`  ${d.covered}/${d.total} skills | ${d.job.title} @ ${d.job.company} | ${d.job.url}`));
  } else if (cmd === 'test-mail') {
    const n = loadConfig().notify;
    const pass = n.pass || process.env.NOTIFY_SMTP_PASS || '';
    if (!n.smtpHost || !n.to) throw new Error('Set notify.smtpHost and notify.to in config/config.json first.');
    if (n.user && !pass) throw new Error('No password: put the app password in notify.pass (config/config.json) or set the NOTIFY_SMTP_PASS environment variable.');
    log.info('Sending a test email via ' + n.smtpHost + ':' + n.smtpPort + ' ...');
    await sendMail({ host: n.smtpHost, port: n.smtpPort, secure: n.secure, user: n.user, pass, from: n.from || n.user || n.to, to: n.to }, 'Company-site apply bot - test email', 'If you can read this, the reminder emails from the Company-site apply bot work.');
    log.ok('Test email sent. Check the inbox (and spam folder) of ' + n.to);
  } else if (cmd === 'report') {
    const bank = new QuestionBank();
    const resolver = new AnswerResolver(loadConfig().answers, bank);
    const qs = Object.values(bank.entries);
    const open = qs.filter((q) => resolver.resolve(q.question) === null);
    console.log(`Question bank: ${qs.length} questions, ${qs.length - open.length} answered (bank or rules)`);
    open.forEach((q) => console.log(`  UNANSWERED (${q.type}, seen ${q.seen}x): ${q.question}`));
    const rows = new Store().all();
    const by: Record<string, number> = {};
    rows.forEach((r) => (by[r.outcome] = (by[r.outcome] ?? 0) + 1));
    console.log(by);
    writeJobsReport(); writeQuestionsReport(); writeMatchesReport(); writeFullReport();
    rows.filter((r) => r.outcome === 'skipped' && r.reason?.startsWith('no answer rule'))
      .forEach((r) => console.log(`NEEDS RULE: ${r.reason}`));
  } else {
    console.log('Usage: npm run apply [-- --ask --titles="A,B" --window=<N>h|<N>d|week|month|any --location="Delhi,Bangalore,Noida"] | scan [same options] (reads descriptions, lists matching jobs, never applies) | harvest | report   (see README.md)');
  }
}
main().catch((e) => { log.error(e.message); process.exit(1); });


