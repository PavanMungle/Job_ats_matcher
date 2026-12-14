import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { ROOT } from './core/config.js';
import type { Config } from './core/config.js';
import { AnswerResolver, QuestionBank } from './core/answers.js';
import { log } from './core/logger.js';
import { Store } from './core/store.js';
import { MatchStore, analyze, appliedElsewhere } from './core/match.js';
import { humanDelay, sleep } from './core/throttle.js';
import type { ApplicationRecord, Outcome, Plugin } from './core/types.js';
import { CompanySiteForm } from './pages/CompanySiteForm.js';
import { JobSearchPage, SecurityCheckpointError } from './pages/JobSearchPage.js';

export interface RunOptions { live: boolean; harvest?: boolean; interactive?: boolean; max?: number; /** read-only: report matching jobs, never apply */ scan?: boolean }

export class Runner {
  private store = new Store();
  private matches = new MatchStore();
  private bank = new QuestionBank();
  private answers: AnswerResolver;
  /** Job ids already claimed by any tab in this run, so two tabs never handle the same job. */
  private claimed = new Set<string>();
  private done = 0;
  private inflight = 0;
  private stop = false;

  constructor(private ctx: BrowserContext, private cfg: Config, private plugins: Plugin[], private opts: RunOptions) {
    this.answers = new AnswerResolver(cfg.answers, this.bank);
    if (opts.max) cfg.limits.maxApplicationsPerRun = opts.max;
  }

  /** Slots left under the run cap and (live only) the daily cap, counting applications still in progress in other tabs. */
  private slotsLeft(): number {
    const { limits } = this.cfg;
    const run = limits.maxApplicationsPerRun - this.done - this.inflight;
    if (this.opts.scan) return run;
    return this.opts.live ? Math.min(run, limits.maxApplicationsPerDay - this.store.appliedToday() - this.inflight) : run;
  }

