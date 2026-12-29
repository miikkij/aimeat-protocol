/**
 * @file src/services/skill/skills-by-situation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section of the agent's handbook that says which skill fits which situation,
 *   built from the node's own skill registry every time it is served.
 *
 *   WHY. The cold-agent skill baseline of 2026-09-18 ran 37 sessions in which a person's sentence
 *   called for a skill, and `aimeat_skill_list` was called in none of them. Every session opened
 *   the same way: the handbook, then tools. A skill was loaded only on the app-building road,
 *   where `aimeat_appdev_overview` names it. Nothing else tells an agent that a situation HAS a
 *   skill, so the descriptions, which read well, are never read. The route to them was missing,
 *   and the handbook is the one text an agent reliably opens first (five of nine baseline tasks).
 *
 *   WHY GENERATED. A hand-written list of skills inside a handbook is a second home for the same
 *   fact, and the instruction review of the same day found what those become. This reads the
 *   registry: a skill published on this node appears here on the next call, a retired one leaves,
 *   and a node somebody else runs lists ITS skills and not aimeat.io's.
 *
 *   WHAT IS LEFT OUT. A skill bound to one app (it teaches that app, and the app's own detail
 *   names it), a skill that names its replacement, and a skill that is a part of another listed
 *   skill: `aimeat-phaser-boot` sits under `aimeat-phaser`, which links out to it. The rule is the
 *   name: `<listed skill>-<anything>`. That keeps the section to the entry points. A skill whose
 *   frontmatter says `metadata.entry_point: "true"` is an entry point of its own whatever its name
 *   begins with: `aimeat-app-builder-atelier` is the guide for every new app, not a part of the
 *   Classic `aimeat-app-builder`, and the name rule hid it from this list (instruction audit
 *   2026-11-08: the handbook named only the Classic skill, so an agent scanning the list for apps
 *   was sent to the track a new app is not built on).
 *
 *   WHAT STAYS HERE AND LEAVES THE MCP LIST. A client's skill list is short and always in the model's
 *   context; this section is read when the handbook is opened. A skill whose frontmatter says
 *   `metadata.mcp_list: "false"` is named here and left out of `skills/list` (skill/mcp-entries.ts).
 * @structure firstSentence() · isEntryPoint() · offMcpList() · entryPointSkills() · skillsBySituation()
 * @usage
 *   const section = await skillsBySituation(storage, config, ownerName);
 * @version-history
 *   v1.5.0 — 2026-12-30 — offMcpList(): `metadata.mcp_list: "false"` keeps a skill in this section and out of
 *     the MCP list (wish-skillikirjasto-j-rjestykseen-poistot-sidonnat-clauden-lista-).
 *   v1.4.0 — 2026-12-23 — The person's own skills are listed too, and the text names the search by purpose.
 *   v1.3.0 — 2026-11-29 — entryPointSkills(): the rule as its own function, so the MCP Skills extension
 *     lists the same entry points (wish-skills-over-mcp-noden-skillit-mcp-n-skills-laajennuksena).
 *   v1.2.0 — 2026-11-14 — A skill whose `metadata.requires_config` switch is off on this node is left out.
 *   v1.1.0 — 2026-11-08 — `metadata.entry_point` exempts a skill from the part-of-another rule.
 *   v1.0.0 — 2026-09-18 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { listSkills } from '../skills.js';
import { skillFeatureOff, type SkillSummary } from './types.js';

const LINE_MAX = 190;

/** The first sentence of a description, which by this project's convention says what and when. */
export function firstSentence(description: string): string {
    const flat = description.replace(/\s+/g, ' ').trim();
    const end = flat.search(/[.!?](\s|$)/);
    const sentence = end > 0 ? flat.slice(0, end + 1) : flat;
    return sentence.length > LINE_MAX ? `${sentence.slice(0, LINE_MAX - 1).trimEnd()}…` : sentence;
}

