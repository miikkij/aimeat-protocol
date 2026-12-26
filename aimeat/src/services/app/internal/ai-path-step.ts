/**
 * @file src/services/app/internal/ai-path-step.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the publish answer says about how the person's own AI uses the app: the app
 *   tools it has, the skills bound to it, and what the bound skill must hold. Quiet for a quick
 *   prototype and for a page whose owner chose no AI part (`<meta name="aimeat-ai-path"
 *   content="none">`, a presentation).
 *
 *   WHY. The answer named four things every app owes, and builds did exactly those four: on
 *   aimeat.io on 2026-11-20, 154 of 245 apps in use had neither app tools nor a bound skill, and
 *   no line of the answer mentioned app tools at all
 *   (wish-atelier-ohjaa-teko-lykiihdytykseen-skilli-suora-kirjoitus-ja). It is a recommendation:
 *   the publish never waits for it.
 * @structure declaresNoAiPath(html) · aiPathStep({ level, noAiPath, toolsCount, boundSkillsCount })
 * @usage ...aiPathStep({ level: declaredLevel(html), noAiPath: declaresNoAiPath(html), toolsCount, boundSkillsCount })
 * @version-history
 *   v1.1.1 — 2026-11-28 — A personal app with no tools is a judgement, not a rule: the line says
 *     when a direct write is enough and when to build tools (Jouni, 2026-11-28).
 *   v1.1.0 — 2026-11-28 — The line for an app with no tools says when that is right (a personal
 *     app) and that every other app that keeps data gets a small set (Jouni, 2026-11-28).
 *   v1.0.0 — 2026-11-20 — Initial.
 */

/** True when the page declares that its owner chose no AI part (a presentation). */
export function declaresNoAiPath(html: string | undefined): boolean {
  if (!html) return false;
  return /<meta\s+name=["']aimeat-ai-path["']\s+content=["']none["']/i.test(html);
}

export interface AiPathFacts {
  /** The level the page declares (`proto`, `plain`, `fine`), or undefined. */
  level?: string;
  noAiPath: boolean;
  toolsCount: number;
  boundSkillsCount: number;
}

const GUIDE = 'aimeat_handbook_get { tier: "build-app-atelier/ai-path" }';

/** The `ai_path` lines of the publish answer. Empty for a quick prototype and a presentation. */
export function aiPathStep(f: AiPathFacts): Record<string, unknown> {
  if (f.level === 'proto' || f.noAiPath) return {};
  const tools = f.toolsCount > 0
    ? `${f.toolsCount} app tool(s): name them in the bound skill, and say they come before a direct write.`
    : 'No app tools. That can be right for a personal app (only its owner uses it, the data is in the owner\'s own memory): judge it. A direct write is enough when the records are plain, no write can leave the app wrong, '
      + 'and the bound skill and the data map together say enough for an AI to write the right record to the right key; build tools when one act changes several records, the shape is easy to get wrong, or the owner wants named actions in their chat. '
      + 'Every other app that keeps data (other people open it, a group shares the data, people without an account send it), and any app that enforces a rule or produces content, '
      + 'gets a small set of app tools, so a chat AI calls a named action over MCP: aimeat_handbook_get { tier: "build-app-atelier/app-tools" }.';
  const skill = f.boundSkillsCount > 0
    ? 'Check that the bound skill says'
    : 'No bound skill, so no AI can do the person\'s work here. The skill says';
  return {
    ai_path_tools_count: f.toolsCount,
    ai_path: `How the person's own AI uses this app. ${tools} ${skill} where each kind of data is stored (keys or workspace spaces), `
      + 'the record shape with an example and what the app derives itself, the rules the app checks, which acts the person confirms and how the AI proposes them, '
      + `and whether the open app shows a change without a reload (${GUIDE}). `
      + 'A presentation the owner will not change declares <meta name="aimeat-ai-path" content="none"> and this line goes quiet.',
  };
}
