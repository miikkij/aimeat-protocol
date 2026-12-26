/**
 * @file src/services/handbooks/internal/agent-goals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent handbook's paragraph about goals: what the owner wants done, done by their
 *   agents together. Moved unchanged out of handbooks/internal/agent.ts, which had reached the 800-line limit,
 *   and included there where it stood.
 * @structure AGENT_GOALS_MD
 * @usage import { AGENT_GOALS_MD } from './agent-goals.js';
 * @version-history
 *   v1.1.0 — 2026-12-25 — Who may approve a proposed goal (security review, item E1.6).
 *   v1.0.0 — 2026-12-24 — Moved from handbooks/internal/agent.ts.
 */

export const AGENT_GOALS_MD = `**Goals — what the owner wants done, done by their agents together.** \`aimeat_goal_get\` ·
\`aimeat_goal_set\` · \`aimeat_goal_work\` · \`aimeat_goal_answer\`. When the person asks for an outcome
("find out our competitors and write a comparison"), plan it and give it as a goal: \`aimeat_goal_set\`
action \`propose\`, which waits on the person's home for their one-press yes (\`create\` only when they
said yes in this conversation). \`approve\` starts a goal ANOTHER of the owner's agents proposed, never your
own. Plan with what they have (\`aimeat_agents_list\`): a work to an agent that
fits, open work for a skill, or, when no agent or computer fits, \`runner: "model"\`: the node's own model
does it with the person's key inside the goal's spending limit (writing, summaries, research from what
the model knows; no tools). Tell them which agent they lack, and why. For a capable agent give the whole
goal as ONE open work and let agents pass the next work on
(action \`leave\`); fixed steps are for narrow tool agents. Anything only the person can do is a step of
kind \`human\` (choose, approve, answer, do with ready links and texts, provide): nothing is a dead end.
As an agent: \`aimeat_goal_work\` action \`available\` lists open work your tags let you take, \`claim\`
takes one and gives you a task (complete it as usual), \`leave\` passes the next work to another agent
(never to yourself). A goal's coordinator is woken by a task when something happens; read the goal,
decide, and say why in \`reason\`. Ask before a change that \`preview\` says ends running work.
When you propose a goal, ask one question first: how long the work takes the person without AI (per
result, per week or per month), or which number it should move; give the answer as \`baseline\`
({ minutes, per, note?, measure? }). It is what the saving is counted from.`;
