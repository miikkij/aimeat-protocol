/**
 * @file src/services/content-review/kinds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a moderator opens and deletes one piece of each kind of content. Each kind has a reader
 *   that finds it by its flag target id (services/moderation/target.ts), and, where the node can delete it,
 *   the delete its owner's own endpoint runs. Nothing here decides who may: decide.ts does.
 *
 *   `open` says whether anybody, or every account of the node, could read it, by the rule of the kind's own
 *   address: an app with a code or a pace, a private organism, a page that is off are not open. Content that
 *   is not open is shown to a moderator only while a report by somebody who could read it stands, and its owner
 *   reads that (decide.ts).
 *
 *   A MESSAGE is read from the mailbox of a person who reported it, never from the sender's, so a message
 *   nobody reported cannot be found here by its id.
 *
 *   THINGS THAT RUN OR HOLD OTHER DATA (an agent, an extension, a cortex) are deleted by an operator only
 *   (`operatorDeletes`); a moderator hides them.
 * @structure Found · RawBytes · KINDS
 * @usage const found = await KINDS[type]?.find({ storage, config, closeMcpSessions }, id, auth);
 * @version-history
 *   2026-12-28 — The header states which report opens private content (security review portion 85, A-9).
 *   v1.1.0 — 2026-12-28 — A memory value and a knowledge manifest are shown as on the operator's memory page:
 *     another person's handover topic is not, and a secret in a record is masked (security review portion 85, A-2).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, row 7).
 */
import type { AimeatConfig } from '../../config.js';
import type { FlagRecord, MemoryRecord, Storage } from '../../storage/interface.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { removeAgent } from '../agents/remove-agent.js';
import { appAccessOf, appNeedsCodeOrPayment } from '../app-record/access-facts.js';
import { removePostAsStaff } from '../boards/post.js';
import { deleteCortex } from '../cortex/lifecycle.js';
import { trustedPackageOf } from '../datapackage-record/audience-record.js';
import { withdrawPackage } from '../datapackage/withdraw.js';
import { uninstallExtension } from '../extension/lifecycle.js';
import { memoryForStaff } from '../handover/staff-read.js';
import { deletePackageCopy } from '../knowledge/delete-package.js';
import { findPackageCopy } from '../knowledge-record/package-copy.js';
import { deleteMemoryRecord } from '../memory-bin/bin.js';
import type { TargetType } from '../moderation/target.js';
import type { ModerationAuth, Refusal } from '../moderation/review.js';
import { nodeContext } from '../node/context.js';
import { pageAccessOf } from '../page/access.js';
import { PORTFOLIO_HTML_KEY, portfolioConfigInForce, portfolioReadGaiis } from '../portfolio-record/config.js';
import { deleteSkill, resolveSkillRef } from '../skills.js';
import { SkillAccessError } from '../skill-record/errors.js';
import { removeStorageFile } from '../stored-files/write.js';

export interface ReviewDeps {
    storage: Storage;
    config: AimeatConfig;
    /** Closes an agent's open MCP transports (mcp/session-registry.ts), handed in because a service does not import the MCP layer. */
    closeMcpSessions: (gaii: string) => number;
}

/** Who acts, for the records a delete keeps. */
export interface Actor { principal: string; name: string }

export interface RawBytes { data: Buffer; mimeType: string; filename: string }

export interface Found {
    /** The identity whose content it is, or null when nobody's. */
    owner: string | null;
    /** Could anybody, or every account of the node, read it? */
    open: boolean;
    title: string | null;
    createdAt?: string;
    /** The address where a reader meets it. */
    url?: string;
    /** What it holds, as far as a person needs it to judge. */
    content: Record<string, unknown>;
    /** The bytes, for the kinds that are a file. */
    raw?: () => Promise<RawBytes | null>;
    /** This caller may not read it, whoever reported it: a read answers as for content that does not exist (./decide.ts). */
    unreadable?: true;
    /** Delete it for good, or into its owner's bin where the kind has one. Null: deleted. Absent: the node cannot delete it. */
    erase?: (actor: Actor) => Promise<Refusal | null>;
}

export interface Kind {
    /** `auth` is who asks: a value held in memory is shown to them as the operator's memory page shows it. */
    find(deps: ReviewDeps, id: string, auth: ModerationAuth): Promise<Found | null>;
    operatorDeletes?: boolean;
}

/** The most text one answer carries. The whole file is read as bytes. */
const TEXT_MAX = 64 * 1024;
const TEXT_TYPE = /^(text\/|application\/(json|javascript|xml|yaml|x-yaml|ld\+json))|\+(json|xml)(;|$)/i;

