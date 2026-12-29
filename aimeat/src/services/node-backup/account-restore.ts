/**
 * @file src/services/node-backup/account-restore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One account's content from a backup of the whole server, while the server runs. The routes
 *   (routes/admin/account-restore.ts) and the MCP tool aimeat_admin_account_restore (mcp/account-restore.ts)
 *   call these functions. The caller proves the operator first.
 *
 *   TWO STEPS. A comparison reads the backup and says what is gone from the account and what is different.
 *   The restore brings back what is gone, all of it unless the caller chooses, and replaces what is different
 *   only for the items the caller names (Jouni, 2026-12-29). Nothing is deleted, and nothing of another
 *   account is read into the answer or written.
 *
 *   A DELETED ACCOUNT IS NOT RESTORED (Jouni, 2026-12-29). Its owner asked for the deletion, or the operator
 *   did, and it holds. A closed account is opened again instead (services/owner/lifecycle.ts).
 *
 *   EVERY CALL MAY BE SENT AGAIN. What the first restore brought back is there, so the second finds nothing.
 *
 *   Both run in the background, in the one turn that all work on backups shares (desk.ts). The result is kept
 *   in this process for an hour: it names the person's records, so it is not stored.
 * @structure RESTORE_KINDS · RestoreItem · Comparison · RestoreResult · AccountRestoreView · accountRestoreView · startAccountCheck · startAccountRestore
 * @usage const out = await startAccountCheck(ctx, { owner: 'alice', backup: id });
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { logger } from '../../utils/logger.js';
import { AccountGoneError, accountsNow } from '../account/late-write.js';
import { emitChange } from '../event-bus.js';
import { recordOperatorAction } from '../operator-record/access-audit.js';
import { BackupFileError, backupFileAnswer, backupKeyFor, readBackupHeader, type BackupHeader } from './container.js';
import { BACKUPS_DOMAIN, busy, progressTold, runJob, runningJob, type BackupJob, type DeskAnswer } from './desk.js';
import { backupPath } from './folder.js';
import { AccountRestoreError, withAccountOf, type Ctx } from './internal/account-read.js';
import { piecesOf, type ItemState, type LeftOut, type Piece } from './internal/account-walk.js';
import { registerLost, writePiece, type NotAddedReason } from './internal/account-write.js';
import type { ItemKind } from './internal/account-scope.js';
import { RestoreError, fitsThisServer, frameSource } from './restore.js';

/** The kinds of things an account's restore names, for the filters of the route and the tool. */
export const RESTORE_KINDS = ['app', 'app_data', 'memory', 'chat', 'workspace', 'file', 'message', 'bookkeeping', 'link'] as const satisfies readonly ItemKind[];

/** One thing the operator can choose. */
export interface RestoreItem {
  id: string;
  kind: ItemKind;
  state: ItemState;
  holder: string;
  name: string;
  written_at: string | null;
  /** How many records, messages or rows it holds. */
  count: number;
}

type Counts = Partial<Record<ItemKind, number>>;
interface BackupNamed { id: string; created_at: string }

export interface Comparison {
  backup: BackupNamed;
  compared_at: string;
  missing: Counts;
  changed: Counts;
  left_out: LeftOut;
  items: RestoreItem[];
}

export interface RestoreResult {
  backup: BackupNamed;
  restored_at: string;
  added: Counts;
  replaced: Counts;
  /** What was asked for and not written, with the reason: at most NOT_WRITTEN_SHOWN of them. */
  not_written: Array<Pick<RestoreItem, 'id' | 'kind' | 'name'> & { reason: NotAddedReason }>;
  not_written_count: number;
  /** Ids that name nothing now: the item changed after the comparison, or it was restored already. */
  unknown_ids: string[];
  left_out: LeftOut;
}

export interface JobProblem { what: 'check' | 'restore'; backup: string; code: string; message: string; at: string }

export interface AccountRestoreView {
  owner: string;
  running: BackupJob | null;
  comparison: (Omit<Comparison, 'items'> & { items: RestoreItem[]; total: number; offset: number; limit: number }) | null;
  last_restore: RestoreResult | null;
  last_problem: JobProblem | null;
}

const ghiiOf = (owner: string, nodeId: string) => `${owner}@${nodeId}`;

const NOT_WRITTEN_SHOWN = 200;
/** The most items one request may name. */
export const MAX_CHOSEN = 5000;
const KEPT_MS = 60 * 60 * 1000;

interface Kept { made: string; at: number; comparison: Comparison | null; restored: RestoreResult | null; problem: JobProblem | null }
// process-local: the results of the last hour, by account name. A server with several processes is refused below.
const kept = new Map<string, Kept>();

const refuse = (status: number, code: string, message: string): DeskAnswer => ({ ok: false, status, code, message });

function keep(owner: string, made: string, what: Partial<Pick<Kept, 'comparison' | 'restored' | 'problem'>>): void {
  const now = kept.get(owner);
  const same = now?.made === made ? now : { comparison: null, restored: null, problem: null };
  kept.set(owner, { ...same, ...what, made, at: Date.now() });
  setTimeout(() => { if (Date.now() - (kept.get(owner)?.at ?? 0) >= KEPT_MS) kept.delete(owner); }, KEPT_MS + 1000).unref();
}

