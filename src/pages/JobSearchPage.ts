import { log } from '../core/logger.js';
import type { Page } from 'playwright';
import { S } from './selectors.js';
import type { Config } from '../core/config.js';
import type { Job } from '../core/types.js';
import { humanDelay } from '../core/throttle.js';

const TPR: Record<string, string> = { week: 'r604800', month: 'r2592000', any: '' };
/** LinkedIn's f_TPR is "r<seconds>", so any number of hours/days works (6h, 12h, 36h, 3d...). */
function tprFor(w: string): string {
  const k = w.toLowerCase();
  if (k in TPR) return TPR[k];
  const m = k.match(/^(\d+)([hd])$/);
  return m ? `r${Number(m[1]) * (m[2] === 'h' ? 3600 : 86400)}` : '';
}

const GEO_IDS: Record<string, string> = { india: '102713980' };

export class SecurityCheckpointError extends Error {}

export class JobSearchPage {
  constructor(private page: Page, private cfg: Config) {}

  private geoCache = new Map<string, string | null>();
  private static ALIAS: Record<string, string> = { bangalore: 'bengaluru', gurgaon: 'gurugram', bombay: 'mumbai', madras: 'chennai', calcutta: 'kolkata' };

  /** LinkedIn ignores free-text locations on the new results page, so look up the numeric geoId the way its location box does. */
  async geoId(location: string): Promise<string | null> {
    const key = location.trim().toLowerCase();
    if (GEO_IDS[key]) return GEO_IDS[key];
    if (this.geoCache.has(key)) return this.geoCache.get(key)!;
    const q = JobSearchPage.ALIAS[key] ?? key;
    let id: string | null = null;
    try {
      const hits = (await this.page.evaluate(
        `fetch('/jobs-guest/api/typeaheadHits?origin=jserp&typeaheadType=GEO&geoTypes=POPULATED_PLACE,ADMIN_DIVISION_2,COUNTRY_REGION&query=' + encodeURIComponent(${JSON.stringify(q)}), { credentials: 'include' }).then(function (r) { return r.json(); })`,
      )) as { id: string; displayName: string }[];
      const india = hits.filter((h) => /(^|, )India$/i.test(h.displayName));
      const pool = india.length ? india : hits;
      const best = pool.find((h) => h.displayName.split(',')[0].trim().toLowerCase() === q) ?? pool[0];
      if (best) { id = best.id; log.info(`Location "${location}" -> ${best.displayName} (geoId ${best.id})`); }
    } catch { /* fall through */ }
    if (!id) log.warn(`Could not resolve location "${location}" - LinkedIn may fall back to your profile location.`);
    this.geoCache.set(key, id);
    return id;
  }

  url(keyword: string, location: string, start: number, geo?: string | null): string {
    const p = new URLSearchParams({ keywords: keyword, start: String(start) });
    // Without a geoId LinkedIn silently swaps in the profile's home city, so pin the location explicitly.
    // With a geoId the free-text location is redundant, so it is left out (same URL LinkedIn itself builds).
    if (geo) p.set('geoId', geo);
    else p.set('location', location);
    if (this.cfg.search.easyApplyOnly) p.set('f_AL', 'true');
    const tpr = tprFor(this.cfg.search.postedWithin);
    if (tpr) p.set('f_TPR', tpr);
    return `https://www.linkedin.com/jobs/search/?${p}`;
  }

  /** Stop (never bypass) if LinkedIn asks for a login or human verification. */
  async assertNoCheckpoint(): Promise<void> {
    const u = this.page.url();
    if (/checkpoint|authwall|\/login|captcha/i.test(u)) {
      throw new SecurityCheckpointError(`LinkedIn is asking for verification/login (${u}). Resolve it manually, then re-run.`);
    }
  }

  async openResults(keyword: string, location: string, pageIdx: number): Promise<string[]> {
    const geo = await this.geoId(location);
    await this.page.goto(this.url(keyword, location, pageIdx * 25, geo), { waitUntil: 'domcontentloaded' });
    await this.assertNoCheckpoint();
    await this.page.locator(S.jobCard).first().waitFor({ timeout: 15000 }).catch(() => {});
    // scroll the list so lazily-rendered cards appear
    for (let i = 0; i < 4; i++) {
      await this.page.locator(S.jobCard).last().scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      await this.page.waitForTimeout(700);
    }
    const keys = await this.page.locator(S.jobCard).evaluateAll(
      (els, attr) => els.map((e) => e.getAttribute(attr as string) ?? ''),
      S.jobCardId,
    );
    return [...new Set(keys.map((k) => k.replace(/^job-card-component-ref-/, '')).filter(Boolean))];
  }