const textOf = (data: Buffer): { text: string; truncated: boolean } => ({ text: data.subarray(0, TEXT_MAX).toString('utf8'), truncated: data.length > TEXT_MAX });
const cut = (text: string): { text: string; truncated: boolean } => ({ text: text.slice(0, TEXT_MAX), truncated: text.length > TEXT_MAX });

const split = (id: string): [string, string] | null => {
    const at = id.indexOf('::');
    return at > 0 && at + 2 < id.length ? [id.slice(0, at), id.slice(at + 2)] : null;
};
const OPEN: ReadonlySet<string> = new Set(['public', 'members']);
/** The `access` of an app or a page that lets every account in. */
const OPEN_ACCESS: ReadonlySet<string> = new Set(['anyone', 'signed-in']);
const notFound = (what: string): Refusal => ({ ok: false, status: 404, code: 'NOT_FOUND', message: `${what} is not there any more.` });
const refusalOf = (out: { status?: number | undefined; code: string; message: string }): Refusal => ({ ok: false, status: out.status ?? 404, code: out.code, message: out.message });
const address = (config: AimeatConfig, path: string): string => `${config.baseUrl.replace(/\/+$/, '')}${path}`;

/** The stored flags on one target, for a message: whose mailbox holds a reported copy. */
const reporters = (flags: FlagRecord[], nodeId: string): string[] =>
    [...new Set(flags.map(f => ownerGhiiOf(f.flaggedBy)).map(g => (g.includes('@') ? g : `${g}@${nodeId}`)))];

/** A memory value in words, as this caller may read it (services/handover/staff-read.ts), or null when they may not. */
async function valueFor(deps: ReviewDeps, auth: ModerationAuth, rec: MemoryRecord): Promise<{ text: string; truncated: boolean } | null> {
    const shown = await memoryForStaff(deps, auth, rec);
    if (!shown || shown === 'topic') return null;
    return cut(typeof shown.value === 'string' ? shown.value : JSON.stringify(shown.value, null, 2) ?? '');
}

