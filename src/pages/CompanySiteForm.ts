import { log } from '../core/logger.js';
import type { Locator, Page } from 'playwright';
import { S } from './selectors.js';
import { AnswerResolver, pickOption, type QType, type QuestionBank } from '../core/answers.js';
import { humanDelay } from '../core/throttle.js';
import { promptUser } from '../core/prompt.js';
import { fixCandidates } from '../core/fixes.js';
import { adjustExpected, isExpectedSalaryQuestion, parseSalaryRangeLpa } from '../core/salary.js';

export type ModalResult =
  | { status: 'submitted' }
  | { status: 'dry-run' }
  | { status: 'needs-input'; question: string }
  | { status: 'stuck'; reason: string };

const CONSENT = /consent|i agree|\\bagree\\b|accept|acknowledg|certify|attest|declar|terms|privacy|authori[sz]e (us|the company)|permission to (collect|store|process)/i;

/** Experience-style questions: answered Yes (Yes/No) or 3 (number/text). */
const EXPERIENCE = /experience|experienced|exposure|hands[- ]on|expertise|proficien|familiar|worked (on|with)/i;

/** Every fillable control on a step (same selector used for filling and for finding rejected values). */
const CTL_SEL = 'select, textarea, input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]):not([type="file"]):not([type="search"]):not([type="submit"]):not([type="button"]):not([type="password"]):not([type="reset"]):not([type="image"])';

export class CompanySiteForm {
  constructor(
    private page: Page,
    private answers: AnswerResolver,
    private bank: QuestionBank,
    private opts: { live: boolean; harvest: boolean; interactive?: boolean; job: string; jobText?: string; resumePath: string; minDelay: number; maxDelay: number },
  ) {}

  private unanswered: string[] = [];
  /** Questions asked while applying to this job and the answers filled (the last answer per question wins). */
  qa: { question: string; answer: string | null }[] = [];
  private noteQa(q: string, a: string | null): void {
    const i = this.qa.findIndex((e) => e.question === q);
    if (i >= 0) this.qa[i].answer = a; else this.qa.push({ question: q, answer: a });
  }
  /** "question -> answer" pairs filled on the step being processed (shown when that step fails). */
  private trail: string[] = [];

  /** Text of the validation message(s) and the required fields that are still empty/invalid on the current step. */
  private async problems(): Promise<string> {
    const found = (await this.modal.evaluate(`(() => {
      var d = document.body; if (!d) return [];
      var out = [];
      var labelOf = function (el) {
        var a = (el.getAttribute('aria-label') || '').trim(); if (a) return a;
        if (el.id) { var l = d.querySelector('label[for="' + el.id + '"]'); if (l && l.innerText.trim()) return l.innerText.trim(); }
        var n = el.parentElement;
        for (var i = 0; i < 5 && n; i++, n = n.parentElement) {
          var t = (n.innerText || '').split('\\n').map(function (s) { return s.trim(); }).filter(Boolean)[0];
          if (t) return t;
        }
        return el.name || el.type || 'field';
      };
      Array.from(d.querySelectorAll('input, select, textarea')).forEach(function (e) {
        if (e.type === 'hidden' || e.type === 'file') return;
        var invalid = e.getAttribute('aria-invalid') === 'true';
        var req = e.required || e.getAttribute('aria-required') === 'true';
        var empty = (e.type === 'checkbox' || e.type === 'radio') ? false : !String(e.value || '').trim();
        if (invalid || (req && empty)) out.push((invalid ? 'invalid: ' : 'empty: ') + labelOf(e).slice(0, 70));
      });
      var errs = Array.from(d.querySelectorAll('[role="alert"], [aria-live="assertive"], [class*="rror"]')).map(function (e) { return (e.innerText || '').trim(); }).filter(Boolean);
      errs.slice(0, 3).forEach(function (t) { out.push('message: ' + t.slice(0, 90)); });
      return out;
    })()`).catch(() => [])) as string[];
    return [...new Set(found)].slice(0, 6).join('; ');
  }

  private fixTried = new Map<string, string[]>();
  /** Values the person typed in the terminal, with how many times each has been tried on the form. */
  private userGiven = new Map<string, { value: string; attempts: number }>();
  /** Corrected values waiting for LinkedIn to accept them (then they become the main saved answer). */
  private pendingFix = new Map<string, string>();

  private commitFixes(): void {
    for (const [q, v] of this.pendingFix) { this.bank.promote(q, v); log.ok(`  accepted by LinkedIn - saved as the answer for "${q.slice(0, 60)}": ${v}`); }
    if (this.pendingFix.size) this.bank.save();
    this.pendingFix.clear();
  }

