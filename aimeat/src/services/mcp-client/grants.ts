/**
 * @file grants.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description WHICH of an owner's remote MCP servers a given agent or app may use, which tools on
 *   it, with which arguments already decided, and how often.
 *
 *   WHY THIS EXISTS. Phase 1 gated everything on one scope word: an agent holding `mcp:use` reached
 *   every server its owner had attached. That is the right DEFAULT — the person attached the server
 *   so the AI they talk to could use it — and the wrong CEILING, because "my coding agent may read
 *   Jira" and "my coding agent may post in the company wiki" are not the same sentence. A grant
 *   narrows the default without taking it away.
 *
 *   NO GRANT MEANS THE SCOPE DECIDES, and that is deliberate rather than an omission. Making a grant
 *   mandatory would have broken every agent the moment this shipped, and would have taught owners
 *   that the feature is paperwork. The first grant written for a (server, grantee) pair is what
 *   switches that pair from "the scope says yes" to "this list says what".
 *
 *   A SYSTEM NAMESPACE, NOT THE OWNER'S KEYSPACE, copying metered-entitlements.ts. Three reasons:
 *   grants must not eat the owner's 1000-key budget, a raw `aimeat_memory_write` must not be able to
 *   grant itself access to a server, and the read path wants one prefix rather than a scan of
 *   somebody's whole memory.
 *
 *   THE CAP IS COUNTED FROM THE USAGE STREAM, not from a counter on the grant. A counter would be a
 *   read-modify-write race on every call, and the per-call record already exists under the
 *   `mcp-remote` surface. What the grant holds is the ceiling, not the tally.
 * @structure grantCannotNarrow · grantOwnerFor · invalidGrantExpiry · invalidGrantCallCap · McpGrant · putMcpGrant ·
 *   listMcpGrants · removeMcpGrant · removeMcpGrantsOfServer · removeMcpGrantsOfOwner ·
 *   removeMcpGrantsOfGrantee · removeMcpGrantsForAccount · renameAppInMcpGrants · removeMcpGrantsForApp · resolveMcpAccess
 * @usage const verdict = await resolveMcpAccess({ storage, owner, server, grantee, tool, scopes });
 * @version-history
 *   2027-01-02 — removeMcpGrantsForApp(): the grants written for an app go with the app.
 *   2026-12-26 — invalidGrantCallCap(): a call cap with no usable count or window is refused when the grant
 *     is written (security review portion 66, F-22ca962f85).
 *   2026-12-26 — renameAppInMcpGrants(): an app that moves with its grants keeps the ones written for it
 *     here; they named its former owner and decided nothing (security review portion 76).
 *   2026-12-26 — A grant for `app:{publisher}/{file}` is compared with the calling app's own reference
 *     (AccessInput.app), so it narrows another publisher's app and never a namesake (security review
 *     portion 76, F-82f08939ef, F-22f28f9f61).
 *   2026-12-26 — The clean-up of a removed agent's or an erased person's grants removes each one at the
 *     version it read, so a grant written meanwhile stays (security review portion 77).
 *   2026-12-23 — The call cap counts a call that is being written from the buffer (usage-buffer.ts
 *     readWithWaitingCalls, security review portion 49).
 *   2026-12-22 — removeMcpGrantsForAccount(): the grants other owners wrote for an erased person, their
 *     agents and their apps go with the account (security review portion 31, round 11).
 *   2026-12-22 — removeMcpGrantsOfGrantee() takes `before`, for a retry (security review portion 31, round 10).
 *   2026-12-22 — removeMcpGrantsOfGrantee() removes by the exact key: it also took the grants of an agent on
 *     a node whose id continues this one after a dot (security review portion 31, round 9).
 *   2026-12-22 — removeMcpGrantsOfGrantee(): the grants written for a removed agent go with it, so a new
 *     agent of the same name does not have them (security review portion 31).
 *   2026-12-16 — A grant names its server by id (McpGrant.serverId, key `<owner>/<server id>/<grantee>`):
 *     an owner's own server and a node-wide or organism server of the same slug shared one grant row,
 *     so a grant written for one decided for the other. A grant written under the slug before decides as
 *     it did, for every server of that slug, until one of them changes it; it is then kept for the
 *     others under their ids (splitSlugGrant). A detached server's grants go with it
 *     (removeMcpGrantsOfServer) and an erased person's grants go with the account
 *     (removeMcpGrantsOfOwner). A call cap holds and counts per server id: a usage row names its server
 *     (meta.serverId, services/mcp-client/invoke.ts), and a row from before names only the slug and
 *     counts for every server of it. Security review portion 21, coherence C3, C4.
 *   2026-12-16 — A call admitted under a call cap is held, and counted, until its usage row is written
 *     (AccessInput.hold, McpAccess.release), so calls sent at the same moment no longer pass the cap
 *     together (security review portion 21, F-9a36855def).
 *   2026-10-16 — A node-wide server reads the grants of the caller's own owner (grantOwnerFor), so an
 *     owner's grant for their agent on a server the node offers is enforced and another owner's is
 *     never read; grantCannotNarrow refuses only somebody else's personal server; invalidGrantExpiry
 *     for both grant-writing endpoints (QA audit F01b-02).
 *   2026-10-15 — A grant written as `app:{owner}/{file}` matches the app's GEAI; grantCannotNarrow
 *     names a server whose grants nobody reads, for the grant-writing endpoints (feature-list audit #12).
 *   2026-10-15 — The call cap counts with countUsageCalls plus the unflushed usage buffer, and an end date
 *     that does not parse counts as passed (feature-list audit 13).
 *   v1.2.0 — 2026-10-08 — `readOnly`: only tools the server marks readOnlyHint in its cached list,
 *     so a log-reading agent can never reach a server's response tools (aimeat-soc).
 *   v1.1.0 — 2026-09-24 — The owner's pass needs `ownerInPerson` from the door: a caller whose name
 *     resolves to the owner's account (an app under a grant) holds only the scopes it was given.
 *   v1.0.0 — 2026-09-16 — Phase 2 of the MCP proxy.
 */
