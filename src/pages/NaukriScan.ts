import type { BrowserContext, Page } from 'playwright';
import type { Config } from '../core/config.js';
import { log } from '../core/logger.js';
import { MatchStore, analyze, appliedElsewhere } from '../core/match.js';
import { humanDelay, sleep } from '../core/throttle.js';
import type { Job, Plugin } from '../core/types.js';

const days = (w: string): number => (/^(\d+)h$/i.test(w) ? 1 : /^(\d+)d$/i.test(w) ? Number(w.slice(0, -1)) : w === 'week' ? 7 : w === 'month' ? 30 : 0);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

interface Card { id: string; url: string; title: string; company: string; location: string; exp: string }

/**
 * Naukri: read-only scan. Reads each job page, keeps ONLY jobs whose button says "Apply on company site",
 * scores them against your resume (ATS) and records them next to the LinkedIn matches. It never applies and never logs in.
 * It stops (never works around) if Naukri shows an access-denied / verification page.
 */
export class NaukriScan {
  private matches = new MatchStore();
  private seen = new Set<string>();
  found = 0;
  constructor(private ctx: BrowserContext, private cfg: Config, private plugins: Plugin[], private max: number) {}

  private async blocked(page: Page): Promise<boolean> {
    const t = `${await page.title().catch(() => '')} ${(await page.locator('body').innerText({ timeout: 3000 }).catch(() => '')).slice(0, 400)}`;
    return /access denied|are you a robot|captcha|verify you are human|unusual traffic/i.test(t);
  }

  private async cards(page: Page): Promise<Card[]> {
    return (await page.evaluate(`(() => Array.from(document.querySelectorAll('.srp-jobtuple-wrapper')).map(function (c) {
      var a = c.querySelector('a.title'); if (!a) return null;
      var co = c.querySelector('a.comp-name'); var ex = c.querySelector('.expwdth'); var lo = c.querySelector('.locWdth');
      var m = (a.href || '').match(/(\\d{9,})(?:\\?|$)/);
      return { id: m ? 'nk-' + m[1] : '', url: a.href.split('?')[0], title: (a.innerText || '').trim(), company: co ? co.innerText.trim() : '', location: lo ? lo.innerText.trim() : '', exp: ex ? ex.innerText.trim() : '' };
    }).filter(Boolean))()`).catch(() => [])) as Card[];
  }

  /** Naukri shows different buttons to logged-out visitors, so the scan only works when you are logged in. Never types credentials: waits for you to log in. */
  private async loggedIn(page: Page): Promise<boolean> {
    await page.goto('https://www.naukri.com/mnjuser/homepage', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(3500);
    const u = page.url();
    if (/nlogin|login\.naukri|\/login/i.test(u)) return false;
    return /mnjuser/i.test(u);
  }

  private async ensureLoggedIn(page: Page): Promise<boolean> {
    if (await this.loggedIn(page)) { log.info('[naukri] Already logged in to Naukri.'); return true; }
    await page.goto('https://www.naukri.com/nlogin/login', { waitUntil: 'domcontentloaded' }).catch(() => {});
    log.warn('[naukri] NOT logged in to Naukri. Log in yourself in the browser window (password / OTP are yours to enter). Waiting up to 10 minutes...');
    for (let i = 0; i < 120; i++) {
      await sleep(5000);
      if (page.isClosed()) return false;
      if (/mnjuser/i.test(page.url()) && !/login/i.test(page.url())) { log.info('[naukri] Login detected, continuing.'); return true; }
    }
    log.warn('[naukri] No login within 10 minutes - skipping Naukri (results would be wrong when logged out).');
    return false;
  }

  async run(): Promise<void> {
    const page = await this.ctx.newPage();
    if (!(await this.ensureLoggedIn(page))) { await page.close().catch(() => {}); return; }
    const age = days(this.cfg.search.postedWithin);
    log.info(`[naukri] SCAN (read-only, company-site jobs only), posted within ${age || 'any'} day(s)`);
    try {
      for (const kw of this.cfg.search.keywords) {
        for (const loc of this.cfg.search.locations) {
          for (let p = 1; p <= this.cfg.search.maxPagesPerSearch; p++) {
            if (this.found >= this.max) return void log.info('[naukri] limit reached.');
            const q = new URLSearchParams({ experience: String(this.cfg.experience.years) });
            if (age) q.set('jobAge', String(age));
            const url = `https://www.naukri.com/${slug(kw)}-jobs-in-${slug(loc)}${p > 1 ? `-${p}` : ''}?${q}`;
            log.info(`[naukri] Searching "${kw}" in ${loc} (page ${p})`);
            await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {});
            await page.waitForTimeout(3500);
            if (await this.blocked(page)) return void log.warn('[naukri] Naukri is asking for verification / blocked the page - stopping (not bypassed).');
            const cards = await this.cards(page);
            if (!cards.length) break;
            for (const c of cards) {
              if (this.found >= this.max) break;
              if (!c.id || this.matches.has(c.id) || this.seen.has(c.id)) continue;
              this.seen.add(c.id);
              await this.one(page, c);
              await humanDelay(this.cfg.limits.minDelayMs, this.cfg.limits.maxDelayMs);
              // the results page is left behind by one(); come back is not needed - each page is a fresh goto
            }
          }
        }
      }
    } finally {
      await page.close().catch(() => {});
    }
  }

  private async one(page: Page, c: Card): Promise<void> {
    const base = { id: c.id, at: new Date().toISOString(), title: c.title, company: c.company, location: c.location, url: c.url, source: 'Naukri' };
    await page.goto(c.url, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(2500);
    if (await this.blocked(page)) { log.warn('[naukri] blocked page - skipping'); return; }
    const external = await page.locator('#company-site-button, button:has-text("Apply on company site"), a:has-text("Apply on company site")').first().isVisible().catch(() => false);
    if (!external) {
      this.matches.save({ ...base, verdict: 'skip', reason: 'Naukri apply (not a company-website job)' });
      log.info(`[naukri] SKIP ${c.title} @ ${c.company} - Naukri apply`);
      return;
    }
    const desc = (await page.locator('[class*="dang-inner-html"]').first().innerText({ timeout: 3000 }).catch(() => '')) || '';
    const job: Job = { id: c.id, title: c.title, company: c.company, location: c.location, url: c.url, description: `Experience: ${c.exp}\n${desc}`, header: `${c.exp} ${c.location}` };
    for (const pl of this.plugins) {
      const reason = await pl.filterJob?.(job);
      if (reason) { this.matches.save({ ...base, verdict: 'skip', reason: `${pl.name}: ${reason}` }); log.info(`[naukri] SKIP ${c.title} @ ${c.company} - ${pl.name}: ${reason}`); return; }
    }
    if (appliedElsewhere().has(c.id)) return;
    const a = analyze(job, this.cfg.match.resumeSkills);
    this.matches.save({ ...base, verdict: 'match', applyType: 'Company website', experience: a.experience || c.exp, pay: a.pay, skills: a.skills, missing: a.missing, score: a.score });
    this.found++;
    log.ok(`[naukri] MATCH ${c.title} @ ${c.company} (Company website, ${c.exp}) ATS ${a.score}%  missing: ${a.missing.join(', ') || '-'}`);
    log.info(`    ${c.url}`);
  }
}