const add = (to: Counts, kind: ItemKind, n = 1) => { to[kind] = (to[kind] ?? 0) + n; };

/** One page of what the last comparison found, and what the last restore did. Null when there is no such account. */
export async function accountRestoreView({ storage }: Ctx, owner: string, page: { state?: ItemState; kind?: ItemKind; offset: number; limit: number }): Promise<AccountRestoreView | null> {
  const record = await storage.getOwner(owner);
  // An account that is gone, or another one under its name, reads nothing of the earlier one.
  if (kept.has(owner) && kept.get(owner)!.made !== record?.createdAt) kept.delete(owner);
  if (!record) return null;
  const k = kept.get(owner);
  const job = runningJob();
  const items = k?.comparison?.items.filter(i => (!page.state || i.state === page.state) && (!page.kind || i.kind === page.kind)) ?? [];
  return {
    owner, running: job?.owner === owner ? job : null,
    comparison: k?.comparison ? { ...k.comparison, items: items.slice(page.offset, page.offset + page.limit), total: items.length, offset: page.offset, limit: page.limit } : null,
    last_restore: k?.restored ?? null, last_problem: k?.problem ?? null,
  };
}

interface Asked { owner: string; backup: string; password?: string }
interface Opened { path: string; key?: Buffer; header: BackupHeader; made: string }

/** What is answered before the work starts: the account, the file, its password. */
async function open({ config, storage }: Ctx, ask: Asked): Promise<{ ok: true; file: Opened } | { ok: false; answer: DeskAnswer }> {
  const no = (answer: DeskAnswer) => ({ ok: false as const, answer });
  if (config.nodeProcesses === 'multiple') {
    return no(refuse(409, 'STOP_EVERY_PROCESS', 'Several processes serve this server, and the result of this work stays in the process that did it. Run the server with one process (AIMEAT_NODE_PROCESSES=single), then restore the account.'));
  }
  const record = await storage.getOwner(ask.owner);
  if (!record) return no(refuse(404, 'NOT_FOUND', `There is no account named ${ask.owner} on this server. A deleted account is not restored from a backup.`));
  const path = backupPath(config, ask.backup);
  if (!path) return no(refuse(404, 'NO_SUCH_BACKUP', 'There is no such backup in the backup folder.'));
  try {
    const { header } = await readBackupHeader(path);
    if (header.node_id !== config.nodeId) return no(refuse(409, 'OTHER_SERVER', `This backup is of the server ${header.node_id}. One account is restored only from a backup this server made.`));
    fitsThisServer(config, header);
    const key = await backupKeyFor(header, ask.password);
    // The first part opens only with the right password.
    const source = frameSource(path, key);
    try { await source.next(); } finally { await source.close(); }
    return { ok: true, file: { path, key, header, made: record.createdAt } };
  } catch (err) {
    if (err instanceof BackupFileError) return no({ ok: false, ...backupFileAnswer(err) });
    if (err instanceof RestoreError) return no(refuse(409, err.code, err.message));
    throw err;
  }
}

/** Start one of the two in the background. Its problem is kept beside its result. */
function start(what: JobProblem['what'], ask: Asked, file: Opened, work: () => Promise<void>): DeskAnswer {
  if (runningJob()) return busy();
  keep(ask.owner, file.made, { problem: null });
  runJob({ what: what === 'check' ? 'account_check' : 'account_restore', id: ask.backup, owner: ask.owner }, async () => {
    try { await work(); } catch (err) {
      const known = err instanceof AccountRestoreError || err instanceof BackupFileError || err instanceof RestoreError || err instanceof AccountGoneError;
      const code = known ? err.code : what === 'check' ? 'CHECK_FAILED' : 'RESTORE_FAILED';
      const message = err instanceof Error ? err.message : String(err);
      keep(ask.owner, file.made, { problem: { what, backup: ask.backup, code, message, at: new Date().toISOString() } });
      logger.error(`node backup: the ${what} of one account was not done`, { backup: ask.backup, code, error: message });
    }
  });
  return { ok: true, id: ask.backup };
}

type Actor = { operatorGhii: string; actorGaii: string };

/** Compare the account with the backup. Nothing is written into the account but the line that says it was done. */
export async function startAccountCheck(ctx: Ctx, actor: Actor, ask: Asked): Promise<DeskAnswer> {
  if (runningJob()) return busy();
  const opened = await open(ctx, ask);
  if (!opened.ok) return opened.answer;
  const { file } = opened;
  const told = progressTold();
  return start('check', ask, file, async () => {
    const items = new Map<string, RestoreItem>();
    const comparison: Comparison = { backup: { id: ask.backup, created_at: file.header.created_at }, compared_at: '', missing: {}, changed: {}, left_out: {}, items: [] };
    await withAccountOf(ctx, { owner: ask.owner, path: file.path, key: file.key, onProgress: phase => told({ phase }) }, async (b) => {
      for await (const p of piecesOf(ctx, b, comparison.left_out)) {
        const item = items.get(p.id);
        if (item) { item.count++; if (text(p.written_at) > text(item.written_at)) item.written_at = p.written_at; continue; }
        items.set(p.id, { id: p.id, kind: kindOf(p), state: p.state, holder: p.holder, name: p.name, written_at: p.written_at, count: p.rows.length });
        add(comparison[p.state], kindOf(p));
      }
    });
    comparison.items = [...items.values()];
    comparison.compared_at = new Date().toISOString();
    keep(ask.owner, file.made, { comparison });
    await log(ctx, actor, ask.owner, 'restore_check', file.header);
  });
}