import type { Storage } from '../../storage/interface.js';
import type { McpServerRecord } from '../../models/mcp-server-schemas.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { logger } from '../../utils/logger.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { readWithWaitingCalls } from '../usage/usage-buffer.js';
import { appGranteeAsGeai, appSlug, ownerGhiiOf } from '../../utils/gaii.js';

/**
 * Why a grant on this server would narrow nobody, or null when it would.
 *
 * A grant is stored under its writer's owner GHII. resolveMcpAccess reads, for a personal server,
 * the grants under the server's own owner, and for a node-wide server (`ownerGhii` null) the grants
 * under the CALLER's owner: an owner narrows their own agents and apps on a server the node offers,
 * and one owner's grant there never touches another owner's agents (QA audit F01b-02). So only a
 * personal server of somebody else is refused here; both grant-writing endpoints
 * (PUT /v1/mcp-servers/:id/grants, aimeat_mcp_grant_set) answer GRANT_NOT_APPLICABLE for it.
 */
export function grantCannotNarrow(server: McpServerRecord, writerGhii: string): string | null {
  if (server.ownerGhii === writerGhii || server.ownerGhii === null) return null;
  return `"${server.slug}" belongs to someone else, so a permission written here would limit nobody. Its owner sets who may use it.`;
}

/**
 * The owner GHII whose grants decide for this caller on this server: the server's owner on a
 * personal server, the caller's own owner on a node-wide one.
 */
export function grantOwnerFor(server: McpServerRecord, grantee: string): string {
  return server.ownerGhii ?? ownerGhiiOf(grantee);
}

/**
 * A plain sentence when `expires` is given and is not a date, or null when it is absent or a date.
 * Both grant-writing endpoints refuse such a value with 400 INVALID_INPUT: stored as given it never
 * ran out, because a comparison with an invalid date is false (QA audit F01b-02).
 */
export function invalidGrantExpiry(expires: unknown): string | null {
  if (expires === undefined || expires === null) return null;
  if (typeof expires === 'string' && Number.isFinite(Date.parse(expires))) return null;
  return 'The end date is not a date. Give it as a date such as 2026-12-31, or leave it out for a permission that does not end.';
}

/** The longest window a cap may name, in hours (over a century): the window's start stays a date. */
const CAP_WINDOW_MAX_HOURS = 1_000_000;

/**
 * A plain sentence when `cap` is given and is not a cap that can be counted, or null when it is absent
 * or right. Both grant-writing endpoints refuse such a value with 400 INVALID_INPUT: a cap stored with
 * no count, or with a window of 0 hours, is never reached, so it limited nothing. A count of 0 is a cap.
 */
export function invalidGrantCallCap(cap: unknown): string | null {
  if (cap === undefined || cap === null) return null;
  const { count, windowHours } = (typeof cap === 'object' ? cap : {}) as { count?: unknown; windowHours?: unknown };
  if (Number.isSafeInteger(count) && (count as number) >= 0
    && typeof windowHours === 'number' && windowHours > 0 && windowHours <= CAP_WINDOW_MAX_HOURS) return null;
  return 'The call limit is not complete. Give it as { count, windowHours }: count is a whole number, 0 or more, and windowHours is '
    + `a number above 0 and at most ${CAP_WINDOW_MAX_HOURS}. Leave it out for no limit.`;
}

/**
 * System namespace — server-side only, never surfaced as a readable memory key.
 *
 * Mirrors `metered-entitlement`: a pseudo-owner whose records nothing addresses through the memory
 * API, so `aimeat_memory_write` cannot forge one.
 */
export const NS_MCP_GRANT = 'mcp-grant';

