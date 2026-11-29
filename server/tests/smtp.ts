import net from 'node:net';

export interface Mail {
  from: string;
  to: string[];
  data: string;
}

/**
 * A tiny mail server that accepts everything and remembers it, so tests can prove that a verification code really was emailed, and what
 * the email said. It speaks just enough SMTP for nodemailer: no TLS, no authentication.
 */
export function fakeSmtp(port = 2599) {
  const mails: Mail[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    let buf = '';
    let inData = false;
    let cur: Mail = { from: '', to: [], data: '' };
    const send = (line: string) => socket.write(`${line}\r\n`);
    send('220 fake.smtp ESMTP');
    socket.on('data', (chunk: string) => {
      buf += chunk;
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          cur.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          mails.push(cur);
          cur = { from: '', to: [], data: '' };
          send('250 OK queued');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.toUpperCase();
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) send('250 fake.smtp');
        else if (cmd.startsWith('MAIL FROM')) { cur.from = line.slice(10); send('250 OK'); }
        else if (cmd.startsWith('RCPT TO')) { cur.to.push(line.slice(8)); send('250 OK'); }
        else if (cmd === 'DATA') { inData = true; send('354 go ahead'); }
        else if (cmd.startsWith('QUIT')) { send('221 bye'); socket.end(); }
        else if (cmd.startsWith('RSET') || cmd.startsWith('NOOP')) send('250 OK');
        else send('502 not implemented');
      }
    });
  });
  return {
    mails,
    listen: () => new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve)),
    close: () => new Promise<void>((resolve) => { sockets.forEach((s) => s.destroy()); server.close(() => resolve()); }),
    /** The most recent six-digit code that was emailed to this address. */
    lastCode(to: string): string {
      const m = [...mails].reverse().find((x) => x.to.some((t) => t.toLowerCase().includes(to.toLowerCase())));
      const code = m?.data.match(/code is (\d{6})/)?.[1];
      if (!code) throw new Error(`no emailed code for ${to}`);
      return code;
    },
  };
}
