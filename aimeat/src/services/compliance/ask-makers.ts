/**
 * @file src/services/compliance/ask-makers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node asks the maker of an app that uses AI to answer the EU AI Act questions for
 *   it, when nobody has: one message a day at most, per maker, naming their unanswered apps.
 *
 *   WHY THE MAKER. The node finds every app that uses AI by itself (compliance-app-signals.ts), but
 *   whether TaskGrid decides about people, or CV Tool only reformats, is something only the
 *   person who built it knows. On orgnode.example (2026-10-28) twelve such apps sat in the draft
 *   with 130 questions open and one administrator to answer them. Jouni: the maker answers for their
 *   own app, through their own AI or on the app's page, and the administrator approves; when the
 *   answers are missing, the node sends a notification and an internal message so that answering is
 *   easy.
 *
 *   WHAT IS ASKED. An app counts as unanswered when it uses AI, its data map's `aiAct` leaves a
 *   question of the node's set open, and the stored register has not answered that question for it
 *   either. One direct message per maker lists their apps with a link to each app's page and a
 *   ready prompt for their own AI; the message raises the bell like any other. It is written in the
 *   maker's own language (their account's `locale`) and comes from the administrator's account,
 *   because the administrator is who asks and who reads the reply.
 *
 *   HOW OFTEN. The same app is asked again after REASK_DAYS, never sooner; the dates live in one
 *   record beside the register (`compliance.makerAsks`), written on its version. A maker who answers
 *   stops being asked.
 * @structure REASK_DAYS · unansweredApps() · askMakersForAiAct()
 * @usage scheduler core handler 'compliance-ask-makers' (core-jobs.ts), daily
 *   THE DATA MAP TOO (2026-10-29). Who can see an app's data is read from its data map
 *   (compliance-app-reach.ts), so an app with no map, a map in words the node does not know, or
 *   unsaid personal data that others can read is asked about in the same message, AI or not.
 * @version-history
 *   v1.2.0 — 2026-12-24 — The record of asks keeps only the entries that still hold back a message, and
 *     an erased account's go with it (F-ffec79c2ee); every app is read, and one that cannot be read does
 *     not stop the others (F-1b810a1210, F-69c6e23fb5); which app an entry names comes from app-scan.ts
 *     (coherence C6), and what is open from register.ts openQuestions (C4; security review portion 52).
 *   v1.1.2 — 2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead of a regex of this file's own; no change in behaviour.
 *   v1.1.1 — 2026-11-05 — Moved unchanged from src/services/compliance-ask-makers.ts to src/services/compliance/ask-makers.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.1.0 — 2026-10-29 — Only the questions the node asks of an app count as open (askedWhen); an
 *     app whose data map cannot say who sees its data is asked to fix it in the same message.
 *   v1.0.0 — 2026-10-28 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appAiSignals } from '../data-map-record/app-signals.js';
import { appReach } from './app-reach.js';
import { effectiveQuestionnaire, openQuestions, readUseCases, systemGhiiFor } from '../compliance-record/register.js';
import { readAppDataMap } from '../data-map/data-map-store.js';
import { aiAnswersOf } from '../data-map-record/map-read.js';
import { findOperatorGhii } from '../operators.js';
import { sendDirectMessage } from '../message/send.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { appsNamed, eachApp, scanApps, type ScannedApp } from './app-scan.js';
import { createT, toLocale } from '../../i18n.js';
import { logger } from '../../utils/logger.js';
import { appDataMapId } from '../app-record/app-ref.js';

/** Days before the same app is asked again. */
export const REASK_DAYS = 14;
const ASKS_KEY = 'compliance.makerAsks';

export interface UnansweredApp {
  /** `owner/filename.html`. */
  ref: string;
  owner: string;
  title: string;
  /** How many of the questions the node asks of it are still open; 0 for an app that uses no AI. */
  open: number;
  /** It has no data map, so nobody can say who sees its data. */
  noMap: boolean;
  /** Key families whose location or readers are words the node does not know. */
  unreadable: string[];
  /** Key families others can read whose map does not say whether they hold personal data. */
  unstated: string[];
}

/**
 * Every app with something only its maker can fill in: an AI Act question the node asks of it that
 * neither its maker nor the stored register has answered, or a data map that cannot say who sees the
 * app's data (none, words the node does not know, or unsaid personal data that others can read).
 */
export async function unansweredApps(storage: Storage, config: AimeatConfig): Promise<UnansweredApp[]> {
  return unansweredOf(storage, config, await scanApps(storage, config));
}

