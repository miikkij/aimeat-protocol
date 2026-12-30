/**
 * @file src/services/security/auth-audit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal log: one line per request this node turned away at the door, written to
 *   a file an operator can read, grep and keep.
 *
 *   WHY A FILE AND NOT A COUNTER. `aimeat_auth_failures_total` says five people were refused since
 *   boot and nothing else. The question an operator actually has is who tried, from where, at which
 *   door, and with what — and a counter cannot answer any of it. This is the answer, in the one
 *   shape that survives being read a month later by somebody with grep and no tooling.
 *
 *   WHY NOT ACCOUNT EVENTS. Those are things that happened to a PERSON, keyed on their account. A
 *   401 from a stranger has no account to key on: not knowing who they are is the whole event.
 *
 *   WHAT IS NEVER WRITTEN. The credential itself, in any form that could be replayed: no bearer
 *   token, no password, no cookie, no token that is part of an address. What IS written is a short digest of the credential presented,
 *   which is what turns a wall of refusals into a story — the same eight characters four hundred
 *   times is one dead token being retried, and four hundred different ones is somebody guessing.
 *   The digest is truncated so it identifies a credential across lines without being one.
 *
 *   BOUNDED BY CONSTRUCTION. The volume here is chosen by whoever is attacking, not by this node,
 *   so an unbounded file is a way to fill an operator's disk from the outside. The file rotates at
 *   a byte ceiling and exactly one generation is kept. Losing the oldest refusals is the right
 *   trade against losing the node.
 *
 *   ONLY A REFUSAL LOG IS WRITTEN TO. The path is a setting, and a path can name any file the node may
 *   write. So a line is appended to a file that is new, empty or already a refusal log, and a rotation
 *   renames such a file only, and never over another file at `<path>.1`. Otherwise the line is not
 *   written: the log says so once, and authLogStatus gives the reason to the Security page. A terminal,
 *   a pipe or another device is appended to and never read or renamed.
 *
 *   NEVER IN THE WAY. Recording a refusal must not be able to change one. Every write is
 *   synchronous but tiny, and every failure is swallowed after one warning: a node that cannot
 *   write its log still has to be able to refuse people.
 * @structure AuthFailureContext · AuthFailureRecord · recordAuthFailure · markRefusalRecorded · refusalMarkOf ·
 *   readRecentAuthFailures · authLogStatus · RefusalLogFault · credentialDigest · configureAuthAudit
 * @usage
 *   configureAuthAudit(config);                       // once, at boot
 *   recordAuthFailure(ctx, { status: 401, code: 'AUTH_REQUIRED', reason: 'no credential' });
 * @version-history
 *   2026-12-30 — A token in the path of a refused request is written, sent and given to the usage watch as
 *     its digest (PATH_CREDENTIALS): the working link stood in the file and in the monitoring.
 *   2026-12-26 — Every field of a line has a longest length, and an Authorization scheme the node does not
 *     know is written as `other` (security review portion 66, F-c28c89e920).
 *   2026-12-23 — A file that is no refusal log gets no line, is not renamed and is not read, and the
 *     status says why (security review portion 50, F-9ba4f4fe37).
 *   2026-12-23 — The path of a refused request is cut to PATH_MAX characters, as the user agent is
 *     (security review portion 45, F-4e159f2ed2).
 *   2026-12-17 — The address is cut to security.ip_precision_v4 / _v6 before the line is written or
 *     sent, and onAuthFailureRecorded tells the usage watch of every refusal
 *     (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-). The file and its ceiling are
 *     read from the running config on every line, so a change on the Config page applies at once, as
 *     the two settings promised; they were copied at boot and a change waited for a restart.
 *   2026-11-15 — recordAuthFailure sends the same fields to the organisation's monitoring
 *     (services/siem/siem-export.ts, team setup T10), also when the file is off.
 *   2026-10-16 — markRefusalRecorded/refusalMarkOf: a writer marks the response it recorded, so the
 *     response recorder (middleware/refusal-recorder.ts) writes every other 401 and 403 once; status
 *     400 for a wrong one-time code, which that route answers with 400 (QA audit S1-02, E2-03).
 *   v1.2.0 — 2026-09-05 — authLogStatus: on or off, the file, its size and the older generation's,
 *     for the Security page's log line and its "how much history is readable" honesty.
 *   v1.1.0 — 2026-08-17 — readRecentAuthFailures: the operator-facing tail reader over both
 *     generations, so the admin Security tab can show the list instead of a count.
 *   v1.0.0 — 2026-08-17 — Initial: who was refused, at which door, and with what.
 */
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readSync, renameSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import type { AimeatConfig } from '../../config-types.js';
import { logger } from '../../utils/logger.js';
import { siemEmit } from '../siem/siem-export.js';
import { truncateIp } from '../../utils/ip-precision.js';

