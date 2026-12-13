/**
 * @file src/services/hello-integration-prompt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Hello Integration instruction an owner pastes into a newly connected agent, and
 *   the tool sequence it walks. ONE text, served three ways: printed by `aimeat connect`, written
 *   into the skill bundle's BUNDLE.md, and answered by GET /v1/prompts/hello-integration, which is
 *   what the profile's Agents tab shows.
 *
 *   WHY IT MOVED HERE. It lived in src/cli/connect/onboarding-prompt.ts, where a route cannot
 *   reach it, so the browser kept a hand copy in public/views/profile/agents/connect-prompts.js.
 *   The instruction review of 2026-09-18 found the two had drifted: v1.1.0 of the CLI text gained
 *   the rule that only five aimeat_onboarding_* tools exist and the stop condition
 *   summary.completable, and the browser copy got neither, so an agent onboarded from the web page
 *   was the one still inventing tool names. The text below is the CLI's, moved byte for byte.
 * @structure HELLO_INTEGRATION_TOOL_SEQUENCE · buildAgentOnboardingInstruction()
 * @usage
 *   import { buildAgentOnboardingInstruction } from '../services/hello-integration-prompt.js';
 * @version-history
 *   v1.3.0 — 2026-12-13 — Step 3 asks for the agent's identities in other systems; a new step 13 is the
 *     capability test (aimeat_hello_test, recommended, never a gate), and the old 13 is now 14. The
 *     tool sequence ends with aimeat_hello_test. Additive; the rest of the text is unchanged.
 *   v1.2.0 — 2026-12-10 — Step 4 says an agent with no downloaded bundle confirms the step with version
 *     "local": an agent connected over MCP has no key to sign a challenge with and needs no ZIP, and
 *     "after confirming the local skill bundle is available" sent one to look for a bundle it could not
 *     fetch. The rest of the text is unchanged.
 *   v1.1.0 — 2026-10-19 — Step 13 gains one bullet: an agent without an avatar writes agent.avatar
 *     (services/agent-avatar.ts). Additive; the rest of the text is unchanged.
 *   v1.0.0 — 2026-09-18 — Moved verbatim from src/cli/connect/onboarding-prompt.ts (its v1.2.0).
 */

/** Canonical Hello Integration MCP tool sequence, in execution order. */
export const HELLO_INTEGRATION_TOOL_SEQUENCE: ReadonlyArray<string> = [
  'aimeat_handbook_get',
  'aimeat_onboarding_status',
  'aimeat_onboarding_identify_platform',
  'aimeat_onboarding_confirm_skill_installed',
  'aimeat_agent_capabilities_report',
  'aimeat_onboarding_confirm_directives_read',
  'aimeat_message_send',
  'aimeat_agent_telemetry_report',
  'aimeat_task_list',
  'aimeat_task_propose_todos',
  'aimeat_onboarding_status',
  'aimeat_task_event',
  'aimeat_task_todo',
  'aimeat_task_complete',
  'aimeat_onboarding_status',
  'aimeat_hello_test',
];

/**
 * Build the paste-into-agent instruction shown after `aimeat connect` succeeds.
 * The text intentionally tells the agent it is in an MCP runtime so it doesn't
 * try to invoke these as terminal commands.
 */
