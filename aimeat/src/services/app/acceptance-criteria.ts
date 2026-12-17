/**
 * @file src/services/app/acceptance-criteria.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The acceptance criteria of an app: what "correct" means for it, one line each, kept in
 *   its design spec record (services/app/design-spec.ts, field `criteria`) and checked at publish.
 *
 *   WHY. A builder of any vendor (Claude Code, Codex, a chat AI) could say what an app should do only
 *   in prose, and nothing tied a stated requirement to a check, so "done means all of what was
 *   agreed" depended on the model reading it. Google's paper "The New SDLC With Vibe Coding" (May
 *   2026) puts success criteria and the checks for them at the centre of agentic engineering; Kiro's
 *   requirements file does the same with one line per behaviour.
 *
 *   ONE LINE IS one behaviour in one sentence, a check kind (how it is proven: the publish lint, a
 *   scenario the builder walks in the open app, a screenshot, an eval, or a person looking) and a
 *   status: `open`, `evidenced` (with the evidence: what was done and seen, the screenshot address,
 *   the command and its output)
 *   or `waived` (with the reason). The node stamps who evidenced or waived a line, when, and at which
 *   app version.
 *
 *   WHO. Everybody inside the build writes the list (the owner, the owner's agents, a development
 *   right), as they write the spec. A waiver says "we ship without this", which is the owner's call,
 *   so a builder of another account is refused when a line it writes is newly waived, when it
 *   changes the words of an open line, which ends the line as a waiver does, and when it removes a
 *   line in any status, which is the owner's act.
 *
 *   NO GATE, A STATE. An open line never refuses a publish. From 2026-11-26 to 2026-11-28 it did, at
 *   the finest level (APP_OWES_ITEMS, item `criteria`): a line is evidenced on the published app, so
 *   a defect found while checking it could not be published fixed while the line was open, and a
 *   measured build emptied its list to publish. The app instead reads as accepted or not accepted
 *   at its live version (acceptanceOf): every line waived, or evidenced at that version. Nothing
 *   judges the evidence, which stays readable to the owner in the spec.
 * @structure AppCriterion · checkCriteria(input, live) · confirmCriteria(ids, live) ·
 *   criteriaCounts(list) · openCriteriaIds(spec) · acceptanceOf(list, appVersion)
 * @version-history
 *   2026-12-17 — checkCriteria answers `removed`: the stored lines in any status the written list
 *     leaves out; `openTouched` is the open lines it rewords (decision e of security review portion 23).
 *   2026-12-16 — checkCriteria answers `openTouched`: the open lines the written list drops or
 *     rewords (security review portion 23, F-8e54090036).
 *   v1.2.0 — 2026-11-28 — acceptanceOf: accepted or not accepted at the live version, said by the
 *     publish answer, the freshness read and the spec read. An open line no longer refuses an
 *     update (wish-avoin-hyv-ksymiskriteeri-ei-est-julkaisua-sovellus-n-kyy-ei-).
 *   v1.1.1 — 2026-11-28 — The check `scenario` is a walk-through the builder makes in the open app:
 *     the node's playtest is gone (Jouni, 2026-11-28). The refusal's wording follows.
 *   v1.1.0 — 2026-11-28 — confirmCriteria: evidenced lines a builder checked again are stamped at
 *     the app's version now, by their ids, without the list being written again.
 *   v1.0.0 — 2026-11-26 — Initial (wish-acceptance-criteria-in-the-design-spec-checked-at-publish).
 */

export const CRITERION_CHECKS = ['lint', 'scenario', 'screenshot', 'eval', 'person'] as const;
export const CRITERION_STATUSES = ['open', 'evidenced', 'waived'] as const;
export type CriterionCheck = typeof CRITERION_CHECKS[number];
export type CriterionStatus = typeof CRITERION_STATUSES[number];

/** At most this many lines: a list longer than that is a test plan, which belongs in a workspace. */
export const CRITERIA_MAX = 50;
const TEXT_MAX = 400;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface AppCriterion {
  /** Short and stable: `empty-state`, `phone-layout`. Evidence names it. */
  id: string;
  /** One behaviour, one sentence (Given/When/Then is fine). */
  text: string;
  check: CriterionCheck;
  status: CriterionStatus;
  /** Required when `evidenced`: what proved it. */
  evidence?: string;
  evidencedBy?: string;
  evidencedAt?: string;
  /** The app version that was live when the line was evidenced. */
  evidencedVersion?: number;
  /** Required when `waived`: why the app ships without it. */
  waivedReason?: string;
  waivedBy?: string;
  waivedAt?: string;
}

