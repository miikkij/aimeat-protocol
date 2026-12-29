/**
 * @file src/mcp/skills-extension.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP Skills extension (`io.modelcontextprotocol/skills`, SEP-2640) on the
 *   2026-07-28 code path (mcp/modern-endpoint.ts): `skills/list`, `skills/get`, and `resources/read`
 *   of `skill://` addresses, through the SDK's own SkillsExtension with a SkillSource built per
 *   request for this caller. A client that speaks the extension (Claude and Claude Code since
 *   2026-11-24) loads the node's skills by itself, by name and description, and reads a skill's files
 *   only when its model picks the skill.
 *
 *   ONLY THE MODERN CODE PATH. The specification is written against 2026-07-28 (`server/discover`,
 *   per-request `_meta`), so a 2025-era session does not get it, as it does not get Tasks.
 *
 *   WHAT IS LISTED, AND THE ADDRESSES, are services/skill/mcp-entries.ts. Access is the aimeat_skill_*
 *   tools' accessor (mcp/skill-accessor.ts), so the extension and the tools decide on the same code.
 *
 *   EVERY ENTRY IS COMPLETE. The spec requires each listed entry to carry every file with its
 *   SHA-256 digest and size (`"dynamic"` is for generated content, which a host may decline to
 *   load). A digest needs the file's bytes, so the entries are kept in a cache keyed by the caller,
 *   the ref, the registry version and the manifest's updatedAt: a republish bumps the version, so a
 *   changed skill is never answered from the cache, and a listing after the first reads only
 *   manifests. The key holds the caller because a file a caller may not read is not in their entry.
 *   An entry lives as long as the listing's cache hint (60 s): a label or a clearance set after a
 *   listing changes which files the caller sees without a republish.
 * @structure installSkillsExtension(server, deps) · skillEntryFor() (exported for tests)
 * @usage
 *   installSkillsExtension(server, { storage, config, agentGaii: verified.sub, scopes: verified.scopes });
 * @version-history
 *   2026-12-30 — A read of SKILL.md at its skill:// address is recorded with the skill's name
 *     (services/skill/load-usage.ts); it left no usage row at all.
 *   2026-12-28 — A file of another account's skill read at its skill:// address ends with the others' text
 *     notice, where aimeat_skill_get marks the same skill (security review portion 87).
 *   2026-12-16 — A cached entry expires after the cache hint's 60 s: a file the owner hid from AI after
 *     a listing was named with its size and digest until the skill was republished (security review
 *     portion 16).
 *   v1.0.0 — 2026-11-29 — Initial (wish-skills-over-mcp-noden-skillit-mcp-n-skills-laajennuksena).
 */
import { createHash } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/server';
import { SkillsExtension, type Skill, type SkillReadResult, type SkillSource } from '@modelcontextprotocol/server/ext/skills';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { ownerGhiiOf, parseGAII } from '../utils/gaii.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { logger } from '../utils/logger.js';
import { resolveSkillRef, SkillAccessError, type SkillAccessor, type SkillSummary } from '../services/skills.js';
import { parseSkillRef } from '../services/skill/refs.js';
import {
    listedSkills, parseSkillUri, skillFileUri, skillFrontmatter, skillMdUri,
} from '../services/skill/mcp-entries.js';
import { holdsInstructions, recordSkillLoad } from '../services/skill/load-usage.js';
import type { ResolvedSkill } from '../services/skill/types.js';
import { mcpSkillAccessor } from './skill-accessor.js';
import { withSkillFileNotice } from './others-text-resources.js';

type AnyFn = (...args: unknown[]) => unknown;

/** Entries per `skills/list` page. */
const PAGE_SIZE = 100;

/** How long a client may keep a listing before it asks again; private, because it is this caller's. */
const CACHE_HINT = { ttlMs: 60_000, cacheScope: 'private' as const };

/** Entries kept in the digest cache before the oldest go. */
const ENTRY_CACHE_MAX = 5_000;
// process-local: nothing breaks; a second process computes its own digests once per skill version.
const entryCache = new Map<string, { entry: Skill; at: number }>();

/** The bytes of one stored file: base64 when its index entry says so, else UTF-8 text. */
function bytesOf(content: string, encoding: string | undefined): Buffer {
    return encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');
}

const TEXT_TYPES: Record<string, string> = {
    md: 'text/markdown', txt: 'text/plain', json: 'application/json', yaml: 'application/yaml', yml: 'application/yaml',
    js: 'text/javascript', mjs: 'text/javascript', ts: 'text/plain', py: 'text/x-python', sh: 'text/x-shellscript',
    html: 'text/html', css: 'text/css', csv: 'text/csv', xml: 'application/xml',
};

function mimeTypeOf(path: string, encoding: string | undefined): string {
    const ext = path.split('.').pop()?.toLowerCase() ?? '';
    if (encoding === 'base64') {
        if (ext === 'png') return 'image/png';
        if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
        if (ext === 'svg') return 'image/svg+xml';
        if (ext === 'woff2') return 'font/woff2';
        if (ext === 'pdf') return 'application/pdf';
        return 'application/octet-stream';
    }
    return TEXT_TYPES[ext] ?? 'text/plain';
}

/**
 * The complete entry of one skill for this caller, or undefined when the caller cannot read it
 * (gone, forbidden, its feature switched off) or it holds no SKILL.md the caller may read.
 */
