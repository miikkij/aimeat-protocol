/**
 * @file src/services/workspace/share.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace's share (`organism.{id}.w.{ws}.meta.share`): reading it, deciding what it
 *   opens, and setting it. One implementation for PUT /v1/organisms/:id/workspace/share and the MCP
 *   tool aimeat_workspace_share, which until 2026-10-16 did not exist: a share could be set only from
 *   the browser, so an AI that wrote and published a page could not hand anybody its link.
 *
 *   END DATES (Jouni, 2026-10-16). A share opens the whole workspace, a space, or one page, and each
 *   of those can now end: `until` maps the same targets (`*`, `space:<name>`, `<space>/<id>`) to an
 *   ISO date, past which the target reads as not shared. An open link to an HTML page ends after
 *   HTML_PAGE_SHARE_DAYS when the share names no date, because HTML pages are many and most are made
 *   for one occasion; a Markdown page has no default end, because a public handbook must not expire.
 *   A share made before this has no `until` and stays exactly as it was.
 * @structure
 *   - resolveShare() · readShareMetaOf() · redactShareOf() — the share as stored, as decided, as shown
 *   - isDocPublicAt() — does the share open this page now
 *   - shareIsOpen() · shareOpensSomething() · shareServedVisibility() — whether what the share opens
 *     counts as public for the AI label (EU AI Act Art. 50(4)) and the compliance counts
 *   - memberRoleOf() — the caller's active role in the organism (the share routes' membership check)
 *   - publicViewerPath() — the address a person opens a shared workspace or page at
 *   - setWorkspaceShareOp() — validate, merge, default the end dates, store, announce
 * @usage
 *   const share = await readShareMetaOf(storage, config, orgId, ws);
 *   if (!isDocPublicAt(share, 'docs', docId)) …
 * @version-history
 *   v1.12.0 — 2026-12-29 — A call that opens pages to anyone names those imported from material with fewer
 *     readers (`imported_items`, share-imported.ts; security review portion 92, B-3). It is not refused.
 *   v1.11.0 — 2026-12-24 — A call that opens something names the pages it opens that are held from AIs
 *     for their content risk marks (`held_items`, share-held.ts). The share is stored all the same.
 *   v1.10.2 — 2026-12-22 — A target is read by share-target.ts, for a space of any name. An HTML page of
 *     a space with a space in its name was shared with no end date, and an end for it was refused.
 *   v1.10.1 — 2026-12-13 — isDocPublicAt reads only the share's own entries: a space named after a
 *     key every object inherits (constructor) read as shared with no entry (F-2a3ddeb8d8).
 *   v1.10.0 — 2026-12-13 — A share names at most SHARE_MAX_DOCS pages and SHARE_MAX_SPACES spaces, and
 *     the record answers to the per-value ceiling; only a call that grows the share past them is
 *     refused, so a share at the limit is still changed and closed. The HTML default reads the
 *     manifest once per call, not once per page (F-2fb3bb847e). The share is written on the version
 *     the call read, and a call another one overtook is decided again on the share as it is then:
 *     two changes at the same moment lost one of them (coherence review 2026-12-13, C5).
 *   v1.9.0 — 2026-11-26 — shareOpensSomething: whether a share hands anything to anyone now, so the
 *     readers that look for what open shares serve skip a workspace that shares nothing.
 *   2026-11-13 — memberRoleOf asks the account's membership before the organism's agent list, so an
 *     attached agent of an active member keeps its owner's role on every surface (developer ruling
 *     2026-11-13; structure programme 2026-11, unit 7).
 *   2026-11-01 — The publish gate and the label cap read end dates as the viewer does: a target whose
 *     end has passed is not open, so giving it a new end or removing its end is asked about as an
 *     opening (newlyOpened and shareCapRefusal take the call's time). The end check is shareEndPassed
 *     in workspace-share-gate.ts (secaudit2026oct31w2 round 12, openTargets ended-until).
 *   v1.8.0 — 2026-10-20 — The public activity feed is told only when the stored share opens a target
 *     to anyone who has the link (newlyOpened on the share as stored, after the closed-node level and
 *     after a held-back opening). A flag edge under access 'organism', 'password' or 'account' used
 *     to announce a workspace and its organism to anonymous readers who can open neither
 *     (secaudit 2026-10, workspace-share.ts:setWorkspaceShareOp:feed-newlyPublic-ignores-access).
 *   v1.7.0 — 2026-10-18 — A share wider than the workspace's label, or a newly shared page's label,
 *     allows is refused with 409 LABEL_CAPS_AUDIENCE before the publish gate (plan doc-mvdipuyqraas,
 *     L3.5; workspace-share-gate.ts shareCapRefusal).
 *   v1.6.0 — 2026-10-18 — On a node that shows its content to signed-in accounts only, a share asked to
 *     open to anyone (access 'open', named or the starting level) is stored at 'account' and the answer
 *     carries `warnings` PUBLIC_IS_SIGNED_IN_HERE; a share open already stays open (plan V1.6).
 *   v1.5.0 — 2026-10-18 — A share made for the first time without `access` takes
 *     visibility.share_access_default (code default open; plan doc-mvcn6c7e4e5q, V5.5), before the gate.
 *   v1.4.0 — 2026-10-18 — setWorkspaceShareOp takes `publishGate`, the door's caller (plan
 *     doc-mvcn6c7e4e5q, V4): a change that lets anyone with the link read what they could not (access
 *     set to open, or a target shared under open access), by an agent without publish:public, is
 *     stored with that part held back, and the answer carries `publish_request` and `asked`
 *     (services/workspace-share-gate.ts).
 *   v1.3.0 — 2026-10-17 — access 'organism': only the members of the workspace's own organism (plan doc-mvcn6c7e4e5q V3.4).
 *   v1.2.0 — 2026-10-17 — Sharing one HTML page answers `window_url` beside `viewer_url`: the page alone
 *     in the whole browser window (Jouni, 2026-10-17: a link to share that opens only the page).
 *   v1.1.0 — 2026-10-16 — shareIsOpen and shareServedVisibility: the one rule for whether a share's
 *     pages are public when a label is decided, used by the share routes, the member read, the page
 *     host, shared files and the compliance counts.
 *   v1.0.0 — 2026-10-16 — Moved out of routes/organisms/shared.ts (readShareMeta, redactShare,
 *     memberRole) and routes/organisms/workspace-ops.ts (the PUT body) so the MCP tool runs the same
 *     code; `until` and the HTML page default are new.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { ShareAccess, ShareMeta, ResolvedShare } from '../../routes/organisms/share-types.js';
import { readWorkspaceMetaRecord, findWorkspaceRegistration } from '../place/meta-read.js';
import { hashPassword } from '../sign-in/password.js';
import { shareAccessDefault } from '../content-defaults.js';
import { newIcsKey } from '../calendar/calendar-feed.js';
import { emitChange } from '../event-bus.js';
import { CAS_ATTEMPTS } from '../record-cas.js';
import { recordPublicActivity } from '../activity/public-activity.js';
import { isHtmlPageValue, HTML_PAGE_SHARE_DAYS } from '../page/html-page.js';
import { logger } from '../../utils/logger.js';
import { publishAskOf, type PublishAsk } from '../publish-requests/ask.js';
import type { PublishGateInput } from '../publish-requests/door.js';
import { newlyOpened, withholdOpening, fileShareAsk, shareCapRefusal, shareEndPassed } from './operations/share-gate.js';
import { isShareTarget, pageRecordAt, pagesSharedBy } from './internal/share-target.js';
import { heldPagesOf, HELD_SHARE_LISTED, HELD_SHARE_NOTE } from './internal/share-held.js';
import { importedPagesOf, IMPORTED_SHARE_LISTED, IMPORTED_SHARE_NOTE } from './internal/share-imported.js';
import { capByOf } from '../classification/audience-cap.js';
import { closedNodeLevel, closedNodeWarnings } from '../closed-node-level.js';

/** The share as the node decides with it: every field present. */
export function resolveShare(v: ShareMeta | null | undefined): ResolvedShare {
    const s = v ?? {};
    const access: ShareAccess = s.access === 'password' || s.access === 'account' || s.access === 'organism' ? s.access : 'open';
    const until: Record<string, string> = {};
    for (const [k, d] of Object.entries(s.until ?? {})) if (typeof d === 'string' && d) until[k] = d;
    return {
        public: !!s.public, spaces: s.spaces ?? {}, docs: s.docs ?? {},
        access, passwordHash: typeof s.passwordHash === 'string' ? s.passwordHash : null,
        icsKeyHash: typeof s.icsKeyHash === 'string' ? s.icsKeyHash : null,
        until,
    };
}