const text = (v: string | null): string => v ?? '';
/** A deleted workspace is one item, whatever is in it. */
const kindOf = (p: Piece): ItemKind => (p.lost ? 'workspace' : p.kind);

export interface Choice {
  /** What is gone and comes back: everything (the default), nothing, or the named items. */
  missing?: 'all' | 'none' | string[];
  /** What is different and is replaced: the named items. Nothing without it. */
  replace?: string[];
}

/** Bring back what is gone and replace what was chosen. */
export async function startAccountRestore(ctx: Ctx, actor: Actor, ask: Asked, choice: Choice): Promise<DeskAnswer> {
  if (runningJob()) return busy();
  const opened = await open(ctx, ask);
  if (!opened.ok) return opened.answer;
  const { file } = opened;
  const missing = choice.missing ?? 'all';
  const bring = new Set(Array.isArray(missing) ? missing : []);
  const replace = new Set(choice.replace ?? []);
  const told = progressTold();
  return start('restore', ask, file, async () => {
    const result: RestoreResult = {
      backup: { id: ask.backup, created_at: file.header.created_at }, restored_at: '', added: {}, replaced: {}, not_written: [], not_written_count: 0, unknown_ids: [], left_out: {},
    };
    const met = new Set<string>();
    const wrote = new Set<string>();
    const kinds = new Set<Piece['table']>();
    const lost = new Set<string>();
    const ghii = ghiiOf(ask.owner, ctx.config.nodeId);
    const account = await accountsNow(ctx.storage, ghii);
    let whole = false;
    try {
      await withAccountOf(ctx, { owner: ask.owner, path: file.path, key: file.key, onProgress: phase => told({ phase }) }, async (b) => {
        for await (const p of piecesOf(ctx, b, result.left_out)) {
          met.add(p.id);
          const chosen = p.state === 'changed' ? replace.has(p.id) : missing === 'all' || bring.has(p.id);
          if (!chosen) continue;
          const why = await writePiece(ctx, b, account, p);
          if (why) {
            if (result.not_written_count++ < NOT_WRITTEN_SHOWN) result.not_written.push({ id: p.id, kind: kindOf(p), name: p.name, reason: why });
            continue;
          }
          kinds.add(p.table);
          if (p.lost) lost.add(p.lost);
          if (!wrote.has(p.id)) { wrote.add(p.id); add(p.state === 'changed' ? result.replaced : result.added, kindOf(p)); }
        }
        for (const at of lost) await registerLost(ctx, b, account, at);
        whole = true;
      });
    } finally {
      // Also after a stop in the middle: what was written until then is there.
      tell(ghii, kinds, lost.size > 0);
      if (wrote.size > 0) await log(ctx, actor, ask.owner, 'restore', file.header, whole ? {} : { stopped: 'true' });
    }
    result.unknown_ids = [...new Set([...bring, ...replace])].filter(id => !met.has(id));
    result.restored_at = new Date().toISOString();
    // The comparison is of the time before this restore.
    keep(ask.owner, file.made, { restored: result, comparison: null });
    logger.info('node backup: one account restored', { backup: ask.backup, account: ghii, added: result.added, replaced: result.replaced, not_written: result.not_written_count });
  });
}

const DOMAIN_OF: Record<Piece['table'], string> = {
  identity: 'apps', app: 'apps', draft: 'apps', app_row: 'apps', memory: 'memory', history: 'memory', file: 'files', workspace_row: 'organisms', message: 'messages',
  company: 'companies', year: 'finance', invoice: 'finance', voucher: 'finance', quote: 'finance', link: 'knowledge',
};

/** The person's open pages read their lists again. */
function tell(ghii: string, tables: ReadonlySet<Piece['table']>, workspaces: boolean): void {
  const domains = new Set([...tables].map(t => DOMAIN_OF[t]));
  if (workspaces || tables.has('memory')) domains.add('organisms');
  for (const d of domains) emitChange(d, ghii);
  emitChange(BACKUPS_DOMAIN);
}

const log = (ctx: Ctx, actor: Actor, owner: string, action: string, header: BackupHeader, more: Record<string, string> = {}): Promise<void> =>
  recordOperatorAction(ctx.storage, ctx.config, { ...actor, ownerOf: ghiiOf(owner, ctx.config.nodeId), area: 'account', action, subject: owner, data: { backup_made: header.created_at, ...more } });