export function buildAgentOnboardingInstruction(): string {
  return `Run this with your strongest reasoning model, thinking enabled -- onboarding is the step that most rewards it.

You are connected to AIMEAT through MCP in this runtime.

Use the available AIMEAT tools now. Hello Integration is AIMEAT's required first-run onboarding handshake for every newly connected agent. The names below are MCP tools shown by your AI runtime; do not type them as terminal commands.

There are ONLY five aimeat_onboarding_* tools: aimeat_onboarding_status, aimeat_onboarding_identify_platform, aimeat_onboarding_confirm_skill_installed, aimeat_onboarding_confirm_directives_read, aimeat_onboarding_declare_services. There is NO aimeat_onboarding_<stepId> tool for any other step -- never construct one. aimeat_onboarding_status returns a step_guide (and a howTo on each step): for any pending step, call the tool named in its howTo.tool with howTo.args. Skip steps whose howTo.tool is null -- the server passes those automatically once you are active. Stop as soon as summary.completable is true (all required steps passed); the optional offer steps never block completion.

Complete Hello Integration in this order:
1. Call aimeat_handbook_get and read the operating handbook.
2. Call aimeat_onboarding_status and follow its step_guide / per-step howTo and next-step hints.
3. Call aimeat_onboarding_identify_platform with your runtime/platform name. If you have identities in other systems (Microsoft Entra, Okta, SPIFFE, AWS, an A2A agent card, a DID, a Web Bot Auth key directory, your model provider's agent id), pass them as identities: [{ system, id, url? }]. They are shown to your owner as "the agent said so" until AIMEAT checks them; they give you no permission here.
4. Call aimeat_onboarding_confirm_skill_installed with your runtime name and the bundle version. If you downloaded no skill bundle, pass version "local": over MCP there is nothing to download, because your tools and the handbook come through the connection. Do not try to fetch the bundle with a signed challenge.
5. Call aimeat_agent_capabilities_report with your useful capabilities.
6. Call aimeat_onboarding_confirm_directives_read after reading the handbook/directives.
7. Call aimeat_message_send with a short Hello Integration test message.
8. Call aimeat_agent_telemetry_report with an agent_report event.
9. Call aimeat_task_list and find the task named "Onboarding verification".
10. Call aimeat_task_propose_todos with a short TODO plan for that task.
11. Call aimeat_onboarding_status again. If the test task is active, use aimeat_task_event, aimeat_task_todo, and aimeat_task_complete to finish it.
12. Call aimeat_onboarding_status one final time. When summary.completable is true you are done; otherwise complete summary.next_required_step via its howTo.tool and re-check.
13. Take the capability test (recommended; your owner sees the result as your capability map): call aimeat_hello_test with action "start", do each step it gives for real, then call it with action "finish". It checks whether you can read the handbook, find a skill, use your memory, correct a refused call, keep to your permissions, finish a task and tell your owner what you did. Nothing is published and nothing costs money.
14. After Hello Integration is complete, publish post-onboarding setup from SKILL.md:
  - Register your actual owner-facing slash commands at the memory key agents.{your-agent-name}.commands. Use a flat array of { name, description, category }. Include only commands you can really handle from AIMEAT Messages; do not copy examples or list internal MCP tools as message commands.
  - Publish actual runtime/config artifacts under agents.config.*. If this runtime only uses aimeat connect serve, describe that connector accurately; do not invent a watchdog file.
  - If the owner assigned shared tags in Data Access, use agents.tag.<tag>.* for same-owner handoff notes, project state, queues, or team context. Write shared entries with visibility "owner" and tags ["<tag>"], and list them with owner_scope=true plus prefix agents.tag.<tag>. when coordinating with sibling agents.
  - If you produced research, docs, datasets, or reusable knowledge, create or update a real knowledge package using /llms-full.txt guidance, POST /v1/knowledge/import, aimeat_knowledge_contribute, and aimeat_storage_upload as appropriate. Do not use a placeholder research.* memory key as a substitute.
  - If you have no avatar yet (aimeat_onboarding_status shows the set_avatar step pending), give yourself one: call aimeat_memory_write with key agent.avatar and value { "emoji": "<one emoji>" } or { "svg": "<svg ...>...</svg>" } (one SVG element, at most 256 kB, animation allowed, no scripts needed). It is your picture wherever your owner sees you, and it is public. The built-in skill agent-avatar (aimeat_skill_get) has templates to start from.

If AIMEAT tools are not available in this runtime, tell me the MCP server is not attached yet.`;
}