async function unansweredOf(storage: Storage, config: AimeatConfig, apps: ScannedApp[]): Promise<UnansweredApp[]> {
  const [questionnaire, stored] = await Promise.all([
    effectiveQuestionnaire(storage, config.nodeId),
    readUseCases(storage, config.nodeId),
  ]);
  const named = appsNamed(stored.flatMap(u => u.apps ?? []), apps.map(a => a.ref));
  const savedFor = new Map<string, Record<string, unknown>>();
  for (const u of stored) {
    for (const ref of u.apps ?? []) { const app = named.get(ref); if (app) savedFor.set(app, u.answers ?? {}); }
  }
  // An app whose records cannot be read is asked nothing: nobody knows what is missing from it. The
  // operator's report names it (app-ai-gaps.ts).
  const rows = await eachApp<UnansweredApp | null>(apps, 'what its maker has not answered', async ({ app, owner, ownerGhii, ref }) => {
    const map = await readAppDataMap(storage, ownerGhii, appDataMapId(app.filename));
    let open = 0;
    if (appAiSignals(map, app.manifest?.aiPosture).usesAi) {
      // The saved answers win, the maker's fill the rest; only the questions those make the node ask
      // (askedWhen) count: outside an Annex III area that is three, not twelve.
      open = openQuestions(questionnaire, aiAnswersOf(map), savedFor.get(ref)).length;
    }
    const reach = appReach(map);
    const row: UnansweredApp = {
      ref, owner, title: app.manifest?.name || appDataMapId(app.filename), open,
      noMap: !reach.hasMap, unreadable: reach.unreadable.map(r => r.what), unstated: reach.personalUnstated,
    };
    return row.open > 0 || row.noMap || row.unreadable.length || row.unstated.length ? row : null;
  }, () => null);
  return rows.filter((r): r is UnansweredApp => r !== null);
}

/** The stored record of when each app was asked: `owner/filename` to the time. */
const asksOf = (v: unknown): Record<string, string> =>
  (v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Record<string, string>) } : {});

const isWaiting = (at: string, now: number): boolean => now - Date.parse(at) < REASK_DAYS * 86_400_000;

/**
 * Takes out of the record every entry `keep` refuses. An entry says only "do not ask again yet", so one
 * past the waiting time, or of an app that is gone, says nothing any more and still names a person.
 */
async function dropAsks(storage: Storage, nodeId: string, keep: (ref: string, at: string) => boolean): Promise<number> {
  let dropped = 0;
  const all = asksOf((await storage.getMemory(systemGhiiFor(nodeId), ASKS_KEY))?.value);
  if (Object.entries(all).every(([ref, at]) => keep(ref, at))) return 0;
  await updateRecord(storage, systemGhiiFor(nodeId), ASKS_KEY, asksOf, (cur) => {
    const kept = Object.entries(cur).filter(([ref, at]) => keep(ref, at));
    dropped = Object.keys(cur).length - kept.length;
    return dropped ? Object.fromEntries(kept) : UNCHANGED;
  }, { tag: 'compliance' });
  return dropped;
}

/** The account's erasure: the dates its apps were asked go with it, so the next holder of the name is asked anew. */
export async function forgetMakerAsksOf(storage: Storage, nodeId: string, ownerName: string): Promise<number> {
  return dropAsks(storage, nodeId, ref => !ref.startsWith(`${ownerName}/`));
}

/** The prompt a maker pastes into their own AI. English, like every prompt here; the AI answers in the person's language. */
function makerPrompt(nodeUrl: string, refs: string[], withMaps: boolean): string {
  return [
    `On my AIMEAT ${nodeUrl}, answer the EU AI Act questions for my app${refs.length > 1 ? 's' : ''} ${refs.join(', ')}.`,
    'For each app: call aimeat_datamap_get with the app; its `ai_act` lists the questions and which are unanswered.',
    'Read the app and its data map, then propose an answer to every question with one or two sentences saying why.',
    'Show me the answers and wait for my yes. Then write them into the app\'s data map as',
    '`aiAct`: { "answers": { "<question id>": true | false | "<option value>" }, "notes": { "<question id>": "why" } }',
    'with aimeat_datamap_set, sending the whole map back with `aiAct` added.',
    ...(withMaps ? [
      'Some of these apps have no data map, or a map that does not say who can see their data. For each of those, read the app,',
      'write the map with aimeat_datamap_set, with `where`, `readers` and `personalData` in the words',
      'aimeat_handbook_get { tier: "build-app/data-map" } lists, and show me the map before you write it.',
    ] : []),
  ].join('\n');
}