/** Everything a grant may say. Every field narrows; none widens. */
export interface McpGrant {
  type: 'aimeat:McpGrant';
  /** The owner whose server this is. */
  ownerGhii: string;
  /** The server's slug, for display. */
  server: string;
  /**
   * The server's id (McpServerRecord.id), which decides which server the grant is for. Written on every
   * grant since 2026-12-16. A grant without it was written before then, under the slug, and is read as
   * it was then: for every server of that slug its owner's grants decide on, until it is written again.
   */
  serverId?: string;
  /**
   * Who it is for: a GAII, a GEAI, `app:{owner}/{file}`, or `*` for everything acting for this
   * owner. A more specific grant wins over `*`, so one agent can be narrowed without touching the
   * rest.
   */
  grantee: string;
  /** `'*'` means every tool the server lists. A list means those names and nothing else. */
  tools: string[] | '*';
  /**
   * Arguments the grantee may not choose, merged over whatever it sent.
   *
   * This is what turns "may call create_issue" into "may create issues in SUPPORT". Copied from the
   * app-tool path's `lockedInput`, and it is the reason a grant is more than a checkbox.
   */
  lockedInput?: Record<string, unknown>;
  /** A ceiling on calls in a rolling window. Counted from the usage stream, never from a counter. */
  callCap?: { count: number; windowHours: number };
  /**
   * Only tools the server itself marks `readOnlyHint: true` in its cached tool list. Applied on top
   * of `tools`, so `'*'` with readOnly means every read-only tool, and a tool the server adds later
   * stays closed until the server marks it read-only. A tool with no annotation is refused: the
   * point is that a write never gets through because somebody forgot to say what a tool does.
   */
  readOnly?: boolean;
  expires: string | null;
  grantedBy: string;
  grantedAt: string;
}

/**
 * A grant's key: `<owner>/<server id>/<grantee>`. A grant written before 2026-12-16 is keyed by the
 * server's slug instead (`<owner>/<slug>/<grantee>`), and is read by its slug (grantsForServer).
 */
const grantKey = (ownerGhii: string, server: string, grantee: string): string =>
  `${ownerGhii}/${server}/${grantee}`;

const grantKeyOf = (g: McpGrant): string => grantKey(g.ownerGhii, g.serverId ?? g.server, g.grantee);

/**
 * Write or replace one grant. One (owner, server, grantee) triple has exactly one. A grant naming its
 * `serverId` is the grant for that server alone: when the owner held one written under the slug for
 * the same grantee, that one is first kept for every other server it was read for, so writing for one
 * server changes no other (splitSlugGrant; security review portion 21, coherence C3).
 */
export async function putMcpGrant(storage: Storage, grant: McpGrant): Promise<void> {
  if (grant.serverId) await splitSlugGrant(storage, grant.ownerGhii, grant.server, grant.grantee, grant.serverId);
  await writeGrant(storage, grant);
}

/** Store one grant under its key, as it is. */
async function writeGrant(storage: Storage, grant: McpGrant): Promise<void> {
  const now = new Date().toISOString();
  await storage.setMemory({
    key: grantKeyOf(grant),
    ownerGaii: NS_MCP_GRANT,
    value: grant,
    visibility: 'private',
    tags: ['mcp-grant'],
    ttlHours: null,
    version: 1,
    createdAt: grant.grantedAt,
    updatedAt: now,
  });
}

/** Every grant an owner holds, optionally for one server, named by its slug or its id. */
export async function listMcpGrants(
  storage: Storage, ownerGhii: string, server?: string,
): Promise<McpGrant[]> {
  const rows = await storage.listMemory(NS_MCP_GRANT, { prefix: `${ownerGhii}/` });
  return rows
    .map((r) => r.value as McpGrant)
    .filter((g) => g && g.type === 'aimeat:McpGrant')
    .filter((g) => !server || g.server === server || g.serverId === server);
}

/**
 * The grants an owner holds that decide on this server: the ones written for its id, then the ones
 * written under its slug before grants named their server, which decide as they did then. A grantee
 * with a grant for the id is not read under the slug.
 */
async function grantsForServer(storage: Storage, ownerGhii: string, server: McpServerRecord): Promise<McpGrant[]> {
  const all = await listMcpGrants(storage, ownerGhii);
  const byId = all.filter((g) => g.serverId === server.id);
  const named = new Set(byId.map((g) => g.grantee));
  const bySlug = all.filter((g) => !g.serverId && g.server === server.slug && !named.has(g.grantee));
  return [...byId, ...bySlug];
}

/**
 * Remove one grant. Given the server's record, the grant for that server: its own, or the one written
 * under its slug, which is first kept for every other server it was read for (splitSlugGrant). Given a
 * name, the grant stored under that name, as before.
 */
export async function removeMcpGrant(
  storage: Storage, ownerGhii: string, server: string | McpServerRecord, grantee: string,
): Promise<boolean> {
  if (typeof server !== 'string') {
    const own = grantKey(ownerGhii, server.id, grantee);
    if (await storage.getMemory(NS_MCP_GRANT, own)) {
      await storage.deleteMemory(NS_MCP_GRANT, own);
      return true;
    }
    return splitSlugGrant(storage, ownerGhii, server.slug, grantee, server.id);
  }
  const key = grantKey(ownerGhii, server, grantee);
  const existing = await storage.getMemory(NS_MCP_GRANT, key);
  if (!existing) return false;
  await storage.deleteMemory(NS_MCP_GRANT, key);
  return true;
}

