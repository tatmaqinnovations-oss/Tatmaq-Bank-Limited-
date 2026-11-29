// A mail server that accepts everything and remembers it, so a browser check can read the sign-in code an "email" carried.
import net from 'node:net';

export function mailInbox(port = 2598) {
  const mails = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let buf = '';
    let inData = false;
    let cur = { to: [], data: '' };
    const send = (line) => socket.write(`${line}\r\n`);
    send('220 inbox ESMTP');
    socket.on('data', (chunk) => {
      buf += chunk;
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          cur.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          mails.push(cur);
          cur = { to: [], data: '' };
          send('250 OK');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.toUpperCase();
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) send('250 inbox');
        else if (cmd.startsWith('RCPT TO')) { cur.to.push(line.slice(8)); send('250 OK'); }
        else if (cmd.startsWith('MAIL FROM') || cmd.startsWith('RSET') || cmd.startsWith('NOOP')) send('250 OK');
        else if (cmd === 'DATA') { inData = true; send('354 go'); }
        else if (cmd.startsWith('QUIT')) { send('221 bye'); socket.end(); }
        else send('502 no');
      }
    });
    socket.on('error', () => undefined);
  });
  return {
    mails,
    listen: () => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve)),
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); }),
    /** Waits for the newest six-digit code sent to this address. */
    async codeFor(address, since = 0) {
      for (let i = 0; i < 40; i++) {
        const m = mails.slice(since).reverse().find((x) => x.to.some((t) => t.toLowerCase().includes(address.toLowerCase())));
        const found = m?.data.match(/code is (\d{6})/)?.[1];
        if (found) return found;
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error(`no emailed code arrived for ${address}`);
    },
  };
}