/** The copy that counts (services/workspace/meta.ts), so a member's own copy shares nothing. */
export async function readShareMetaOf(storage: Storage, config: AimeatConfig, orgId: string, ws: string): Promise<ResolvedShare> {
    return resolveShare((await readWorkspaceMetaRecord(storage, orgId, ws, 'meta.share', config.nodeId))?.value as ShareMeta | undefined);
}

/** The share as the API may show it: the password hash and the feed key's hash never leave the server. */
export function redactShareOf(share: ResolvedShare): Record<string, unknown> {
    return {
        public: share.public, spaces: share.spaces, docs: share.docs, until: share.until,
        access: share.access, has_password: !!share.passwordHash, has_ics_key: !!share.icsKeyHash,
    };
}

const ended = shareEndPassed;

/**
 * Does the share open this page now? The most specific setting decides (the page's own, then its
 * space's, then the workspace's), and an end date at that level that has passed closes it.
 */
export function isDocPublicAt(share: ResolvedShare, typeName: string, docId: string, nowMs: number = Date.now()): boolean {
    const docKey = `${typeName}/${docId}`;
    // The share's own entries only: `in` also finds what every object inherits, so a space named
    // `constructor` read as shared with no entry in the share (F-2a3ddeb8d8, the calendar's twin).
    if (Object.hasOwn(share.docs, docKey)) return !!share.docs[docKey] && !ended(share.until[docKey], nowMs);
    if (Object.hasOwn(share.spaces, typeName)) return !!share.spaces[typeName] && !ended(share.until[`space:${typeName}`], nowMs);
    return !!share.public && !ended(share.until['*'], nowMs);
}

