/**
 * @file src/services/refinery-record/message.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pure half of the refinery: a mailbox's message (Gmail or Outlook shape) as one
 *   plain record, the redaction that keeps addresses off the wire, a learned rule's match, the
 *   extraction prompt, and the queue a message lands in. No I/O here, so every rule is a unit test.
 *
 *   These are a mail intake app's browser functions moved to the node, unchanged in what they decide,
 *   so the app's rows read the same whichever side wrote them.
 * @structure MailMessage · parseMessage · listPage · redact · senderAddress · senderDomain · senderOf ·
 *   ruleFor · extractionPrompt · promptRedactions · queueFor · QUEUES
 * @usage import { parseMessage, queueFor } from './message.js';
 * @version-history
 *   v1.1.0 — 2026-12-23 — Security review portion 42. stripHtml and redact read a mail in one pass, and a
 *     subject and a sender are cut to 2000 characters (F-b495286978). The sender is read by the grammar of
 *     the header, so an address written in the display name matches no rule (F-37ba145c83). The mail and its
 *     attachments stand in the extraction prompt as data between tags (F-bcca26fa8b), and the subject and
 *     the attachment text lose their addresses as the body does (F-14a6c72204).
 *   v1.0.0 — 2026-09-29 — Initial (wish aimeat-refinery).
 *   v1.0.1 — 2026-09-29 — stripHtml decodes its entities in one pass. The chain decoded &amp; before
 *     &lt;, so `&amp;lt;` became `<` instead of the text `&lt;` (CodeQL js/double-escaping, alert 1682).
 */
import type { RefineryClass } from '../../data/refinery-classes.js';
import { replaceElements, stripTags } from '../../utils/html-blocks.js';
import { dataBlock } from '../../utils/prompt-data-block.js';

/** The queues a message can be in, in the order a person works through them. */
export const QUEUES = ['selkea', 'epaselva', 'kelvoton', 'ohitettu', 'hyvaksytty', 'lahetetty', 'hylatty'] as const;
export type Queue = typeof QUEUES[number];

export interface MailAttachment { id: string; filename: string; mime: string; size: number }
export interface MailMessage {
  id: string;
  date: string;
  subject: string;
  from: string;
  /** The one address the mail is from, lowercase; '' when its header names more than one. */
  sender?: string;
  text: string;
  attachments: MailAttachment[];
}

/** The most characters of a subject, and of a sender, that the batch keeps: a header has no limit of its own. */
const HEADER_MAX = 2000;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? v as Json : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

export function isGraph(provider: string): boolean { return /microsoft/.test(provider); }

function b64urlText(data: string): string {
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };

/**
 * HTML to readable text, without a DOM: scripts and styles out, tags out, entities that matter in.
 * The entities are decoded in one pass, so each is decoded once: `&amp;lt;` is the text `&lt;`.
 * The elements and the tags are read by the shared one-pass helpers: a mail is as large as its sender
 * makes it, and a pattern that searched for the end from every `<` took minutes on one of a few MB.
 */
export function stripHtml(html: string): string {
  const lines = replaceElements(html, ['script', 'style'], () => ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>|<\/h\d>/gi, '\n');
  return stripTags(lines, ' ')
    .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITIES[name])
    .replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function header(part: Json, name: string): string {
  const headers = Array.isArray(part.headers) ? part.headers as Json[] : [];
  const h = headers.find((x) => str(x.name).toLowerCase() === name);
  return h ? str(h.value) : '';
}

