/**
 * When LinkedIn rejects a value ("Enter a whole number", "must be larger than 100000"...), these are the
 * automatic corrections to try, in order, before asking the person running the bot.
 */
const SALARY = /ctc|salary|lpa|compensation|package|remuneration|stipend|\bpay\b/i;
const WHOLE = /whole number|integer|without (a )?decimal|no decimal|decimal(s)? (are )?not|digits only|only (contain )?(numbers|digits)/i;

export function fixCandidates(question: string, value: string, message: string, tried: string[] = []): string[] {
  const v = value.trim();
  const num = Number(v.replace(/,/g, ''));
  const out: string[] = [];
  const add = (c: string) => { if (c && c !== v && !tried.includes(c) && !out.includes(c)) out.push(c); };
  if (v && Number.isFinite(num)) {
    const bound = [...message.matchAll(/(\d[\d,]*(?:\.\d+)?)/g)].map((m) => Number(m[1].replace(/,/g, '')));
    const wantsBig = bound.some((b) => b > num * 10);
    // "12.1" LPA typed into a field that wants rupees as a whole number (1210000)
    if (SALARY.test(question) && num > 0 && num < 1000 && (WHOLE.test(message) || wantsBig || /decimal/i.test(message))) add(String(Math.round(num * 100000)));
    // plain whole-number requirement: drop the decimals
    if (!Number.isInteger(num) && (WHOLE.test(message) || /number/i.test(message))) add(String(Math.round(num)));
  } else if (v && /number|digit|decimal|numeric/i.test(message)) {
    // "3 years" / "12 LPA" in a numeric field: keep only the number
    const digits = v.match(/\d[\d,]*(?:\.\d+)?/)?.[0]?.replace(/,/g, '');
    if (digits) add(digits);
  }
  return out;
}
