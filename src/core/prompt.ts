import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { log } from './logger.js';
import { loadConfig } from './config.js';
import { sendMail } from './notify.js';

export interface Checked { ok: boolean; value: string; hint?: string }

/** Check/normalise a typed answer against the question's data type. */
export function checkAnswer(type: string, options: string[], raw: string): Checked {
  const v = raw.trim();
  if (!v) return { ok: true, value: '' };
  if (type === 'radio' || type === 'select') {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 1 && n <= options.length) return { ok: true, value: options[n - 1] };
    const low = v.toLowerCase();
    const hit = options.find((o) => o.toLowerCase() === low) ?? options.find((o) => o.toLowerCase().startsWith(low)) ?? options.find((o) => o.toLowerCase().includes(low));
    return hit ? { ok: true, value: hit } : { ok: false, value: v, hint: 'pick one of the options (type its number or its text)' };
  }
  if (type === 'number') {
    const num = v.replace(/,/g, '');
    return /^-?\d+(\.\d+)?$/.test(num) ? { ok: true, value: num } : { ok: false, value: v, hint: 'this field needs a number, e.g. 3 or 12.5' };
  }
  if (type === 'date') {
    const m = v.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
    if (!m) return { ok: false, value: v, hint: 'type the date as DD/MM/YYYY, e.g. 15/01/2027' };
    const [d, mo] = [Number(m[1]), Number(m[2])];
    if (d < 1 || d > 31 || mo < 1 || mo > 12) return { ok: false, value: v, hint: 'not a valid DD/MM/YYYY date' };
    return { ok: true, value: `${String(d).padStart(2, '0')}/${String(mo).padStart(2, '0')}/${m[3]}` };
  }
  return { ok: true, value: v };
}

const HINTS: Record<string, string> = {
  radio: 'choose an option by number or text',
  select: 'choose an option by number or text',
  number: 'a number',
  date: 'a date as DD/MM/YYYY',
  textarea: 'free text',
  text: 'free text',
};

/** Ask the person running the bot (in the terminal) how to answer a form question. Empty answer = skip. The answer is validated for the question's type. */
/** If email notifications are on, send one reminder when the question is still unanswered after N seconds. Returns a function that cancels it. */
function startWaitReminder(question: string, job: string): () => void {
  let t: NodeJS.Timeout | undefined;
  try {
    const n = loadConfig().notify;
    const pass = n.pass || process.env.NOTIFY_SMTP_PASS || '';
    if (n.enabled && n.smtpHost && n.to) {
      t = setTimeout(() => {
        const text = `The company-site apply bot is waiting for your answer in the terminal.\n\nJob: ${job}\nQuestion: ${question.slice(0, 200)}\n\nIt has been waiting ${n.afterSeconds} seconds. Open the terminal where it is running and type the answer (Enter = skip this job).`;
        sendMail({ host: n.smtpHost, port: n.smtpPort, secure: n.secure, user: n.user, pass, from: n.from || n.user || n.to, to: n.to }, 'Company-site apply bot needs your input', text)
          .then(() => log.info('  no answer yet - reminder email sent'))
          .catch((e) => log.warn(`  could not send the reminder email: ${(e as Error).message}`));
      }, n.afterSeconds * 1000);
    }
  } catch { /* notifications are optional - never block asking */ }
  return () => { if (t) clearTimeout(t); };
}

/** With reminder emails on: how long to wait in total before giving up on a question (reminder time + extra minutes). null = wait forever. */
function giveUpAfterMs(): number | null {
  try {
    const n = loadConfig().notify;
    return n.enabled ? Math.round((n.afterSeconds + n.skipAfterMinutes * 60) * 1000) : null;
  } catch { return null; }
}

export async function promptUser(question: string, type: string, options: string[], job: string): Promise<string> {
  const stopReminder = startWaitReminder(question, job);
  try {
    return await promptUserInner(question, type, options, job, giveUpAfterMs());
  } finally {
    stopReminder();
  }
}