function gmailParts(part: Json, out: { plain: string; html: string; attachments: MailAttachment[] }): void {
  const body = obj(part.body);
  const mime = str(part.mimeType);
  if (str(part.filename) && str(body.attachmentId)) {
    // A logo or a signature picture is an inline image with a Content-ID; a document is not.
    const inline = /^inline/i.test(header(part, 'content-disposition')) || !!header(part, 'content-id');
    if (!(inline && /^image\//i.test(mime))) {
      out.attachments.push({ id: str(body.attachmentId), filename: str(part.filename), mime, size: Number(body.size) || 0 });
    }
  } else if (mime === 'text/plain' && str(body.data)) {
    out.plain += b64urlText(str(body.data)) + '\n';
  } else if (mime === 'text/html' && str(body.data)) {
    out.html += b64urlText(str(body.data)) + '\n';
  }
  for (const p of Array.isArray(part.parts) ? part.parts as Json[] : []) gmailParts(obj(p), out);
}

/** One message resource, whichever mailbox it came from, as the record the pipeline reads. */
export function parseMessage(provider: string, raw: unknown): MailMessage {
  const m = obj(raw);
  if (isGraph(provider)) {
    const body = obj(m.body);
    const from = obj(obj(m.from).emailAddress);
    const address = str(from.address).slice(0, HEADER_MAX);
    const atts = Array.isArray(m.attachments) ? m.attachments as Json[] : [];
    return {
      id: str(m.id), date: str(m.receivedDateTime), subject: str(m.subject).slice(0, HEADER_MAX),
      from: address ? `${str(from.name).slice(0, Math.max(0, HEADER_MAX - address.length - 3))} <${address}>` : '',
      // Outlook gives the address on its own, so the name beside it is never read for one.
      sender: address.trim().toLowerCase(),
      text: (str(body.contentType) === 'html' ? stripHtml(str(body.content)) : str(body.content)).slice(0, 20000),
      attachments: atts.filter((x) => !x.isInline && /fileAttachment/.test(str(x['@odata.type']) || 'fileAttachment'))
        .map((x) => ({ id: str(x.id), filename: str(x.name), mime: str(x.contentType), size: Number(x.size) || 0 })),
    };
  }
  const payload = obj(m.payload);
  const out = { plain: '', html: '', attachments: [] as MailAttachment[] };
  gmailParts(payload, out);
  const internal = Number(m.internalDate);
  const from = header(payload, 'from');
  const sender = senderAddress(from);
  return {
    id: str(m.id),
    date: internal ? new Date(internal).toISOString() : header(payload, 'date'),
    subject: header(payload, 'subject').slice(0, HEADER_MAX),
    from: from.slice(0, HEADER_MAX),
    sender: sender.length <= HEADER_MAX ? sender : '',
    text: (out.plain.trim() || stripHtml(out.html) || str(m.snippet)).slice(0, 20000),
    attachments: out.attachments,
  };
}

/** The message ids of one list page and the token for the next, for either mailbox. */
export function listPage(provider: string, raw: unknown): { ids: string[]; next: string } {
  const d = obj(raw);
  if (isGraph(provider)) {
    const link = str(d['@odata.nextLink']);
    // A nextLink that is not an address ends the paging: no further page is the only safe reading.
    const next = link && URL.canParse(link) ? new URL(link).searchParams.get('$skiptoken') ?? '' : '';
    return { ids: (Array.isArray(d.value) ? d.value as Json[] : []).map((x) => str(x.id)), next };
  }
  return { ids: (Array.isArray(d.messages) ? d.messages as Json[] : []).map((x) => str(x.id)), next: str(d.nextPageToken) };
}

// Email addresses leave the node only as their domain: the classifier needs to know the mail came
// from a bank, not whose inbox it was. (The decision scrubber missed free-text addresses, 2026-09-28.)
const EMAIL_DOMAIN = /[A-Z0-9.-]+\.[A-Z]{2,}/iy;
const isLocalChar = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
  || c === 46 || c === 95 || c === 37 || c === 43 || c === 45;

/**
 * Every `local@domain` with its local part taken out, and how many there were: what
 * `/[A-Z0-9._%+-]+@([A-Z0-9.-]+\.[A-Z]{2,})/gi` finds, read from each `@` outwards. The pattern
 * itself started again at every character of a long word that has no `@` after it.
 */
export function redact(s: string): { text: string; n: number } {
  const src = String(s || '');
  let n = 0;
  let text = '';
  let done = 0;
  for (let i = src.indexOf('@'); i !== -1; i = src.indexOf('@', i + 1)) {
    let start = i;
    while (start > done && isLocalChar(src.charCodeAt(start - 1))) start--;
    if (start === i) continue;
    EMAIL_DOMAIN.lastIndex = i + 1;
    const dom = EMAIL_DOMAIN.exec(src)?.[0];
    if (!dom) continue;
    n++;
    text += `${src.slice(done, start)}[email]@${dom}`;
    done = i + 1 + dom.length;
  }
  return { text: text + src.slice(done), n };
}

/** The index of the character that closes the quoted text or the comment opened at `at`, or -1. */
function closeOf(s: string, at: number): number {
  const quoted = s[at] === '"';
  let depth = 1;
  for (let i = at + 1; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (quoted ? s[i] === '"' : s[i] === ')') { if (--depth === 0) return i; }
    else if (!quoted && s[i] === '(') depth++;
  }
  return -1;
}

/**
 * The one address a From header names, lowercase. The sender writes the display name, so an address
 * in it is no evidence of who sent the mail: quoted text and comments are passed over, and the address
 * in angle brackets counts. '' when the header names two different ones outside them, because a rule
 * learned for either would then answer for the other. A quote or a bracket that is never closed is a
 * plain character.
 */
export function senderAddress(from: string): string {
  const s = String(from || '');
  const angled = new Set<string>();
  let bare = '';
  let closes = { quote: true, comment: true, angle: true };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if ((ch === '"' && closes.quote) || (ch === '(' && closes.comment)) {
      const end = closeOf(s, i);
      if (end >= 0) {
        // A quoted local part belongs to a bare address; before an angle address it is the name.
        if (ch === '"') bare += s.slice(i, end + 1);
        i = end;
        continue;
      }
      closes = ch === '"' ? { ...closes, quote: false } : { ...closes, comment: false };
    } else if (ch === '<' && closes.angle) {
      const end = s.indexOf('>', i + 1);
      if (end >= 0) {
        const inside = s.slice(s.lastIndexOf('<', end) + 1, end).trim().toLowerCase();
        if (inside.includes('@')) { angled.add(inside); bare = ''; }
        i = end;
        continue;
      }
      closes = { ...closes, angle: false };
    }
    bare += ch;
  }
  if (angled.size) return angled.size === 1 && !bare.includes('@') ? [...angled][0] : '';
  const words = new Set(bare.toLowerCase().split(/[\s,;]+/).filter((w) => w.includes('@')));
  if (words.size > 1) return '';
  return words.size === 1 ? [...words][0] : bare.trim().toLowerCase();
}

