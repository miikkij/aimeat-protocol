/**
 * @file scripts/lib/sandbox-smtp-sink.mjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A mail sink for the sandbox: an SMTP server on 127.0.0.1 that takes every message
 *   the sandbox node sends and delivers none, and an HTTP read of what arrived. A feature whose
 *   secret reaches a person only by mail (a booking's confirmation link, a sign-in link) can then be
 *   tried on the sandbox with one curl: `GET /mails?to=<address>` answers the newest messages first,
 *   each with its subject, its text and the links in it.
 *
 *   NOTHING LEAVES THE MACHINE. It listens on loopback only, it relays nothing, and it keeps the last
 *   200 messages in memory; a restart forgets them. The sandbox starts it only when asked
 *   (AIMEAT_SANDBOX_SMTP=1, scripts/sandbox.ts), and points the node's SMTP at it.
 * @usage node scripts/lib/sandbox-smtp-sink.mjs <smtp port> <http port>
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus): the sandbox had no way
 *     to show a mailed link.
 */
import { createServer as createTcp } from 'node:net';
import { createServer as createHttp } from 'node:http';

const SMTP_PORT = Number(process.argv[2]);
const HTTP_PORT = Number(process.argv[3]);
if (!Number.isInteger(SMTP_PORT) || !Number.isInteger(HTTP_PORT)) {
  console.error('usage: node scripts/lib/sandbox-smtp-sink.mjs <smtp port> <http port>');
  process.exit(2);
}

const KEEP = 200;
/** @type {Array<{ at: string, to: string[], subject: string, text: string, links: string[] }>} */
const mails = [];

/** Quoted-printable to text: soft line breaks removed, =XX bytes decoded as UTF-8. */
function decodeQuotedPrintable(s) {
  const joined = s.replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < joined.length; i++) {
    const hex = joined[i] === '=' ? joined.slice(i + 1, i + 3) : '';
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) { bytes.push(parseInt(hex, 16)); i += 2; } else bytes.push(...Buffer.from(joined[i], 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

/** The readable text of a raw message: its text/plain part when it has one, decoded. */
function textOf(raw) {
  const plain = /Content-Type: text\/plain[^\r\n]*\r?\n(?:[A-Za-z-]+: [^\r\n]*\r?\n)*\r?\n([\s\S]*?)(?:\r?\n--[^\r\n]+|$)/i.exec(raw);
  const part = plain ? plain[0] : raw;
  const body = plain ? plain[1] : raw.slice(raw.search(/\r?\n\r?\n/) + 2);
  if (/Content-Transfer-Encoding: base64/i.test(part)) return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  return /Content-Transfer-Encoding: quoted-printable/i.test(part) ? decodeQuotedPrintable(body) : body;
}

function subjectOf(raw) {
  const m = /^Subject: ([^\r\n]*(?:\r?\n[ \t][^\r\n]*)*)/im.exec(raw);
  if (!m) return '';
  return m[1].replace(/\r?\n[ \t]/g, ' ').replace(/=\?UTF-8\?([BQ])\?([^?]*)\?=/gi, (_, kind, data) =>
    kind.toUpperCase() === 'B' ? Buffer.from(data, 'base64').toString('utf8') : decodeQuotedPrintable(data.replace(/_/g, ' ')));
}

createTcp((socket) => {
  let buffer = '';
  let inData = false;
  let to = [];
  const say = (line) => socket.write(`${line}\r\n`);
  socket.setEncoding('utf8');
  say('220 sandbox mail sink');
  socket.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      if (inData) {
        const end = buffer.indexOf('\r\n.\r\n');
        if (end < 0) return;
        // A line that starts with a dot was sent with a second one (RFC 5321 4.5.2).
        const raw = buffer.slice(0, end).replace(/\r\n\.\./g, '\r\n.');
        buffer = buffer.slice(end + 5);
        inData = false;
        const text = textOf(raw);
        mails.unshift({ at: new Date().toISOString(), to, subject: subjectOf(raw), text, links: text.match(/https?:\/\/[^\s<>"]+/g) ?? [] });
        if (mails.length > KEEP) mails.length = KEEP;
        to = [];
        say('250 kept, not delivered');
        continue;
      }
      const eol = buffer.indexOf('\r\n');
      if (eol < 0) return;
      const line = buffer.slice(0, eol);
      buffer = buffer.slice(eol + 2);
      const verb = line.slice(0, 4).toUpperCase();
      if (verb === 'EHLO' || verb === 'HELO') say('250 sandbox');
      else if (verb === 'RCPT') { to.push((/<([^>]*)>/.exec(line)?.[1] ?? '').toLowerCase()); say('250 ok'); }
      else if (verb === 'DATA') { inData = true; say('354 end with a line holding one dot'); }
      else if (verb === 'QUIT') { say('221 bye'); socket.end(); return; }
      else say('250 ok');
    }
  });
  socket.on('error', () => undefined);
}).listen(SMTP_PORT, '127.0.0.1');

createHttp((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const to = (url.searchParams.get('to') ?? '').toLowerCase();
  const found = to ? mails.filter(m => m.to.includes(to)) : mails;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ count: found.length, mails: found.slice(0, 20) }, null, 2));
}).listen(HTTP_PORT, '127.0.0.1');

console.log(`sandbox mail sink: SMTP 127.0.0.1:${SMTP_PORT}, read at http://127.0.0.1:${HTTP_PORT}/mails`);