/**
 * The servers a grant written under `slug` by `ownerGhii` was read for: every server of that slug whose
 * grants that owner decides on (grantOwnerFor): the owner's own, and every server with no owner.
 */
async function serversReadingSlugGrant(storage: Storage, ownerGhii: string, slug: string): Promise<McpServerRecord[]> {
  return (await storage.listMcpServers()).filter((s) => s.slug === slug && (s.ownerGhii === ownerGhii || s.ownerGhii === null));
}

/**
 * A grant written under a slug before grants named their server was read for every server of that
 * slug (serversReadingSlugGrant). Before one of them changes it, it is written again for each of the
 * others, under that server's id, with what it said, and the slug grant goes; `except` is the server
 * being changed. Positive evidence only: the copies are what those servers read already, so none of
 * them sees a difference. Answers whether there was such a grant.
 */
async function splitSlugGrant(storage: Storage, ownerGhii: string, slug: string, grantee: string, except: string): Promise<boolean> {
  const key = grantKey(ownerGhii, slug, grantee);
  const row = await storage.getMemory(NS_MCP_GRANT, key);
  const old = row?.value as McpGrant | undefined;
  if (!old || old.type !== 'aimeat:McpGrant' || old.serverId) return false;
  for (const s of await serversReadingSlugGrant(storage, ownerGhii, slug)) {
    if (s.id === except || await storage.getMemory(NS_MCP_GRANT, grantKey(ownerGhii, s.id, grantee))) continue;
    await writeGrant(storage, { ...old, serverId: s.id });
  }
  await storage.deleteMemory(NS_MCP_GRANT, key);
  return true;
}

/**
 * Remove every grant written for a server that is detached: the grants under its id, of every owner,
 * and the grants written under its slug that only it read. A slug grant that another server of the
 * same slug still reads is kept for that server (splitSlugGrant). Called after the server's row is
 * gone (registry-settings.ts detachMcpServer). Answers how many grants went (coherence C4).
 */
export async function removeMcpGrantsOfServer(storage: Storage, server: McpServerRecord): Promise<number> {
  let removed = 0;
  for (const r of await storage.listMemory(NS_MCP_GRANT)) {
    const g = r.value as McpGrant | undefined;
    if (!g || g.type !== 'aimeat:McpGrant') continue;
    const forIt = g.serverId === server.id
      || (!g.serverId && g.server === server.slug && (server.ownerGhii === null || g.ownerGhii === server.ownerGhii));
    if (!forIt) continue;
    if (!g.serverId) await splitSlugGrant(storage, g.ownerGhii, g.server, g.grantee, server.id);
    else await storage.deleteMemory(NS_MCP_GRANT, r.key);
    removed++;
  }
  return removed;
}

/**
 * Remove every grant a person wrote: the records whose key begins with their GHII. An account erasure
 * asks this (services/owner/erasure.ts step `mcp_grants`); the name is released, and a later account
 * of the same name must not inherit what the erased person wrote (coherence C4). Deleted outright, the
 * ones a revoke had put in the bin as well, as the erasure deletes the person's own memory. Answers
 * how many went.
 */
export async function removeMcpGrantsOfOwner(storage: Storage, ownerGhii: string): Promise<number> {
  const prefix = `${ownerGhii}/`;
  const keys = new Set([
    ...(await storage.listMemory(NS_MCP_GRANT, { prefix })).map((r) => r.key),
    ...(await storage.listDeletedMemory(NS_MCP_GRANT)).map((r) => r.key).filter((k) => k.startsWith(prefix)),
  ]);
  for (const key of keys) await storage.deleteMemorySubtree(NS_MCP_GRANT, key);
  return keys.size;
}

/**
 * Remove every grant written FOR a removed agent, by whichever owner, the ones in the bin as well
 * (services/agent/internal/forget-agent-grants.ts). A new agent of the same name starts as an agent with no
 * grant. By the exact key: a grantee of a node whose id continues this one after a dot
 * (`…@node.example`) has a key that begins with this one's. With `before`, a grant written after that time
 * stays: it is of the next agent of the name. Answers how many went.
 */
export function removeMcpGrantsOfGrantee(storage: Storage, grantee: string, before?: string): Promise<number> {
  return removeGrantsWhere(storage, g => g.grantee === grantee && !(before !== undefined && g.grantedAt > before));
}

/**
 * Remove every grant written, by whichever owner, for an erased person, an agent of theirs or an app acting
 * for them: the next account of the name starts with none (services/owner/internal/erasure-shared-records.ts). The
 * erased person's own grants go with removeMcpGrantsOfOwner. Answers how many went.
 */