  /** Fields whose value LinkedIn rejected on the current step: control index, question, what we typed, and LinkedIn's message. */
  private async rejectedFields(): Promise<{ i: number; q: string; value: string; msg: string; tag: string; type: string }[]> {
    return (await this.modal.evaluate(`(() => {
      var d = document.body; if (!d) return [];
      var ctls = Array.from(d.querySelectorAll(${JSON.stringify(CTL_SEL)}));
      var res = [];
      ctls.forEach(function (el, i) {
        var value = String(el.value || '').trim();
        if (!value) return;
        var msg = '';
        var ids = (el.getAttribute('aria-describedby') || '').split(/\\s+/).filter(Boolean);
        ids.forEach(function (id) { var e = document.getElementById(id); if (!msg && e && /error|invalid|enter|must|valid|larger|smaller|between|number/i.test(e.innerText || '')) msg = e.innerText.trim(); });
        var n = el.parentElement;
        for (var k = 0; !msg && k < 5 && n; k++, n = n.parentElement) {
          // only trust an error found in a wrapper that holds just this one control (otherwise it may belong to a neighbour)
          if (n.querySelectorAll(${JSON.stringify(CTL_SEL)}).length > 1) break;
          var e2 = n.querySelector('[role="alert"], [class*="inline-feedback"], [class*="error"], [data-test-form-element-error-messages]');
          if (e2 && (e2.innerText || '').trim()) msg = e2.innerText.trim();
        }
        var bad = el.getAttribute('aria-invalid') === 'true';
        if (!bad && !msg) return;
        var lab = el.labels && el.labels[0] ? el.labels[0].innerText : '';
        if (!lab || !lab.trim()) lab = el.getAttribute('aria-label') || '';
        if (!lab || !lab.trim()) { var p = el.parentElement; for (var d2 = 0; d2 < 5 && p; d2++, p = p.parentElement) { var t = (p.innerText || '').trim(); if (t) { lab = t; break; } } }
        var q = String(lab).replace(/\\*/g, '').split('\\n')[0].trim();
        res.push({ i: i, q: q, value: value, msg: (msg || 'invalid value').split('\\n').filter(Boolean).slice(-1)[0].slice(0, 160), tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || 'text' });
      });
      return res;
    })()`).catch(() => [])) as { i: number; q: string; value: string; msg: string; tag: string; type: string }[];
  }

  /**
   * LinkedIn rejected a value: try automatic corrections (decimal -> whole number, 12.1 LPA -> 1210000 ...),
   * otherwise ask the person (when asking is on). The corrected value is filled in and saved as the answer for that
   * question, so it is right the next time. Returns true if something was changed and the step should be retried.
   */
  private async fixRejected(): Promise<boolean> {
    const bad = await this.rejectedFields();
    if (!bad.length) return false;
    const ctls = this.modal.locator(CTL_SEL);
    let changed = false;
    for (const f of bad) {
      if (!f.q) continue;
      const tried = this.fixTried.get(f.q) ?? [];
      tried.push(f.value);
      this.fixTried.set(f.q, tried);
      log.warn(`  LinkedIn rejected "${f.value}" for "${f.q.slice(0, 70)}": ${f.msg}`);
      // A value the person typed in the terminal: give it up to 3 attempts in total (retyped slowly, then Tab) before asking again
      const given = this.userGiven.get(f.q);
      if (given && given.value === f.value && given.attempts < 3) {
        given.attempts++;
        const c = ctls.nth(f.i);
        try {
          if (f.tag === 'select') {
            const o = (await c.locator('option').allInnerTexts()).map((x) => x.trim());
            const ix = pickOption(o, given.value);
            if (ix >= 0) await c.selectOption({ index: ix });
          } else {
            await c.click();
            await c.fill('');
            await c.pressSequentially(given.value, { delay: 40 });
            await c.press('Tab');
            await this.pickSuggestion(c, given.value);
          }
          log.info(`  trying your answer "${given.value}" again (attempt ${given.attempts} of 3) for "${f.q.slice(0, 60)}"`);
          changed = true;
        } catch { /* fall through to asking again on the next round */ given.attempts = 3; }
        continue;
      }
      const type = f.tag === 'select' ? 'select' : f.type === 'number' ? 'number' : 'text';
      const opts = f.tag === 'select' ? (await ctls.nth(f.i).locator('option').allInnerTexts()).map((o) => o.trim()).filter((o) => o && !/^select/i.test(o)) : [];
      this.bank.record(f.q, type, opts, this.opts.job);
      const entry = this.bank.get(f.q);
      // 1) values already saved for this question (main answer, then alternatives), in order
      let next: string | null = [entry?.answer, ...(entry?.alts ?? [])].find((v) => v && !tried.includes(v)) ?? null;
      let how = 'saved alternative';
      // 2) ask the person (terminal), showing LinkedIn's message and a suggestion
      if (next === null && this.opts.interactive) {
        const hint = fixCandidates(f.q, f.value, f.msg, tried)[0];
        const a = await promptUser(`${f.q}   <- LinkedIn rejected "${f.value}": ${f.msg}${hint ? `   (suggestion: ${hint})` : ''}`, type, opts, this.opts.job);
        if (a) { next = a; how = 'you entered'; this.userGiven.set(f.q, { value: a, attempts: 1 }); }
      }
      // 3) nobody to ask: automatic correction
      if (next === null && !this.opts.interactive) {
        next = fixCandidates(f.q, f.value, f.msg, tried)[0] ?? null;
        how = 'auto-corrected';
      }
      if (next === null) continue;
      const ctl = ctls.nth(f.i);
      if (f.tag === 'select') {
        const opts = (await ctl.locator('option').allInnerTexts()).map((o) => o.trim());
        const idx = pickOption(opts, next);
        if (idx < 0) continue;
        await ctl.selectOption({ index: idx });
      } else {
        await ctl.fill(next);
        await this.pickSuggestion(ctl, next);
      }
      this.noteQa(f.q, next);
      this.bank.addAlt(f.q, next);
      this.bank.save();
      this.pendingFix.set(f.q, next);
      log.info(`  ${how}: "${f.q.slice(0, 60)}" -> "${next}" (saved; becomes the main answer once LinkedIn accepts it)`);
      changed = true;
    }
    return changed;
  }

