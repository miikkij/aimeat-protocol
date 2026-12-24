/**
 * @file src/services/app/transfer/sweeps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two scheduled sides of moving apps (plan Development doc-mxf06bhe66q5 §2, §4):
 *   - the legal hold forgets a record when its retention ends (`retainUntil`, ten years after the
 *     erasure that held it), so the hold does not only grow (core job legal-hold-sweep, daily);
 *   - the operators are reminded of the apps in operator custody, with how many days each has been
 *     there, so a floating app is given on (ruling 2026-12-08, item 1: the operator is pressed to pass
 *     it on; core job app-custody-reminder, weekly); the same job reminds the owners and admins of an
 *     organism of its apps that wait for a new responsible person (custody 'organism', phase 3b).
 * @structure custodySinceOf · sweepLegalHold · remindAppsInCustody · remindOrganismCustody
 * @usage scheduler.registerCoreHandler('legal-hold-sweep', () => sweepLegalHold(storage, config));
 * @version-history
 *   v1.2.1 — 2026-12-23 — The reminder goes to active operator accounts (services/operators.ts).
 *   v1.2.0 — 2026-12-23 — The custody reminders are in the recipient's language (en, fi, es).
 *   v1.1.0 — 2026-12-08 — The reminder names operator custody to operators and organism custody to
 *     each organism's owners and admins (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { activeOperators } from '../../operators.js';
import { logger } from '../../../utils/logger.js';
import type { Locale } from '../../../i18n.js';
import { sendLocalizedNotice, type NoticeText } from '../../notifications/localized-notice.js';
import { organismOwners } from '../../organism/ownership.js';

const HOLD_PREFIX = 'legalhold.';
const DAY_MS = 86_400_000;

/** The reminder's four texts: operator or organism custody, one app or several. */
const CUSTODY_NOTICES: Record<'operatorOne' | 'operatorMany' | 'organismOne' | 'organismMany', NoticeText> = {
  operatorOne: {
    en: { title: '1 app is waiting in operator custody', body: 'Give it to someone who takes it on: {apps}.' },
    fi: { title: '1 sovellus odottaa operaattorin hallussa', body: 'Luovuta se henkilölle, joka ottaa siitä vastuun: {apps}.' },
    es: { title: '1 aplicación espera en custodia del operador', body: 'Entrégala a alguien que se haga cargo de ella: {apps}.' },
  },
  operatorMany: {
    en: { title: '{n} apps are waiting in operator custody', body: 'Give each to someone who takes it on: {apps}.' },
    fi: { title: '{n} sovellusta odottaa operaattorin hallussa', body: 'Luovuta jokainen henkilölle, joka ottaa siitä vastuun: {apps}.' },
    es: { title: '{n} aplicaciones esperan en custodia del operador', body: 'Entrega cada una a alguien que se haga cargo de ella: {apps}.' },
  },
  organismOne: {
    en: { title: '1 app of {place} waits for a responsible person', body: 'Its paid calls, sales and AI are stopped until then. Give it to a member, or keep it if you hold it: {apps}.' },
    fi: { title: 'Yhteinen paikka {place}: 1 sovellus odottaa vastuuhenkilöä', body: 'Sovelluksen maksulliset kutsut, myynti ja tekoäly ovat pysäytettyinä siihen asti. Luovuta sovellus jäsenelle. Jos se on sinun hallussasi, voit myös pitää sen: {apps}.' },
    es: { title: '1 aplicación de {place} espera a una persona responsable', body: 'Sus llamadas de pago, sus ventas y su IA están detenidas hasta entonces. Entrégala a un miembro o quédatela si la tienes tú: {apps}.' },
  },
  organismMany: {
    en: { title: '{n} apps of {place} wait for a responsible person', body: 'Their paid calls, sales and AI are stopped until then. Give each to a member, or keep it if you hold it: {apps}.' },
    fi: { title: 'Yhteinen paikka {place}: {n} sovellusta odottaa vastuuhenkilöä', body: 'Sovellusten maksulliset kutsut, myynti ja tekoäly ovat pysäytettyinä siihen asti. Luovuta jokainen sovellus jäsenelle. Jos sovellus on sinun hallussasi, voit myös pitää sen: {apps}.' },
    es: { title: '{n} aplicaciones de {place} esperan a una persona responsable', body: 'Sus llamadas de pago, sus ventas y su IA están detenidas hasta entonces. Entrega cada una a un miembro o quédatela si la tienes tú: {apps}.' },
  },
};

/** One app in custody as the reminder names it: its file, who holds it, and for how many days (null when unknown). */
interface HeldApp { filename: string; holder: string; days: number | null }