/** True when the skill declares itself an entry point (`metadata.entry_point: "true"`). */
export function isEntryPoint(metadata: Record<string, unknown> | undefined): boolean {
    const v = metadata?.entry_point;
    return v === true || v === 'true';
}

/**
 * True when the skill asks to stay out of the MCP list (`metadata.mcp_list: "false"`). Its writer says
 * so when a person seldom asks for the thing in their own words: the handbook or another skill leads to
 * it, and every client shows a limited number of skills (Claude Code 100 for one server).
 */
export function offMcpList(metadata: Record<string, unknown> | undefined): boolean {
    const v = metadata?.mcp_list;
    return v === false || v === 'false';
}

/**
 * The entry points of one set of skills (one scope's listing), sorted by name: not bound to an app,
 * not superseded, not teaching a feature the operator switched off (skill-types.ts
 * skillFeatureOff), and not a part of another skill in the same set unless it declares itself an
 * entry point. The handbook lists these, and so does the MCP Skills extension (skill/mcp-entries.ts),
 * which then leaves out the ones that ask it (offMcpList).
 */
export function entryPointSkills(all: readonly SkillSummary[], config: AimeatConfig): SkillSummary[] {
    const entries = all.filter(s => !s.binding && !s.supersededBy && !skillFeatureOff(config, s.metadata));
    const names = new Set(entries.map(s => s.name));
    const isPartOfAnother = (name: string) => [...names].some(other => other !== name && name.startsWith(`${other}-`));
    return entries.filter(s => isEntryPoint(s.metadata) || !isPartOfAnother(s.name)).sort((a, b) => a.name.localeCompare(b.name));
}

/** How many of the person's own skills the handbook names; the rest are one call away. */
const OWN_MAX = 30;

/**
 * The person's own skills, the newest changed first. One bound to an app stays in, unlike a node
 * skill's: the person published it for their own work, and nothing else in the handbook says that
 * their app has a guide.
 */
function ownSkillLines(own: readonly SkillSummary[], config: AimeatConfig): string[] {
    const usable = own.filter(s => !s.supersededBy && !skillFeatureOff(config, s.metadata))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
    const lines = usable.slice(0, OWN_MAX).map(s => `- \`${s.ref}\`: ${firstSentence(s.description)}`);
    if (usable.length > OWN_MAX) lines.push(`- and ${usable.length - OWN_MAX} more in \`aimeat_skill_list\``);
    return lines;
}

/**
 * Markdown for the handbook, or '' when the node has no skill this caller may read. `ownerName`
 * is the person the agent acts for; node-scope skills with visibility `members` need one.
 */
export async function skillsBySituation(storage: Storage, config: AimeatConfig, ownerName: string | null): Promise<string> {
    const [node, own] = await Promise.all([
        listSkills(storage, config, 'node', { ownerName }),
        ownerName ? listSkills(storage, config, 'user', { ownerName }) : Promise.resolve([]),
    ]);
    const listed = entryPointSkills(node, config);
    const mine = ownSkillLines(own, config);
    if (listed.length === 0 && mine.length === 0) return '';

    return [
        '## A skill may already cover this',
        '',
        'A skill is this node\'s own guide for one kind of job, written from what went wrong before.',
        'When what the person asks for matches a line below, load that skill first with',
        '`aimeat_skill_get` (pass the name), and work from it. It is faster than working the job out',
        'from the tools, and it has the steps people here expect.',
        '',
        ...listed.map(s => `- \`${s.name}\`: ${firstSentence(s.description)}`),
        '',
        ...(mine.length ? [
            'The person\'s own skills. Load one with `aimeat_skill_get` and its whole `ref`:',
            '',
            ...mine,
            '',
        ] : []),
        'Their workspaces\' skills are in `aimeat_skill_list`. When no line fits, say what the person',
        'wants to get done to `aimeat_discover` (`q`, with `scope: "all"`): it finds the app, the skill,',
        'the tool or the agent that does it, without a name.',
    ].join('\n');
}
