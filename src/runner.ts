import type { BrowserContext, Page } from 'playwright';
import type { Config } from './core/config.js';
import { log } from './core/logger.js';
import { MatchStore, analyze } from './core/match.js';
import { humanDelay, sleep } from './core/throttle.js';
import type { Job, Plugin } from './core/types.js';
import { JobSearchPage, SecurityCheckpointError } from './pages/JobSearchPage.js';

/**
 * LinkedIn scan (read-only): searches each job title, reads every job description, keeps only jobs whose button says
 * "Apply on company website" and that pass the filters, and records them with their ATS score. It never applies.
 */
export class Runner {
  private matches = new MatchStore();
  /** Job ids already claimed by a tab in this run, so two tabs never read the same job. */
  private claimed = new Set<string>();
  private found = 0;
  private stop = false;

  /** `max`: stop after this many new matching jobs. */
  constructor(private ctx: BrowserContext, private cfg: Config, private plugins: Plugin[], private max: number) {}

  /** One tab per job title (parallel), or all titles in one tab (sequential) when parallelTabs is false. */
  async run(): Promise<void> {
    const { keywords, parallelTabs } = this.cfg.search;
    log.info('[linkedin] SCAN (reads each job description and lists the matching jobs; it never applies).');
    try {
      if (parallelTabs && keywords.length > 1) {
        log.info(`Opening ${keywords.length} tabs, one per job title.`);
        const first = this.ctx.pages()[0] ?? (await this.ctx.newPage());
        await Promise.all(
          keywords.map(async (kw, i) => {
            const page = i === 0 ? first : await this.ctx.newPage();
            await sleep(i * 3000); // stagger the tabs so they do not all hit LinkedIn in the same second
            await this.worker(page, [kw], `tab ${i + 1}`);
          }),
        );
      } else {
        const page = this.ctx.pages()[0] ?? (await this.ctx.newPage());
        await this.worker(page, keywords, 'tab 1');
      }
    } finally {
      log.info(`[linkedin] Finished: ${this.found} new matching job(s).`);
    }
  }

  private full(): boolean {
    return this.stop || this.found >= this.max;
  }

  /** Works through the given job titles in one tab until their results or the limits run out. */
  private async worker(page: Page, keywords: string[], tag: string): Promise<void> {
    const search = new JobSearchPage(page, this.cfg);
    const { limits } = this.cfg;
    try {
      for (const kw of keywords) {
        const startFound = this.found;
        const kwFull = () => limits.maxPerKeyword > 0 && this.found - startFound >= limits.maxPerKeyword;
        title: for (const loc of this.cfg.search.locations) {
          for (let p = 0; p < this.cfg.search.maxPagesPerSearch; p++) {
            if (this.full()) return void log.info(`[${tag}] stopping (limit reached).`);
            if (kwFull()) { log.info(`[${tag}] "${kw}": limit per job title reached.`); break title; }
            log.info(`[${tag}] Searching "${kw}" in ${loc} (page ${p + 1})`);
            const ids = await this.results(search, kw, loc, p, tag);
            if (!ids.length) break;
            for (const id of ids) {
              if (this.full() || kwFull()) break;
              if (this.matches.has(id) || this.claimed.has(id)) continue;
              this.claimed.add(id);
              const job = await search.openJob(id).catch(() => null);
              if (job && (await this.scanJob(search, job, tag))) this.found++;
              await humanDelay(limits.minDelayMs, limits.maxDelayMs);
            }
          }
        }
      }
    } catch (e) {
      if (e instanceof SecurityCheckpointError) {
        this.stop = true; // stop every tab: never push through a verification wall
        log.error(`[${tag}] ${e.message}`);
      } else throw e;
    }
  }

  /** Job ids on one results page (3 attempts). A login / verification page or a closed browser stops the scan. */
  private async results(search: JobSearchPage, kw: string, loc: string, p: number, tag: string): Promise<string[]> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await search.openResults(kw, loc, p);
      } catch (e) {
        if (e instanceof SecurityCheckpointError) throw e;
        if (/has been closed|browser has been closed/i.test((e as Error).message)) throw new Error('Browser was closed - stopping the scan.');
        log.warn(`[${tag}] could not load results (attempt ${attempt + 1}/3): ${(e as Error).message.split('\n')[0]}`);
        await sleep(5000);
      }
    }
    return [];
  }

  /** Read the description, apply the filters, and record the job as a match (with its link and ATS score) or as skipped. True = match. */
  private async scanJob(search: JobSearchPage, job: Job, tag: string): Promise<boolean> {
    const base = { id: job.id, at: new Date().toISOString(), title: job.title, company: job.company, location: job.location, url: job.url };
    const skip = (reason: string, shown = reason): false => {
      this.matches.save({ ...base, verdict: 'skip', reason });
      log.info(`[${tag}] SKIP ${job.title} @ ${job.company} - ${shown}`);
      return false;
    };
    for (const pl of this.plugins) {
      const reason = await pl.filterJob?.(job);
      if (reason) return skip(`${pl.name}: ${reason}`);
    }
    // An Apply button on the page means the job is NOT applied yet (the page text can mention other jobs' "Applied" labels).
    const applyType = (await search.hasEasyApply()) ? 'Easy Apply' : (await search.hasExternalApply()) ? 'Company website' : 'Unknown';
    if (applyType === 'Unknown' && (await search.alreadyApplied())) return skip('already applied on LinkedIn');
    // Only jobs that send you to the company's own website belong in the report (Easy Apply jobs are left out).
    if (applyType === 'Easy Apply') return skip('Easy Apply job (report is for company-website jobs only)', 'Easy Apply job');
    if (applyType !== 'Company website') return skip('no company-website apply button');
    const a = analyze(job, this.cfg.match.resumeSkills);
    this.matches.save({ ...base, verdict: 'match', applyType, experience: a.experience, pay: a.pay, skills: a.skills, missing: a.missing, score: a.score });
    log.ok(`[${tag}] MATCH ${job.title} @ ${job.company} (${applyType}${a.experience ? ', ' + a.experience : ''}${a.pay ? ', ' + a.pay : ''}) ATS ${a.score}%  missing: ${a.missing.join(', ') || '-'}`);
    log.info(`    ${job.url}`);
    return true;
  }
}