  /** Build a failure reason that says what went wrong, on which step, with which fields. */
  private async stuck(step: number, base: string): Promise<ModalResult> {
    const probs = await this.problems();
    const filled = this.trail.length ? ' | step answers: ' + this.trail.join(', ') : '';
    const reason = `step ${step + 1}: ${base}${probs ? ' | problem fields: ' + probs : ''}${filled}`.slice(0, 600);
    log.warn(`  FAILED at ${reason}`);
    return { status: 'stuck', reason };
  }

  /**
   * Answer for a question. Every unanswered question is recorded in the bank.
   * In harvest mode a throwaway value is returned so the form advances and later questions can be seen.
   */
  private async ask(q: string, type: QType, options: string[] = [], required = true): Promise<string | null> {
    const a = await this.resolveAnswer(q, type, options, required);
    this.noteQa(q, a);
    this.trail.push(`"${q.length > 50 ? q.slice(0, 47) + '...' : q}" -> ${a === null ? '(blank)' : `"${a.length > 30 ? a.slice(0, 27) + '...' : a}"`}`);
    const shownQ = q.length > 90 ? q.slice(0, 87) + '...' : q;
    if (a === null) log.step(`Q: "${shownQ}" -> (no answer${required ? ', REQUIRED' : ', optional - left blank'})`);
    else log.step(`Q: "${shownQ}" -> "${a.length > 60 ? a.slice(0, 57) + '...' : a}"`);
    return a;
  }

  private async resolveAnswer(q: string, type: QType, options: string[] = [], required = true): Promise<string | null> {
    this.bank.record(q, type, options, this.opts.job);
    // Consent / agreement / acknowledgement questions are always accepted: choose the agreeing option.
    if (CONSENT.test(q)) {
      if (!options.length) return 'Yes';
      return options.find((o) => /^(yes|i agree|i accept|i consent|agree|accept|i do|i attest|i acknowledge)/i.test(o.trim())) ?? options.find((o) => /agree|accept|consent|yes|attest|acknowledg/i.test(o)) ?? options[0];
    }
    const yesOpt = options.find((o) => /^yes\b/i.test(o.trim()));
    const isYesNo = !!yesOpt && options.some((o) => /^no\b/i.test(o.trim()));
    const known = this.answers.resolve(q);
    // A Yes/No question can't take a numeric answer: for experience questions that means "Yes".
    if (known !== null && isYesNo && /^\d+(\.\d+)?$/.test(known) && EXPERIENCE.test(q)) return yesOpt!;
    // Expected-salary question and the job states a pay range: stay inside it (above it -> their maximum, below it -> the middle).
    if (known !== null && !options.length && this.opts.jobText && isExpectedSalaryQuestion(q)) {
      const range = parseSalaryRangeLpa(this.opts.jobText);
      const adj = range ? adjustExpected(known, range) : null;
      if (adj) {
        const shown = range!.min === 0 ? 'up to ' + range!.max : Number.isFinite(range!.max) ? range!.min + ' - ' + range!.max : range!.min + '+';
        log.info(`  job pay range ${shown} LPA: expected "${known}" -> "${adj}"`);
        return adj;
      }
    }
    if (known !== null) return known;
    // Rule: any other experience question -> Yes for Yes/No, 3 for a number/text field.
    if (EXPERIENCE.test(q)) {
      if (isYesNo) return yesOpt!;
      if (!options.length && type !== 'textarea') return '3';
    }
    // Optional question with no answer: leave it blank and move on (only required ones can block an application).
    if (!required) return null;
    if (this.opts.interactive) {
      const a = await promptUser(q, type, options, this.opts.job);
      if (a) {
        this.bank.setAnswer(q, a);
        this.bank.save();
        return a;
      }
    }
    this.unanswered.push(q);
    if (!this.opts.harvest) return null;
    if (type === 'select') return options[0] ?? '';
    if (type === 'radio') return options[0] ?? '';
    return /year|number|how many|salary|ctc|notice|lpa|experience|age|digit/i.test(q) ? '3' : 'test';
  }

  private get modal() { return this.page.locator('body'); }

  /** The main tab can change (the Apply button may open the form in a new tab). */
  get currentPage(): Page { return this.page; }

