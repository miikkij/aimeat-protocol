/**
 * @file src/services/app-space/unused-sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How an app space goes stale (spec §13; decision
 *   `decision-app-space-phase-4-who-sees-app-data-an-organisation-view-las`, item 3): a weekly core job
 *   (`app-space-unused`) marks an app space that holds something and that nobody read in 12 months,
 *   and tells its owner, or the owners and admins of its organism, once. Nothing is deleted: the mark
 *   is a fact for the owner and a filter on the operator's Apps page, and the next read clears it
 *   (touch.ts).
 *
 *   ONLY ON EVIDENCE. The node began recording reads on RECORDING_SINCE. An app never read since then
 *   counts from its creation or from that day, whichever is later, so no space is marked for a year
 *   in which nobody was counting (backend.md: a step that can hide data acts on positive evidence).
 * @structure RECORDING_SINCE · UNUSED_NOTICE · markUnusedSpaces
 * @usage scheduler.registerCoreHandler('app-space-unused', () => markUnusedSpaces(storage, config));
 * @version-history
 *   v1.0.1 — 2026-12-23 — The notice is in its recipient's language (en, fi, es).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { sendLocalizedNotice, type NoticeText } from '../notifications/localized-notice.js';
import { tellManagers } from '../app/organism-binding/service.js';

/** The day the node began recording an app space's reads (migration 0159). */
export const RECORDING_SINCE = '2026-12-09T00:00:00.000Z';
const YEAR_MS = 365 * 86_400_000;
const PAGE = 200;

/** What the owner, or each owner and admin of the organism, reads in their own language. */
export const UNUSED_NOTICE: NoticeText = {
  en: { title: 'Nobody has read the data of {app} in a year', body: 'The app\'s own space is kept as it is. Open the app\'s details in the App Catalog to see what it holds, and delete what it no longer needs.' },
  fi: { title: 'Kukaan ei ole lukenut sovelluksen {app} dataa vuoteen', body: 'Sovelluksen oma tila säilyy ennallaan. Avaa sovelluksen tiedot sovelluskatalogissa, katso mitä tilassa on, ja poista se, mitä sovellus ei enää tarvitse.' },
  es: { title: 'Nadie ha leído los datos de {app} en un año', body: 'El espacio propio de la aplicación se conserva como está. Abre los detalles de la aplicación en el catálogo de aplicaciones para ver qué contiene y elimina lo que ya no necesita.' },
};

/** Mark the spaces nobody read in 12 months and tell their people. The number marked. */
export async function markUnusedSpaces(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<number> {
  const before = new Date(now - YEAR_MS).toISOString();
  // No space can be a year unread before the node has counted reads for a year.
  if (before < RECORDING_SINCE) return 0;
  const at = new Date(now).toISOString();
  let marked = 0;
  for (let after: string | undefined; ;) {
    const page = await storage.listAppSpacesUnreadSince(before, { limit: PAGE, ...(after ? { after } : {}) });
    const holding = new Set((await storage.appSpaceTotalsFor(page.map(a => a.appId))).map(t => t.appId));
    for (const app of page) {
      if (!holding.has(app.appId) || (app.lastReadAt && app.lastReadAt >= before)) continue;
      if (!(await storage.markAppSpaceUnused(app.appId, at))) continue;
      marked++;
      const organism = app.organismId ? await storage.getOrganism(app.organismId) : null;
      if (organism) await tellManagers({ storage, config }, organism, 'app_space_unused', UNUSED_NOTICE, { app: app.filename });
      else await sendLocalizedNotice(storage, app.ownerGhii, { type: 'app_space_unused', link: '/v1/appcat' }, UNUSED_NOTICE, { app: app.filename });
    }
    if (page.length < PAGE) break;
    after = page[page.length - 1]!.appId;
  }
  if (marked) logger.info('app space: spaces nobody read in a year were marked', { count: marked });
  return marked;
}