/** One app's line in the message: what is open for it, in the maker's language. */
function appLineOf(t: ReturnType<typeof createT>, a: UnansweredApp, url: string): string {
  const parts = [
    ...(a.open ? [t('admin.compliance.ask.partOpen', { open: a.open })] : []),
    ...(a.noMap ? [t('admin.compliance.ask.partNoMap')] : []),
    ...(a.unreadable.length ? [t('admin.compliance.ask.partWords', { rows: a.unreadable.slice(0, 5).join(', ') })] : []),
    ...(a.unstated.length ? [t('admin.compliance.ask.partPersonal', { rows: a.unstated.slice(0, 5).join(', ') })] : []),
  ];
  return t('admin.compliance.ask.line', { title: a.title, parts: parts.join('; '), url });
}

/**
 * Ask the makers whose apps are unanswered, at most once per app per REASK_DAYS. Never throws: a
 * reminder that cannot be sent is logged and tried again on the next run.
 */
export async function askMakersForAiAct(
  storage: Storage, config: AimeatConfig, opts: { now?: Date } = {},
): Promise<{ asked: number; makers: number }> {
  const now = opts.now ?? new Date();
  const apps = await scanApps(storage, config);
  const installed = new Set(apps.map(a => a.ref));
  await dropAsks(storage, config.nodeId, (ref, at) => installed.has(ref) && isWaiting(at, now.getTime()));
  const operator = await findOperatorGhii(storage, config);
  if (!operator) return { asked: 0, makers: 0 };
  const open = await unansweredOf(storage, config, apps);
  if (open.length === 0) return { asked: 0, makers: 0 };

  const record = await storage.getMemory(systemGhiiFor(config.nodeId), ASKS_KEY);
  const asked = asksOf(record?.value);
  const due = open.filter(a => !asked[a.ref] || !isWaiting(asked[a.ref], now.getTime()));
  if (due.length === 0) return { asked: 0, makers: 0 };

  const byOwner = new Map<string, UnansweredApp[]>();
  for (const a of due) byOwner.set(a.owner, [...(byOwner.get(a.owner) ?? []), a]);
  const nodeUrl = (config.baseUrl || '').replace(/\/$/, '');
  const sent: string[] = [];
  for (const [owner, list] of byOwner) {
    const recipient = `${owner}@${config.nodeId}`;
    try {
      const t = createT(toLocale((await storage.getGHII(recipient))?.locale));
      const lines = list.map(a => appLineOf(t, a, `${nodeUrl}/v1/appcat?app=${a.ref}`));
      // A message about the AI questions alone reads as before; one that also asks for data maps says so.
      const maps = list.some(a => a.noMap || a.unreadable.length || a.unstated.length);
      const body = [
        maps ? t('admin.compliance.ask.introMaps', { n: list.length }) : t('admin.compliance.ask.intro', { n: list.length }),
        '',
        ...lines,
        '',
        t('admin.compliance.ask.how'),
        '',
        '```',
        makerPrompt(nodeUrl, list.map(a => a.ref), maps),
        '```',
        '',
        maps ? t('admin.compliance.ask.afterMaps') : t('admin.compliance.ask.after'),
      ].join('\n');
      const r = await sendDirectMessage({ storage, config, peers: new Map() }, {
        senderGhii: operator,
        recipientGhii: recipient,
        subject: maps ? t('admin.compliance.ask.subjectMaps', { n: list.length }) : t('admin.compliance.ask.subject', { n: list.length }),
        body,
        skipContactGate: true,
        // The node writes this on the administrator's behalf: a day's reminders must not use up,
        // or be refused by, the administrator's own message limit.
        sendLimit: 'exempt',
      });
      if (r.ok) sent.push(...list.map(a => a.ref));
    } catch (err) {
      logger.warn('compliance-ask-makers: a reminder could not be sent', { owner, error: String(err) });
    }
  }
  if (sent.length) {
    const at = now.toISOString();
    await updateRecord(storage, systemGhiiFor(config.nodeId), ASKS_KEY, asksOf, (cur) => {
      for (const ref of sent) cur[ref] = at;
      return cur;
    }, { tag: 'compliance' });
  }
  return { asked: sent.length, makers: new Set(sent.map(r => r.split('/')[0])).size };
}