export function removeMcpGrantsForAccount(storage: Storage, ghii: string): Promise<number> {
  const node = ghii.slice(ghii.lastIndexOf('@') + 1);
  return removeGrantsWhere(storage, g => g.ownerGhii !== ghii && [g.grantee, appGranteeAsGeai(g.grantee, node)]
    .some(id => !!id && (id === ghii || id.endsWith(`#${ghii}`))));
}

/**
 * An app moved to another owner with the grants people gave it: every account's grant for it names it by
 * its new reference, so what an owner lets it do on a server stays the same
 * (services/app-rename/kept-permissions.ts). `fromRef` and `toRef` are `publisher/file`; `remaining` is the
 * former owner's other files. A grant that names one of those too, by the loose comparison of namesApp,
 * stays for it and is copied. The grant with the app's exact name goes first and wins; run again, the
 * records end the same.
 */
export async function renameAppInMcpGrants(storage: Storage, fromRef: string, toRef: string, remaining: readonly string[]): Promise<void> {
  const [from, to] = [`app:${fromRef}`, `app:${toRef}`];
  const publisher = fromRef.slice(0, fromRef.indexOf('/') + 1);
  const shared = remaining.some((file) => namesApp(from, `${publisher}${file}`));
  const named = (await storage.listMemory(NS_MCP_GRANT)).map((r) => r.value as McpGrant)
    .filter((g) => g?.type === 'aimeat:McpGrant' && namesApp(g.grantee, fromRef));
  const exact = named.filter((g) => g.grantee === from);
  for (const g of [...exact, ...named.filter((g) => g.grantee !== from)]) {
    const moved: McpGrant = { ...g, grantee: to };
    if (g.grantee === from || !(await storage.getMemory(NS_MCP_GRANT, grantKeyOf(moved)))) await writeGrant(storage, moved);
    if (!shared) await storage.deleteMemory(NS_MCP_GRANT, grantKeyOf(g));
  }
}

/** When a grant ends. A date that does not parse counts as passed, as in resolveMcpAccess. */
const ends = (g: McpGrant): number => (g.expires ? Date.parse(g.expires) || 0 : Infinity);

/** Whether grant `a` allows nothing that `b` does not. */
function givesNoMore(a: McpGrant, b: McpGrant): boolean {
  const perHour = (g: McpGrant): number => (g.callCap ? g.callCap.count / g.callCap.windowHours : Infinity);
  return (b.tools === '*' || (a.tools !== '*' && a.tools.every(t => b.tools.includes(t))))
    && (!b.readOnly || a.readOnly === true) && ends(a) <= ends(b)
    && perHour(a) <= perHour(b) && (!b.callCap || a.callCap!.count <= b.callCap.count)
    && Object.entries(b.lockedInput ?? {}).every(([k, v]) => JSON.stringify(a.lockedInput?.[k]) === JSON.stringify(v));
}

/** Grant `a` narrowed to what `b` allows as well. Two fixed values for one argument leave no call that both allow. */
function narrowedTo(a: McpGrant, b: McpGrant): McpGrant {
  const [mine, theirs] = [a.lockedInput ?? {}, b.lockedInput ?? {}];
  const atOdds = Object.entries(theirs).some(([k, v]) => k in mine && JSON.stringify(mine[k]) !== JSON.stringify(v));
  const inBoth = a.tools === '*' ? b.tools : b.tools === '*' ? a.tools : a.tools.filter(t => b.tools.includes(t));
  const locked = { ...mine, ...theirs };
  const callCap = a.callCap && b.callCap
    ? { count: Math.min(a.callCap.count, b.callCap.count), windowHours: Math.max(a.callCap.windowHours, b.callCap.windowHours) } : a.callCap ?? b.callCap;
  return {
    ...a, tools: atOdds ? [] : inBoth, expires: ends(a) <= ends(b) ? a.expires : b.expires,
    ...(Object.keys(locked).length ? { lockedInput: locked } : {}), ...(callCap ? { callCap } : {}), ...(a.readOnly || b.readOnly ? { readOnly: true } : {}),
  };
}

/**
 * The app is gone: every account's grant written for it goes, so a later app of its name starts with none
 * (services/app-rename/ended-permissions.ts). A grant that by the loose comparison of namesApp also decides for
 * an app the owner still has (`remaining`) stays. Answers how many went.
 *
 * `keepNo`: a grant narrows, and without one an app may call everything, so a grant that gives no more than what
 * decides without it stays: the grant for `*`, or none at all. One that gives more in one way and less in another
 * is narrowed to what both allow.
 */
