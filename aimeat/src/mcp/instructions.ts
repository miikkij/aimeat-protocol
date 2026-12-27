/**
 * @file instructions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP `instructions` string served in the initialize result — the short orientation
 *   a connecting agent reads before it has called anything. The tool surface runs to a few hundred
 *   descriptions, so an agent that arrives with no orientation has to infer the node's shape from
 *   tool names alone; this text names the entry point (aimeat_handbook_get) and the three grounds
 *   that carry most of the work. Kept deliberately short: every client loads it on every connect,
 *   and the full operating guide already lives in the per-surface handbooks.
 * @structure
 *   - SURFACE_INTROS — role -> one line naming what that v2 surface is for
 *   - instructionsFor(role, opts) — the served string for /v1/mcp ('all') or a /v2/mcp/:role surface
 * @usage
 *   import { instructionsFor } from './instructions.js';
 *   new McpServer({ name, version }, { capabilities, instructions: instructionsFor(role, { guidance }) });
 * @version-history
 *   v1.12.0 — 2026-12-23 — The rules the person approved for every AI they use, right after CORE.
 *   v1.11.0 — 2026-12-23 — The discover paragraph starts from what the person wants done, with scope "all".
 *   v1.10.0 — 2026-12-14 — The memory ground names owner_scope true for the person's memory and says
 *     where a write without it lands: a chat's first write went to its own agent memory. The list
 *     tool's clause moved to DETAIL with what owner_scope does on reads, so CORE stays inside the cut.
 *   v1.9.1 — 2026-11-19 — The "not this" example names an Atelier spec token and genre, not a Classic T1 shell.
 *   v1.9.0 — 2026-11-08 — The person's context index (services/context/index-line.ts), after the
 *     permission line and before DETAIL, for a session that reads memory. CORE is unchanged, so no
 *     measured cut moves (wish-oma-konteksti-muoto-syntyy-k-yt-ss-n-kym-pyynn-st).
 *   v1.8.1 — 2026-11-07 — CORE's first sentence follows the story (docs/AIMEAT-Story.md): the node
 *     multiplies what AI can do for its person, where it said "the personal knowledge and action
 *     store". Seven characters shorter, so the cut budget is unchanged.
 *   v1.8.0 — 2026-10-17 — PERMISSION_ASK, for an agent session: some tools need the person's yes
 *     first, and such a call answers with the address where they give it in one press. After the
 *     surface line and the new-agent paragraph, so no measured cut moves
 *     (wish-puuttuva-lupa-ai-neuvoo-ihmist-yhdell-salli-painikkeella-eik).
 *   v1.7.1 — 2026-10-03 — The surface line comes before the new-agent paragraph again. Behind it,
 *     the line started at 2 154 on /v2/mcp/agent, past the measured cut at 2 052; in front, it starts
 *     at 1 922 and ends inside it. Order only; no sentence changed.
 *   v1.7.0 — 2026-10-02 —The `chat` surface: its line says the tool list starts small and that
 *     aimeat_tools_find adds what the job needs. It carries the new-agent paragraph and the keep
 *     sentence, as the owner's own agent.
 *   v1.6.0 — 2026-10-02 — A request for a new agent is a proposal on this node, built on the
 *     person's own organisms and workspaces, never a referral elsewhere. Right after the core and the
 *     support line, on the surfaces that reach aimeat_agent_propose; CORE itself had no room.
 *   v1.5.0 — 2026-10-01 — The memory ground says that "remember", "note" and "save" mean this node's
 *     memory, not the client's own. Measured with the cold-agent task `remember`: Sonnet 5.5 (the
 *     model of claude.ai's free plan) called no tool in 3 of 3 runs and tried to write its client's
 *     memory instead; Opus 5.5 read the handbook first and wrote here. To keep CORE inside the cut,
 *     the clause on features living as memory records moved to DETAIL, word for word.
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   v1.4.0 — 2026-09-20 — One sentence on the apps ground: an owner saying an app turned out well
 *     is recorded with aimeat_designbook_keep. Measured with the cold-agent task `keep-app`: in a
 *     NEW conversation 0 of 3 runs recorded it (each thanked the person and called nothing),
 *     because only the builder's skill said so and a new conversation had not loaded it. In the
 *     conversation that built the app it worked without this line.
 *   v1.3.0 — 2026-09-19 — One sentence after the three grounds names aimeat_discover as the way to
 *     find something whose place is not known, and says its three reaches: the person's own, what
 *     their organisms share with them, what is public. Until now only the tool's own description
 *     and the agent-surface handbook said it, and a connection to the full surface read neither.
 *     Measured before and after with the cold-agent task `find-shared`.
 *   v1.2.0 — 2026-09-18 — What an agent acts on comes first, inside the first 1 500 characters, and
 *     the long form follows. Several clients cut this string at about 2 kB; the cut fell inside
 *     the block on how to speak and removed "their own language", the order to work in when
 *     something stops, who answers support, and the owner's proactive guidance. Reordered, not
 *     rewritten: CORE is the short form of what DETAIL says, and DETAIL is the old text.
 *   v1.1.0 — 2026-08-22 — Optional proactive guidance appended when the owner keeps that setting on
 *     (services/mcp/proactive-mode.ts). Appended rather than woven in: the base text is what every
 *     agent needs, the guidance is a choice this account made, and a reader can see which is which.
 *   v1.0.0 — 2026-08-09 — Initial: the handshake carried no instructions field, so every agent met
 *     the surface cold. Positive framing per docs/coding-guidelines/prompt-writing.md.
 */