/**
 * Does this share serve its pages to anyone who has the link? An open share does; a password or a
 * sign-in narrows who may read. The same rule GET /v1/provenance/:id and the hash lookup use
 * (services/workspace/shared-provenance.ts), so a page's label, its record and the compliance counts
 * agree about one page.
 */
export function shareIsOpen(share: Pick<ResolvedShare, 'access'>): boolean {
    return share.access === 'open';
}

/**
 * Does this share hand anything to anyone who has the link, now? Its access is open, and the
 * workspace, a space or a page is switched on with no end date that has passed. False means
 * isDocPublicAt answers false for every page, so a reader that looks for what a share serves to
 * anyone need not read the workspace. A workspace with no share record resolves to an open access
 * with nothing switched on, which is the usual case and shares nothing.
 */
export function shareOpensSomething(share: ResolvedShare, nowMs: number = Date.now()): boolean {
    if (!shareIsOpen(share)) return false;
    if (share.public && !ended(share.until['*'], nowMs)) return true;
    if (Object.entries(share.spaces).some(([k, v]) => !!v && !ended(share.until[`space:${k}`], nowMs))) return true;
    return Object.entries(share.docs).some(([k, v]) => !!v && !ended(share.until[k], nowMs));
}

/** The visibility a label is decided against for what this share serves. */
export function shareServedVisibility(share: Pick<ResolvedShare, 'access'>): 'public' | 'private' {
    return shareIsOpen(share) ? 'public' : 'private';
}

/**
 * The caller's active role in the organism, for the REST routes (organism-gate memberRole), the
 * workspace operations (workspace-ops-caller memberRoleOf) and the MCP workspace tools alike.
 *
 * The account's membership decides first: a person by their own membership, and an agent by its
 * owner's, whether or not it is on the organism's agent list. Attaching an agent never narrows it
 * (services/place/agent-access.ts v1.1.0, 2026-11-10; developer ruling 2026-11-13). An agent on
 * the list whose owner is not an active member is a member in its own right, and nothing more.
 * Until 2026-11-13 the list was read first here, so the creator's attached agent was a plain member
 * on REST while the MCP tools gave it its owner's role (structure programme 2026-11, unit 7).
 */
