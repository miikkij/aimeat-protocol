/**
 * @file src/services/skill/mcp-entries.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the MCP Skills extension (io.modelcontextprotocol/skills, SEP-2640) serves from
 *   the skills registry: the `skill://` address of each skill and file, the frontmatter of an entry,
 *   and which skills one caller's `skills/list` names. The protocol side is mcp/skills-extension.ts.
 *
 *   ADDRESSES. The spec makes the last path segment the skill's name and lets the segments before it
 *   be the server's own prefix, so the prefix is the registry scope and the ref's other parts:
 *     node:<name>              -> skill://node/<name>/SKILL.md
 *     user:<owner>/<name>      -> skill://user/<owner>/<name>/SKILL.md
 *     ws:<org>/<ws>/<name>     -> skill://ws/<org>/<ws>/<name>/SKILL.md
 *   A file is the skill root plus its path in the manifest (references/guide.md). A version pin has
 *   no address: a client reads the live skill, as `aimeat_skill_get` does without `@version`.
 *
 *   WHAT THE LIST NAMES. A client shows every listed skill's name and description to its model, and
 *   Claude Code shows at most 100 per server. The library of one account on aimeat.io held 321
 *   skills on 2026-11-29, 210 of them bound to one app each, with 158 000 characters of
 *   descriptions. So the list holds what the handbook lists (services/skill/skills-by-situation.ts
 *   entryPointSkills): the entry points of the node library, of the owner's own registry and of
 *   their workspaces' skills; 98 skills there, 41 000 characters. Before them come the skills the
 *   owner linked to this agent, because a link is the person's own choice of what the agent uses,
 *   and a linked skill bound to an app is listed too. An entry point whose frontmatter says
 *   `metadata.mcp_list: "false"` is left out (offMcpList), unless it is linked: on 2026-12-29 the same
 *   account's list held 114, so the client showed 100 and the last 14 of the node library were never
 *   seen, while more than half of the list had no load in three months. Every other skill the caller may read is still
 *   served by `skills/get` and `resources/read` at its address, which the spec allows ("listed or
 *   not"), and by `aimeat_skill_get`.
 *
 *   ACCESS. Every read goes through services/skills.ts (listSkillLibrary, resolveSkillRef) with the
 *   caller's accessor, so a skill the caller may not read is neither listed nor served.
 * @structure skillRootUri · skillMdUri · skillFileUri · decodeSegment · parseSkillUri · skillFrontmatter · listedSkills
 * @usage
 *   const skills = await listedSkills(storage, config, accessor, { agentName, canList });
 *   const { ref, path } = parseSkillUri('skill://node/aimeat-writing/SKILL.md')!;
 * @version-history
 *   v1.1.0 — 2026-12-30 — A skill with `metadata.mcp_list: "false"` is listed only when it is linked
 *     (wish-skillikirjasto-j-rjestykseen-poistot-sidonnat-clauden-lista-).
 *   v1.0.1 — 2026-12-26 — listedSkills leaves out a link whose account name a later account holds now
 *     (security review portion 70, F-2cf1c28a29).
 *   v1.0.0 — 2026-11-29 — Initial (wish-skills-over-mcp-noden-skillit-mcp-n-skills-laajennuksena).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { listSkillLibrary, resolveSkillRef, SkillAccessError } from '../skills.js';
import { entryPointSkills, offMcpList } from './skills-by-situation.js';
import { parseSkillRef, formatSkillRef, type SkillRef } from './refs.js';
import type { SkillAccessor, SkillSummary } from './types.js';
import { getAgentSkillLinks } from './agent-links.js';
import { linkHolderChanged } from './agent-link-records.js';

/** The scheme every skill address starts with. */
export const SKILL_URI_SCHEME = 'skill://';

/** The `skill://` root of a skill: the directory that holds its SKILL.md. */
export function skillRootUri(ref: SkillRef): string {
    const seg = (s: string) => encodeURIComponent(s);
    if (ref.scope === 'user') return `${SKILL_URI_SCHEME}user/${seg(ref.owner!)}/${seg(ref.name)}`;
    if (ref.scope === 'workspace') return `${SKILL_URI_SCHEME}ws/${seg(ref.org!)}/${seg(ref.ws!)}/${seg(ref.name)}`;
    return `${SKILL_URI_SCHEME}node/${seg(ref.name)}`;
}

/** The address of a skill's SKILL.md, which is the skill's identity in the extension. */
export function skillMdUri(ref: SkillRef): string {
    return `${skillRootUri(ref)}/SKILL.md`;
}

