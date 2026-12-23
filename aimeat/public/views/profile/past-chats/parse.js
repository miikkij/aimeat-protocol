/**
 * @file public/views/profile/past-chats/parse.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads the conversations out of the file a person downloaded from their AI, and makes of
 *   each one the little that is needed to see what it was about and where it was left: its name, its
 *   last day, what the person first asked, what they said last and what the AI answered last.
 *
 *   THREE SHAPES. ChatGPT's `conversations.json` (a tree of messages per conversation, now sometimes
 *   split into `conversations-000.json` and on), Claude's `conversations.json` (a list of messages per
 *   conversation), and Copilot's activity history (a CSV table with one message on each row). The shape
 *   is recognised from the content, never from the file's name.
 *
 *   A conversation nobody can date or that holds no words of the person is left out. Nothing here calls
 *   the server.
 * @structure readExport(file) · parseConversations(text) · csvRows(text) · ReadError · CLIP
 * @usage const { app, conversations } = await readExport(file);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { zipEntries, ZipError } from './zip.js';

/** Why a file gave no conversations: a ZipError code, 'no-conversations' or 'not-readable'. */
export class ReadError extends Error {
  constructor(code) { super(`past conversations: ${code}`); this.code = code; }
}

/** How much of one message is kept. */
export const CLIP = 500;

const clip = (text) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > CLIP ? line.slice(0, CLIP - 1).trimEnd() + '…' : line;
};

/** Seconds since 1970, or a date text, as an ISO time; null when it is neither. */
function timeOf(raw) {
  const ms = typeof raw === 'number' ? raw * 1000 : Date.parse(String(raw ?? ''));
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

/**
 * One conversation from its messages in order, each `{ mine, text }`.
 * @returns {{ title: string, last: string, turns: number, asked: string, said: string, answered: string } | null}
 */
function condense(title, last, messages) {
  const mine = messages.filter((m) => m.mine && m.text);
  if (!mine.length || !last) return null;
  const answers = messages.filter((m) => !m.mine && m.text);
  const asked = clip(mine[0].text);
  const said = mine.length > 1 ? clip(mine[mine.length - 1].text) : '';
  return {
    title: clip(title).slice(0, 160) || asked.slice(0, 80), last, turns: mine.length,
    asked, said, answered: answers.length ? clip(answers[answers.length - 1].text) : '',
  };
}

/** ChatGPT: the branch the person last saw, from its last message back to the first. */
function fromChatGpt(c) {
  const nodes = c.mapping || {};
  const messages = [];
  const seen = new Set();
  for (let id = c.current_node; id && nodes[id] && !seen.has(id); id = nodes[id].parent) {
    seen.add(id);
    const m = nodes[id].message;
    const role = m?.author?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = (m.content?.parts || []).filter((p) => typeof p === 'string').join(' ').trim();
    if (text) messages.unshift({ mine: role === 'user', text });
  }
  return condense(c.title, timeOf(c.update_time ?? c.create_time), messages);
}

/** Claude: a list of messages, whose text stands in `text` or in the parts of `content`. */
function fromClaude(c) {
  const messages = (c.chat_messages || []).map((m) => ({
    mine: m.sender === 'human',
    text: (m.text || (m.content || []).map((p) => (p?.type === 'text' ? p.text : '')).join(' ')).trim(),
  }));
  return condense(c.name, timeOf(c.updated_at ?? c.created_at), messages);
}

/** The rows of a CSV text: quoted fields, doubled quotes and line breaks inside quotes included. */
export function csvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  if (field || row.length) { row.push(field.replace(/\r$/, '')); rows.push(row); }
  return rows;
}

/** Copilot: one message on each row, the conversation's name repeated on every row of it. */
function fromCopilot(text) {
  const rows = csvRows(text);
  const head = (rows.shift() || []).map((c) => c.trim().toLowerCase());
  const col = (...names) => head.findIndex((c) => names.includes(c));
  const at = { chat: col('conversation', 'conversation name'), time: col('time', 'date', 'timestamp'), who: col('author', 'role', 'sender'), text: col('message', 'content', 'text') };
  if (Object.values(at).some((i) => i < 0)) return null;
  const chats = new Map();
  for (const r of rows) {
    const time = timeOf(r[at.time]);
    if (!time || !r[at.text]) continue;
    const name = r[at.chat] || '';
    if (!chats.has(name)) chats.set(name, []);
    const mine = /^(human|user|you)$/i.test((r[at.who] || '').trim());
    chats.get(name).push({ time, mine, text: r[at.text].trim() });
  }
  return [...chats].map(([name, messages]) => {
    messages.sort((a, b) => a.time.localeCompare(b.time));
    return condense(name, messages[messages.length - 1].time, messages);
  });
}

/** What a file's text holds: the AI it came from and its conversations, newest first; null when none. */
export function parseConversations(text) {
  const start = text.trimStart()[0];
  let app = 'Copilot';
  let list;
  if (start === '[' || start === '{') {
    const data = JSON.parse(text);
    const all = Array.isArray(data) ? data : data.conversations;
    if (!Array.isArray(all)) return null;
    if (all.some((c) => c?.mapping)) { app = 'ChatGPT'; list = all.map(fromChatGpt); }
    else if (all.some((c) => Array.isArray(c?.chat_messages))) { app = 'Claude'; list = all.map(fromClaude); }
    else return null;
  } else list = fromCopilot(text);
  if (!list) return null;
  return { app, conversations: list.filter(Boolean).sort((a, b) => b.last.localeCompare(a.last)) };
}

const HOLDS_CONVERSATIONS = /(^|\/)conversations(-\d+)?\.json$/i;

/**
 * The conversations of one downloaded file: the ZIP as it came, or a JSON or CSV file out of it.
 * @param {File} file
 */
export async function readExport(file) {
  let texts;
  try {
    const magic = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    if (magic[0] === 0x50 && magic[1] === 0x4b) {
      const entries = await zipEntries(file);
      const wanted = entries.filter((e) => HOLDS_CONVERSATIONS.test(e.name));
      const used = wanted.length ? wanted : entries.filter((e) => /\.csv$/i.test(e.name));
      texts = [];
      for (const e of used) texts.push(await e.text());
    } else texts = [await file.text()];
  } catch (e) {
    throw new ReadError(e instanceof ZipError ? e.code : 'not-readable');
  }
  let found = null;
  for (const text of texts) {
    let part;
    try { part = parseConversations(text); } catch { throw new ReadError('not-readable'); }
    if (!part) continue;
    found = found ? { app: found.app, conversations: [...found.conversations, ...part.conversations] } : part;
  }
  if (!found?.conversations.length) throw new ReadError('no-conversations');
  found.conversations.sort((a, b) => b.last.localeCompare(a.last));
  return found;
}
