/**
 * @file src/services/app/internal/platform-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The platform's own records of one app, in one list: the namespaces where a record about
 *   an app is keyed by the app's key segment (record-keys.ts appKeySegment). The transfer moves every
 *   one of them (transfer/steps.ts) and the whole-app delete removes the ones it does not keep on
 *   purpose (delete-sweep.ts, WHAT STAYS); a namespace added here reaches both.
 *
 *   THE LEGACY SEGMENT. A record written before the v2 segment (2026-09-08) is keyed by the lossy
 *   segment of `owner/filename`, and the readers (readAppRecord, readAuthorAppRecord) migrate it to the
 *   v2 key on the first read whose app id matches. A move or a delete that reaches only the v2 key leaves
 *   such a record under the former name, and the next app of that name, which has the same app id,
 *   takes it over on its first read: a former member, builder or plan of another app (u007 open item,
 *   coherence remark 8). legacyRowsOf finds those rows, each verified by the app id it stores.
 * @structure AppPlatformRecords · APP_PLATFORM_RECORDS · APP_RIGHT_RECORDS · legacyRowsOf
 * @usage for (const { ns, prefix } of APP_PLATFORM_RECORDS) rows.push(...await legacyRowsOf(storage, ns, prefix, appId));
 * @version-history
 *   2026-12-30 — APP_RIGHT_RECORDS: the records that end when the app is gone but its owner's documents stay.
 *   2026-12-17 — Initial: the list transfer/steps.ts kept as PLATFORM_RECORDS, with what the delete
 *     removes, and the legacy reach both use (security review portion 25, remark 8).
 */
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import { equalAppId, legacyAppSegment } from '../../app-record/record-keys.js';

export interface AppPlatformRecords {
  ns: string;
  prefix: string;
  /**
   * The whole-app delete removes these records. False for the ones it keeps on purpose (the design spec
   * and the roadmap, delete-sweep.ts WHAT STAYS) and for the ones another step of the delete reaches
   * (the feedback, the products).
   */
  deletedWithApp: boolean;
}

/** The platform namespaces whose records of an app are keyed by its key segment. */
export const APP_PLATFORM_RECORDS: ReadonlyArray<AppPlatformRecords> = [
  { ns: 'app-design-spec', prefix: 'appdesignspec.', deletedWithApp: false },
  { ns: 'app-roadmap', prefix: 'approadmap.', deletedWithApp: false },
  { ns: 'app-feedback', prefix: 'appfeedback.', deletedWithApp: false },
  { ns: 'app-plan', prefix: 'appplan.', deletedWithApp: true },
  { ns: 'app-scope-allowance', prefix: 'appscopeallowance.', deletedWithApp: true },
  { ns: 'app-product', prefix: 'appprod.', deletedWithApp: false },
  { ns: 'app-member', prefix: 'appmember.', deletedWithApp: true },
  { ns: 'app-member-request', prefix: 'appmemreq.', deletedWithApp: true },
  { ns: 'app-member-seen', prefix: 'appmemseen.', deletedWithApp: true },
  { ns: 'app-member-plan', prefix: 'appmemplan.', deletedWithApp: true },
];

/** The ones that hold a right on the app: every one the delete removes but the plan, which is the owner's document. */
export const APP_RIGHT_RECORDS: ReadonlyArray<AppPlatformRecords> = APP_PLATFORM_RECORDS.filter(r => r.deletedWithApp && r.ns !== 'app-plan');

/**
 * The records of `appId` in `ns` under the legacy segment: the key `<prefix><legacy>` and its children
 * `<prefix><legacy>.*`, each kept only when the app id it stores is this app's (two names that flatten
 * alike share the segment). `head` is the key part the caller replaces when it re-keys a row.
 */
export async function legacyRowsOf(storage: Storage, ns: string, prefix: string, appId: string): Promise<{ head: string; rows: MemoryRecord[] }> {
  const head = `${prefix}${legacyAppSegment(appId)}`;
  const refs = (await storage.listMemoryKeysByPrefix(head)).filter(r => r.ownerGaii === ns && (r.key === head || r.key.startsWith(`${head}.`)));
  const rows: MemoryRecord[] = [];
  for (const r of refs) {
    const rec = await storage.getMemory(r.ownerGaii, r.key);
    if (rec && equalAppId((rec.value as { appId?: string } | null)?.appId ?? '', appId)) rows.push(rec);
  }
  return { head, rows };
}
