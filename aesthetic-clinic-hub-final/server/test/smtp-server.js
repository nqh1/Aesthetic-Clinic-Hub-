import { createServer } from 'node:net';

/**
 * A minimal SMTP server for the automated tests (localhost only — no real
 * e-mail is ever sent). It speaks enough SMTP for nodemailer: EHLO, AUTH PLAIN,
 * MAIL FROM, RCPT TO, DATA, RSET, NOOP, QUIT. It never offers STARTTLS, so a
 * client that requires TLS must refuse it. Behaviour switches (mutable):
 *   rejectRecipients  answer RCPT TO with 550
 *   greetingDelayMs   wait before the 220 greeting (a slow mail server)
 * Records: `messages` ({ from, to, raw, headers, text }) and `logins` ({ user, pass }).
 */
export async function startSmtpServer({ rejectRecipients = false, greetingDelayMs = 0 } = {}) {
  const state = { rejectRecipients, greetingDelayMs, messages: [], logins: [] };
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    // A client may drop the connection without QUIT (e.g. a CLI that exits after verify()).
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8');
    const reply = (line) => socket.writable && socket.write(`${line}\r\n`);
    let buffer = '';
    let envelope = null;
    let data = null;
    setTimeout(() => reply('220 smtp.test.local ESMTP test server'), state.greetingDelayMs);
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf('\r\n'); end !== -1; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data !== null) {
          if (line === '.') {
            state.messages.push({ ...envelope, ...parse(data) });
            data = null;
            reply(`250 2.0.0 OK queued as TEST${state.messages.length}`);
          } else data += `${line.startsWith('..') ? line.slice(1) : line}\r\n`;
          continue;
        }
        const command = line.toUpperCase();
        if (command.startsWith('EHLO')) socket.write('250-smtp.test.local\r\n250-AUTH PLAIN\r\n250 8BITMIME\r\n');
        else if (command.startsWith('HELO')) reply('250 smtp.test.local');
        else if (command.startsWith('AUTH PLAIN ')) {
          const [, user, pass] = Buffer.from(line.slice(11), 'base64').toString('utf8').split('\u0000');
          state.logins.push({ user, pass });
          reply('235 2.7.0 Authentication successful');
        } else if (command.startsWith('MAIL FROM:')) {
          envelope = { from: line.slice(10).replace(/[<>]/g, '').split(' ')[0], to: [] };
          reply('250 2.1.0 OK');
        } else if (command.startsWith('RCPT TO:')) {
          if (state.rejectRecipients) reply('550 5.1.1 Mailbox unavailable');
          else {
            envelope.to.push(line.slice(8).replace(/[<>]/g, ''));
            reply('250 2.1.5 OK');
          }
        } else if (command === 'DATA') {
          data = '';
          reply('354 End data with <CR><LF>.<CR><LF>');
        } else if (command === 'RSET' || command === 'NOOP') reply('250 2.0.0 OK');
        else if (command === 'QUIT') {
          reply('221 2.0.0 Bye');
          socket.end();
        } else reply('502 5.5.2 Command not implemented');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return Object.assign(state, {
    port: server.address().port,
    close: () =>
      new Promise((resolve) => {
        sockets.forEach((socket) => socket.destroy());
        server.close(resolve);
      }),
  });
}

/** Headers and the decoded text body of a simple (single-part) message. */
function parse(raw) {
  const [head, ...rest] = raw.split('\r\n\r\n');
  const headers = {};
  head.replace(/\r\n[ \t]+/g, ' ').split('\r\n').forEach((line) => {
    const index = line.indexOf(':');
    if (index > 0) headers[line.slice(0, index).toLowerCase()] = line.slice(index + 1).trim();
  });
  let text = rest.join('\r\n\r\n');
  const encoding = (headers['content-transfer-encoding'] ?? '').toLowerCase();
  if (encoding === 'quoted-printable') {
    text = Buffer.from(text.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16))), 'latin1').toString('utf8');
  } else if (encoding === 'base64') text = Buffer.from(text.replace(/\s+/g, ''), 'base64').toString('utf8');
  return { raw, headers, text };
}