/**
 * Everything about the refused request this log needs, as PLAIN DATA.
 *
 * Deliberately not a `Request`. A service that takes one can only ever be called from an HTTP door,
 * and this project has already paid for that once: an ownership check written around a Request
 * could not be called from the MCP surface, so the MCP surface called nothing and any agent with
 * the right scope could act on another owner's extension. Whoever refuses somebody hands over what
 * they know; the shape does not care where they were standing.
 */
export interface AuthFailureContext {
  method: string;
  path: string;
  ip: string;
  host: string;
  userAgent: string;
  /** The Authorization header AS PRESENTED. Used only to derive `kind` and a truncated digest; the
   *  value itself is never written anywhere. */
  authorization?: string;
  /** Whether a cookie was presented, when no Authorization header was. */
  hasCookie: boolean;
  /** Who the caller claimed to be, when the credential parsed far enough to say. */
  principal?: { sub: string; owner: string; roles: string[]; app?: string; anonymous?: boolean };
}

/** One refused request. Written as a single JSON line so a file of them is both greppable and parsable. */
export interface AuthFailureRecord {
  /** 401 when no usable credential was presented, 403 when a real one lacked the authority, 400 for
   *  a wrong one-time code on a route that answers it with 400 (the password reset code). */
  status: 400 | 401 | 403;
  /** The envelope code the caller received, so a line here matches what they saw. */
  code: string;
  /** Why, in the node's own words. The 401 message, or the role/scope that was missing. */
  reason: string;
}

const RECORDED = Symbol.for('aimeat.refusalRecorded');

/** What a writer marked on the response it recorded: the line written, the 401 counter moved. */
export interface RefusalMark { logged: boolean; counted: boolean }

/**
 * Mark a response whose refusal this writer recorded (auth/deny.ts, the tarpit), so the response
 * recorder does not write it a second time. `counted`: auth_failures_total was moved too. Takes the
 * response as an opaque object: this module reads no Express type.
 */
export function markRefusalRecorded(response: object, opts: { counted?: boolean } = {}): void {
  const r = response as { [RECORDED]?: RefusalMark };
  r[RECORDED] = { logged: true, counted: !!opts.counted || !!r[RECORDED]?.counted };
}

/** The mark markRefusalRecorded left on a response, or undefined. */
export function refusalMarkOf(response: object): RefusalMark | undefined {
  return (response as { [RECORDED]?: RefusalMark })[RECORDED];
}

let filePath = '';
let maxBytes = 0;
let warned = false;
// The running config, read on every line for the address precision, which an operator changes
// without a restart (security.ip_precision_v4 / _v6). Null keeps the whole address.
// process-local: every process binds the same config at boot.
let precisionFrom: Pick<AimeatConfig, 'ipPrecisionV4' | 'ipPrecisionV6'> | null = null;
// process-local: the usage watch's listener (services/usage-watch/watch.ts), told of every refusal.
const listeners: Array<(fields: RefusalLineFields, ts: string) => void> = [];