/**
 * `removed`: the ids of stored lines, in any status, that the written list leaves out. Removing a
 * line is the app owner's act (decision e of security review portion 23, 2026-12-17), so a builder of
 * another account is refused it (design-spec-ops.ts).
 * `openTouched`: the ids of lines open in the stored list that the written list words differently.
 * Rewording an open line ends what it asked as a waiver does, so a builder of another account is
 * refused it as they are refused the waiver.
 */
type Checked = { ok: true; criteria: AppCriterion[]; newlyWaived: string[]; removed: string[]; openTouched: string[] } | { ok: false; message: string };

/**
 * Read a written list against the stored one: shapes and bounds, unique ids, evidence for every
 * evidenced line and a reason for every waived one. A line whose status and its words did not change
 * keeps its stamps; a line that became evidenced or waived is stamped with `by`, now and `appVersion`.
 */
export function checkCriteria(
  input: unknown, live: readonly AppCriterion[], stamp: { by: string; appVersion: number; now?: string },
): Checked {
  if (!Array.isArray(input)) return { ok: false, message: 'criteria is the whole list: an array of { id, text, check, status, evidence?, waived_reason? }.' };
  if (input.length > CRITERIA_MAX) return { ok: false, message: `At most ${CRITERIA_MAX} criteria; a longer list belongs in a workspace test plan.` };
  const now = stamp.now ?? new Date().toISOString();
  const before = new Map(live.map(c => [c.id, c]));
  const seen = new Set<string>();
  const out: AppCriterion[] = [];
  const newlyWaived: string[] = [];
  for (const [i, raw] of input.entries()) {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const at = `criteria[${i}]`;
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    if (!ID_RE.test(id)) return { ok: false, message: `${at}.id is a short lowercase name (letters, digits, hyphens, at most 40), such as "empty-state".` };
    if (seen.has(id)) return { ok: false, message: `${at}.id "${id}" is used twice.` };
    seen.add(id);
    const text = typeof r.text === 'string' ? r.text.trim() : '';
    if (!text || text.length > TEXT_MAX) return { ok: false, message: `${at}.text is one behaviour in one sentence, at most ${TEXT_MAX} characters.` };
    const check = r.check as CriterionCheck;
    if (!CRITERION_CHECKS.includes(check)) return { ok: false, message: `${at}.check is one of ${CRITERION_CHECKS.join(', ')}: how the line is proven.` };
    const status = (r.status ?? 'open') as CriterionStatus;
    if (!CRITERION_STATUSES.includes(status)) return { ok: false, message: `${at}.status is one of ${CRITERION_STATUSES.join(', ')}.` };
    const line: AppCriterion = { id, text, check, status };
    const prev = before.get(id);
    if (status === 'evidenced') {
      const evidence = typeof r.evidence === 'string' ? r.evidence.trim() : '';
      if (!evidence || evidence.length > TEXT_MAX) return { ok: false, message: `${at} is evidenced, so evidence says what proved it (what you did and saw in the open app, the screenshot address, the command and its output), at most ${TEXT_MAX} characters.` };
      const kept = prev?.status === 'evidenced' && prev.evidence === evidence && prev.text === text;
      Object.assign(line, { evidence }, kept
        ? { evidencedBy: prev.evidencedBy, evidencedAt: prev.evidencedAt, evidencedVersion: prev.evidencedVersion }
        : { evidencedBy: stamp.by, evidencedAt: now, evidencedVersion: stamp.appVersion });
    }
    if (status === 'waived') {
      const reason = typeof r.waived_reason === 'string' ? r.waived_reason.trim() : '';
      if (!reason || reason.length > TEXT_MAX) return { ok: false, message: `${at} is waived, so waived_reason says why the app ships without it, at most ${TEXT_MAX} characters.` };
      const kept = prev?.status === 'waived' && prev.waivedReason === reason && prev.text === text;
      if (!kept) newlyWaived.push(id);
      Object.assign(line, { waivedReason: reason }, kept
        ? { waivedBy: prev.waivedBy, waivedAt: prev.waivedAt }
        : { waivedBy: stamp.by, waivedAt: now });
    }
    out.push(line);
  }
  const written = new Map(out.map(c => [c.id, c]));
  const removed = live.filter(c => !written.has(c.id)).map(c => c.id);
  const openTouched = live.filter(c => c.status === 'open' && written.has(c.id) && written.get(c.id)?.text !== c.text).map(c => c.id);
  return { ok: true, criteria: out, newlyWaived, removed, openTouched };
}