  /** One tab per job title (parallel), or all titles in one tab (sequential) when parallelTabs is false. */
  async run(): Promise<void> {
    const { keywords, parallelTabs } = this.cfg.search;
    if (this.opts.scan) log.info('Mode: SCAN (reads each job description and lists the matching jobs; it never applies).');
    else log.info(`Mode: ${this.opts.live ? 'LIVE (will submit)' : this.opts.harvest ? 'HARVEST (collect questions, never submits)' : 'DRY-RUN (will not submit)'}`);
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
      log.info(`Finished. Processed ${this.done} ${this.opts.live ? 'applications' : 'dry-runs'}.`);
    }
  }

  /** Append "job -> question we could not answer" to data/skipped-questions.txt so you can answer them later. */
  private noteSkippedQuestion(rec: ApplicationRecord): void {
    const file = resolve(ROOT, 'data', 'skipped-questions.txt');
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${rec.at.slice(0, 19)} | ${rec.title} @ ${rec.company} | ${rec.url}\n    ${rec.reason}\n`);
  }
  /** Works through the given keywords in one tab until their results or the limits run out. */
  private async worker(page: Page, keywords: string[], tag: string): Promise<void> {
    const search = new JobSearchPage(page, this.cfg);
    const { limits } = this.cfg;
    try {
      for (const kw of keywords) {
        const startDone = this.done;
        const kwFull = () => limits.maxPerKeyword > 0 && this.done - startDone >= limits.maxPerKeyword;
        for (const loc of this.cfg.search.locations) {
          for (let p = 0; p < this.cfg.search.maxPagesPerSearch; p++) {
            if (this.stop || kwFull() || this.slotsLeft() <= 0) return void log.info(`[${tag}] "${kw}": stopping (limit reached).`);
            log.info(`[${tag}] Searching "${kw}" in ${loc} (page ${p + 1})`);
            let ids: string[] = [];
            for (let attempt = 0; attempt < 3; attempt++) {
              try { ids = await search.openResults(kw, loc, p); break; }
              catch (e) {
                if (e instanceof SecurityCheckpointError) throw e;
                if (/has been closed|browser has been closed/i.test((e as Error).message)) {
                  throw new Error('Browser was closed - aborting run (nothing further was searched).');
                }
                log.warn(`[${tag}] could not load results (attempt ${attempt + 1}/3): ${(e as Error).message.split('\n')[0]}`);
                await sleep(5000);
              }
            }
            if (!ids.length) break;
            for (const id of ids) {
              if (this.stop || kwFull() || this.slotsLeft() <= 0) break;
              if ((this.opts.scan ? this.matches.has(id) : this.store.seen(id)) || this.claimed.has(id)) continue;
              this.claimed.add(id);
              this.inflight++;
              try {
                const rec = await this.handle(search, page, id, tag);
                if (rec && (rec.outcome === 'applied' || rec.outcome === 'dry-run' || (this.opts.scan && rec.reason === 'match'))) this.done++;
              } finally {
                this.inflight--;
              }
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

  /** Scan mode: read the description, apply the same filters, and record the job as a match (with its link) or as skipped. Never applies. */
  private async scanJob(search: JobSearchPage, job: import('./core/types.js').Job, tag: string): Promise<ApplicationRecord | null> {
    const base = { id: job.id, at: new Date().toISOString(), title: job.title, company: job.company, location: job.location, url: job.url };
    const mk = (outcome: Outcome, reason: string): ApplicationRecord => ({ ...job, outcome, reason, at: base.at });
    for (const pl of this.plugins) {
      const reason = await pl.filterJob?.(job);
      if (reason) {
        this.matches.save({ ...base, verdict: 'skip', reason: `${pl.name}: ${reason}` });
        log.info(`[${tag}] SKIP ${job.title} @ ${job.company} - ${pl.name}: ${reason}`);
        return mk('skipped', reason);
      }
    }
    if (appliedElsewhere().has(job.id)) {
      this.matches.save({ ...base, verdict: 'skip', reason: 'already applied (Easy Apply project)' });
      log.info(`[${tag}] SKIP ${job.title} @ ${job.company} - already applied earlier`);
      return mk('skipped', 'already applied');
    }
    // An Apply button on the page means the job is NOT applied yet (the page text can mention other jobs' "Applied" labels).
    let applyType = (await search.hasEasyApply()) ? 'Easy Apply' : (await search.hasExternalApply()) ? 'Company website' : 'Unknown';
    if (applyType === 'Unknown' && (await search.alreadyApplied())) {
      this.matches.save({ ...base, verdict: 'skip', reason: 'already applied on LinkedIn' });
      log.info(`[${tag}] SKIP ${job.title} @ ${job.company} - already applied on LinkedIn`);
      return mk('skipped', 'already applied');
    }
    // Only jobs that send you to the company's own website belong in the report (Easy Apply jobs are left out).
    if (applyType !== 'Company website') {
      this.matches.save({ ...base, verdict: 'skip', reason: applyType === 'Easy Apply' ? 'Easy Apply job (report is for company-website jobs only)' : 'no company-website apply button' });
      log.info(`[${tag}] SKIP ${job.title} @ ${job.company} - ${applyType === 'Easy Apply' ? 'Easy Apply job' : 'no company-website apply button'}`);
      return mk('skipped', 'not company website');
    }
    const a = analyze(job, this.cfg.match.resumeSkills);
    this.matches.save({ ...base, verdict: 'match', applyType, experience: a.experience, pay: a.pay, skills: a.skills, missing: a.missing, score: a.score });
    log.ok(`[${tag}] MATCH ${job.title} @ ${job.company} (${applyType}${a.experience ? ', ' + a.experience : ''}${a.pay ? ', ' + a.pay : ''}) ATS ${a.score}%  missing: ${a.missing.join(', ') || '-'}`);
    log.info(`    ${job.url}`);
    return mk('skipped', 'match');
  }

  private async handle(search: JobSearchPage, page: Page, id: string, tag: string): Promise<ApplicationRecord | null> {
    const job = await search.openJob(id).catch(() => null);
    if (!job) return null;
    if (this.opts.scan) return this.scanJob(search, job, tag);
    let modalRef: CompanySiteForm | null = null;
    let siteUrl: string | undefined;
    const finish = async (outcome: Outcome, reason?: string) => {
      const rec: ApplicationRecord = { ...job, outcome, reason, at: new Date().toISOString(), siteUrl };
      if (modalRef?.qa.length) rec.qa = modalRef.qa;
      if (!this.opts.harvest) this.store.save(rec);
      if (outcome === 'skipped' && reason?.startsWith('no answer rule')) this.noteSkippedQuestion(rec);
      const line = `[${tag}] ${outcome.toUpperCase()} ${job.title} @ ${job.company}${reason ? ` - ${reason}` : ''}`;
      if (outcome === 'applied') log.ok(line);
      else if (outcome === 'failed') { log.warn(`[${tag}] FAILED ${job.title} @ ${job.company}`); log.warn(`  reason: ${reason ?? 'unknown'}`); log.warn(`  link:   https://www.linkedin.com/jobs/view/${id}/   (run: npx tsx src/cli.ts diagnose ${id})`); }
      else log.info(line);
      log.debug(`    job id ${id}  https://www.linkedin.com/jobs/view/${id}/`);
      for (const pl of this.plugins) await pl.onResult?.(rec);
      return rec;
    };

    log.info(`[${tag}] Opened: ${job.title} @ ${job.company}${job.location ? ` (${job.location})` : ''}`);
    for (const pl of this.plugins) {
      const reason = await pl.filterJob?.(job);
      if (reason) return finish('skipped', `${pl.name}: ${reason}`);
    }
    // This project applies ONLY to jobs that go to the company's own website. Easy Apply jobs are never touched.
    if (await search.hasEasyApply()) return finish('skipped', 'Easy Apply job - not applied (company-website project)');
    if (await search.alreadyApplied()) return finish('skipped', 'already applied on LinkedIn');
    if (!(await search.hasExternalApply())) return finish('skipped', 'no "Apply on company website" button');

    const site = await search.openCompanySite();
    if (!site) return finish('skipped', 'could not open the company website');
    siteUrl = site.url();
    log.step(`opened company site ${siteUrl.slice(0, 100)}${this.opts.live ? '' : ' (dry run, will not submit)'}`);
    const form = new CompanySiteForm(site, this.answers, this.bank, {
      live: this.opts.live,
      harvest: !!this.opts.harvest,
      interactive: !!this.opts.interactive,
      job: `${job.title} @ ${job.company}`,
      jobText: `${job.title}\n${job.header ?? ''}\n${job.description ?? ''}`,
      resumePath: this.cfg.resumePath ? resolve(ROOT, this.cfg.resumePath) : '',
      minDelay: this.cfg.limits.minDelayMs,
      maxDelay: this.cfg.limits.maxDelayMs,
    });
    modalRef = form;
    try {
      const res = await form.run();
      siteUrl = form.currentPage.url();
      switch (res.status) {
        case 'submitted': return await finish('applied');
        case 'dry-run': return await finish('dry-run', 'reached the submit button on the company site');
        case 'needs-input': return await finish('skipped', `no answer rule for: "${res.question}"`);
        case 'stuck': return await finish('failed', res.reason);
        default: return await finish('failed', 'unknown result');
      }
    } catch (e) {
      return await finish('failed', (e as Error).message.split('\n')[0]);
    } finally {
      // close the company tab(s); the LinkedIn tab stays
      for (const p of page.context().pages()) if (p !== page) await p.close().catch(() => {});
    }
  }
}