export async function memberRoleOf(
    storage: Storage, organism: Pick<OrganismRecord, 'agentGaiis'>, orgId: string, who: { sub?: string; owner?: string },
): Promise<string | null> {
    if (who.owner) {
        const m = await storage.getMembership(orgId, who.owner);
        if (m && m.status === 'active') return m.role;
    }
    return who.sub && organism.agentGaiis.includes(who.sub) ? 'member' : null;
}

/** The address a person opens the shared workspace at, or one page of it. Relative to the node. */
export function publicViewerPath(orgId: string, ws: string, type?: string, id?: string): string {
    const page = type && id ? `&type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}` : '';
    return `/v1/publicworkspaceviewer?org=${encodeURIComponent(orgId)}&ws=${encodeURIComponent(ws)}${page}`;
}

export interface SetShareBody {
    public?: unknown; spaces?: unknown; docs?: unknown; access?: unknown;
    password?: unknown; ics_key?: unknown; until?: unknown;
}

export type SetShareResult =
    /** `asked`: the opening part waits for the owner (data.publish_request); a door answers 202. */
    | { ok: true; data: Record<string, unknown>; asked?: boolean }
    | { ok: false; status: number; code: string; message: string };

const isBoolMap = (m: unknown): m is Record<string, boolean> =>
    !!m && typeof m === 'object' && !Array.isArray(m) && Object.values(m).every(v => typeof v === 'boolean');

/**
 * The most pages and spaces one share names (F-2fb3bb847e). The maps had no limit, so one call stored
 * a share record of any size the request body allowed, outside the memory ceilings, and every public
 * read of the workspace resolves it. A page is named one at a time from the workspace page; 5 000 is
 * the most published pages one space hands out (public-collectors PUBLISHED_ROWS), and 500 spaces is
 * more than any manifest declares. Only a call that ADDS entries past the limit is refused, so a share
 * at the limit is still changed and closed (the label cap lowers a share by naming every entry).
 */
export const SHARE_MAX_DOCS = 5000;
export const SHARE_MAX_SPACES = 500;

/** Does `<space>/<id>` open an HTML page, its published copy read first? Decides the HTML default. */
async function opensHtmlPage(storage: Storage, objectTypes: ReadonlyArray<Record<string, unknown>>, orgId: string, ws: string, docKey: string): Promise<boolean> {
    for (const page of await pagesSharedBy(storage, orgId, ws, objectTypes, docKey)) {
        if (isHtmlPageValue((await pageRecordAt(storage, page.base))?.value)) return true;
    }
    return false;
}

/**
 * Set a workspace's share: the body is MERGED into what is stored. The workspace creator or an
 * organism admin only. The record stays under the identity that holds the copy that counts (or, with
 * none yet, the one that registered the workspace), so there is one canonical share record.
 *
 * `until` merges the same way: a date sets the end, null removes it. A page that this call opens and
 * that is an HTML page gets HTML_PAGE_SHARE_DAYS when the call and the stored share name no end for it.
 *
 * The share is written on the version the call read; a call another one overtook between its read
 * and its write is decided again on the share as it is then, nothing having been written or filed
 * before the write (coherence review 2026-12-13, C5).
 */
export async function setWorkspaceShareOp(
    deps: { storage: Storage; config: AimeatConfig },
    who: { sub?: string; owner?: string },
    args: { orgId: string; ws: string; body: SetShareBody },
    /** The door's caller, for the publish gate. Absent (an approved request's applier): not asked. */
    publishGate?: PublishGateInput,
): Promise<SetShareResult> {
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
        const r = await setWorkspaceShareOnce(deps, who, args, publishGate);
        if (r !== SHARE_RACED) return r;
    }
    return { ok: false, status: 409, code: 'VERSION_CONFLICT', message: 'The share was changed by other calls every time this one tried to save it. Nothing was changed by this call; read the share and send the change again.' };
}