  async openJob(id: string): Promise<Job | null> {
    const card = this.page.locator(`${S.jobCard}[${S.jobCardId}="job-card-component-ref-${id}"]`).first();
    if (!(await card.count())) return null;
    await card.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    // card text is: title, company, location, ... (class names are hashed, so rely on order)
    const lines = ((await card.innerText().catch(() => '')) || '').split('\n')
      .map((l) => l.trim().replace(/^(Selected|Viewed), /, '').replace(/ \(Verified job\)$/, ''))
      .filter((l, i, a) => l && l !== a[i - 1]);
    await card.click();
    await this.page.locator(`a[href*="/jobs/view/${id}"]`).first().waitFor({ timeout: 8000 }).catch(() => {});
    await humanDelay(800, 1600);
    const description = await this.readDescription();
    const header = await this.readHeader(lines[0] ?? '');
    return {
      id,
      title: lines[0] ?? '',
      company: lines[1] ?? '',
      location: lines[2] ?? '',
      url: `https://www.linkedin.com/jobs/view/${id}/`,
      description,
      header,
    };
  }

  /** Header of the details pane (location, pay chip such as "₹12L/yr - ₹20L/yr", work type): the text between the job title and "About the job". */
  private async readHeader(title: string): Promise<string> {
    const txt = (await this.page.locator('main').first().innerText({ timeout: 3000 }).catch(() => '')) as string;
    const i = txt.indexOf('About the job');
    if (i < 0) return '';
    const head = txt.slice(0, i);
    const t = title ? head.lastIndexOf(title) : -1;
    return head.slice(t >= 0 ? t : Math.max(0, i - 700)).replace(/\s+/g, ' ').trim().slice(0, 700);
  }

  /** Text of the 'About the job' section of the details pane (class names are hashed, so find it by heading). */
  private async readDescription(): Promise<string> {
    const h = this.page.locator('h2:has-text("About the job")').first();
    await h.waitFor({ timeout: 6000 }).catch(() => {});
    return h.evaluate((el) => {
      let n: HTMLElement | null = el as HTMLElement;
      for (let i = 0; i < 6 && n; i++, n = n.parentElement) {
        if ((n.innerText ?? '').length > 300) return n.innerText.slice(0, 8000);
      }
      return (el as HTMLElement).innerText ?? '';
    }).catch(() => '');
  }

  /** LinkedIn shows "Applied" (with a date) instead of the Easy Apply button for jobs already applied to. */
  async alreadyApplied(): Promise<boolean> {
    const txt = await this.page.locator('main').first().innerText({ timeout: 3000 }).catch(() => '');
    return /(^|\n)\s*Applied(\s+\d+\s+\w+\s+ago|\s+on\s+|\s*\n|\s*$)/i.test(txt) || /Application submitted|You applied/i.test(txt);
  }

  /** True when the job offers LinkedIn's Easy Apply button (this project never applies to those). */
  async hasEasyApply(): Promise<boolean> {
    return this.page.locator(S.easyApplyBtn).first().isVisible().catch(() => false);
  }

  /** True when the job's Apply button goes to the company's own website. */
  async hasExternalApply(): Promise<boolean> {
    return this.page.locator(S.externalApplyBtn).first().isVisible().catch(() => false);
  }

  /**
   * Click "Apply on company website" and return the company page in its own tab. LinkedIn either opens the tab itself
   * or first shows a "Share your profile?" notice whose Continue link carries the company URL (the notice's privacy
   * toggle is left alone).
   */
  async openCompanySite(): Promise<Page | null> {
    const ctx = this.page.context();
    const btn = this.page.locator(S.externalApplyBtn).first();
    const [np] = await Promise.all([ctx.waitForEvent('page', { timeout: 7000 }).catch(() => null), btn.click({ timeout: 5000 }).catch(() => {})]);
    if (np) { await np.waitForLoadState('domcontentloaded').catch(() => {}); return np; }
    const href = await this.page.locator(S.safetyLink).first().getAttribute('href', { timeout: 4000 }).catch(() => null);
    await this.page.keyboard.press('Escape').catch(() => {});
    if (!href) return null;
    const target = new URL(href, 'https://www.linkedin.com').searchParams.get('url');
    if (!target || !/^https?:/i.test(target)) return null;
    const p = await ctx.newPage();
    await p.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    return p;
  }
}
