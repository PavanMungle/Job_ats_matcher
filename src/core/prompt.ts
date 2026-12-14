import { createInterface } from 'node:readline/promises';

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