export function senderDomain(from: string): string {
  const a = senderAddress(from);
  return a.includes('@') ? a.slice(a.lastIndexOf('@') + 1) : '';
}

/** The message's sender and the domain of it, from the address the mailbox gave when it gave one. */
export function senderOf(msg: Pick<MailMessage, 'from' | 'sender'>): { address: string; domain: string } {
  const address = msg.sender ?? senderAddress(msg.from);
  return { address, domain: address.includes('@') ? address.slice(address.lastIndexOf('@') + 1) : '' };
}

export interface RefineryRule { match: 'from' | 'domain' | 'message'; value: string; klass: string; at?: string }

/** The first learned rule that names this message, its sender or its sender's domain. */
export function ruleFor(rules: RefineryRule[], msg: MailMessage): RefineryRule | null {
  const { address: addr, domain: dom } = senderOf(msg);
  return rules.find((r) => (r.match === 'from' && r.value === addr) || (r.match === 'domain' && r.value === dom)
    || (r.match === 'message' && r.value === msg.id)) ?? null;
}

/** How many addresses the extraction prompt leaves out of a message and its attachments, for the row. */
export function promptRedactions(msg: MailMessage, attachmentText: string): number {
  return [msg.from, msg.subject, msg.text, attachmentText].reduce((n, part) => n + redact(part).n, 0);
}

/**
 * The instruction every model gets for one class, built from the class, so no model is told differently.
 * Everything the sender wrote stands after it as data between tags, with the addresses taken out
 * before the text is cut, so half an address is never left at the end. A file the model reads whole
 * (a scan) goes as it is: there is no text to take an address from.
 */
export function extractionPrompt(cls: RefineryClass, msg: MailMessage, attachmentText: string, pictures: number): string {
  const lines = cls.fields.map((f) => `- ${f.name} (${f.type}${f.required ? ', required' : ', optional'}): ${f.describe}`);
  const shape: Record<string, unknown> = {};
  for (const f of cls.fields) shape[f.name] = f.type === 'number' ? 0 : f.type === 'boolean' ? false : '';
  shape._confidence = 0;
  shape._note = '';
  return 'Extract these fields from the email message below and from its attachments.\n'
    + `Document type: ${cls.type} (${cls.describe})\n${lines.join('\n')}\n`
    + 'Use null for a field the message does not state. Never guess a value.\n'
    + 'Also answer "_confidence": a number from 0 to 1 for how sure you are of the whole record, and "_note": one short sentence on anything unclear.\n'
    + `Answer with ONLY a JSON object of this shape: ${JSON.stringify(shape)}\n\n`
    + dataBlock('message', 'the email message and the text of its attachments',
      `From: ${redact(msg.from).text}\nSubject: ${redact(msg.subject).text}\nDate: ${msg.date}\n\n${redact(msg.text).text.slice(0, 12000)}`
      + (attachmentText ? `\n\nATTACHMENT TEXT:\n${redact(attachmentText).text.slice(0, 20000)}` : ''))
    + (pictures ? '\n\nThe attached files are documents whose text is only in the picture; read them.' : '');
}

/** The JSON object in a model's answer, fenced or not; null when there is none. */
export function parseJsonAnswer(text: string): Record<string, unknown> | null {
  const s = String(text || '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const v = JSON.parse(s.slice(a, b + 1)) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  // eslint-disable-next-line aimeat/no-silent-catch -- an answer that is not JSON is this function's null by contract; the caller asks the model again and then fails the message with NO_JSON
  } catch { return null; }
}

export interface Thresholds { clear: number; unclear: number }

/**
 * Where the message goes. A class that is not processed is filed as skipped; a processed one is
 * clear only when every required field is there and both the classifier and the extractor were
 * sure enough, unclear when either was only somewhat sure, and unusable below that.
 */
export function queueFor(
  cls: RefineryClass | null, confidence: number, fields: Record<string, unknown> | null, th: Thresholds,
): Queue {
  if (!cls) return 'kelvoton';
  if (!cls.process) return 'ohitettu';
  if (!fields) return confidence >= th.unclear ? 'epaselva' : 'kelvoton';
  const missing = cls.fields.filter((f) => f.required && (fields[f.name] == null || fields[f.name] === ''));
  const sure = Math.min(confidence, Number(fields._confidence) || 0);
  if (!missing.length && sure >= th.clear) return 'selkea';
  if (sure >= th.unclear) return 'epaselva';
  return 'kelvoton';
}