/**
 * Say that evidenced lines still hold at the app's version now: each named line keeps its evidence
 * and is stamped with `by`, now and `appVersion`. WHY IT IS A CALL OF ITS OWN: a line written again
 * with the same words keeps its stamps (checkCriteria), so a builder that looked again after an
 * update had no way to say so short of rewording the evidence, and the list stayed marked as
 * evidenced at an earlier version: four of five measured builds on 2026-11-28 ended that way.
 * Every id must name an evidenced line; an open one is evidenced with the list, and a waived one
 * has nothing to confirm.
 */
export function confirmCriteria(
  ids: unknown, live: readonly AppCriterion[], stamp: { by: string; appVersion: number; now?: string },
): { ok: true; criteria: AppCriterion[]; confirmed: string[] } | { ok: false; message: string } {
  if (!Array.isArray(ids) || ids.length === 0 || ids.some(i => typeof i !== 'string')) {
    return { ok: false, message: 'still_hold is the ids of the evidenced criteria you checked again at this version, for example ["phone-layout", "empty-state"].' };
  }
  const wanted = [...new Set(ids as string[])];
  const byId = new Map(live.map(c => [c.id, c]));
  const unknown = wanted.filter(id => !byId.has(id));
  if (unknown.length) return { ok: false, message: `still_hold names criteria the spec does not have: ${unknown.join(', ')}. It has: ${live.map(c => c.id).join(', ') || 'none'}.` };
  const notEvidenced = wanted.filter(id => byId.get(id)?.status !== 'evidenced');
  if (notEvidenced.length) {
    return { ok: false, message: `still_hold confirms evidenced criteria only, and these are not: ${notEvidenced.map(id => `${id} (${byId.get(id)?.status})`).join(', ')}. Evidence an open one with the whole list (criteria).` };
  }
  const now = stamp.now ?? new Date().toISOString();
  const criteria = live.map(c => (wanted.includes(c.id) ? { ...c, evidencedBy: stamp.by, evidencedAt: now, evidencedVersion: stamp.appVersion } : c));
  return { ok: true, criteria, confirmed: wanted };
}

/** How many lines are in each status. */
export function criteriaCounts(list: readonly AppCriterion[] | undefined): Record<CriterionStatus, number> & { total: number } {
  const counts = { open: 0, evidenced: 0, waived: 0, total: list?.length ?? 0 };
  for (const c of list ?? []) counts[c.status]++;
  return counts;
}

/** The ids of the open lines, in list order. */
export function openCriteriaIds(spec: { criteria?: readonly AppCriterion[] } | null | undefined): string[] {
  return (spec?.criteria ?? []).filter(c => c.status === 'open').map(c => c.id);
}

/**
 * Whether the app is accepted at `appVersion`: `none` when it has no criteria, `accepted` when
 * every line is waived or evidenced at that version, `not-accepted` otherwise, with the ids that
 * are `open` and the ids evidenced at an earlier version (`behind`: checked again with still_hold).
 * This is what a publish answer, the freshness read and the spec read say in place of a refusal.
 */
export interface AppAcceptance { state: 'none' | 'accepted' | 'not-accepted'; open: string[]; behind: string[] }

export function acceptanceOf(list: readonly AppCriterion[] | undefined, appVersion: number): AppAcceptance {
  const lines = list ?? [];
  if (lines.length === 0) return { state: 'none', open: [], behind: [] };
  const open = lines.filter(c => c.status === 'open').map(c => c.id);
  const behind = lines
    .filter(c => c.status === 'evidenced' && !(typeof c.evidencedVersion === 'number' && c.evidencedVersion >= appVersion))
    .map(c => c.id);
  return { state: open.length || behind.length ? 'not-accepted' : 'accepted', open, behind };
}
