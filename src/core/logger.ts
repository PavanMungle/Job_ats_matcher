import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Terminal + file logger.
 *  - Levels: debug < info < warn < error. Default shows info and above; `--verbose` (or LOG_LEVEL=debug) shows debug too.
 *  - Local-time stamps, colours when the terminal supports them (NO_COLOR disables).
 *  - Every line is also appended (without colours) to data/logs/run-YYYY-MM-DD.log.
 */
type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };
let threshold: Level = (process.env.LOG_LEVEL as Level) in ORDER ? (process.env.LOG_LEVEL as Level) : 'info';
const useColor = !!process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string, s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const pad = (n: number) => String(n).padStart(2, '0');
const ts = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

const LOG_DIR = join('data', 'logs');
let dirReady = false;
function toFile(line: string): void {
  try {
    if (!dirReady) { mkdirSync(LOG_DIR, { recursive: true }); dirReady = true; }
    const d = new Date();
    appendFileSync(join(LOG_DIR, `run-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.log`), line + '\n');
  } catch { /* logging must never break a run */ }
}

function emit(level: Level, label: string, colour: string, m: string, tag = ''): void {
  if (ORDER[level] < ORDER[threshold]) return;
  const plain = `[${ts()}] ${label}${m}`;
  toFile(plain);
  const out = `${paint('90', `[${ts()}]`)} ${label ? paint(colour, label) : ''}${tag ? paint(colour, m) : m}`;
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(out);
}

export const log = {
  setLevel: (l: Level) => { threshold = l; },
  debug: (m: string) => emit('debug', 'DEBUG ', '90', m, 'c'),
  info: (m: string) => emit('info', '', '0', m),
  /** Positive outcome (applied). */
  ok: (m: string) => emit('info', '', '32', m, 'c'),
  /** Neutral progress line inside a job (questions/answers, steps). */
  step: (m: string) => emit('info', '  ', '36', m, 'c'),
  warn: (m: string) => emit('warn', 'WARN ', '33', m, 'c'),
  error: (m: string) => emit('error', 'ERROR ', '31', m, 'c'),
};