/** How each language says who holds an app and for how long. */
const HELD: Record<Locale, { by: string; day: string; days: string }> = {
  en: { by: 'held by', day: 'day', days: 'days' },
  fi: { by: 'haltija', day: 'päivä', days: 'päivää' },
  es: { by: 'la tiene', day: 'día', days: 'días' },
};

async function heldAppOf(storage: Storage, a: { appId: string; filename: string; ownerName: string }, now: number): Promise<HeldApp> {
  const since = await custodySinceOf(storage, a.appId);
  return { filename: a.filename, holder: a.ownerName, days: since ? Math.max(0, Math.floor((now - Date.parse(since)) / DAY_MS)) : null };
}

/** The apps in one line per language: `held.html (held by alice, 3 days); …`. */
function heldList(held: HeldApp[]): Record<Locale, string> {
  const inLanguage = (w: { by: string; day: string; days: string }) => held
    .map(a => `${a.filename} (${w.by} ${a.holder}${a.days === null ? '' : `, ${a.days} ${a.days === 1 ? w.day : w.days}`})`).join('; ');
  return { en: inLanguage(HELD.en), fi: inLanguage(HELD.fi), es: inLanguage(HELD.es) };
}

/** When an app came into custody: the newest name it left, which the move into custody wrote. */
export async function custodySinceOf(storage: Storage, appId: string): Promise<string | null> {
  const names = await storage.listAppFormerNames(appId);
  return names.length ? names[names.length - 1]!.movedAt : null;
}

/** Remove every held record whose retention has ended. Returns how many went. */
export async function sweepLegalHold(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<number> {
  const system = `system@${config.nodeId}`;
  const due: Array<{ ownerGaii: string; key: string }> = [];
  for (const r of await storage.listMemoryKeysByPrefix(HOLD_PREFIX)) {
    if (r.ownerGaii !== system) continue;
    const rec = await storage.getMemory(system, r.key);
    const until = Date.parse(String((rec?.value as { retainUntil?: unknown } | undefined)?.retainUntil ?? ''));
    if (Number.isFinite(until) && until <= now) due.push({ ownerGaii: system, key: r.key });
  }
  if (!due.length) return 0;
  await storage.bulkDeleteMemory(due);
  for (const d of due) await storage.pruneMemoryHistory(d.ownerGaii, d.key, 0);
  logger.info('legal hold: records past their retention removed', { count: due.length });
  return due.length;
}

/**
 * Tell every operator which apps are in operator custody and for how long, and the owners and admins
 * of each organism which of its apps wait for a new responsible person. Returns how many apps were named.
 */
export async function remindAppsInCustody(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<number> {
  const organismApps = await remindOrganismCustody(storage, config, now);
  const apps = await storage.listAppsInCustody({ limit: 200, custody: 'operator' });
  if (!apps.length) return organismApps;
  const held: HeldApp[] = [];
  for (const a of apps) held.push(await heldAppOf(storage, a, now));
  const text = held.length === 1 ? CUSTODY_NOTICES.operatorOne : CUSTODY_NOTICES.operatorMany;
  for (const o of activeOperators(await storage.listOwners())) {
    await sendLocalizedNotice(storage, `${o.name}@${config.nodeId}`, { type: 'app_custody' }, text, { n: held.length, apps: heldList(held) });
  }
  return apps.length + organismApps;
}

/** The organism side of the reminder: one notice per organism, to its owners and admins. */
async function remindOrganismCustody(storage: Storage, config: AimeatConfig, now: number): Promise<number> {
  const apps = await storage.listAppsInCustody({ limit: 200, custody: 'organism' });
  const byOrganism = new Map<string, HeldApp[]>();
  for (const a of apps) {
    if (!a.organismId) continue;
    byOrganism.set(a.organismId, [...(byOrganism.get(a.organismId) ?? []), await heldAppOf(storage, a, now)]);
  }
  for (const [id, held] of byOrganism) {
    const organism = await storage.getOrganism(id);
    if (!organism) continue;
    const text = held.length === 1 ? CUSTODY_NOTICES.organismOne : CUSTODY_NOTICES.organismMany;
    const vars = { n: held.length, place: organism.name || organism.id, apps: heldList(held) };
    for (const name of new Set([...organismOwners(organism), ...(organism.admins ?? [])])) {
      await sendLocalizedNotice(storage, `${name}@${config.nodeId}`, { type: 'app_custody', link: '/v1/profile#organisms' }, text, vars);
    }
  }
  return [...byOrganism.values()].reduce((n, l) => n + l.length, 0);
}