/** The fields of one refusal line, as the file, the SIEM export and the usage watch get them. */
export interface RefusalLineFields {
  status: number; code: string; reason: string; method: string; path: string; ip: string; host: string; ua: string;
  credential: string; credential_digest: string;
  principal?: { sub: string; owner: string; roles: string[]; app?: string; anonymous?: boolean };
}

/**
 * Be told of every refusal as it is recorded, whether or not the file is kept. A listener must be
 * cheap and must not throw; a throw is caught. Returns the unsubscribe.
 */
export function onAuthFailureRecorded(listener: (fields: RefusalLineFields, ts: string) => void): () => void {
  listeners.push(listener);
  return () => { const i = listeners.indexOf(listener); if (i >= 0) listeners.splice(i, 1); };
}

// The running config the file and its ceiling are read from on every line, so a change of
// security.auth_log_path or auth_log_max_bytes on the Config page applies at once, as the settings
// say. Until 2026-12-17 both were copied at boot and a change waited for the next start.
// process-local: every process binds the same config at boot and writes its own lines.
let liveLog: Pick<AimeatConfig, 'authLogPath' | 'authLogMaxBytes'> | null = null;

/** Wire the log at boot. Called once; an unset path disables the log entirely. */
export function configureAuthAudit(config: Pick<AimeatConfig, 'authLogPath' | 'authLogMaxBytes' | 'ipPrecisionV4' | 'ipPrecisionV6'>): void {
  liveLog = config;
  precisionFrom = config;
  warned = false;
  faultWarned = '';
}

/** Test seam: the same wiring without a whole config. */
export function configureAuthAuditForTest(path: string, bytes: number): void {
  liveLog = null;
  filePath = path;
  maxBytes = bytes;
  warned = false;
  faultWarned = '';
}

/** The log file now: the running config's, or the test seam's. Empty: the log is off. */
function logPath(): string { return liveLog ? (liveLog.authLogPath ?? '') : filePath; }
/** The rotation ceiling now. */
function logMax(): number { return liveLog ? (liveLog.authLogMaxBytes ?? 0) : maxBytes; }

/**
 * A short, stable digest of the credential that was presented.
 *
 * Enough to say "this is the same one again" across lines and across days; far too little to be
 * one. Twelve hex characters of a SHA-256, which is not reversible and not replayable, and the
 * empty string when nothing was presented — because "they sent no credential at all" is itself the
 * finding on most of these lines.
 */
export function credentialDigest(raw: string | undefined | null): string {
  if (!raw) return '';
  return createHash('sha256').update(raw).digest('hex').slice(0, 12);
}

/** The Authorization schemes a line names. Any other word before the space is written as `other`: it is text
 *  the caller chose, of any length, and can be a secret somebody sent in the wrong place. */
const KNOWN_SCHEMES = new Set(['bearer', 'basic', 'dpop', 'digest', 'negotiate', 'ntlm', 'oauth', 'token', 'apikey']);

/** The credential as presented, without reading its value: only where it came from and its digest. */
function credentialOf(ctx: AuthFailureContext): { kind: string; digest: string } {
  const header = ctx.authorization;
  if (typeof header === 'string' && header.length > 0) {
    const space = header.indexOf(' ');
    const word = space > 0 ? header.slice(0, space).toLowerCase() : 'raw';
    const scheme = space <= 0 || KNOWN_SCHEMES.has(word) ? word : 'other';
    const value = space > 0 ? header.slice(space + 1) : header;
    // `pat-` and `eyJ` are the two shapes worth telling apart on sight: a personal access token
    // being retried is an operator's own thing gone stale, a JWT is a session or an agent.
    const kind = value.startsWith('pat-') ? 'pat' : value.startsWith('eyJ') ? `${scheme}-jwt` : scheme;
    return { kind, digest: credentialDigest(value) };
  }
  if (ctx.hasCookie) return { kind: 'cookie', digest: '' };
  return { kind: 'none', digest: '' };
}