export async function removeMcpGrantsForApp(storage: Storage, appRef: string, remaining: readonly string[], keepNo = false): Promise<number> {
  const publisher = appRef.slice(0, appRef.indexOf('/') + 1);
  if (remaining.some(file => namesApp(`app:${appRef}`, `${publisher}${file}`))) return 0;
  const forAll = keepNo ? (await storage.listMemory(NS_MCP_GRANT)).map(r => r.value as McpGrant | null).filter(g => g?.type === 'aimeat:McpGrant' && g.grantee === '*') : [];
  const ruleBeside = (g: McpGrant) => forAll.find(a => a!.ownerGhii === g.ownerGhii && (a!.serverId && g.serverId ? a!.serverId === g.serverId : a!.server === g.server));
  const mixed = (g: McpGrant | null | undefined): McpGrant | null => {
    const rule = g?.type === 'aimeat:McpGrant' && namesApp(g.grantee, appRef) ? ruleBeside(g) : null;
    return rule && !givesNoMore(g!, rule) && !givesNoMore(rule, g!) ? narrowedTo(g!, rule) : null;
  };
  for (const r of keepNo ? await storage.listMemory(NS_MCP_GRANT) : []) {
    if (!mixed(r.value as McpGrant)) continue;
    await updateMemoryRecord(storage, NS_MCP_GRANT, r.key, rec => {
      const value = mixed(rec?.value as McpGrant | undefined);
      return value ? { value } : UNCHANGED;
    });
  }
  return removeGrantsWhere(storage, g => {
    if (!namesApp(g.grantee, appRef)) return false;
    const rule = ruleBeside(g);
    return !keepNo || (!!rule && !givesNoMore(g, rule));
  });
}

/** Every app some grant names as `app:{publisher}/{file}`, and when the server's owner typed it: the app may never have been there. */
export async function appsInMcpGrants(storage: Storage): Promise<Array<{ app: string; typedAt: string }>> {
  const grants = (await storage.listMemory(NS_MCP_GRANT)).map(r => r.value as McpGrant | null);
  return grants.filter(g => g?.type === 'aimeat:McpGrant' && g.grantee.startsWith('app:')).map(g => ({ app: g!.grantee.slice('app:'.length), typedAt: g!.grantedAt }));
}

async function removeGrantsWhere(storage: Storage, gone: (g: McpGrant) => boolean): Promise<number> {
  const theirs = (r: { value: unknown }) => {
    const g = r.value as McpGrant | null;
    return g?.type === 'aimeat:McpGrant' && gone(g);
  };
  const read = [...await storage.listMemory(NS_MCP_GRANT), ...await storage.listDeletedMemory(NS_MCP_GRANT)].filter(theirs);
  // At the version read: a grant written since then was not judged here, and it stays.
  return storage.bulkDeleteMemory(read.map(({ key, version }) => ({ ownerGaii: NS_MCP_GRANT, key, version })));
}

export type McpAccess =
  /** `release`: present when the call was held under a call cap (AccessInput.hold); the caller runs it
   *  once the call's usage row is written, or when the call is not made after all. */
  | { allowed: true; lockedInput?: Record<string, unknown>; release?: () => void }
  | { allowed: false; code: McpAccessRefusal; message: string };

export type McpAccessRefusal = 'NO_SCOPE' | 'TOOL_NOT_GRANTED' | 'TOOL_NOT_READ_ONLY' | 'GRANT_EXPIRED' | 'CAP_REACHED';

export interface AccessInput {
  storage: Storage;
  server: McpServerRecord;
  /** The exact principal asking: a GAII, a GEAI, or the owner's own GHII. */
  grantee: string;
  /** The `publisher/filename` of the hosted app that asks, from its token; left out for every other caller. */
  app?: string;
  /** The tool it wants, or omitted when it is only asking to LIST. */
  tool?: string;
  /** What the session holds, so the default path can be answered without a grant. */
  scopes: string[];
  /**
   * True only when the door proved the caller is the account holder in person (isOwnerInPerson in
   * auth/effective-scopes.ts). A name cannot answer that: an app under a grant resolves to its
   * owner's GHII. Left out, the caller is not the owner in person.
   */
  ownerInPerson?: boolean;
  /**
   * True for a call that will be MADE now (callRemoteTool): under a call cap it is held, and counted,
   * until its usage row is written. Left out for a question that sends nothing (which tools to offer).
   */
  hold?: boolean;
}

/**
 * Calls admitted under a call cap whose usage row is not written yet: per grantee and server, the
 * sequence number of each and when it was taken. The cap is counted from usage rows written when a
 * call ENDS, so without this every call in flight saw the same count and an agent made as many calls
 * as it could send at once (security review portion 21, F-9a36855def). A call counts the calls held
 * before it, so of calls sent at once exactly the cap's number pass. A hold older than HOLD_MAX_MS is
 * not counted, so a call that never released its hold costs the cap nothing for long.
 */
// process-local: a second process does not see this process's calls in flight, so calls sent at once to two processes pass the cap by at most one batch per process; the unflushed usage tail counted here (readWithWaitingCalls) has the same reach.
const heldCalls = new Map<string, Map<number, number>>();
const heldSeq = { next: 0 };
/** Past the longest a proxied call may take (invoke.ts CALL_TIMEOUT_MS, 60 s) and its connect. */
const HOLD_MAX_MS = 3 * 60_000;

function holdCall(key: string): number {
  const ticket = ++heldSeq.next;
  const held = heldCalls.get(key) ?? new Map<number, number>();
  held.set(ticket, Date.now());
  heldCalls.set(key, held);
  return ticket;
}

