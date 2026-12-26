/**
 * @file src/cli/backup-restore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The restore of a JSON file that `aimeat backup` wrote before the backup held the whole
 *   server (cli/node-backup.ts): POST /v1/admin/restore with an operator's personal access token, the
 *   HTTP status and the envelope read, the exit code returned. A restore in which any record failed
 *   for a reason other than a duplicate exits non-zero. The call and the refusal's words are the ones
 *   the new commands use too.
 * @structure operatorTokenFrom() · call() · answerOf() · refusal() · runRestore()
 * @usage const code = await runRestore({ baseUrl, token, inFile }); process.exit(code);
 * @version-history
 *   v2.0.2 — 2026-12-26 — `aimeat restore` prints `reconnect`: the agents whose owners connect them again
 *     (security review, decision U3-5).
 *   v2.0.1 — 2026-12-25 — answerOf() out of call(), for an answer whose body is a file when it goes well.
 *   v2.0.0 — 2026-12-24 — `aimeat backup` is cli/node-backup.ts, a backup of the whole server; this file
 *     keeps the restore of the older JSON files.
 *   v1.0.1 — 2026-12-23 — `aimeat restore` prints `left_out`: the permissions a row came back without
 *     (security review portion 45, F-0787340b79).
 *   v1.0.0 — 2026-10-16 — Initial. The two commands sent `Bearer operator:<admin password>`, which no
 *     auth path reads, never read the status, wrote the 401 answer to the backup file and logged
 *     success (QA audit P6-07, F19b-01).
 */
import { readFileSync } from 'node:fs';
import { readJsonCapped } from '../utils/read-capped.js';

/** The flag and the env var an operator command reads its personal access token from. */
export const OPERATOR_TOKEN_ENV = 'AIMEAT_OP_TOKEN';

export const TOKEN_HELP = `Pass a personal access token of an operator account with --token <token> or ${OPERATOR_TOKEN_ENV}=<token>. `
  + 'An operator creates one at <node>/v1/profile?tab=access with the level "Whole server administration", or with '
  + 'POST /v1/access/tokens {"label":"backup","grant_operator":true}.';

/** The token from --token, else from AIMEAT_OP_TOKEN; '' when neither is set. */
export function operatorTokenFrom(flag: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  return (flag ?? env[OPERATOR_TOKEN_ENV] ?? '').trim();
}

export interface Answer { status: number; ok: boolean; body: Envelope | null; text: string }
interface Envelope { ok?: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string } }

/** The largest answer read: a backup holds every agent's memory, so the ceiling is generous. */
const ANSWER_MAX_BYTES = 1024 * 1024 * 1024;

export async function call(url: string, init: RequestInit): Promise<Answer> {
  // The operator's own node: the --url they typed, or the node this command started on localhost.
  return answerOf(await fetch(url, init));
}

/** What the node answered, read as its envelope. */
export async function answerOf(resp: Response): Promise<Answer> {
  const read = await readJsonCapped(resp, ANSWER_MAX_BYTES);
  if (!read.ok) {
    // Not an envelope: refusal() prints the status and these first characters.
    const text = read.reason === 'too-large' ? `The answer is larger than ${ANSWER_MAX_BYTES} bytes.` : (read.text ?? '');
    return { status: resp.status, ok: false, body: null, text };
  }
  const body = (read.value ?? null) as Envelope | null;
  return { status: resp.status, ok: resp.ok && body?.ok === true, body, text: '' };
}

export function refusal(what: string, r: Pick<Answer, 'status' | 'body' | 'text'>): string {
  const code = r.body?.error?.code ?? 'NO_ENVELOPE';
  const message = r.body?.error?.message ?? r.text.slice(0, 200);
  const hint = r.status === 401 ? `\n  ${TOKEN_HELP}`
    : r.status === 403 ? '\n  The token is valid but does not belong to an operator account. Use a token of an operator.'
      : '';
  return `${what} failed: the node answered HTTP ${r.status} ${code}: ${message}${hint}`;
}

function auth(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

/** POST the `data` part of a backup file to /v1/admin/restore. Returns the exit code. */
export async function runRestore(opts: { baseUrl: string; token: string; inFile: string }): Promise<number> {
  if (!opts.token) {
    console.error(`aimeat restore needs an operator token. ${TOKEN_HELP}`);
    return 1;
  }
  let payload: unknown;
  try {
    const parsed = JSON.parse(readFileSync(opts.inFile, 'utf-8')) as { data?: unknown };
    payload = parsed.data ?? parsed; // the envelope `aimeat backup` writes, or its data part
  } catch (err) {
    console.error(`Restore failed: ${opts.inFile} could not be read as JSON: ${String(err)}`);
    return 1;
  }
  let r;
  try {
    r = await call(`${opts.baseUrl}/v1/admin/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth(opts.token) },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.error(`Restore failed: the node at ${opts.baseUrl} could not be reached: ${String(err)}`);
    return 1;
  }
  if (!r.ok || !r.body?.data) {
    console.error(`${refusal('Restore', r)}\n  Nothing was imported.`);
    return 1;
  }
  const d = r.body.data as {
    restored?: boolean; imported?: Record<string, number>; skipped_duplicates?: Record<string, number>;
    failed?: Record<string, number>; failures?: Array<{ kind: string; key: string; error: string }>;
    left_out?: Array<{ kind: string; key: string; words: string[] }>;
    reconnect?: string[];
  };
  const counts = (c: Record<string, number> | undefined) =>
    Object.entries(c ?? {}).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(', ') || 'none';
  console.log(`Imported: ${counts(d.imported)}.`);
  console.log(`Already on this node, skipped: ${counts(d.skipped_duplicates)}.`);
  // Only when the token is an agent's: its restore gives no permission the agent does not hold.
  if (d.left_out?.length) {
    console.log('Came back without these permissions, which the restoring agent does not hold. Grant them in the admin pages, or restore with a token of the operator:');
    for (const l of d.left_out) console.log(`  ${l.kind} ${l.key}: ${l.words.join(', ')}`);
  }
  if (d.reconnect?.length) {
    console.log('These agents were not on this node any more, so their old keys do not work. Their owners connect them again:');
    for (const gaii of d.reconnect) console.log(`  ${gaii}`);
  }
  if (d.restored !== true) {
    console.error(`Restore incomplete. Not imported because of an error: ${counts(d.failed)}.`);
    for (const f of d.failures ?? []) console.error(`  ${f.kind} ${f.key}: ${f.error}`);
    console.error('  The node log has every failure. Fix the cause and run the restore again; records already imported are skipped.');
    return 1;
  }
  console.log('Restore complete.');
  return 0;
}
