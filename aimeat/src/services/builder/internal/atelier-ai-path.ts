/**
 * @file src/services/builder/internal/atelier-ai-path.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How the person's own AI uses an app built on the Atelier track: the build style the
 *   proposal recommends, the path the AI takes into the app (a bound skill and a direct write, or an
 *   app tool), and what the bound skill holds. Three texts: the core section every Atelier build
 *   reads (short, because part `libraries` is near MAX_PART_CHARS), the platform section `ai-path`
 *   it sends every AI-accelerated build to, and the platform section `app-tools`, read when the
 *   app needs a tool.
 *
 *   WHY. On aimeat.io on 2026-11-20, 40 of 245 apps in use had app tools, 51 a bound skill only and
 *   154 neither; about 37 of those 154 were work apps whose data an AI could have written. The
 *   Atelier text never named app tools, and it asked for a bound skill without saying what the skill
 *   holds, so builds made forms and stopped (wish-atelier-ohjaa-teko-lykiihdytykseen-skilli-suora-
 *   kirjoitus-ja; the rules come from that research, brief-vanhat-apit-tekoalyn-kaytettaviksi).
 * @structure ATELIER_AI_PATH_SECTION · AI_PATH_SECTION · AI_PATH_COVERS · APP_TOOLS_SECTION · AI_PATH_NONE_META
 * @usage body += ATELIER_AI_PATH_SECTION; atelierPlatformPiece('app-tools', …) answers APP_TOOLS_SECTION.
 * @version-history
 *   2026-12-29 — ADDITIVE: AI_PATH_SECTION says to write what the person's AI must read with visibility
 *     owner, and to name a file's owner for aimeat_storage_download; AI_PATH_COVERS names the learned
 *     pitfall that says it (services/appdev/internal/pitfall-covers.ts).
 *   2026-11-28 — A personal app's tools are judged, never ruled out: the first wording of the entry
 *     below said such an app needs no extension and no app tool, which was too absolute (Jouni,
 *     2026-11-28). The builder judges whether the solution needs them and says which it chose.
 *   2026-11-28 — The way into the app follows who uses it (Jouni, 2026-11-28): a personal app (only
 *     its owner, the data in the owner's own memory) may need no extension and no app tool, and then
 *     its skill and data map together must be enough to write the right record to the right key;
 *     every other app that keeps data gets a small set of app tools. Until now a bound skill and a
 *     direct write were named enough for any app whose data only grows, and a measured build
 *     that keeps sign-ups people without an account send got no tool.
 *   2026-11-21 — The bound skill writes each app tool call with its fields, and the publish names
 *     the fields a tool refuses (skill.toolFieldIssues). Additive.
 *   v1.0.0 — 2026-11-20 — Initial.
 */

import type { PitfallCover } from '../../../data/appdev-pitfall-types.js';

/** The learned pitfalls AI_PATH_SECTION says (services/appdev/internal/pitfall-covers.ts). */
export const AI_PATH_COVERS: PitfallCover = {
  at: 'build-app-atelier/ai-path',
  pitfalls: ['data/agent-reads-app-data-needs-owner-visibility'],
};

/** The declaration of a page whose owner chose no AI part: a presentation (services/app/internal/ai-path-step.ts reads it). */
export const AI_PATH_NONE_META = '<meta name="aimeat-ai-path" content="none">';

/** The core section: read by every Atelier build, right after "Data, in short". */
export const ATELIER_AI_PATH_SECTION = '## How the person\'s own AI uses the app\n'
  + 'The person works through their own AI; typing into the app by hand is an option they choose. In the proposal, recommend a build style: '
  + '**AI-accelerated** (the default), a **quick trial** (`proto`) or a **presentation** (`' + AI_PATH_NONE_META + '`). '
  + 'On AI-accelerated, read platform section `ai-path` (`build-app-atelier/ai-path`) before you design the records.\n\n';