/** How many calls of this key were held before `ticket` and are still held. */
function heldBefore(key: string, ticket: number): number {
  const held = heldCalls.get(key);
  if (!held) return 0;
  const oldest = Date.now() - HOLD_MAX_MS;
  let n = 0;
  for (const [t, at] of held) {
    if (at < oldest) held.delete(t);
    else if (t < ticket) n += 1;
  }
  return n;
}

function releaseCall(key: string, ticket: number): void {
  const held = heldCalls.get(key);
  if (!held) return;
  held.delete(ticket);
  if (held.size === 0) heldCalls.delete(key);
}

/** Whether the grantee `app:{publisher}/{file}` names this app; the file as appSlug reads it, as it always was. */
function namesApp(grantee: string, app: string): boolean {
  if (!grantee.startsWith('app:')) return false;
  const [named, own] = [grantee.slice('app:'.length), app].map((ref) => {
    const slash = ref.indexOf('/');
    return slash > 0 && slash < ref.length - 1 ? `${ref.slice(0, slash).toLowerCase()}/${appSlug(ref.slice(slash + 1))}` : null;
  });
  return !!named && named === own;
}

/**
 * The grant that decides for this caller, of the ones that decide on this server, or undefined.
 *
 * A hosted app calls as `eco:{file}#{account}@{node}`, which holds the account it acts for and not
 * who published it. `app:{publisher}/{file}` names one publisher's app, so it is compared with the
 * app's own reference: written for another publisher's app it matched nobody, and written for the
 * account's own app it matched every app of that file name (security review portion 76). A grant in
 * the `eco:` form names no publisher and means every app of that name, as before. When none of these
 * and no `*` grant is there, a grant that decided by the file name alone until 2026-12-26 still does,
 * so no app reaches more than it did.
 */
function grantDecidingFor(grants: McpGrant[], grantee: string, app?: string): McpGrant | undefined {
  const node = grantee.slice(grantee.lastIndexOf('@') + 1);
  const byName = (g: McpGrant) => g.grantee === grantee || appGranteeAsGeai(g.grantee, node) === grantee;
  const wildcard = grants.find((g) => g.grantee === '*');
  if (!app) return grants.find(byName) ?? wildcard;
  return grants.find((g) => g.grantee === `app:${app}`)
    ?? grants.find((g) => namesApp(g.grantee, app))
    ?? grants.find((g) => g.grantee === grantee)
    ?? wildcard
    ?? grants.find(byName);
}

/**
 * May this principal call this tool on this server, and with what already decided?
 *
 * THE ORDER IS THE DESIGN. The scope is asked first, because a principal without `mcp:use` is
 * refused whatever anybody granted — a grant narrows, it never widens, so no grant can hand out a
 * permission the owner did not give the agent in the first place.
 *
 * An OWNER asking about their own server needs no grant: grants exist to narrow the things acting
 * FOR them, and a person cannot be narrowed out of their own account. The door says whether the
 * caller IS that person; something acting in their name holds only what it was given.
 */