export async function skillEntryFor(
    storage: Storage, config: AimeatConfig, accessor: SkillAccessor, principal: string, summary: SkillSummary,
): Promise<Skill | undefined> {
    const parsed = parseSkillRef(summary.ref.replace(/@\d+\.\d+\.\d+$/, ''));
    if (!parsed) return undefined;
    const cacheKey = `${principal}|${summary.ref}|${summary.version}|${summary.updatedAt}`;
    // Which files the caller's reader shows can change without a republish (a label the owner sets,
    // an agent's clearance), so an entry is kept no longer than the listing's own cache hint: the node
    // never answers from an older decision than a client may already keep.
    const cached = entryCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_HINT.ttlMs) return cached.entry;

    let resolved;
    try {
        resolved = await resolveSkillRef(storage, config, summary.ref, accessor);
    } catch (e) {
        if (e instanceof SkillAccessError) return undefined;
        throw e;
    }
    if (typeof resolved.fileContents['SKILL.md'] !== 'string') return undefined;
    const resources = resolved.files
        .filter(f => typeof resolved.fileContents[f.path] === 'string')
        .map(f => {
            const bytes = bytesOf(resolved.fileContents[f.path], f.encoding);
            return { uri: skillFileUri(parsed, f.path), digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, size: bytes.byteLength };
        })
        .sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
    const entry: Skill = { uri: skillMdUri(parsed), frontmatter: skillFrontmatter(resolved), resources };

    entryCache.delete(cacheKey);
    entryCache.set(cacheKey, { entry, at: Date.now() });
    if (entryCache.size > ENTRY_CACHE_MAX) entryCache.delete(entryCache.keys().next().value!);
    return entry;
}

export interface SkillsExtensionDeps {
    storage: Storage;
    config: AimeatConfig;
    /** The verified token's subject: the agent's GAII, as the tools receive it. */
    agentGaii: string;
    /** The verified token's scopes for this request. */
    scopes: readonly string[];
    /** The resolved identity the digest cache is keyed by. */
    principal: string;
}

/** Serve the skills registry on one 2026-07-28 server, for the caller its token names. */
export function installSkillsExtension(server: McpServer, deps: SkillsExtensionDeps): void {
    const { storage, config, agentGaii, scopes, principal } = deps;
    const accessor = mcpSkillAccessor(storage, config, agentGaii, scopes);
    const agentName = parseGAII(agentGaii)?.agent ?? null;
    // The word GET /v1/skills asks; reading one skill asks none, as GET /v1/skills/:name does not.
    const canList = scopeIsCovered(scopes, 'memory:read');
    /** The skill each read address resolved to: what the others' text notice reads the writer from. */
    const resolvedAt = new Map<string, ResolvedSkill>();

    const source: SkillSource = {
        async list({ cursor }) {
            const acc = await accessor();
            const all = await listedSkills(storage, config, acc, { agentName, canList });
            const start = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 0;
            const page = all.slice(start, start + PAGE_SIZE);
            const skills = (await Promise.all(page.map(s => skillEntryFor(storage, config, acc, principal, s))))
                .filter((e): e is Skill => !!e);
            const next = start + PAGE_SIZE;
            return next < all.length ? { skills, nextCursor: String(next) } : { skills };
        },
        async get(uri) {
            const named = parseSkillUri(uri);
            if (!named || named.path !== 'SKILL.md') return undefined;
            const acc = await accessor();
            let summary: SkillSummary;
            try {
                summary = await resolveSkillRef(storage, config, named.ref, acc, { manifestOnly: true });
            } catch (e) {
                if (e instanceof SkillAccessError) return undefined;
                throw e;
            }
            return skillEntryFor(storage, config, acc, principal, summary);
        },
        async read(uri): Promise<SkillReadResult | undefined> {
            const named = parseSkillUri(uri);
            if (!named) return undefined;
            const acc = await accessor();
            let resolved;
            try {
                resolved = await resolveSkillRef(storage, config, named.ref, acc, { path: named.path });
            } catch (e) {
                if (e instanceof SkillAccessError) return undefined;
                throw e;
            }
            const content = resolved.fileContents[named.path];
            if (typeof content !== 'string') return undefined;
            resolvedAt.set(uri, resolved);
            if (holdsInstructions(resolved.fileContents)) recordSkillLoad({ ref: resolved.ref, principal: agentGaii, nodeId: config.nodeId });
            const encoding = resolved.files.find(f => f.path === named.path)?.encoding;
            const mimeType = mimeTypeOf(named.path, encoding);
            return encoding === 'base64' ? { bytes: new Uint8Array(bytesOf(content, encoding)), mimeType } : { text: content, mimeType };
        },
    };

    const extension = new SkillsExtension({
        source,
        cacheHint: CACHE_HINT,
        // A skill the SDK finds malformed (a name the spec's pattern refuses) is left out of the
        // listing with this warning; the rest of the listing is served.
        onWarning: (w) => logger.warn('mcp-skills: a skill entry was left out', { path: w.path, message: w.message }),
    });

    // A SkillSource answers one file and has no place for a second entry, so the notice is put on the
    // read the SDK registers in attach(); the server registers as before once that is done.
    const patchable = server as unknown as { registerResource: AnyFn };
    const register = patchable.registerResource;
    patchable.registerResource = (...args) => {
        const read = args[args.length - 1] as AnyFn;
        return register.call(server, ...args.slice(0, -1), async (...readArgs: unknown[]) => {
            const result = await read(...readArgs) as { contents?: unknown[] };
            return withSkillFileNotice(result, resolvedAt.get((readArgs[0] as URL).href), ownerGhiiOf(agentGaii));
        });
    };
    try {
        extension.attach(server);
    } finally {
        patchable.registerResource = register;
    }
}
