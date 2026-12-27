/**
 * @file src/services/compliance-report/internal/app-ai-gaps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI Act gaps an app's own statements reveal: an app that uses AI and is in no
 *   use case of the register, and with it, when its data map holds employment or biometric data,
 *   that the use is a candidate for the high-risk class.
 *
 *   WHY APART FROM THE MODEL GAP. The report's first gap is a model nobody registered. On a node
 *   where every app calls models through its owner's account, that gap names models and never the
 *   app: orgnode.example showed three model ids, and nothing on the page said that TaskGrid
 *   proposes who works on what from colleagues' competence ratings. This names the app, what says it
 *   uses AI, and what its map says about the people in its data.
 * @structure appAiGaps()
 * @usage const gaps = await appAiGaps(storage, config, usecases, ownerGhii);
 * @version-history
 *   v1.1.0 — 2026-12-24 — Every app is read (app-scan.ts), one that cannot be read is a gap of its own,
 *     and which app an entry names is decided in one place (security review portion 52, F-1b810a1210,
 *     F-69c6e23fb5, coherence C6).
 *   v1.0.2 — 2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead of a regex of this file's own; no change in behaviour.
 *   v1.0.1 — 2026-11-05 — Moved unchanged from src/services/compliance-app-ai-gaps.ts to src/services/compliance-report/internal/app-ai-gaps.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.0.0 — 2026-10-28 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { appAiSignals, type AppAiSignals } from '../../data-map-record/app-signals.js';
import { appsNamed, eachApp, scanApps, type ScannedApp } from '../../compliance/app-scan.js';
import type { ComplianceUseCase } from '../../compliance-record/register.js';
import { readAppDataMap } from '../../data-map/data-map-store.js';
import { appDataMapId } from '../../app-record/app-ref.js';

/** An app whose own records could not be read: nobody can say what it does until they can. */
export interface AppUnreadGap {
  kind: 'app-data-map-not-read';
  detail: string;
  evidence: { scope: 'app'; owner: string; app: string; families: string[]; unread: true };
}

/** The gap this file produces; compliance-report.ts carries it in its union. */
export interface AppAiGap {
  kind: 'app-uses-ai-not-in-register';
  detail: string;
  evidence: {
    app: string;
    uses_ai: string[];
    personal: boolean;
    domains: Array<{ domain: string; source: 'evidence' | 'proposed'; rows: string[] }>;
    /** The Annex III area the map points to, or null. */
    annex3: string | null;
    annex3_reason: string | null;
    /** The facts behind `annex3`, as data: the domain, stated or proposed, its rows and words. */
    annex3_basis: { domain: string; source: 'evidence' | 'proposed'; rows: string[]; words: string[] } | null;
    /** The map is longer than what is read of one, so it may hold more than this names. */
    partly_read?: true;
  };
}

/**
 * Every app that uses AI and that no use case names, owner's apps only when `ownerGhii` is given, and
 * every app whose data map cannot be read. Which app an entry names is app-scan.ts's to say
 * (appsNamed): a near-miss must not satisfy it.
 */
export async function appAiGaps(
  storage: Storage, config: AimeatConfig, usecases: ComplianceUseCase[], ownerGhii?: string,
): Promise<Array<AppAiGap | AppUnreadGap>> {
  const apps = await scanApps(storage, config, { ownerGhii });
  const registered = new Set(appsNamed(usecases.flatMap(u => u.apps ?? []), apps.map(a => a.ref)).values());
  const out: AppAiGap[] = [];
  const unread: AppUnreadGap[] = [];
  const read = await eachApp<{ a: ScannedApp; s: AppAiSignals | null }>(apps.filter(a => !registered.has(a.ref)), 'whether it uses AI',
    async a => ({ a, s: appAiSignals(await readAppDataMap(storage, a.ownerGhii, appDataMapId(a.app.filename)), a.app.manifest?.aiPosture) }),
    a => ({ a, s: null }));
  for (const { a, s } of read) {
    const { ref } = a;
    if (!s) {
      unread.push({
        kind: 'app-data-map-not-read',
        detail: `The data map of ${ref} could not be read, so nothing here says whether the app uses AI.`,
        evidence: { scope: 'app', owner: a.owner, app: a.app.filename, families: [], unread: true },
      });
      continue;
    }
    if (!s.usesAi) {
      // Nothing in the part that was read names AI. The rest was not matched, so that is not an answer.
      if (s.partlyRead) {
        unread.push({
          kind: 'app-data-map-not-read',
          detail: `The data map of ${ref} is longer than what is read of one map, and the part that was read does not say whether the app uses AI.`,
          evidence: { scope: 'app', owner: a.owner, app: a.app.filename, families: [], unread: true },
        });
      }
      continue;
    }
    const highRisk = s.annex3
      ? ` Its data map holds ${s.annex3.domain} data, which with AI is a candidate for the high-risk class (EU AI Act Annex III, ${s.annex3.area}).`
      : '';
    out.push({
      kind: 'app-uses-ai-not-in-register',
      detail: `The app "${ref}" uses AI (${s.aiEvidence[0]}), and no use case in the register names it.${highRisk}${s.partlyRead ? ' Its data map is longer than what is read of one map, so it may hold data that is not named here.' : ''}`,
      evidence: {
        app: ref,
        uses_ai: s.aiEvidence,
        personal: s.personal,
        domains: s.domains.map(d => ({ domain: d.domain, source: d.source, rows: d.rows })),
        annex3: s.annex3?.area ?? null,
        annex3_reason: s.annex3?.reason ?? null,
        annex3_basis: s.annex3?.basis ?? null,
        ...(s.partlyRead ? { partly_read: true as const } : {}),
      },
    });
  }
  // The candidates for the high-risk class first: they are the ones an auditor asks about.
  out.sort((a, b) => Number(!!b.evidence.annex3) - Number(!!a.evidence.annex3) || a.evidence.app.localeCompare(b.evidence.app));
  return [...out, ...unread];
}