/**
 * The addresses whose path holds a credential: the text before it, the credential, and what must follow it
 * when the same position holds an ordinary name on other routes. A new route with a token in its path is
 * added here. Case-insensitive, as Express matches a path.
 */
const PATH_CREDENTIALS: ReadonlyArray<{ at: RegExp; code?: true }> = [
  { at: /((?:^|\s)\/v1\/(?:kyc\/links|invitations|download|exports\/download|upload|reuse\/files|connections\/media|oauth-rounds)\/)([^/\s"]+)()/gi },
  { at: /((?:^|\s)\/v1\/docsign\/wallet\/)([^/\s"]+)(\/)/gi },
  { at: /((?:^|\s)\/v1\/docsign\/wallet\/[^/\s"]+\/document\/)([^/\s"]+)()/gi },
  { at: /((?:^|\s)\/v1\/docsign\/requests\/[^/\s"]+\/wallet\/)([^/\s"]+)()/gi },
  { at: /((?:^|\s)\/p\/)([^/\s"]+)()/gi },
  { at: /((?:^|\s)\/v1\/agents\/verify\/info\/)([^/\s"]+)()/gi, code: true },
  { at: /((?:^|\s)\/v1\/ecosystem-apps\/)([^/\s"]+)(\/approve(?![^/\s"]))/gi, code: true },
];

/**
 * A path, or a sentence that names one, without the credential in it: its digest stands there, as it does
 * for the Authorization header. A code a person types is too short for a digest, so it is only named.
 */
function withoutPathCredential(text: string): string {
  return PATH_CREDENTIALS.reduce((t, { at, code }) => t.replace(at, (_all, before: string, value: string, after: string) =>
    `${before}${code ? ':code' : `~${credentialDigest(value)}`}${after}`), text);
}

/** How every line of this log begins, in every version of it (recordAuthFailure). */
const LINE_START = /^\{"ts":"\d{4}-\d\d-\d\dT[^"]{1,40}","status":\d{3},"code":"/;
/** Bytes read to see how a file begins; longer than the longest start of a line. */
const HEAD_BYTES = 128;

/**
 * Why no line is written now. `not_a_refusal_log`: the file at the path holds something else.
 * `older_file_not_a_refusal_log`: the log is full, and the file its older lines would replace,
 * `<path>.1`, holds something else.
 */
export type RefusalLogFault = 'not_a_refusal_log' | 'older_file_not_a_refusal_log';

/** Whether the log may append to, rename or replace what is at `path`: nothing, an empty file, a refusal log or a device. */
function isOurs(path: string): boolean {
  const s = statSync(path, { throwIfNoEntry: false });
  if (!s) return true;
  if (s.isDirectory()) return false;
  // A pipe or a terminal: reading it would wait for somebody to write.
  if (!s.isFile() || s.size === 0) return true;
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(HEAD_BYTES);
    const read = readSync(fd, head, 0, HEAD_BYTES, 0);
    return LINE_START.test(head.toString('utf-8', 0, read));
  } finally {
    closeSync(fd);
  }
}

/** Whether the file is past the ceiling, so the next line starts a new one. */
function isFull(path: string): boolean {
  const max = logMax();
  const s = max > 0 ? statSync(path, { throwIfNoEntry: false }) : undefined;
  return !!s?.isFile() && s.size >= max;
}

/** What stops a line from being written at `path` now, or null. */
function faultOf(path: string): RefusalLogFault | null {
  if (!isOurs(path)) return 'not_a_refusal_log';
  return isFull(path) && !isOurs(`${path}.1`) ? 'older_file_not_a_refusal_log' : null;
}

const FAULT_TEXT: Record<RefusalLogFault, string> = {
  not_a_refusal_log: 'the file at security.auth_log_path is not a refusal log, so no refusal is written to it and it is left as it is; name a new file',
  older_file_not_a_refusal_log: 'the refusal log is full, and the file its older lines would replace (the same name with .1) is not a refusal log, so no more refusals are written; move that file or name a new log file',
};
// process-local: the path and fault this process warned of, so one wrong path is one line in the log.
let faultWarned = '';

/** Rotate when the file has grown past the ceiling. One generation, then the oldest is dropped. */
function rotateIfNeeded(path: string): void {
  if (isFull(path)) renameSync(path, `${path}.1`);
}

/** Append one line when the file is this log's own. */
function writeLine(path: string, line: string): void {
  const fault = faultOf(path);
  if (fault) {
    if (faultWarned !== `${fault} ${path}`) {
      faultWarned = `${fault} ${path}`;
      logger.warn(`auth-audit: ${FAULT_TEXT[fault]}`, { path });
    }
    return;
  }
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  rotateIfNeeded(path);
  appendFileSync(path, line + '\n', 'utf-8');
}

/** The most characters of a path in the log; the longest path of this node's own routes is far shorter. */
const PATH_MAX = 1000;
/** The most characters of the other fields that come from the request or name a value of it. A host name
 *  has at most 253 and a port; an IPv6 address with a zone is far under 100; the reasons are the node's sentences. */
const HOST_MAX = 255;
const IP_MAX = 100;
const REASON_MAX = 1000;

/**
 * Record one refusal. Fire and forget: this never throws and never changes the response.
 *
 * The path is deliberately synchronous. These are rare by design and each line is a few hundred
 * bytes, and an async write would let the process exit with the most interesting refusal still in
 * a buffer — which is exactly the one an operator went looking for.
 */
export function recordAuthFailure(ctx: AuthFailureContext, record: AuthFailureRecord): void {
  try {
    // One time for the line and for the usage watch, so a finding's evidence names the line it is.
    const ts = new Date().toISOString();
    const cred = credentialOf(ctx);
    const fields: RefusalLineFields = {
      status: record.status,
      code: record.code,
      reason: withoutPathCredential(record.reason.slice(0, REASON_MAX)),
      method: ctx.method,
      // The path only. A query string on a refused request is caller-controlled text, and copying
      // it into a file an operator later opens is how a log becomes an injection surface.
      path: withoutPathCredential(ctx.path.slice(0, PATH_MAX)),
      // Cut to the operator's precision before it is kept or sent anywhere (utils/ip-precision.ts).
      ip: (precisionFrom ? truncateIp(ctx.ip, { v4: precisionFrom.ipPrecisionV4, v6: precisionFrom.ipPrecisionV6 }) : ctx.ip).slice(0, IP_MAX),
      host: ctx.host.slice(0, HOST_MAX),
      ua: ctx.userAgent.slice(0, 200),
      credential: cred.kind,
      credential_digest: cred.digest,
      ...(ctx.principal ? { principal: ctx.principal } : {}),
    };
    // The same line to the organisation's monitoring when the operator named one (services/siem/siem-export.ts),
    // whether or not the file is kept.
    siemEmit('refusal', fields as unknown as Record<string, unknown>);
    const path = logPath();
    if (path) writeLine(path, JSON.stringify({ ts, ...fields }));
    // The usage watch judges the refusal (services/usage-watch/watch.ts) after the line is written; it
    // catches and counts its own faults, and ignores the refusal while it is off.
    for (const l of listeners) l(fields, ts);
  } catch (err) {
    // Warned once per boot. A node that cannot write this file must still be able to refuse people,
    // and a warning per refusal would turn a full disk into a second flood.
    if (!warned) {
      warned = true;
      logger.warn('auth-audit: cannot write the refusal log; refusals still happen, they are just not recorded', {
        path: logPath(), error: String(err),
      });
    }
  }
}

/** One parsed line of the refusal log, as served to the operator. Shape mirrors what
 *  recordAuthFailure writes; `unknown` fields tolerated so an older generation still parses. */
export interface AuthFailureLine {
  ts: string;
  status: number;
  code: string;
  reason: string;
  method: string;
  path: string;
  ip: string;
  host: string;
  ua: string;
  credential: string;
  credential_digest: string;
  principal?: { sub: string; owner: string; roles: string[] };
}

// How much of each generation is read when the operator asks for the list. The rotation
// ceiling bounds a generation at authLogMaxBytes, but reading megabytes synchronously to
// show two hundred lines is rude to the event loop; the newest lines live at the end.
const READ_TAIL_BYTES = 1024 * 1024;

/** The tail of one file of the log as text, or empty when it cannot be read or is no refusal log. */
function tailOf(path: string): string {
  try {
    if (!statSync(path, { throwIfNoEntry: false })?.isFile() || !isOurs(path)) return '';
    const size = statSync(path).size;
    const want = Math.min(size, READ_TAIL_BYTES);
    const fd = openSync(path, 'r');
    try {
      const buf = Buffer.alloc(want);
      readSync(fd, buf, 0, want, size - want);
      const text = buf.toString('utf-8');
      // A partial first line (the cut fell mid-record) is dropped by starting after the
      // first newline, unless the whole file fit in the window.
      return want < size ? text.slice(text.indexOf('\n') + 1) : text;
    } finally {
      closeSync(fd);
    }
  } catch {
    // An unreadable generation (rotated away mid-read, or never created) renders as an empty
    // tail; the other generation still lists, and refusing the whole page over it helps nobody.
    // eslint-disable-next-line aimeat/no-silent-catch -- unreadable generation reads as empty tail by design
    return '';
  }
}

/**
 * The most recent refusals, newest first, read from the log file (and the one rotated
 * generation behind it). Returns enabled=false when the log is switched off by config,
 * which the caller renders as "turn it on", never as an error.
 */
export function readRecentAuthFailures(limit: number): { enabled: boolean; items: AuthFailureLine[] } {
  const path = logPath();
  if (!path) return { enabled: false, items: [] };
  const items: AuthFailureLine[] = [];
  // Oldest generation first so the array ends newest; a malformed line is skipped, not fatal.
  for (const text of [tailOf(`${path}.1`), tailOf(path)]) {
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const parsed = JSON.parse(line) as AuthFailureLine;
        if (parsed && typeof parsed.ts === 'string') items.push(parsed);
      // eslint-disable-next-line aimeat/no-silent-catch -- a torn line at the rotation boundary is expected; skipping it keeps every intact line readable
      } catch { /* skip the malformed line */ }
    }
  }
  return { enabled: true, items: items.slice(-limit).reverse() };
}

/**
 * Where the log stands: on or off, the file, how full it is and whether an older generation
 * exists. What the Security page says in its "refusal log on · rotates at 5 MB" line, and what an
 * operator needs before deciding whether "mean per day" covers enough history to mean anything.
 * `not_written` says why no refusal is written although the log is on; null while it is written.
 */
export function authLogStatus(): { enabled: boolean; path: string; bytes: number; max_bytes: number; rotated_bytes: number; not_written: RefusalLogFault | null } {
  const file = logPath();
  if (!file) return { enabled: false, path: '', bytes: 0, max_bytes: logMax(), rotated_bytes: 0, not_written: null };
  const sizeOf = (path: string): number => {
    try {
      return existsSync(path) ? statSync(path).size : 0;
    // eslint-disable-next-line aimeat/no-silent-catch -- a file that vanished between exists and stat reads as empty, by design
    } catch { return 0; }
  };
  let fault: RefusalLogFault | null = null;
  try {
    fault = faultOf(file);
  } catch (err) {
    // The write says it in the log for the operator; the page still answers.
    logger.debug('auth-audit: the refusal log could not be read for the Security page', { path: file, error: String(err) });
  }
  return { enabled: true, path: file, bytes: sizeOf(file), max_bytes: logMax(), rotated_bytes: sizeOf(`${file}.1`), not_written: fault };
}