async function promptUserInner(question: string, type: string, options: string[], job: string, giveUpMs: number | null): Promise<string> {
  // File mode (--ask-file): another program (or an assistant) answers through data/ask/answer.json instead of the terminal.
  if (process.env.ASK_FILE) return askViaFile(question, type, options, job, giveUpMs ? Math.ceil(giveUpMs / 1000) : 1200);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ac = new AbortController();
  const giveUp = giveUpMs ? setTimeout(() => ac.abort(), giveUpMs) : undefined;
  try {
    if (type === 'handover') { console.log(`\n>>> YOUR TURN. Applying to: ${job}`); console.log(`  ${question}`); }
    else { console.log(`\n? NEW QUESTION - not in the automation yet. Applying to: ${job}`); console.log(`  "${question}"  [${type}: ${HINTS[type] ?? type}]`); }
    if (options.length) options.forEach((o, i) => console.log(`    ${i + 1}) ${o}`));
    for (;;) {
      let raw: string;
      try {
        raw = await rl.question(type === 'handover' ? '  Type done when finished (Enter = skip this job): ' : '  Your answer (Enter = skip this job): ', { signal: ac.signal });
      } catch {
        console.log('');
        log.warn(`  no answer after ${Math.round((giveUpMs ?? 0) / 60000 * 10) / 10} minutes - skipping this job and moving on`);
        return '';
      }
      const c = checkAnswer(type, options, raw);
      if (c.ok) {
        if (c.value && type !== 'handover') console.log(`  -> saved to the automation as "${c.value}"`);
        return c.value;
      }
      console.log(`  ! ${c.hint}`);
    }
  } finally {
    if (giveUp) clearTimeout(giveUp);
    rl.close();
  }
}

/** Ask one question in the terminal; Enter returns `fallback`. Returns `fallback` without asking when there is no interactive terminal. */
export async function askLine(question: string, fallback: string): Promise<string> {
  if (!process.stdin.isTTY) return fallback;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const raw = (await rl.question(`${question} [${fallback}]: `)).trim();
    return raw || fallback;
  } finally {
    rl.close();
  }
}

const ASK_DIR = 'data/ask';
const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Writes data/ask/pending.json and waits (up to 20 min) for data/ask/answer.json = { "answer": "..." }.
 * An empty answer skips the job. Used by --ask-file runs so someone else can answer the question.
 */
async function askViaFile(question: string, type: string, options: string[], job: string, limitSec = 1200): Promise<string> {
  mkdirSync(ASK_DIR, { recursive: true });
  rmSync(`${ASK_DIR}/answer.json`, { force: true });
  writeFileSync(`${ASK_DIR}/pending.json`, JSON.stringify({ question, type, options, job, at: new Date().toISOString() }, null, 2));
  log.warn(`WAITING FOR ANSWER | ${job} | "${question}" [${type}]${options.length ? ' options: ' + options.slice(0, 12).join(' / ') : ''}`);
  for (let i = 0; i < limitSec; i++) {
    if (existsSync(`${ASK_DIR}/answer.json`)) {
      await sleepMs(300);
      let ans = '';
      try { ans = String(JSON.parse(readFileSync(`${ASK_DIR}/answer.json`, 'utf8').replace(/^\uFEFF/, '')).answer ?? ''); } catch { /* treat as skip */ }
      rmSync(`${ASK_DIR}/answer.json`, { force: true });
      rmSync(`${ASK_DIR}/pending.json`, { force: true });
      const c = checkAnswer(type, options, ans);
      if (!c.ok) { log.warn(`  answer "${ans}" is not valid for this question (${c.hint}) - skipping this question`); return ''; }
      log.info(`  answer received: "${c.value}"`);
      return c.value;
    }
    await sleepMs(1000);
  }
  rmSync(`${ASK_DIR}/pending.json`, { force: true });
  log.warn(`  no answer within ${Math.round(limitSec / 6) / 10} minutes - skipping this question`);
  return '';
}