export async function resolveMcpAccess(input: AccessInput): Promise<McpAccess> {
  const { storage, server, grantee, tool, scopes } = input;

  // The owner themselves: the account holder in person, as the door proved it, calling the server
  // their account owns. `ownerGhii` is null only on a node-wide server. The name alone decided
  // until 2026-09-24, and an app under a grant, which resolves to its owner's GHII, passed as them.
  const isOwnerThemselves = input.ownerInPerson === true
    && server.ownerGhii !== null && grantee === server.ownerGhii;
  if (!isOwnerThemselves && !scopeIsCovered(scopes, tool ? 'mcp:use' : 'mcp:read')) {
    return {
      allowed: false,
      code: 'NO_SCOPE',
      message: tool
        ? 'This agent was not given permission to call tools on attached servers.'
        : 'This agent was not given permission to see attached servers.',
    };
  }
  if (isOwnerThemselves) return { allowed: true };
  // The account holder in person on a node-wide server: their own grants narrow what acts FOR them,
  // never the person, the same rule as on their own server.
  if (server.ownerGhii === null && input.ownerInPerson === true && grantee === ownerGhiiOf(grantee)) {
    return { allowed: true };
  }

  // A personal server reads its owner's grants. A node-wide server has no owner, so it reads the
  // grants of the caller's own owner: the grant an owner wrote there for their agent is enforced,
  // and another owner's grant on the same server is never read for this caller. Until 2026-10-16
  // this read the empty owner and found nothing (QA audit F01b-02).
  // The grants written for THIS server, by its id: an own server and a node-wide or organism server of
  // the same slug no longer share one grant (coherence C3). A grant written under the slug before then
  // decides as it did (grantsForServer).
  const grants = await grantsForServer(storage, grantOwnerFor(server, grantee), server);
  // No grant for this pair at all: the scope already said yes, and that is the phase-1 default the
  // first grant replaces.
  const grant = grantDecidingFor(grants, grantee, input.app);
  if (!grant) return { allowed: true };

  // An end date that does not parse counts as passed: a grant stored before the write refused one
  // must not stay open for ever (feature-list audit 13).
  const endsAt = grant.expires ? Date.parse(grant.expires) : NaN;
  if (grant.expires && (!Number.isFinite(endsAt) || endsAt < Date.now())) {
    return {
      allowed: false,
      code: 'GRANT_EXPIRED',
      message: `The permission to use "${server.slug}" ran out on ${grant.expires.slice(0, 10)}.`,
    };
  }

  if (tool && grant.tools !== '*' && !grant.tools.includes(tool)) {
    return {
      allowed: false,
      code: 'TOOL_NOT_GRANTED',
      // Naming what IS allowed turns a dead end into a next step, and it gives away nothing the
      // caller was not already permitted to know.
      message: `"${tool}" is not one of the tools this agent may use on "${server.slug}". `
        + `It may use: ${grant.tools.length ? grant.tools.join(', ') : 'none'}.`,
    };
  }

  // Read-only: decided by what the SERVER says the tool does, from the cached list, never by the
  // tool's name. A tool missing from the cache or carrying no readOnlyHint is refused.
  if (tool && grant.readOnly === true) {
    const listed = (server.toolCache ?? []).find((t) => t.name === tool);
    if (!listed || listed.annotations?.readOnlyHint !== true) {
      const readable = (server.toolCache ?? [])
        .filter((t) => t.annotations?.readOnlyHint === true && (grant.tools === '*' || grant.tools.includes(t.name)))
        .map((t) => t.name);
      return {
        allowed: false,
        code: 'TOOL_NOT_READ_ONLY',
        message: `This agent may only read on "${server.slug}", and "${tool}" is not marked read-only by the server. `
          + `It may use: ${readable.length ? readable.join(', ') : 'none'}.`,
      };
    }
  }

  let release: (() => void) | undefined;
  if (grant.callCap && tool) {
    // Held BEFORE the count is awaited, so calls sent at the same moment are ordered by their tickets.
    const key = `${grantee}\n${server.id}`;
    const ticket = input.hold ? holdCall(key) : 0;
    const since = new Date(Date.now() - grant.callCap.windowHours * 3_600_000).toISOString();
    const used = await countRecentCalls(storage, grantee, server, since)
      + (ticket ? heldBefore(key, ticket) : 0);
    if (used >= grant.callCap.count) {
      if (ticket) releaseCall(key, ticket);
      return {
        allowed: false,
        code: 'CAP_REACHED',
        message: `This agent has used "${server.slug}" ${used} times in the last `
          + `${grant.callCap.windowHours} hours, which is its limit.`,
      };
    }
    if (ticket) release = () => releaseCall(key, ticket);
  }

  return {
    allowed: true,
    ...(grant.lockedInput ? { lockedInput: grant.lockedInput } : {}),
    ...(release ? { release } : {}),
  };
}

/**
 * How many times this grantee has called this server inside the window.
 *
 * Read from the usage stream rather than a counter on the grant, because a counter is a
 * read-modify-write race on every call and the per-call rows already exist. A failure to count is
 * NOT a refusal: the cap is a courtesy ceiling, and answering "no" because telemetry was briefly
 * unavailable would break working agents to enforce a limit nobody had reached.
 *
 * THIS server's calls, by its id (UsageCallFilter.mcpServerId): a server of the same slug, an owner's
 * own and the node's, counted against each other's caps while the rows named only the slug. A row
 * written before rows named their server still counts for every server of its slug (coherence C3).
 */
async function countRecentCalls(
  storage: Storage, grantee: string, server: McpServerRecord, since: string,
): Promise<number> {
  const slug = server.slug;
  try {
    const filter = { actorGaii: grantee, from: since, surface: 'mcp-remote' as const, outcome: 'ok' as const, mcpServerId: server.id };
    // Counted by the database, plus the calls still in the usage buffer (flushed every 15 s). This
    // counted a list capped at 200 rows and missed the unflushed tail, so a cap over 200 was never
    // reached and the last seconds of calls were free (feature-list audit 13).
    const { stored, waiting } = await readWithWaitingCalls(filter, () => storage.countUsageCalls(filter, `${slug}/`));
    return stored + waiting.filter((r) => r.coordinate.startsWith(`${slug}/`)).length;
  } catch (err) {
    logger.warn('mcp-client: a call cap could not be counted, so it was not enforced this time', {
      grantee, server: slug, error: String(err),
    });
    return 0;
  }
}

/**
 * Merge the grant's fixed arguments over what the caller sent.
 *
 * The grant's values WIN, which is the whole point: "only in project SUPPORT" is not a suggestion,
 * and a caller that supplies its own `project` must not be able to steer out of the fence.
 */
export function applyLockedInput(
  args: Record<string, unknown>, locked?: Record<string, unknown>,
): Record<string, unknown> {
  return locked ? { ...args, ...locked } : args;
}
