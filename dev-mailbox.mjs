/**
 * A mailbox for development: accepts any email over SMTP and shows it in a web page, so you can read the sign-in codes an installation
 * would email to people without a real email service. Nothing is delivered anywhere. Never use it on a real deployment.
 *
 *   npm run dev:mailbox                    SMTP on 1025, inbox on http://localhost:8025
 *   SMTP_URL=smtp://127.0.0.1:1025  MAIL_FROM="Tatmaq <bank@example.test>"    (in the app's environment)
 */
import http from 'node:http';
import net from 'node:net';

const SMTP_PORT = Number(process.env.SMTP_PORT ?? 1025);
const WEB_PORT = Number(process.env.MAILBOX_PORT ?? 8025);
const mails = [];

const smtp = net.createServer((socket) => {
  socket.setEncoding('utf8');
  let buf = '';
  let inData = false;
  let cur = { to: [], data: '' };
  const send = (line) => socket.write(`${line}\r\n`);
  send('220 dev-mailbox ESMTP');
  socket.on('data', (chunk) => {
    buf += chunk;
    for (;;) {
      if (inData) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        cur.data = buf.slice(0, end);
        buf = buf.slice(end + 5);
        inData = false;
        mails.unshift({ ...cur, at: new Date() });
        mails.length = Math.min(mails.length, 50);
        cur = { to: [], data: '' };
        send('250 OK');
        continue;
      }
      const nl = buf.indexOf('\r\n');
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 2);
      const cmd = line.toUpperCase();
      if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) send('250 dev-mailbox');
      else if (cmd.startsWith('RCPT TO')) { cur.to.push(line.slice(8)); send('250 OK'); }
      else if (cmd.startsWith('MAIL FROM') || cmd.startsWith('RSET') || cmd.startsWith('NOOP')) send('250 OK');
      else if (cmd === 'DATA') { inData = true; send('354 go ahead'); }
      else if (cmd.startsWith('QUIT')) { send('221 bye'); socket.end(); }
      else send('502 not implemented');
    }
  });
  socket.on('error', () => undefined);
});

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/** Pulls the readable text out of the raw message: the subject, and the part after the headers. */
function readable(raw) {
  const [head, ...rest] = raw.split('\r\n\r\n');
  const subject = head.match(/^Subject: (.*)$/im)?.[1] ?? '(no subject)';
  let body = rest.join('\n\n');
  if (/Content-Transfer-Encoding: quoted-printable/i.test(head)) {
    body = body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  }
  return { subject, body };
}

http
  .createServer((_req, res) => {
    const rows = mails
      .map((m) => {
        const { subject, body } = readable(m.data);
        return `<article><h2>${esc(subject)}</h2><p class="meta">To ${esc(m.to.join(', '))} · ${m.at.toLocaleTimeString()}</p><pre>${esc(body.trim())}</pre></article>`;
      })
      .join('') || '<p>No email yet. Sign-in codes appear here as soon as they are sent.</p>';
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="3"><title>Development mailbox</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#0e1b2c}article{border:1px solid #e2e8f0;border-radius:12px;padding:1rem 1.25rem;margin:1rem 0}h2{margin:0;font-size:1.05rem}.meta{color:#64748b;margin:.25rem 0 .75rem;font-size:.85rem}pre{white-space:pre-wrap;margin:0;font:inherit}</style>
<h1>Development mailbox</h1><p class="meta">Nothing here was sent anywhere. For development only.</p>${rows}`);
  })
  .listen(WEB_PORT, '0.0.0.0', () => console.log(`Dev mailbox: SMTP on ${SMTP_PORT}, inbox on http://localhost:${WEB_PORT}`));
smtp.listen(SMTP_PORT, '0.0.0.0');