/** The address of one file of a skill, by its path in the manifest. */
export function skillFileUri(ref: SkillRef, path: string): string {
    return `${skillRootUri(ref)}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * One path segment with its percent escapes decoded, or null when it is not a well-formed segment:
 * a character outside printable ASCII, or a `%` not followed by two hex digits. Bytes that are not
 * UTF-8 decode to U+FFFD, which no skill name or file path holds, so such an address names nothing.
 */
function decodeSegment(segment: string): string | null {
    if (!/^(?:[\x21-\x24\x26-\x7e]|%[0-9A-Fa-f]{2})*$/.test(segment)) return null;
    const bytes: number[] = [];
    for (let i = 0; i < segment.length; i++) {
        if (segment[i] === '%') { bytes.push(parseInt(segment.slice(i + 1, i + 3), 16)); i += 2; }
        else bytes.push(segment.charCodeAt(i));
    }
    return new TextDecoder('utf-8').decode(Uint8Array.from(bytes));
}

/**
 * The registry ref (unpinned) and the file path an address names, or null when it names none: an
 * unknown prefix, a missing file path, a `.` or `..` segment, or a ref the registry would refuse.
 */
export function parseSkillUri(uri: string): { ref: string; path: string } | null {
    if (!uri.startsWith(SKILL_URI_SCHEME)) return null;
    const rest = uri.slice(SKILL_URI_SCHEME.length).split(/[?#]/)[0];
    const decoded = rest.split('/').map(decodeSegment);
    if (decoded.some(p => p === null)) return null;
    const parts = decoded as string[];
    if (parts.some(p => p === '' || p === '.' || p === '..' || p.includes('/'))) return null;
    const [kind, ...tail] = parts;
    const take = (n: number): { refParts: string[]; path: string } | null =>
        tail.length > n ? { refParts: tail.slice(0, n), path: tail.slice(n).join('/') } : null;
    let ref: string;
    let found: { refParts: string[]; path: string } | null;
    if (kind === 'node') {
        found = take(1);
        if (!found) return null;
        ref = `node:${found.refParts[0]}`;
    } else if (kind === 'user') {
        found = take(2);
        if (!found) return null;
        ref = `user:${found.refParts[0]}/${found.refParts[1]}`;
    } else if (kind === 'ws') {
        found = take(3);
        if (!found) return null;
        ref = `ws:${found.refParts[0]}/${found.refParts[1]}/${found.refParts[2]}`;
    } else {
        return null;
    }
    const parsed = parseSkillRef(ref);
    if (!parsed || parsed.version) return null;
    return { ref: formatSkillRef(parsed), path: found.path };
}

/**
 * The SKILL.md frontmatter of an entry, from the manifest the publish parsed it into. The spec's
 * `metadata` maps strings to strings, so a value of another type is sent as its JSON text.
 */
export function skillFrontmatter(s: SkillSummary): { name: string; description: string } & Record<string, unknown> {
    const out: { name: string; description: string } & Record<string, unknown> = { name: s.name, description: s.description };
    if (s.license) out.license = s.license;
    if (s.compatibility) out.compatibility = s.compatibility;
    if (s.metadata && Object.keys(s.metadata).length > 0) {
        out.metadata = Object.fromEntries(Object.entries(s.metadata)
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
    }
    return out;
}

/** The ref without its version pin. */
function unpinned(ref: string): string {
    return ref.replace(/@\d+\.\d+\.\d+$/, '');
}

/**
 * The skills one caller's `skills/list` names, in order: the skills the owner linked to this agent,
 * then the entry points of the owner's registry, of their workspaces and of the node library. Each
 * skill once. `canList` is false when the session lacks memory:read, the word GET /v1/skills asks:
 * the list is then empty, which the spec allows, and a skill is still served at its address.
 */
export async function listedSkills(
    storage: Storage,
    config: AimeatConfig,
    accessor: SkillAccessor,
    opts: { agentName?: string | null; canList: boolean },
): Promise<SkillSummary[]> {
    if (!opts.canList) return [];
    const library = await listSkillLibrary(storage, config, accessor);
    const byRef = new Map<string, SkillSummary>();
    for (const s of [...library.node, ...library.user, ...library.workspace]) byRef.set(s.ref, s);

    const linked: SkillSummary[] = [];
    if (accessor.ownerName && opts.agentName) {
        const links = await getAgentSkillLinks(storage, config, accessor.ownerName, opts.agentName);
        for (const link of links) {
            // A link to an account whose name a later account holds now names that account's skill,
            // not the one linked: left out, as resolveAgentSkills reports it (F-2cf1c28a29).
            if (await linkHolderChanged(storage, accessor.ownerName, link)) continue;
            const ref = unpinned(link.ref);
            const known = byRef.get(ref);
            if (known) { linked.push(known); continue; }
            // A linked skill outside the library (another account's public skill): read its manifest,
            // through the same access rules. One the caller may no longer read is left out.
            try {
                linked.push(await resolveSkillRef(storage, config, ref, accessor, { manifestOnly: true }));
            } catch (e) {
                if (!(e instanceof SkillAccessError)) throw e;
            }
        }
    }

    const listed = (scope: readonly SkillSummary[]) => entryPointSkills(scope, config).filter(s => !offMcpList(s.metadata));
    const ordered = [...linked, ...listed(library.user), ...listed(library.workspace), ...listed(library.node)];
    const seen = new Set<string>();
    return ordered.filter(s => {
        const ref = unpinned(s.ref);
        if (seen.has(ref)) return false;
        seen.add(ref);
        return true;
    });
}