/** What setWorkspaceShareOnce answers when another call wrote the share between its read and its write. */
const SHARE_RACED = Symbol('share-raced');

async function setWorkspaceShareOnce(
    deps: { storage: Storage; config: AimeatConfig },
    who: { sub?: string; owner?: string },
    args: { orgId: string; ws: string; body: SetShareBody },
    publishGate?: PublishGateInput,
): Promise<SetShareResult | typeof SHARE_RACED> {
    const { storage, config } = deps;
    const { orgId, ws } = args;
    const body = args.body ?? {};
    const refuse = (status: number, code: string, message: string): SetShareResult => ({ ok: false, status, code, message });
    const organism = await storage.getOrganism(orgId);
    if (!organism) return refuse(404, 'NOT_FOUND', 'Organism not found');
    if (!ws) return refuse(400, 'INVALID_INPUT', 'ws is required');
    const role = await memberRoleOf(storage, organism, orgId, who);
    if (!role) return refuse(403, 'ACCESS_DENIED', 'Not an active member of this organism');
    const reg = await findWorkspaceRegistration(storage, orgId, ws);
    if (!reg) return refuse(404, 'NOT_FOUND', 'Workspace not found');
    if (reg.creator !== who.owner && role !== 'creator' && role !== 'admin') {
        return refuse(403, 'ACCESS_DENIED', 'Only the workspace creator or an org admin can change sharing');
    }
    if (body.spaces !== undefined && !isBoolMap(body.spaces)) return refuse(400, 'INVALID_INPUT', 'spaces must be a map of name → boolean');
    if (body.docs !== undefined && !isBoolMap(body.docs)) return refuse(400, 'INVALID_INPUT', 'docs must be a map of key → boolean');
    if (body.access !== undefined && body.access !== 'open' && body.access !== 'password' && body.access !== 'account' && body.access !== 'organism') {
        return refuse(400, 'INVALID_INPUT', "access must be 'open', 'password', 'account' or 'organism'");
    }
    if (body.password !== undefined && body.password !== null && typeof body.password !== 'string') {
        return refuse(400, 'INVALID_INPUT', 'password must be a string (set) or null (clear)');
    }
    if (typeof body.password === 'string' && (body.password.length < 4 || body.password.length > 128)) {
        return refuse(400, 'INVALID_INPUT', 'password must be 4–128 characters');
    }
    if (body.ics_key !== undefined && body.ics_key !== true && body.ics_key !== null) {
        return refuse(400, 'INVALID_INPUT', 'ics_key is true (make a new feed key; it ends the one before) or null (clear it)');
    }
    const nowMs = Date.now();
    const untilIn: Record<string, string | null> = {};
    if (body.until !== undefined) {
        if (!body.until || typeof body.until !== 'object' || Array.isArray(body.until)) {
            return refuse(400, 'INVALID_INPUT', 'until maps a target ("*", "space:<name>" or "<space>/<id>") to an ISO date, or to null to remove its end');
        }
        const entries = Object.entries(body.until as Record<string, unknown>);
        if (entries.length > 500) return refuse(400, 'INVALID_INPUT', 'until names at most 500 targets in one call');
        for (const [k, d] of entries) {
            if (!isShareTarget(k)) return refuse(400, 'INVALID_INPUT', `until: "${k}" is not a target; use "*", "space:<name>" or "<space>/<id>"`);
            if (d === null) { untilIn[k] = null; continue; }
            const t = typeof d === 'string' ? Date.parse(d) : NaN;
            if (!Number.isFinite(t)) return refuse(400, 'INVALID_INPUT', `until: "${k}" needs an ISO date such as 2027-01-31, or null`);
            if (t <= nowMs) return refuse(400, 'INVALID_INPUT', `until: the end of "${k}" is already past; to stop sharing, set it to false instead`);
            untilIn[k] = new Date(t).toISOString();
        }
    }

    const stored = await readWorkspaceMetaRecord(storage, orgId, ws, 'meta.share', config.nodeId);
    const prev = resolveShare(stored?.value as ShareMeta | undefined);
    const nextHash = typeof body.password === 'string' ? await hashPassword(body.password)
        : body.password === null ? null : prev.passwordHash;
    const feedKey = body.ics_key === true ? newIcsKey() : null;
    const docsIn = (body.docs as Record<string, boolean> | undefined) ?? {};
    // The entry limits, before any page is read for the HTML default (SHARE_MAX_DOCS).
    const grownPast = (before: Record<string, boolean>, given: unknown, max: number): number | null => {
        const after = Object.keys({ ...before, ...((given as Record<string, boolean> | undefined) ?? {}) }).length;
        return after > max && after > Object.keys(before).length ? after : null;
    };
    const docsAfter = grownPast(prev.docs, docsIn, SHARE_MAX_DOCS);
    if (docsAfter !== null) return refuse(400, 'INVALID_INPUT', `A share names at most ${SHARE_MAX_DOCS} pages, and this call would leave ${docsAfter}. Share the whole space with spaces: { "<space>": true } instead of naming its pages one by one.`);
    const spacesAfter = grownPast(prev.spaces, body.spaces, SHARE_MAX_SPACES);
    if (spacesAfter !== null) return refuse(400, 'INVALID_INPUT', `A share names at most ${SHARE_MAX_SPACES} spaces, and this call would leave ${spacesAfter}.`);
    const until: Record<string, string> = { ...prev.until };
    for (const [k, d] of Object.entries(untilIn)) { if (d === null) delete until[k]; else until[k] = d; }
    // A target that stops being shared keeps no end date: a later share of it starts fresh.
    for (const [k, v] of Object.entries(docsIn)) if (v === false) delete until[k];
    for (const [k, v] of Object.entries((body.spaces as Record<string, boolean> | undefined) ?? {})) if (v === false) delete until[`space:${k}`];
    if (body.public === false) delete until['*'];
    // The HTML page default: a page this call opens, with no end named for it anywhere.
    const defaultEnd = new Date(nowMs + HTML_PAGE_SHARE_DAYS * 86_400_000).toISOString();
    // The manifest is read once for the call, not once per page.
    let objectTypes: ReadonlyArray<Record<string, unknown>> | undefined;
    const spacesDeclared = async (): Promise<ReadonlyArray<Record<string, unknown>>> =>
        (objectTypes ??= ((await readWorkspaceMetaRecord(storage, orgId, ws, 'meta.manifest', config.nodeId))?.value as { objectTypes?: Array<Record<string, unknown>> } | undefined)?.objectTypes ?? []);
    for (const [k, v] of Object.entries(docsIn)) {
        if (v !== true || k in untilIn || until[k] || prev.docs[k] === true) continue;
        if (await opensHtmlPage(storage, await spacesDeclared(), orgId, ws, k)) until[k] = defaultEnd;
    }
    const next: ResolvedShare = {
        public: typeof body.public === 'boolean' ? body.public : prev.public,
        spaces: { ...prev.spaces, ...((body.spaces as Record<string, boolean> | undefined) ?? {}) },
        docs: { ...prev.docs, ...docsIn },
        // A share made for the first time without `access` takes the node's starting level (plan
        // V5.5), decided here so the publish gate below sees it; a later change keeps the stored one.
        access: (body.access as ShareAccess | undefined) ?? (stored ? prev.access : shareAccessDefault(config)),
        passwordHash: nextHash,
        icsKeyHash: feedKey ? feedKey.hash : body.ics_key === null ? null : prev.icsKeyHash,
        until,
    };
    if (next.access === 'password' && !next.passwordHash) return refuse(400, 'INVALID_INPUT', "access 'password' requires a password to be set");
    // The per-value ceiling every memory write answers to (services/memory/ceilings.ts), for a call
    // that grows the record: the entry limits above count entries, not the length of their names.
    const maxValueBytes = config.memoryMaxValueSizeKb * 1024;
    const nextBytes = Buffer.byteLength(JSON.stringify(next), 'utf8');
    if (nextBytes > maxValueBytes && nextBytes > Buffer.byteLength(JSON.stringify(stored?.value ?? null), 'utf8')) {
        return refuse(413, 'QUOTA_EXCEEDED', `Value size ${nextBytes} bytes exceeds limit of ${maxValueBytes} bytes`);
    }

    // A node that shows its content to signed-in accounts only stores a share asked to open to anyone
    // (named, or the starting level) at 'account', and says so (services/closed-node-level.ts, plan
    // V1.6). A share that is open already keeps it. Before the gate, so a lowered share asks nothing.
    const closed = publishGate
        ? closedNodeLevel(config, next.access, 'account' as const, { from: stored ? prev.access : undefined, publicValue: 'open' })
        : { level: next.access, warning: null };
    next.access = closed.level;

    // The labels' audience cap (plan doc-mvdipuyqraas, L3.5): the workspace's label and each newly
    // shared page's cap the level, before the publish gate and before anything is stored.
    if (publishGate) {
        const capped = await shareCapRefusal(deps, orgId, ws, prev, next, !!stored, capByOf(publishGate.caller), nowMs);
        if (capped) return refuse(capped.status, capped.code, capped.message);
    }

    // The publish gate (plan doc-mvcn6c7e4e5q, V4), before anything is stored: a change that lets
    // anyone with the link read what they could not, by a caller the node asks the owner about, is
    // stored with that part held back (services/workspace/operations/share-gate.ts). A target whose end date has
    // passed is not open, so a new end or a removed end opens it (secaudit2026oct31w2 round 12).
    const opened = publishGate ? newlyOpened(prev, next, nowMs) : [];
    let ask: Extract<PublishAsk, { kind: 'ask' }> | null = null;
    let held: Record<string, unknown> | null = null;
    // The share as it is asked for: a part that waits for the owner is held back from `next` below.
    const wanted: ResolvedShare = { ...next, spaces: { ...next.spaces }, docs: { ...next.docs }, until: { ...next.until } };
    if (opened.length && publishGate) {
        const asked = publishAskOf(deps, publishGate.caller, publishGate.app);
        if (asked.kind === 'refused') return refuse(asked.status, asked.code, asked.message);
        if (asked.kind === 'ask') { ask = asked; held = withholdOpening(prev, next, opened, untilIn); }
    }
    // A held-back `open` leaves the password level in place, which still needs its password.
    if (next.access === 'password' && !next.passwordHash) return refuse(400, 'INVALID_INPUT', "access 'password' requires a password to be set; the share stays password-protected until the owner approves opening it");

    const key = `organism.${orgId}.w.${ws}.meta.share`;
    const existing = stored;
    const now =new Date(nowMs).toISOString();
    const version = existing ? existing.version + 1 : 1;
    // On the version this call read (coherence review 2026-12-13, C5): two calls at the same moment
    // each merged into the share they read, and the later write dropped the earlier one's change.
    // A call that lost the race is run again on the share as it is now (setWorkspaceShareOp).
    const record = {
        key, ownerGaii: existing?.ownerGaii ?? reg.record.ownerGaii, value: next, visibility: 'private' as const, tags: ['share'], ttlHours: null,
        version, createdAt: existing?.createdAt ?? now, updatedAt: now,
    };
    const written = existing ? await storage.setMemoryIfVersion(record, existing.version) : await storage.createMemoryIfAbsent(record);
    if (!written) {
        // A record under that identity that is not the copy that counts (none was read) is written
        // over as before; anything else is a share another call changed meanwhile.
        if (existing || await readWorkspaceMetaRecord(storage, orgId, ws, 'meta.share', config.nodeId)) return SHARE_RACED;
        await storage.setMemory(record);
    }
    emitChange('organisms');
    const requested = ask && held && publishGate
        ? await fileShareAsk(deps, publishGate, ask, { orgId, ws, wsName: reg.entry.name ?? ws, version, from: prev.access, opened }, held)
        : {};

    // Public landing feed: once, when this call opened something to anyone who has the link.
    //
    // Asked of the share as STORED, so after the closed-node level and after any opening the publish
    // gate held back, and asked with openTargets (workspace-share-gate.ts), which counts nothing
    // while the access is 'organism', 'password' or 'account'. A flag edge alone is not the test: a
    // share at one of those levels hands nothing to an anonymous reader, and announcing it on the
    // public feed named the organism, the workspace and both ids to readers who cannot open either
    // (secaudit 2026-10). services/activity/public-activity.ts: a caller emits only when the underlying thing
    // is genuinely public, with already-public fields. End dates are not read here (null), as before:
    // a target opened again after its end is not announced a second time.
    if (newlyOpened(prev, next, null).length > 0) {
        const name = reg.entry.name ?? ws;
        void recordPublicActivity(storage, config, {
            category: 'organisms', actor: who.owner ?? '',
            summary: `Workspace "${name}" published publicly`,
            detail: organism.name ? `In organism "${organism.name}"` : '',
            link: publicViewerPath(orgId, ws),
        }).catch(err => { logger.warn('setWorkspaceShareOp: feed is best-effort', { error: String(err) }); });
    }
    // The address to hand out: the one page this call shared, else the workspace's viewer.
    const sharedNow = Object.entries(docsIn).filter(([, v]) => v === true).map(([k]) => k);
    const pages = sharedNow.length === 1 ? await pagesSharedBy(storage, orgId, ws, await spacesDeclared(), sharedNow[0]) : [];
    const onePage = pages.length === 1 ? publicViewerPath(orgId, ws, pages[0].space, pages[0].id) : null;
    // An HTML page also has an address that shows it alone in the whole browser window (the viewer's
    // view=page): only the page and its AI label at the bottom-left, as full screen shows it.
    const alone = onePage && await opensHtmlPage(storage, await spacesDeclared(), orgId, ws, sharedNow[0]) ? `${onePage}&view=page` : null;
    // The pages this call opens that are held from AIs for their risk marks: people with the link read
    // them, so the one who shares is told. Nothing is asked and nothing is stopped.
    // A new end date opens a target again whose share had ended.
    const opensNow = body.public === true || Object.keys(untilIn).length > 0 || next.access !== prev.access || [docsIn, (body.spaces as Record<string, boolean> | undefined) ?? {}].some(m => Object.values(m).includes(true));
    const heldPages = opensNow ? await heldPagesOf(deps, orgId, ws, await spacesDeclared(), (space, id) => isDocPublicAt(next, space, id, nowMs)) : [];
    // The pages it opens to anyone that show some of a material with fewer readers: said, never refused
    // (Jouni, 2026-12-29). Asked of the share as it is wanted, so an agent whose opening waits for its
    // owner can tell the owner what the approval opens.
    const importedPages = (opensNow || wanted.access !== prev.access) && shareIsOpen(wanted)
        ? await importedPagesOf(deps, orgId, ws, await spacesDeclared(), (space, id) => isDocPublicAt(wanted, space, id, nowMs)) : [];
    // A new feed key is in this answer and in no later one: only its hash is kept.
    return {
        ok: true,
        data: {
            organism_id: orgId, ws, share: redactShareOf(next),
            viewer_url: `${config.baseUrl}${onePage ?? publicViewerPath(orgId, ws)}`,
            ...(alone ? { window_url: `${config.baseUrl}${alone}` } : {}),
            ...(sharedNow.length === 1 && until[sharedNow[0]] ? { ends_at: until[sharedNow[0]] } : {}),
            ...(feedKey ? { ics_key: feedKey.key, ics_url: `/v1/organisms/${orgId}/workspace/public/records?ws=${encodeURIComponent(ws)}&space=<space>&format=ics&key=${feedKey.key}` } : {}),
            ...(heldPages.length ? { held_items: heldPages.slice(0, HELD_SHARE_LISTED), held_count: heldPages.length, held_note: HELD_SHARE_NOTE } : {}),
            ...(importedPages.length ? { imported_items: importedPages.slice(0, IMPORTED_SHARE_LISTED), imported_count: importedPages.length, imported_note: IMPORTED_SHARE_NOTE } : {}),
            ...(requested.publishRequest ? { publish_request: requested.publishRequest } : {}),
            ...(requested.warnings ? { warnings: requested.warnings } : closedNodeWarnings(closed.warning)),
        },
        ...(requested.publishRequest ? { asked: true } : {}),
    };
}