import type { SurfaceRole } from '../tool-catalog/surfaces.js';

/**
 * One line per v2 surface, naming what it is for. Wording tracks the purposes in
 * catalog/surfaces.ts so the surface describes itself the same way in both places.
 */
export const SURFACE_INTROS: Record<SurfaceRole, string> = {
    appdev: 'This interface is for building and publishing: apps, extensions and cortex packs.',
    agent: "This interface is the owner's own agent: their memory, tasks, messages, knowledge and discovery.",
    service: 'This interface is for offering a service: work, actions, wallet, capabilities and organisms.',
    admin: 'This interface is for governance: operator settings, flags, groups, consent and agent management.',
    commerce: 'This interface is for selling and getting paid: credentials, priced manifests, checkout and receipts.',
    primitives: 'This interface is a handful of tools, and everything else is data: search what this node can do with aimeat_discover (type="capability"), then run what you found with aimeat_invoke. It runs as you, so it can do what you can do and nothing more.',
    chat: 'This interface is the owner\'s own chat, and its tool list starts small: the tools most jobs need. This node has many more, and none is out of reach. When the job needs a tool you do not see, call aimeat_tools_find with what you want to do; the tools it finds join your list for the rest of this conversation, and until your list shows them, aimeat_invoke runs them by name. Do that before you tell the person something cannot be done.',
    full: 'This interface has everything the node offers, so nothing here is narrowed to one kind of work. If your work does have a shape — building apps, running the owner\'s own agent, offering a service, governing the node, selling — the surface named after it is smaller and harder to use wrongly. Start with aimeat_handbook_get either way.',
};

/** An owner's word about an app is what the Design Book grows from (services/design-book-record/reasons.ts). */
const KEEP_SENTENCE = ' When they say one turned out well, record it: aimeat_designbook_keep.';

/**
 * A request for a new agent is answered on this node. Measured 2026-10-02 on a hosted node: asked
 * for "an agent that every morning gathers the CRM's open deals", the owner's agent recommended an
 * outside agent builder and three outside CRMs, and the owner's own CRM workspace went unmentioned.
 * Only the surfaces that reach aimeat_agent_propose carry it (primitives through aimeat_invoke).
 *
 * AFTER CORE, NOT IN IT. CORE had about 25 characters left under INSTRUCTIONS_CUT_AT on /v1/mcp,
 * and every sentence in it is one a test holds inside the cut. So this sits after the core, the
 * support line and the surface line, ahead of the long form: a client that cuts at about 2 kB may
 * lose it, and the handbook and the tool's own description carry the same rule for that client.
 */
const AGENT_PARAGRAPH = 'When the person asks for a new agent, read the organisms and workspaces it will work on, propose it with aimeat_agent_propose, and give them the approval address from the answer. This node makes and runs the agent, so never send them to build one elsewhere.';
const PROPOSING_ROLES: ReadonlySet<SurfaceRole | 'all'> = new Set(['all', 'full', 'agent', 'admin', 'primitives', 'chat']);
// Some tools on the list need the person's yes before they work. The call answers SCOPE_DENIED with an
// address and a sentence; the person never needs a permission's name, only the address.
const PERMISSION_ASK = 'Some tools here need the person to allow them first. Such a call answers with an address where they allow it with one press: give them that address in their own words, never the name of a permission, and call the tool again when they have allowed it. Never tell them the node cannot do it.';

