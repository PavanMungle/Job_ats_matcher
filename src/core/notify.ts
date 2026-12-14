import net from 'node:net';
import tls from 'node:tls';

export interface MailSettings {
  host: string;
  port: number;
  /** true = TLS from the start (port 465); false = plain connection upgraded with STARTTLS (port 587). */
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  to: string;
}

/** Tiny SMTP client (no packages): connect, optional STARTTLS, AUTH LOGIN, send one plain-text mail. */
export async function sendMail(s: MailSettings, subject: string, text: string): Promise<void> {
  const local = /^(localhost|127\.0\.0\.1|::1)$/.test(s.host);
  let sock: net.Socket | tls.TLSSocket = s.secure ? tls.connect({ host: s.host, port: s.port, servername: s.host }) : net.connect({ host: s.host, port: s.port });
  let buf = '';
  let waiter: ((r: string) => void) | null = null;
  const lines: string[] = [];
  const attach = (so: net.Socket) => {
    so.setEncoding('utf8');
    so.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\r\n')) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 2); }
      flush();
    });
  };
  // a reply is complete when a line "NNN text" (space after the code) arrives; "NNN-text" lines continue it
  const flush = () => {
    if (!waiter) return;
    const end = lines.findIndex((l) => /^\d{3} /.test(l) || /^\d{3}$/.test(l));
    if (end < 0) return;
    const reply = lines.splice(0, end + 1).join('\n');
    const w = waiter; waiter = null; w(reply);
  };
  attach(sock);
  const timer = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('mail server timed out')), 25000));
  const read = () => Promise.race([new Promise<string>((res) => { waiter = res; flush(); }), timer]);
  const cmd = async (line: string, ok: string[]) => {
    sock.write(line + '\r\n');
    const r = await read();
    if (!ok.some((c) => r.startsWith(c))) throw new Error(`mail server said: ${r.split('\n').pop()}`);
    return r;
  };
  const errored = new Promise<never>((_, rej) => sock.on('error', rej));
  errored.catch(() => {}); // an error after we are done (e.g. the server resetting the connection) must never crash the bot
  sock.on('error', () => {});
  const run = async () => {
    let r = await read();
    if (!r.startsWith('220')) throw new Error(`mail server said: ${r}`);
    r = await cmd('EHLO bot.local', ['250']);
    if (!s.secure) {
      if (/STARTTLS/i.test(r)) {
        await cmd('STARTTLS', ['220']);
        const plain = sock;
        plain.removeAllListeners('data');
        sock = tls.connect({ socket: plain, servername: s.host });
        sock.on('error', () => {});
        attach(sock);
        r = await cmd('EHLO bot.local', ['250']);
      } else if (!local) {
        throw new Error('mail server does not offer an encrypted connection - not sending the password in plain text');
      }
    }
    if (s.user) {
      await cmd('AUTH LOGIN', ['334']);
      await cmd(Buffer.from(s.user).toString('base64'), ['334']);
      await cmd(Buffer.from(s.pass).toString('base64'), ['235']);
    }
    await cmd(`MAIL FROM:<${s.from}>`, ['250']);
    await cmd(`RCPT TO:<${s.to}>`, ['250', '251']);
    await cmd('DATA', ['354']);
    const body = text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    const msg = [`From: ${s.from}`, `To: ${s.to}`, `Subject: ${subject.replace(/[\r\n]+/g, ' ')}`, `Date: ${new Date().toUTCString()}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', body].join('\r\n');
    await cmd(msg + '\r\n.', ['250']);
    sock.write('QUIT\r\n');
  };
  try {
    await Promise.race([run(), errored]);
  } finally {
    sock.destroy();
  }
}