export const KINDS: Partial<Record<TargetType, Kind>> = {
    memory: {
        async find(deps, id, auth) {
            const { storage, config } = deps;
            const at = split(id);
            const rec = at ? await storage.getMemory(at[0], at[1]) : null;
            if (!rec) return null;
            const value = await valueFor(deps, auth, rec);
            return {
                owner: rec.ownerGaii, open: OPEN.has(rec.visibility), title: rec.key, createdAt: rec.createdAt, ...(value ? {} : { unreadable: true as const }),
                ...(rec.visibility === 'public' ? { url: address(config, `/v1/memory/${encodeURIComponent(rec.ownerGaii)}/${encodeURIComponent(rec.key)}`) } : {}),
                content: { key: rec.key, visibility: rec.visibility, tags: rec.tags ?? [], ...value },
                erase: async actor => {
                    const out = await deleteMemoryRecord({ storage, config }, {
                        // The caller of this has established that they moderate the node; the append-only guard still holds.
                        caller: actor.principal, ownerName: actor.name, key: rec.key, ownerOverride: rec.ownerGaii, roles: ['operator'],
                    });
                    return out.ok ? null : refusalOf(out);
                },
            };
        },
    },
    file: {
        async find(deps, id) {
            const { storage, config } = deps;
            const at = split(id);
            const file = at ? await storage.getStorageFile(at[0], at[1]) : null;
            if (!file) return null;
            return {
                owner: file.ownerGaii, open: OPEN.has(file.visibility), title: file.key, createdAt: file.createdAt,
                ...(file.visibility === 'public' ? { url: address(config, `/v1/pub/${encodeURIComponent(file.ownerGaii)}/${file.key.split('/').map(encodeURIComponent).join('/')}`) } : {}),
                content: { key: file.key, visibility: file.visibility, mime_type: file.mimeType, size: file.size, ...(TEXT_TYPE.test(file.mimeType) ? textOf(file.data) : {}) },
                raw: async () => ({ data: file.data, mimeType: file.mimeType, filename: file.key.split('/').pop() || 'file' }),
                erase: async () => {
                    const out = await removeStorageFile({ storage, config }, file.ownerGaii, file.key);
                    return out.ok ? null : refusalOf(out);
                },
            };
        },
    },
    app: {
        async find({ storage, config }, id) {
            const slash = id.indexOf('/');
            const app = slash > 0 ? await storage.getAppByOwnerName(id.slice(0, slash), id.slice(slash + 1)) : null;
            if (!app) return null;
            return {
                owner: `${app.ownerName}@${config.nodeId}`, title: app.manifest.name || app.filename, createdAt: app.createdAt,
                // An app an operator hid stays open here: whoever judges it, or an appeal, has to see it.
                open: (!app.parked || !!app.community) && OPEN_ACCESS.has(appAccessOf(app)) && !appNeedsCodeOrPayment(config, app),
                url: address(config, `/v1/apps/${encodeURIComponent(app.ownerName)}/${encodeURIComponent(app.filename)}`),
                content: {
                    filename: app.filename, version: app.versionNumber, description: app.manifest.description ?? '', size: app.size,
                    hidden: !!app.operatorHidden, ...textOf(app.data),
                },
                raw: async () => ({ data: app.data, mimeType: app.mimeType, filename: app.filename }),
                // Deleted by content-review/app-acts.ts, which keeps the decision itself.
            };
        },
    },
    board_post: {
        async find(deps, id) {
            const { storage } = deps;
            const at = split(id);
            const boards = at ? [await storage.getBoard(at[0])] : await storage.listBoards();
            const postId = at ? at[1] : id;
            for (const board of boards) {
                const post = board ? await storage.getPost(board.id, postId) : null;
                if (!board || !post) continue;
                return {
                    owner: post.authorGaii, open: board.visibility === 'public' || board.visibility === 'system', title: post.title, createdAt: post.createdAt,
                    content: { board: board.name, board_id: board.id, category: post.category ?? null, tags: post.tags ?? [], ...cut(post.body) },
                    erase: async () => (await removePostAsStaff(deps, board.id, post.id) ? null : notFound('The post')),
                };
            }
            return null;
        },
    },
    message: {
        async find({ storage, config }, id) {
            const at = split(id);
            if (!at) return null;
            for (const ghii of reporters(await storage.getFlagsByTarget('message', id), config.nodeId)) {
                const msg = await storage.getDirectMessage(at[1], ghii);
                if (!msg || msg.senderGhii !== at[0]) continue;
                return {
                    owner: msg.senderGhii, open: false, title: msg.subject ?? null, createdAt: msg.createdAt,
                    content: { from: msg.senderGhii, to: msg.recipientGhii, attachments: (msg.attachments ?? []).length, ...cut(msg.body) },
                };
            }
            return null;
        },
    },
    skill: {
        async find({ storage, config }, id) {
            const at = split(id);
            if (!at) return null;
            const owner = localAccountName(at[0]);
            try {
                const skill = await resolveSkillRef(storage, config, `user:${owner}/${at[1]}`, { ownerName: owner });
                return {
                    owner: `${owner}@${config.nodeId}`, open: OPEN.has(skill.visibility), title: skill.name,
                    content: { description: skill.description, version: skill.version, files: skill.files.map(f => f.path), ...cut(skill.fileContents['SKILL.md'] ?? '') },
                    erase: async () => (await deleteSkill(storage, config, 'user', skill.name, { owner }) ? null : notFound('The skill')),
                };
            } catch (err) {
                if (err instanceof SkillAccessError) return null;
                throw err;
            }
        },
    },
    data_package: {
        async find({ storage, config }, id) {
            const at = split(id);
            const pkg = at ? await trustedPackageOf(storage, config.nodeId, at[0], at[1]) : null;
            if (!at || !pkg) return null;
            const owner = localAccountName(at[0]);
            return {
                owner: at[0], open: OPEN.has(pkg.trusted.visibility ?? 'public'), title: at[1],
                url: address(config, `/v1/datapackages/${encodeURIComponent(owner)}/${encodeURIComponent(at[1])}`),
                content: { name: at[1], visibility: pkg.trusted.visibility ?? 'public', withdrawn_at: pkg.trusted.withdrawnAt ?? null, updated_at: pkg.pointer.updatedAt },
                erase: async () => {
                    // The owner's own withdrawal with the files, asked in the owner's place by the node.
                    const out = await withdrawPackage({ storage, config }, { owner, visitor: false, anonymous: false, kind: 'operator', has: () => true }, at[0], at[1], { purge: true });
                    return out.ok ? null : refusalOf(out);
                },
            };
        },
    },
    knowledge: {
        async find(deps, id, auth) {
            const { storage, config } = deps;
            const at = split(id);
            const packageId = at ? at[1] : id;
            const manifestKey = `packages/${packageId}/manifest`;
            const rec = at ? await storage.getMemory(at[0], manifestKey) : await findPackageCopy(storage, config.nodeId, manifestKey);
            if (!rec) return null;
            const value = await valueFor(deps, auth, rec);
            return {
                owner: rec.ownerGaii, open: OPEN.has(rec.visibility), title: packageId, createdAt: rec.createdAt, ...(value ? {} : { unreadable: true as const }),
                content: { package_id: packageId, visibility: rec.visibility, ...value },
                erase: async () => { await deletePackageCopy(storage, rec.ownerGaii, packageId); return null; },
            };
        },
    },
    portfolio: {
        async find(deps, id) {
            const { storage, config } = deps;
            const owner = localAccountName(id);
            if (!(await storage.getGHIIByOwner(owner))) return null;
            const holders = await portfolioReadGaiis(storage, owner, config.nodeId);
            const pages = (await Promise.all(holders.map(g => storage.getStorageFile(g, PORTFOLIO_HTML_KEY)))).filter(f => f !== null);
            const page = pages[0];
            if (!page) return null;
            const settings = await portfolioConfigInForce(storage, holders);
            return {
                owner: `${owner}@${config.nodeId}`, open: !!settings?.enabled && OPEN_ACCESS.has(pageAccessOf(settings.access)), title: owner, createdAt: page.createdAt, url: address(config, `/v1/portfolio/${encodeURIComponent(owner)}`),
                content: { size: page.size, ...textOf(page.data) },
                raw: async () => ({ data: page.data, mimeType: 'text/html', filename: 'portfolio.html' }),
                erase: async () => {
                    // Every copy the page can be served from, or the next one would show instead.
                    for (const p of pages) {
                        const out = await removeStorageFile({ storage, config }, p.ownerGaii, p.key);
                        if (!out.ok && out.status !== 404) return refusalOf(out);
                    }
                    return null;
                },
            };
        },
    },
    agent: {
        operatorDeletes: true,
        async find(deps, id) {
            const agent = await deps.storage.getAgent(id);
            if (!agent) return null;
            return {
                owner: agent.gaii, open: !(deps.config.hideUnlistedAgents && (agent.tags ?? []).includes('unlisted')), title: agent.displayName || agent.name, createdAt: agent.createdAt,
                content: { name: agent.name, owner: agent.owner, description: agent.description ?? '', capabilities: agent.capabilities, last_seen: agent.lastSeen },
                erase: async () => {
                    const out = await removeAgent(deps, { owner: agent.owner, principal: agent.owner, ownerInPerson: true }, agent.name);
                    return out.ok ? null : refusalOf(out);
                },
            };
        },
    },
    action: {
        async find({ storage }, id) {
            const at = split(id);
            const act = at ? await storage.getAction(at[1], at[0]) : null;
            if (!act) return null;
            return {
                owner: act.providerGaii, open: act.visibility !== 'private', title: act.displayName,
                content: { id: act.id, description: act.description, category: act.category ?? null },
                erase: async () => (await storage.deleteAction(act.id, act.providerGaii) ? null : notFound('The action')),
            };
        },
    },
    extension: {
        operatorDeletes: true,
        async find({ storage, config }, id) {
            const ext = await storage.getExtension(id);
            if (!ext) return null;
            return {
                owner: ext.installedBy, open: false, title: ext.name,
                content: {
                    name: ext.name, version: ext.version, description: ext.description, status: ext.status, uses: ext.requiredApis,
                    actions: ext.actions.map(a => ({ id: a.id, method: a.method, path: a.path, script: cut(a.scriptContent).text })),
                },
                erase: async () => { await uninstallExtension({ storage, config, scheduler: nodeContext().scheduler }, ext.name); return null; },
            };
        },
    },
    cortex: {
        operatorDeletes: true,
        async find({ storage, config }, id) {
            const ext = await storage.getCortexExtension(id);
            if (!ext) return null;
            return {
                owner: ext.installedBy, open: ext.visibility === 'public', title: ext.name, createdAt: ext.installedAt,
                content: { name: ext.name, version: ext.version, description: ext.description, status: ext.status, visibility: ext.visibility, ...cut(ext.manifest) },
                erase: async actor => {
                    // Forced: an app that loads it must not keep content the node decided against.
                    const out = await deleteCortex({ storage, config }, { ownerName: actor.name, gaii: actor.principal, identity: actor.principal, isOperator: true }, ext.name, { force: true });
                    return out.ok ? null : refusalOf(out.refusal);
                },
            };
        },
    },
    organism: {
        async find({ storage }, id) {
            const org = await storage.getOrganism(id);
            if (!org) return null;
            return { owner: org.owners?.[0] ?? org.creatorGhii, open: org.visibility !== 'private', title: org.name, createdAt: org.createdAt, content: { id: org.id, description: org.description, type: org.type } };
        },
    },
    ai_provenance: {
        async find({ storage }, id) {
            const rec = await storage.getAiProvenance(id);
            if (!rec) return null;
            return { owner: rec.ownerGhii, open: (await storage.publiclyLinkedProvenanceIds([id])).length > 0, title: id, content: { record: rec as unknown as Record<string, unknown> } };
        },
    },
    account: {
        async find({ storage, config }, id) {
            const name = localAccountName(id);
            const person = await storage.getGHIIByOwner(name);
            if (!person) return null;
            // An account is closed and erased on the operator's account pages, never here.
            return {
                owner: `${name}@${config.nodeId}`, open: true, title: person.displayName || name, createdAt: person.createdAt,
                content: { name, display_name: person.displayName ?? null, bio: person.bio ?? null },
            };
        },
    },
};
