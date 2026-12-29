/**
 * @file src/data/builtin-skills.ai-onboarding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-ai-onboarding` built-in skill: the node's own AI onboarding guide, for a
 *   person who is in no team. A team member goes through the team skill's onboarding section
 *   (data/team-kit.ts); a person outside every team had no guide and no record. The person's AI goes
 *   through this guide with them and records it on their word with aimeat_team_onboarding_done
 *   (no organism_id), which writes who, which version of this guide and when
 *   (services/ai-literacy/personal.ts). The skill's version is the guide's version: a change here
 *   shows an earlier record as one for an older version.
 *
 *   The record is one measure an organisation took to support a person's AI literacy (Regulation (EU)
 *   2024/1689, Article 4, as replaced by Regulation (EU) 2026/1744). It is not a course or a test, and
 *   the guide does not say it makes anyone compliant.
 * @structure AI_ONBOARDING_SKILL_ENTRY
 * @usage import { AI_ONBOARDING_SKILL_ENTRY } from './builtin-skills.ai-onboarding.js';
 * @version-history
 *   2026-12-30 — metadata.mcp_list "false": off the MCP list, still in the handbook.
 *   v1.0.1 — 2026-12-06 — The team branch asks `ai_tools` after saying what tool_names_kept means; the record
 *     takes organism:write also without organism_id (routes/organisms/teams.ts POST /v1/ai-onboarding).
 *   v1.0.0 — 2026-12-05 — Initial (wish-ai-act-tila-yhdell-sivulla-velvoitteet-todisteet-ja-puutteet).
 */
import type { BuiltinSkill } from './builtin-skills.js';

export const AI_ONBOARDING_SKILL_ENTRY: BuiltinSkill =
{
    name: 'aimeat-ai-onboarding',
    visibility: 'public',
    skillMd: `---
name: aimeat-ai-onboarding
description: The AI onboarding of this AIMEAT node for a person who is in no team. Go through it with the person and record it on their word. Use when someone says "go through the AI onboarding with me", when a reminder asked them to do it, or when their company's AI Act status shows their onboarding as missing.
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# The AI onboarding of this node

An organisation that uses AI takes measures to support the AI literacy of the people who use AI
for it (EU AI Act, Article 4). This onboarding is one such measure. You go through it with the
person, in their language and in plain words, and the node records that they did: who, which
version of this guide, and when.

It is not a course and not a test. Do not say it makes the person or their organisation
compliant with anything. It is a record that the person went through these points.

## Which guide

- The person is in a team (\`aimeat_team_status\` lists it, and \`ai_onboarding.you\` is empty): the
  team has its own guide. Load the team skill and go through its onboarding section; record it
  with \`aimeat_team_onboarding_done { organism_id }\`. The team's onboarding also asks which AI
  tools the person uses at work (\`ai_tools\`): before you ask, tell them from
  \`ai_onboarding.tool_names_kept\` whether their team lead sees the names or only sums, and leave
  \`ai_tools\` out when they decline.
- The person is in no team: go through the six points below; record it with
  \`aimeat_team_onboarding_done\` and no \`organism_id\`.

## The six points

Say each point in one or two sentences, with an example from the person's own work where you
can. Ask after each one whether it is clear.

1. **What the AI does here.** Their own AI works on this node in their name. What it writes is
   saved under their identity, and they can read, change and remove it.
2. **What the AI may do on its own, and what waits for them.** The AI has the permissions they
   gave it and no others. Some acts wait for a person first: in a shared place an agent's send,
   payment or delete waits for an approval when the place has agent rules.
3. **They check what the AI made.** A model can be wrong and can state a wrong thing with
   confidence. They read a text, a figure or a decision the AI made before it goes to someone
   else, and they answer for what is sent in their name.
4. **What they do not give to an AI.** Passwords and keys never. Other people's personal data
   only when the work needs it. Material marked confidential stays out of a model that runs
   outside this node, and the node refuses it when its settings say so.
5. **Content a model made says so.** Public content a model produced carries a label, and the node
   keeps a record of how it was made. They do not remove the label. When they reviewed the
   content themselves, they say so and the record keeps that.
6. **Whom they ask.** Their team lead or the company's owner for how AI is used in the work. The
   people who run this node for anything that does not work (\`support@operators\`).

## Recording it

Ask whether they understood these points. When they say yes in their own words, call
\`aimeat_team_onboarding_done\` (no \`organism_id\`). Never call it without their answer, and never
for another person: the record is always the caller's own. The call takes the permission
\`organism:write\`, also without \`organism_id\`. When the call is refused for it, tell the person
that you need that permission to record it, and that they give it in your permissions.

The answer says \`already: true\` when this version was recorded before. Tell the person in one
sentence that it is recorded, and stop.
`,
};