  /** Things the bot must stop at (never bypass): logins, CAPTCHAs, email / code verification. Returns the reason, or null. */
  private async wall(): Promise<string | null> {
    const p = this.page;
    if (await p.locator('input[type="password"]').first().isVisible().catch(() => false)) return 'company site needs an account / login (not bypassed)';
    if (await p.locator('iframe[src*="recaptcha/api2/bframe"], iframe[src*="hcaptcha.com/captcha"], iframe[src*="challenges.cloudflare.com"], .h-captcha iframe, .cf-turnstile iframe').first().isVisible().catch(() => false)) return 'CAPTCHA on the company site (not bypassed)';
    const txt = ((await p.locator('body').innerText({ timeout: 3000 }).catch(() => '')) || '').slice(0, 6000);
    if (/verify (that )?you('| a)re (a )?human|are you a robot|checking your browser|just a moment\.\.\./i.test(txt)) return 'human verification on the company site (not bypassed)';
    if (/(enter|type) (the )?(6-digit |verification |security |one-time |confirmation )?code (we |that we )?(sent|emailed)|verify your email|confirm your email address/i.test(txt)) return 'email verification code needed on the company site';
    if (/(sign|log) ?in to (apply|continue|your account)|create (an |your )?account to apply|you must (be )?(logged|signed) in/i.test(txt) && !(await this.hasForm())) return 'company site needs an account / login (not bypassed)';
    if (/(\/|\.)(login|log-in|signin|sign-in|sso|authsvc|identity|register|createaccount)(\/|\?|\.|$)/i.test(p.url()) && !(await this.hasForm())) return 'company site needs an account / login (not bypassed)';
    return null;
  }

  /** True when the page shows an application form (several visible fillable fields or a resume upload). */
  private async hasForm(): Promise<boolean> {
    return (await this.page.evaluate(`(() => {
      var n = 0;
      Array.from(document.querySelectorAll('input:not([type=hidden]):not([type=search]):not([type=submit]):not([type=button]), textarea, select')).forEach(function (e) {
        var r = e.getBoundingClientRect(); var st = getComputedStyle(e);
        if ((r.width > 0 && r.height > 0 && st.visibility !== 'hidden') || e.type === 'file') n++;
      });
      return n;
    })()`).catch(() => 0)) as number >= 3;
  }

  /** Decline non-essential cookies so the banner does not cover the form. */
  private async cookies(): Promise<void> {
    const b = this.page.getByRole('button', { name: /^(reject all|reject non-essential|decline( all)?|deny( all)?|only (necessary|essential)( cookies)?|necessary only|essential only)$/i }).first();
    if (await b.isVisible().catch(() => false)) await b.click({ timeout: 2000 }).catch(() => {});
  }

  /** On a job-description page: follow an embedded application iframe, or click "Apply". Returns true if the page moved. */
  /** True once the person has signed up / logged in: from then on the bot only works on the page they left open and never navigates elsewhere on its own. */
  private afterHandover = false;

  /** After a hand-over: continue on the tab the person is looking at (not LinkedIn), wait for the form to show up, never jump to another address. */
  private async useActiveTab(): Promise<void> {
    this.afterHandover = true;
    const pages = this.page.context().pages().filter((x) => !/linkedin\.com/i.test(x.url()));
    let chosen: Page | undefined;
    for (const x of pages) {
      if (await x.evaluate('document.visibilityState === "visible" && document.hasFocus()').catch(() => false)) chosen = x;
    }
    if (!chosen) for (const x of pages) if (await x.evaluate('document.visibilityState === "visible"').catch(() => false)) chosen = x;
    this.page = chosen ?? (pages.includes(this.page) ? this.page : pages[pages.length - 1] ?? this.page);
    await this.page.bringToFront().catch(() => {});
    log.info(`  continuing on the page you left open: ${this.page.url().slice(0, 100)}`);
    await this.page.waitForLoadState('domcontentloaded').catch(() => {});
    // give the application form up to 20 s to appear (post-login redirects can take a moment)
    for (let i = 0; i < 10 && !(await this.hasForm()); i++) await this.page.waitForTimeout(2000);
  }

  private async openForm(): Promise<boolean> {
    const p = this.page;
    const frameSrc = await p.evaluate(`(() => {
      var f = Array.from(document.querySelectorAll('iframe')).find(function (x) { return /greenhouse\\.io|lever\\.co|ashbyhq\\.com|workable\\.com|smartrecruiters\\.com|jobvite\\.com|icims\\.com|bamboohr\\.com|recruitee\\.com|breezy\\.hr/i.test(x.src || '') && x.src.indexOf('recaptcha') < 0; });
      return f ? f.src : '';
    })()`).catch(() => '') as string;
    if (frameSrc && /^https?:/i.test(frameSrc) && !this.afterHandover) {
      log.info(`  application form is embedded - opening ${frameSrc.slice(0, 90)}`);
      await p.goto(frameSrc, { waitUntil: 'domcontentloaded' }).catch(() => {});
      await p.waitForTimeout(2500);
      return true;
    }
    const trigger = p.locator('a, button, [role="button"]').filter({ hasText: /^\s*(apply( now| here)?( for this (job|position|role))?|apply to this (job|position|role)|start (your )?application|apply manually|i'?m interested|apply for (this )?(job|position|role))\s*$/i }).filter({ hasNotText: /easy apply/i });
    for (let i = 0; i < Math.min(await trigger.count(), 3); i++) {
      const t = trigger.nth(i);
      if (!(await t.isVisible().catch(() => false))) continue;
      const before = p.url();
      const ctx = p.context();
      const [np] = await Promise.all([ctx.waitForEvent('page', { timeout: 6000 }).catch(() => null), t.click({ timeout: 4000 }).catch(() => {})]);
      if (np) { await np.waitForLoadState('domcontentloaded').catch(() => {}); this.page = np; }
      await this.page.waitForTimeout(2500);
      if (np || this.page.url() !== before || (await this.hasForm())) return true;
    }
    // the click did nothing: follow the Apply link's address directly (often another site, e.g. a Workday / iCIMS portal)
    const href = await p.evaluate(`(() => { var a = Array.from(document.querySelectorAll('a[href]')).find(function (x) { return /^\\s*apply( now)?\\s*$/i.test(x.innerText || '') && /^https?:/i.test(x.href); }); return a ? a.href : ''; })()`).catch(() => '') as string;
    if (href && href !== p.url() && !this.afterHandover) {
      log.info(`  following the Apply link to ${href.slice(0, 90)}`);
      await p.goto(href, { waitUntil: 'domcontentloaded' }).catch(() => {});
      await p.waitForTimeout(3000);
      return true;
    }
    return false;
  }

  private async succeeded(): Promise<boolean> {
    for (let i = 0; i < 8; i++) {
      const txt = ((await this.page.locator('body').innerText({ timeout: 3000 }).catch(() => '')) || '').slice(0, 5000);
      if (/thank you for (applying|your (application|interest|submission))|thanks for applying|application (has been |was |is )?(successfully )?(submitted|received|sent|complete)|successfully (submitted|applied)|we('| ha)ve received your application|your application (has been )?(is )?(in|submitted)/i.test(txt)) return true;
      await this.page.waitForTimeout(1500);
    }
    return false;
  }

  /** Walks the company's application form. Never submits unless opts.live is true. */
  async run(): Promise<ModalResult> {
    let stalled = 0;
    let fixes = 0;
    let opens = 0;
    let handovers = 0;
    await this.page.waitForLoadState('domcontentloaded').catch(() => {});
    await this.page.waitForTimeout(3000);
    for (let step = 0; step < 14; step++) {
      await this.cookies();
      const wall = await this.wall();
      if (wall) {
        // Hand over to the person: they sign up / log in / solve the check themselves, then the bot carries on.
        if (!this.opts.interactive || handovers >= 3) return { status: 'stuck', reason: wall };
        handovers++;
        log.warn(`  ${wall} - waiting for you`);
        const host = (() => { try { return new URL(this.page.url()).host; } catch { return 'the company site'; } })();
        const a = await promptUser(`YOUR TURN on ${host}: ${wall.replace(/ \(not bypassed\)/, '')}. In the open browser window, do it yourself (password, email code, CAPTCHA), get to the application form, then type done here.`, 'handover', [], this.opts.job);
        if (!/^(done|d|ok|yes|y|continue)$/i.test(a.trim())) return { status: 'stuck', reason: wall + ' - skipped by you' };
        await this.useActiveTab();
        await this.page.waitForLoadState('domcontentloaded').catch(() => {});
        await this.page.waitForTimeout(2000);
        step--;
        continue;
      }
      if (!(await this.hasForm())) {
        if (opens++ >= 3 || !(await this.openForm())) {
          const where = this.page.url().slice(0, 120);
          if (!this.opts.interactive || handovers >= 3) return { status: 'stuck', reason: `no application form found on ${where}` };
          handovers++;
          log.warn(`  could not find where to apply on ${where} - waiting for you`);
          const a = await promptUser(`YOUR TURN: the bot cannot find the application form on this page. In the open browser window click through to the application form yourself (or sign up / log in if needed), then type done here.`, 'handover', [], this.opts.job);
          if (!/^(done|d|ok|yes|y|continue)$/i.test(a.trim())) return { status: 'stuck', reason: `no application form found on ${where} - skipped by you` };
          await this.useActiveTab();
          await this.page.waitForLoadState('domcontentloaded').catch(() => {});
          await this.page.waitForTimeout(2000);
          opens = 0;
        }
        continue;
      }
      this.trail = [];
      const filled = await this.fillStep();
      if (filled) return filled;

      const submit = this.page.getByRole('button', { name: /^\s*(submit( my)?( application)?|send( my)? application|apply|apply now|finish|complete( application)?)\s*$/i }).first();
      if (await submit.isVisible().catch(() => false)) {
        if (!this.opts.live) return { status: 'dry-run' };
        await submit.click({ timeout: 5000 }).catch(() => {});
        await humanDelay(1500, 2500);
        if (await this.succeeded()) { this.commitFixes(); return { status: 'submitted' }; }
        const w2 = await this.wall();
        if (w2) return { status: 'stuck', reason: w2 };
        if (fixes < 14 && (await this.fixRejected())) { fixes++; step--; continue; }
        return this.stuck(step, 'validation: the company site did not accept Submit');
      }
      const next = this.page.getByRole('button', { name: /^\s*(next|continue|save (and|&) continue|next step)\s*$/i }).first();
      if (!(await next.isVisible().catch(() => false))) {
        const btns = (await this.page.locator('button').allInnerTexts().catch(() => [])).map((b) => b.trim()).filter(Boolean).slice(0, 8);
        return this.stuck(step, `no Submit/Next button; buttons: [${btns.join(' | ')}]`);
      }
      const before = await this.stepKey();
      await next.click({ timeout: 5000 }).catch(() => {});
      await humanDelay(this.opts.minDelay / 3, this.opts.maxDelay / 3);
      if ((await this.stepKey()) === before) {
        if (fixes < 14 && (await this.fixRejected())) { fixes++; step--; stalled = 0; continue; }
        if (++stalled >= 2) return this.stuck(step, 'step did not advance after Next');
      } else { stalled = 0; this.commitFixes(); }
    }
    return this.stuck(13, 'too many steps');
  }

  /** Nothing to close: the runner closes the company tab. */
  async abandon(): Promise<void> {}

  /** Select a radio the way a person would (LinkedIn's inputs are visually hidden), then verify it took. */
  private async selectRadio(radio: Locator): Promise<boolean> {
    const id = await radio.getAttribute('id').catch(() => null);
    const attempts: (() => Promise<unknown>)[] = [
      () => (id ? this.modal.locator(`label[for="${id}"]`).first().click({ timeout: 2500 }) : Promise.reject()),
      () => radio.click({ force: true, timeout: 2500 }),
      // click the option's own block (the <p>Yes</p> next to the hidden input)
      () => radio.evaluate((el) => (el.parentElement?.parentElement?.parentElement as HTMLElement | null)?.click()),
      () => radio.evaluate((el) => (el as HTMLInputElement).click()),
    ];
    for (const attempt of attempts) {
      await attempt().catch(() => {});
      await this.page.waitForTimeout(250);
      if (await radio.isChecked().catch(() => false)) return true;
    }
    return false;
  }

  /** Typeahead fields (city etc.): if a suggestion list opened, click the first suggestion. */
  private async pickSuggestion(ctl: Locator, want: string): Promise<void> {
    await this.page.waitForTimeout(900);
    const opts = this.modal.locator('[role="option"]:visible, [role="listbox"]:visible li');
    if (!(await opts.first().isVisible().catch(() => false))) return;
    // prefer an option that STARTS with the wanted text ("India" must not pick "British Indian Ocean Territory"), then one that contains it
    const esc = want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const starts = opts.filter({ hasText: new RegExp('^\\s*' + esc, 'i') }).first();
    const preferred = (await starts.count()) ? starts : opts.filter({ hasText: want }).first();
    const target = (await preferred.count()) ? preferred : opts.first();
    await target.click().catch(async () => {
      await ctl.press('ArrowDown').catch(() => {});
      await ctl.press('Enter').catch(() => {});
    });
    await this.page.waitForTimeout(300);
  }

  private async stepKey(): Promise<string> {
    const t = (await this.modal.innerText().catch(() => '')).replace(/\s+/g, ' ');
    return this.page.url() + '|' + t.slice(0, 200);
  }

  private async visible(sel: string) {
    return this.modal.locator(sel).first().isVisible().catch(() => false);
  }


  /** Fill every empty field on the current step. Returns a result only if we must stop. */
  private async fillStep(): Promise<ModalResult | null> {
    const file = this.modal.locator(S.fileInput).first();
    if (this.opts.resumePath && (await file.count())) {
      await file.setInputFiles(this.opts.resumePath).catch(() => {});
    }
    // Radio groups: grouped by input name; question = nearest ancestor text that is more than just the options
    const groups = (await this.modal.evaluate(`(() => {
      var radios = Array.from(document.body.querySelectorAll('input[type="radio"]'));
      var byName = {};
      radios.forEach(function (r, i) { var k = r.name || ('_p' + i); (byName[k] = byName[k] || []).push(i); });
      return Object.keys(byName).map(function (k) {
        var idxs = byName[k];
        var opts = idxs.map(function (i) {
          var r = radios[i];
          var l = (r.labels && r.labels[0]) ? r.labels[0].innerText.trim() : '';
          var n = r.parentElement;
          for (var d = 0; !l && d < 5 && n; d++, n = n.parentElement) l = (n.innerText || '').trim();
          return l;
        });
        var q = (radios[idxs[0]].getAttribute('aria-label') || '').trim();
        if (!q) {
          var n2 = radios[idxs[0]].parentElement;
          for (var d2 = 0; d2 < 8 && n2; d2++, n2 = n2.parentElement) {
            var lines = (n2.innerText || '').split('\\n').map(function (s) { return s.trim(); }).filter(Boolean);
            var extra = lines.filter(function (s) { return opts.indexOf(s) < 0 && !/^(this field is required|required)$/i.test(s); });
            if (extra.length) { q = extra[0]; break; }
          }
        }        var req = radios[idxs[0]].required || radios[idxs[0]].getAttribute('aria-required') === 'true';
        var n3 = radios[idxs[0]].parentElement;
        for (var d3 = 0; !req && d3 < 8 && n3; d3++, n3 = n3.parentElement) { var tx = n3.innerText || ''; if (q && (tx.indexOf(q + '*') >= 0 || tx.indexOf(q + ' *') >= 0)) req = true; }
        return { idxs: idxs, opts: opts, q: q, checked: idxs.some(function (i) { return radios[i].checked; }), req: req };
      });
    })()`)) as { idxs: number[]; opts: string[]; q: string; checked: boolean; req: boolean }[];
    const radioInputs = this.modal.locator('input[type="radio"]');
    for (const g of groups) {
      const q = g.q.replace(/\*/g, '').trim();
      if (!q || g.checked) continue;
      const want = await this.ask(q, 'radio', g.opts, g.req);
      if (want === null) continue;
      const idx = pickOption(g.opts, want);
      if (idx < 0) { this.unanswered.push(q); continue; }
      if (!(await this.selectRadio(radioInputs.nth(g.idxs[idx])))) this.unanswered.push(q);
    }    // Single checkboxes (consent / agreement). Only REQUIRED ones matter; optional ones (e.g. "follow company") stay untouched.
    const boxes = (await this.modal.evaluate(`(() => {
      var cbs = Array.from(document.body.querySelectorAll('input[type="checkbox"]'));
      return cbs.map(function (c, i) {
        var own = ((c.labels && c.labels[0]) ? c.labels[0].innerText : '').trim();
        // LinkedIn often leaves the <label> empty and puts the option text ("Yes", "Confirmed") next to the box
        var on = c.parentElement;
        for (var od = 0; !own && od < 4 && on; od++, on = on.parentElement) own = (on.innerText || '').trim();
        var q = (c.getAttribute('aria-label') || '').trim(), req = false, err = false;
        var n = c.parentElement;
        for (var d = 0; d < 10 && n; d++, n = n.parentElement) {
          var t = n.innerText || '';
          var at = own ? t.indexOf(own) : -1;
          var before = (at >= 0 ? t.slice(0, at) : t).split('\\n').map(function (s) { return s.trim(); }).filter(Boolean);
          if (before.length) {
            // the question / statement is the text immediately above the box (up to 3 lines)
            var text = before.slice(-3).join(' ');
            if (!q) q = text;
            req = text.indexOf('*') >= 0;
            err = /this field is required/i.test(t);
            break;
          }
        }
        if (own && own.length > 3 && own.length < 300) q = own; // on a company form the label next to the box is the statement
        req = req || c.required || c.getAttribute('aria-required') === 'true' || err || q.indexOf('*') >= 0;
        return { i: i, q: q, req: req, checked: c.checked };
      });    })()`)) as { i: number; q: string; req: boolean; checked: boolean }[];
    for (const b of boxes) {
      const q = b.q.replace(/\*/g, '').trim();
      if (!b.req || b.checked || !q) continue;
      const ans = await this.ask(q, 'radio', ['Yes', 'No'], true);
      this.bank.record(q, 'radio', ['Yes'], this.opts.job);
      if (ans && /^y/i.test(ans)) {
        if (!(await this.selectRadio(this.modal.locator('input[type="checkbox"]').nth(b.i)))) this.unanswered.push(q);
      } else this.unanswered.push(q);
    }    // Everything else: find each control and derive its question text from label / aria / nearest container text
    const ctls = this.modal.locator(CTL_SEL);
    for (let i = 0; i < (await ctls.count()); i++) {
      const ctl = ctls.nth(i);
      if (!(await ctl.isVisible().catch(() => false))) continue;
      if (await ctl.evaluate((el) => !!el.closest('header, footer, nav, [role="search"], [role="navigation"]')).catch(() => false)) continue;
      const q = await ctl.evaluate((el) => {
        const lab = (el as HTMLInputElement).labels?.[0]?.innerText;
        if (lab?.trim()) return lab;
        const aria = el.getAttribute('aria-label');
        if (aria) return aria;
        let n: HTMLElement | null = el.parentElement;
        for (let d = 0; d < 5 && n; d++, n = n.parentElement) {
          const t = n.innerText?.trim();
          if (t) return t;
        }
        return '';
      });
      const question = q.replace(/\*/g, '').split('\n')[0].trim();
      if (!question) continue;
      await this.fillControl(ctl, question);
    }
    this.bank.save();
    if (this.unanswered.length && !this.opts.harvest) return { status: 'needs-input', question: this.unanswered[0] };
    return null;
  }

  /** Our numeric answer for a years/experience question, or null if this is not one (or we have no number for it). */
  private async experienceNumber(q: string): Promise<string | null> {
    if (!EXPERIENCE.test(q) && !/\b(years?|yrs?)\b/i.test(q)) return null;
    const a = await this.resolveAnswer(q, 'number', [], false);
    return a !== null && /^\d+(\.\d+)?$/.test(a.trim()) ? a.trim() : null;
  }

  /** A custom dropdown already shows a chosen value (the text box itself stays empty). */
  private async comboSelected(ctl: Locator): Promise<boolean> {
    return ctl.evaluate((el) => {
      let n: HTMLElement | null = el.parentElement;
      for (let d = 0; d < 4 && n; d++, n = n.parentElement) {
        if (n.querySelector('[class*="single-value"], [class*="singleValue"], [class*="multi-value"]')) return true;
      }
      return false;
    }).catch(() => false);
  }

  /** Open a custom dropdown, ask/resolve the answer against its real options and click the matching option. */
  private async fillCombobox(ctl: Locator, q: string, req: boolean): Promise<void> {
    await ctl.click({ timeout: 3000 }).catch(() => {});
    await this.page.waitForTimeout(600);
    const optLoc = this.modal.locator('[role="option"]:visible');
    const opts = (await optLoc.allInnerTexts().catch(() => [])).map((o) => o.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const small = opts.length > 0 && opts.length <= 40;
    const want = await this.ask(q, small ? 'select' : 'text', small ? opts : [], req);
    if (want === null) { await this.page.keyboard.press('Escape').catch(() => {}); return; }
    if (small) {
      const idx = pickOption(opts, want);
      if (idx >= 0) {
        await optLoc.nth(idx).click({ timeout: 3000 }).catch(() => {});
        await this.page.waitForTimeout(300);
        if (await this.comboSelected(ctl)) return;
      }
      await this.page.keyboard.press('Escape').catch(() => {});
      this.unanswered.push(q);
      return;
    }
    // long lists (country ...): type to filter, then pick the best visible option
    await ctl.fill(want).catch(() => {});
    await this.pickSuggestion(ctl, want);
    if (!(await this.comboSelected(ctl))) await this.page.keyboard.press('Escape').catch(() => {});
  }

  private async fillControl(ctl: Locator, q: string): Promise<void> {
    const req = await ctl.evaluate((el) => {
      if ((el as HTMLInputElement).required || el.getAttribute('aria-required') === 'true') return true;
      if (((el as HTMLInputElement).labels?.[0]?.innerText ?? '').includes('*')) return true;
      let n: HTMLElement | null = el.parentElement;
      for (let d = 0; d < 5 && n; d++, n = n.parentElement) {
        const t = (n.innerText ?? '').trim();
        if (t) return (t.split('\n')[0] ?? '').includes('*');
      }
      return false;
    }).catch(() => true);
    const tag = await ctl.evaluate((el) => el.tagName.toLowerCase());
    if (tag === 'select') {
      const cur = await ctl.evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent?.trim() ?? '');
      const opts = (await ctl.locator('option').allInnerTexts()).map((o) => o.trim());
      if (cur && !/^select/i.test(cur)) {
        // LinkedIn pre-fills answers from earlier applications: an experience answer that differs from ours is corrected
        const num = await this.experienceNumber(q);
        const idx = num ? pickOption(opts, num) : -1;
        if (idx >= 0 && opts[idx] !== cur) {
          await ctl.selectOption({ index: idx });
          log.info(`  corrected pre-filled "${q.slice(0, 60)}": "${cur}" -> "${opts[idx]}"`);
        }
        return;
      }
      const real = opts.filter((o) => o && !/^select/i.test(o));
      const want = await this.ask(q, 'select', real, req);
      if (want === null) return;
      const idx = pickOption(opts, want);
      if (idx >= 0) await ctl.selectOption({ index: idx });
      return;
    }
    if (tag === 'input' || tag === 'textarea') {
      const type = (await ctl.getAttribute('type')) ?? 'text';
      if (['checkbox', 'radio', 'file', 'hidden'].includes(type)) return;
      // Custom dropdowns (Greenhouse / React-select style): open the list, read the options, choose by clicking the option
      if ((await ctl.getAttribute('role').catch(() => null)) === 'combobox') {
        if (await this.comboSelected(ctl)) return;
        await this.fillCombobox(ctl, q, req);
        return;
      }
      const prefilled = (await ctl.inputValue().catch(() => '')).trim();
      if (prefilled) {
        // LinkedIn pre-fills answers from earlier applications: a years/experience number that differs from ours is corrected
        if (/^\d+(\.\d+)?$/.test(prefilled)) {
          const num = await this.experienceNumber(q);
          if (num && num !== prefilled) {
            await ctl.fill(num);
            log.info(`  corrected pre-filled "${q.slice(0, 60)}": "${prefilled}" -> "${num}"`);
          }
        }
        return;
      }
      const ph = (await ctl.getAttribute('placeholder').catch(() => '')) ?? '';
      const isDate = type === 'date' || /dd\s*[\/.-]\s*mm|mm\s*[\/.-]\s*dd/i.test(ph);
      const want = await this.ask(q, tag === 'textarea' ? 'textarea' : type === 'number' ? 'number' : isDate ? 'date' : 'text', [], req);
      if (want === null) return;
      const dm = want.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (isDate && dm) {
        // stored as DD/MM/YYYY; <input type=date> needs ISO, text boxes follow their placeholder order
        const [, d, mo, y] = dm;
        const out = type === 'date' ? `${y}-${mo}-${d}` : /^\s*mm/i.test(ph) ? `${mo}/${d}/${y}` : want;
        await ctl.fill(out);
        return;
      }
      await ctl.fill(want);
      await this.pickSuggestion(ctl, want);    }
  }
}




