/** The platform section `ai-path`: read on every AI-accelerated build, as the core section says. */
export const AI_PATH_SECTION = '## How the person\'s own AI uses the app: the build style and how the AI reaches the app\n'
  + 'This node is AI-first. The person does their work through their own AI, and typing into the app by hand is an option they choose, '
  + 'never the only way: an app is finished when their AI can do in it what they can do in it. The person decides which acts they keep for themselves.\n\n'
  + '**Recommend a build style in the proposal, and let the owner pick.** Ask no extra questions for it; recommend from what the app is for:\n'
  + '- **AI-accelerated**, the default for anything used for real work or by other people: the bound skill tells an AI how to read and write the app\'s data, '
  + 'the data map says where the data is stored, and the app gets app tools where the list below asks for them.\n'
  + '- **Quick trial**: the level `proto`, an idea the owner tries and shares with nobody. Nothing for AI.\n'
  + '- **Presentation**: a page that is shown and not changed afterwards, with no interaction (a story, a CV, a landing page). The agent face only; '
  + 'declare `' + AI_PATH_NONE_META + '` so the publish does not ask for more.\n\n'
  + '**How the AI reaches the app: by who uses the app.**\n'
  + '1. **A personal app: only its owner uses it, and the data is in the owner\'s own memory** (records are added and changed): JUDGE whether this solution needs an extension and app tools. It does not always. '
  + 'A direct write is enough when the records are plain and no write can leave the app wrong: the AI writes with the tools it already has (`aimeat_memory_write`, `aimeat_memory_read`), guided by the bound skill and the data map. '
  + 'THE TWO TOGETHER MUST THEN BE ENOUGH for an AI that has never seen the app to write the right record to the right key: the data map names every family of keys, where it is and what it holds; '
  + 'the skill gives each record\'s shape with an example, what the app derives itself and must not be written, and the rules a write keeps. '
  + 'Build app tools for a personal app as well when the solution needs them: one act changes several records that must stay together, the record shape is easy to get wrong, the app enforces a rule or calls an outside service, or the owner wants named actions in their chat. '
  + 'Say in the proposal which of the two you chose and why. '
  + 'Keep each record one thing a person opens as a unit, let the app derive totals and states itself, and re-read on the live event, so a write the AI made shows without a reload.\n'
  + '2. **Every other app that keeps data** (other people open it, a group shares the data, or people without an account send it): a small set of app tools for the verbs on the data '
  + '(one status tool, then list, add, change and remove as the app has them), each backed by an extension action, so a chat AI connected over MCP calls a named action and the app checks it. Platform section `app-tools`. '
  + '3. **The app enforces a rule** (a calculation, a limit, money or points, a validation, a permission, a law): the tool is the only writer, and the space is closed so nobody\'s AI bypasses it. This holds for a personal app too.\n'
  + '4. **Several people or agents share the data:** the tools check the version and the rights.\n'
  + '5. **The app produces content** (levels, songs, scenes, worlds): tools to read the schema, validate, simulate and put.\n'
  + '6. **The app shows data someone else produces:** a read tool only when another person\'s AI needs that data.\n'
  + '7. **The app is only an experience** (an arcade game, a demo, a template): the agent face is enough. A game with shared rooms or with content a person makes is 4 or 5.\n\n'
  + 'People keep these for themselves unless they say otherwise: sending anything outward, paying, publishing, accepting a decision, and judging another person. '
  + 'The AI writes a proposal for these, and the person approves it in the app. The number of tools follows the verbs on the data, never the number of fields or screens.\n\n'
  // ADDITIVE (2026-12-29), from a learned pitfall: the owner's agent answered 404 for the app's private record and file.
  + '**Write what the person\'s AI must read with visibility `owner`.** A record written private (the default of `AIMEAT.data.set`) and a file uploaded private reach the owner\'s agent only when it may read as the owner: '
  + 'write them with `{ visibility: \'owner\' }`, and where the skill or a prompt sends the AI to a file, name the file\'s owner (`session.ghii`) for `aimeat_storage_download { key, owner }`, because without `owner` the key is looked up in the agent\'s own space.\n\n'
  + '**What the bound skill holds.** It is written for the person who OPERATES the app through their AI, not for the next builder: '
  + 'where each kind of data is stored (the keys with the app\'s prefix, or the workspace and its spaces, as the data map says); the record shape with a short example, '
  + 'and what the app derives itself and must not be written; the rules the app checks, so a direct write keeps them; which acts the person confirms and how the AI proposes them; '
  + 'the app tools, if any, and that they come before a direct write; and whether the open app shows a change without a reload. '
  + 'Write each app tool call in it with its fields, `tool_name { field, field: value }`: the publish checks those calls against the tool manifest and names in `skill.toolFieldIssues` every field a tool does not accept, so fix those before anyone follows the skill. '
  + 'Bind it with `metadata.binding: "app:<owner>/<filename>"` (`aimeat_skill_publish`). Test it once as its reader: with only the skill, add one record and change it, see the app show it, then remove the record.\n';

/** The platform section `app-tools`: read when way 2, 3, 4 or 5 of `ai-path` applies. */
export const APP_TOOLS_SECTION = '## App tools: an action the person\'s AI or an agent calls\n'
  + 'An app tool is one named action of the app that an AI calls over MCP (`aimeat_app_tool_invoke`) and an agent calls from its tasks. '
  + 'It is the controlled path: a chat AI connected over MCP calls a named action, the app\'s own code checks it on the server, and the AI cannot skip it. '
  + 'Every app that keeps data gets a small set. A personal app (only its owner uses it and the data is in the owner\'s own memory) is judged: '
  + 'a bound skill, a data map and a direct write are enough when the records are plain and no write can leave the app wrong, and it gets tools when the solution needs them (section `ai-path`, way 1).\n\n'
  + '**The action runs in an extension.** Reuse the app\'s extension when it has one (`aimeat_extension_list`); otherwise build one with skill `node:aimeat-extension-builder` (platform section `server-side`). '
  + 'Its `ctx.workspace`, `ctx.memory`, `ctx.files`, `ctx.ai` and `ctx.calendar` do the work, and `ctx.changed` tells the open pages to read again after a write, so the person sees what their AI did.\n\n'
  + '**The manifest names the tools.** `aimeat_app_tools_publish { app_id: "<filename>", tools: [{ name, description, inputSchema, outputSchema, action_id: "ext:<extension>:<action>" }] }`. '
  + 'It replaces the whole manifest, so read it first with `aimeat_app_tools_get`. A tool with no price is the owner\'s own: their AI and agents call it, '
  + 'and it shows on the app\'s WebMCP surface and its "Use with your AI" page. A price or a pacing amount offers it to other owners (the tool\'s own description says how).\n\n'
  + '**Close the space the tool guards.** Name the extension on every workspace space an agent may write only through the tool: `objectTypes[].extensions: ["<installer>/<extension name>"]`, '
  + 'and say in the space\'s `description` which tool writes it. The person in person and the app\'s own page still write directly. Skill `node:aimeat-agent-capability`, "What an app tool is", has the rest.\n\n'
  + '**A good tool set** has one status tool that answers the state and the next steps ("START HERE"); a dry run before a write, and a refusal that names what to change; '
  + 'confirmation before publishing or anything that cannot be undone; calls that can be repeated safely; a record of who decided, person or agent; and `expectedVersion` on shared records. '
  + 'Write each description for the AI that calls it: what it does, what it refuses, and what to call next.\n\n'
  + '**Check it** as its caller: `aimeat_app_tool_invoke` the status tool and one write, see the open app show the write without a reload, and name the tools in the bound skill.\n';
