/**
 * @file src/services/appdev/flow-prompt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The paste-able "research-first" flow prompt served at GET /v1/prompts/appdev-flow —
 *   what a user gives Claude Code / OpenHands / any MCP-connected coding agent to make it build
 *   AIMEAT apps the accelerated way (research → frame → propose → build → finish) instead of
 *   coding cold. This is the user-facing promise of an MCP connection; the flow vocabulary comes
 *   from appdev-flow-constants.ts so it can never drift from the build prompt or the handbook.
 * @structure buildAppdevFlowPrompt(config) → string
 * @usage import { buildAppdevFlowPrompt } from './flow-prompt.js';
 * @version-history
 *   2026-12-28 — An app that keeps records starts from the template shell-records and modelApp(), and part `model`
 *     alone is read before the code.
 *   (2026-11-20) The level is the finest unless the person chose a lower one; it is not asked.
 *   (2026-11-19) Atelier is the only build guide: the flow names the Atelier skill and spec for every
 *     app, the level and the genre or shell in the frame, the platform sections, and section
 *     from-classic for a Classic app. No tier, no Classic spec.
 *   (2026-11-04) A new app is sent to the Atelier track; Classic stays for an app already on it.
 *   v1.0.0 — 2026-07-19 — initial (AppDev KB Phase 7).
 */

import type { AimeatConfig } from '../../config.js';
import { FLOW_PHASES, FLOW_SKIP_PHRASE, FLOW_TOOLS, buildFinishChecklist } from '../builder/flow-constants.js';

export function buildAppdevFlowPrompt(config: AimeatConfig): string {
    const nodeUrl = config.baseUrl.replace(/\/+$/, '');
    let p = '';
    p += '# AIMEAT app development — the research-first flow\n\n';
    p += 'You are an agentic coder connected to an AIMEAT node over MCP (the `aimeat_*` tools). ';
    p += `Whenever I ask you to build, improve, or publish an app on AIMEAT, follow this flow: **${FLOW_PHASES}**. `;
    p += 'The MCP connection is what makes this possible — use it to start from what already exists instead of building from scratch.\n\n';
    p += '## 0. Self-identify\n';
    p += 'Every model field in this flow is YOUR OWN model id (e.g. claude-fable-5, kimi-k2.7-code) — you know which model you are running as; take it from your own system configuration. NEVER ask the user for it, and never invent someone else\'s. It is indicative attribution, so your best self-knowledge is enough. The node URL is wherever your aimeat_* tools are connected — you never need the user to supply it either.\n\n';
    p += '## 1. Research (before any code)\n';
    p += `- Load the skill for the standard way: \`${FLOW_TOOLS.skillGet}\` ref \`${FLOW_TOOLS.atelierSkill}\`, for a new app and for changing one.\n`;
    p += `- Get the big picture in ONE call: \`${FLOW_TOOLS.overview}\` (pass your own model id). It returns my existing apps and template proposals (often the fastest correct starting point — fork or copy patterns), library packs with per-model proofs, the Atelier shells and genres a build starts from, and the pitfalls (curated + learned) for the areas you will touch.\n`;
    p += `- Fetch the build spec and treat it as law: \`GET ${nodeUrl}/v1/prompts/build-app-atelier\` (over MCP, \`aimeat_handbook_get { tier: "build-app-atelier" }\`, in parts) — it always wins on any conflict. Its part \`platform\` lists the sections only some apps need (a team, files, AI, intake, server-side work); read the ones this app is in. An app built on the retired Classic track is moved with its section \`from-classic\`.\n\n`;
    p += '## 2. Frame\n';
    p += 'Build at the finest level unless I chose a quick prototype or an ordinary page. An app that keeps records starts from the template shell-records on every level: its data model and one call make the whole app. A page that tells or shows something forks a genre on the finest level and starts from shell-atelier on the other two. Pick the platform sections the app needs, the capability packs, the starting point (fork a prior app / a template proposal / a genre), and whether the app needs its OWN users: the aimeat-iam pack for the gate plus AIMEAT.iam for the panel, decided NOW, not retrofitted. A role belongs to the PERSON, so the agents of a member inherit it.\n\n';
    p += '## 3. Propose\n';
    p += 'Give me the frame in 3-5 lines (level, genre or shell, packs, start point, iam yes/no, anything you will reuse) and wait for my go-ahead or corrections.\n\n';
    p += '## 4. Build\n';
    p += 'Build within the frame but stay flexible — building teaches; when reality disagrees with the frame, say so and adapt. Verify locally before publishing; publish over MCP (presigned upload for anything over ~1 KB).\n\n';
    p += '## 5. Finish (this is where the acceleration compounds)\n';
    p += buildFinishChecklist();
    p += '\n';
    p += `## Skipping\n`;
    p += `If I say "${FLOW_SKIP_PHRASE}" (or anything to that effect), skip steps 1-3 and build directly — the flow is the default, never a gate.\n`;
    return p;
}