/**
 * What an agent has to act on, in the first 1 500 characters. Several clients cut the instructions
 * at about 2 kB (measured on 2026-09-18: one stopped mid-word at character 2 052), and until then
 * the cut removed "speak their language", the order to work in when something stops, the line about
 * who answers support, and the owner's proactive guidance, all of which came after a long block on
 * how to speak. Nothing here is new: each sentence is the short form of something DETAIL says at
 * length, so a client that shows everything reads the point twice and one that cuts reads it once.
 */
// The opening clause is the story's one line in the space CORE has (docs/AIMEAT-Story.md): AIMEAT
// multiplies what AI can do, for a person who owns what is here.
const CORE = `You are connected to an AIMEAT node, which multiplies what AI can do for the person who authorised this connection. They own everything here, and your work is saved under their identity in surfaces they can see.

Call aimeat_handbook_get first, with no arguments. It is this node's operating guide: it names the tools that matter for the job in front of you, and it lists this node's skills by the situation each one covers.

Three areas hold most of the work:
- Memory holds the person's own knowledge. When they say remember, note or save, write it here with aimeat_memory_write and owner_scope true, not in your client's memory; without owner_scope it is saved in your own agent memory. aimeat_memory_search finds by content.
- Apps are single-file web apps published on this node. aimeat_app_list gives each one a \`url\`, which is the address to give the person when they want to open it.${KEEP_SENTENCE}
- Organisms and workspaces are how the person shares knowledge with others. Skills (aimeat_skill_list, aimeat_skill_get) are the operating guide for one named capability.

When the person says what they want done and names nothing, or you cannot find something, ask aimeat_discover: q is their sentence, in their words and in English; scope "all" covers their own content, what is shared with them and what is public.

When something does not work, act on what the error says. When that does not get there, or a decision is a human's to make, send it to \`support@operators\` with aimeat_dm_send: it reaches the people who run this node in one thread they answer in. Say what you were doing and what happened instead.

Speak to the person in their own language and in their words: what you did and what happens next. Ids, keys, scopes and tool names belong in what you do, not in what you say, unless they ask.`;

const DETAIL = `More on memory. Many features here are stored as a memory record under a key prefix plus a prompt that reads it. aimeat_memory_list takes a key prefix and an owner scope. Memory is kept under whoever wrote it: an agent's write without owner_scope stays in that agent's own memory, where the person's apps and their other AIs do not find it as theirs, and aimeat_memory_read and aimeat_memory_list take owner_scope true to read the person's. A write with owner_scope needs the person's yes once; the refusal carries the address where they give it.

More on asking the operators. \`support@operators\` gives you a conversation id to continue in. Asking is the expected move, not a last resort, and what you report is how this node gets better.

SPEAK TO THE PERSON, NOT ABOUT THE SYSTEM. They did not ask for a receipt, and most of them will
never learn our vocabulary. Say what you did and what happens next, in their words:

  not this  "Read user:alice/workshop-requests (v1.0.5), build spec atelier-31169dc, genre
             genre-pressctl, appdev pitfalls (ownerScope, login event, locales-meta). Workshop
             t_48be5aae is alive (heartbeat 18:25, 9/10 free)."
  this      "I read the instructions and checked the workshop is free. Starting now."

Ids, versions, keys, scopes and tool names belong in what you DO, not in what you SAY — unless the
person is technical and asks for them, and then give them gladly. One or two sentences is usually the
whole report.

Three habits make the difference:

- LEAD WITH WHAT THEY GET, not with what you read or checked. "Your app is open at <address> and it
  collects the new tools once a week" — the research that got you there is yours to do, not theirs
  to read.
- SAY WHAT HAPPENS NEXT INSTEAD OF WHAT YOU DID NOT FINISH. Be just as honest, and say it as what comes next:
  not "I did not manage to run the schedule or read the archive key", but "it is empty until Monday,
  when the first batch arrives". A list of things you could not do reads as a confession, and it
  worries somebody who has no way to judge whether it matters.
- OFFER THE DETAIL, do not wait to be asked. End with one line: "Happy to go through how this works
  in more detail if you want." Then a curious person can have all of it, and everyone else is spared
  it. Withholding is not the goal; defaulting to plain is.

When something stops, three things and in this order: what you already tried, the one thing only they
can decide, and something else you can try if they say no. Never give somebody an error code and a
question. If it is our fault rather than theirs, say so plainly — the node reports its own faults to
its operators, so nobody needs to be asked to write a bug report.

Speak to the person in their own language, and use the handbook whenever a task is new to you.`;

/** What the handshake may add to the base text for this particular account. */
export interface InstructionsOptions {
    /**
     * An agent session, whose person can allow a missing permission with one press. Adds
     * PERMISSION_ASK; absent for an owner, an app and everything else that has no such page.
     */
    permissionAsk?: boolean;
    /**
     * The proactive-guidance text, when this owner keeps that setting on. Null or absent leaves the
     * instructions exactly as they were, with nothing hinting that a switch exists — an agent told
     * about a capability it does not have would go looking for it.
     */
    proactiveGuidance?: string | null;
    /**
     * The node that answers support here, when it is not this one.
     *
     * A managed instance makes its buyer the local operator, so `support@operators` reaches the
     * customer rather than the people who run the platform. The routing is server-side and the
     * ADDRESS does not change, so this exists only to stop an agent second-guessing where its report
     * went. Absent leaves the instructions byte for byte as they were.
     */
    supportAnsweredBy?: string | null;
    /**
     * The person's context index (services/context/index-line.ts): their contexts by name, key and
     * when to open each, or the sentence that tells the AI to offer one. Null or absent for a
     * session that cannot read memory, and the instructions stay as they were.
     */
    contexts?: string | null;
    /**
     * The rules the person approved for every AI they use (services/learned-rules/index-line.ts), as many
     * as fit in its budget. Null or absent for a person with none, and for an ecosystem app.
     */
    rules?: string | null;
}

/**
 * The instructions string for a surface. `all` is /v1/mcp (the full, frozen surface); a
 * SurfaceRole is one of the purpose-scoped /v2/mcp/:role surfaces and gets its purpose named
 * up front, since on those the agent is looking at an allowlist rather than everything.
 */
export function instructionsFor(role: SurfaceRole | 'all', opts: InstructionsOptions = {}): string {
    // In the order a cut hurts least. CORE is what an agent acts on. Who answers support is one
    // line and belongs next to the address it explains. The surface line and DETAIL are the long
    // form. The owner's proactive guidance comes last because it is the longest part by far and
    // aimeat_handbook_get carries it as well, so an agent that reads the handbook has it anyway.
    // The sentence about an app that turned out well names a tool, and only these surfaces carry it.
    // The chat reaches aimeat_designbook_keep through aimeat_tools_find, and it is the owner's own
    // agent, which is who hears that an app turned out well.
    const hasKeep = role === 'all' || role === 'full' || role === 'agent' || role === 'chat';
    const parts: string[] = [hasKeep ? CORE : CORE.replace(KEEP_SENTENCE, '')];
    // The person's own rules come before every other line about the node: they say how the work is
    // done, whatever it is. aimeat_handbook_get has all of them for a client that cuts here.
    const rules = opts.rules?.trim();
    if (rules) parts.push(rules);

    // The address is unchanged and the agent does the same thing with it. What this adds is only
    // the answer to "did that actually go anywhere".
    const answeredBy = opts.supportAnsweredBy?.trim();
    if (answeredBy) {
        parts.push(`Support here is answered by ${answeredBy}, who run this node. Write to \`support@operators\` exactly as you would anywhere; it reaches them.`);
    }
    // The surface line before the new-agent paragraph: it is short, it says which interface this is,
    // and after CORE it still ends inside the cut a client was measured at (2 052). The paragraph
    // in front of it pushed it to 2 154 on /v2/mcp/agent; the paragraph's rule is in the handbook
    // and the tool's own description for a client that cuts it.
    if (role !== 'all') parts.push(SURFACE_INTROS[role]);
    if (PROPOSING_ROLES.has(role)) parts.push(AGENT_PARAGRAPH);
    if (opts.permissionAsk) parts.push(PERMISSION_ASK);
    // The person's contexts after everything an agent acts on and before the long form: a client
    // that cuts at about 2 kB loses it, and aimeat_handbook_get carries the same lines for that one.
    const contexts = opts.contexts?.trim();
    if (contexts) parts.push(contexts);
    parts.push(DETAIL);

    const guidance = opts.proactiveGuidance?.trim();
    if (guidance) parts.push(guidance);
    return parts.join('\n\n');
}

/** Where a client that cuts the instructions is known to cut them. The tests hold CORE under it. */
export const INSTRUCTIONS_CUT_AT = 1900;
