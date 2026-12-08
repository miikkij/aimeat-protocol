/**
 * @file src/services/app/transfer/erasure-apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The apps of an account being erased, before the erasure deletes anything
 *   (services/owner/erasure.ts calls it first, because the next step deletes every record the person
 *   holds, the apps' audit logs among them). Plan Development doc-mxf06bhe66q5 §2 and §4; rulings of
 *   2026-12-08.
 *
 *   HANDED ON. An app the person left to the operator, or chose to give to a named account, or that has
 *   other users and no choice, goes to the custody account (service.ts placeInCustody); a `give` also
 *   becomes an offer from custody to the named account, who accepts it later. Every other app is
 *   deleted by the erasure's own steps, as before. An app that belongs to an organism goes to the one
 *   who holds it for the organism (organism-binding/hooks.ts handBoundAppOnErasure), whatever the
 *   person chose (spec §19, rule 1).
 *
 *   RECORDS A LAW ASKS TO KEEP (ruling 3, setting `apps.legal_records`). Of each app the erasure deletes:
 *   its audit log and the log's yearly archives, its compliance documents and the purchases made of
 *   its products. With `keep` (the default) and `operator-holds` they are copied into the node's legal
 *   hold before the erasure deletes them, with the person's name replaced by the erasure's pseudonym,
 *   and the hold names its holder (the node, or the operator). With `export-and-consent` nothing is
 *   held: the erasure refuses unless the person confirmed that they exported the records and take the
 *   duty on, and that confirmation is kept instead.
 * @structure LegalConsent · LegalRecordsConsentRequired · handAppsOnBeforeErasure
 * @usage const log = await handAppsOnBeforeErasure(deps, { name, ghii, pseudonym, choices, consent });
 * @version-history
 *   v1.1.0 — 2026-12-08 — An organism's app goes to its interim holder (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import { createHash } from 'node:crypto';
import { handBoundAppOnErasure } from '../organism-binding/hooks.js';
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import { appKeySegment } from '../record-keys.js';
import { appTarget } from '../../classification/containers.js';
import { erasurePlanOf, type ErasureChoice } from './erasure-plan.js';
import { placeInCustody } from './service.js';
import { writeOffer } from './offers.js';
import { notify } from '../../notify.js';
import { logger } from '../../../utils/logger.js';

const HOLD_PREFIX = 'legalhold.';
const CONSENT_PREFIX = 'legalconsent.';
const PRODUCT_PURCHASE_NS = 'app-product-purchase';
/** How long the hold keeps a record: the longest bookkeeping duty the node is built for. */
const HOLD_YEARS = 10;

/** The person's confirmation, required with `apps.legal_records` = export-and-consent. */
export interface LegalConsent {
  /** True: the person downloaded the export of the records (their account export). */
  exported: boolean;
  /** True: the person takes on the legal duty to keep them, so none stays with the operator. */
  accepts_duty: boolean;
}

/** The erasure is refused: the setting asks for the person's confirmation and none came. */
export class LegalRecordsConsentRequired extends Error {
  readonly code = 'LEGAL_RECORDS_CONSENT_REQUIRED';
  readonly status = 409;
  constructor(public readonly apps: string[]) {
    super(`This node keeps the records a law asks to keep only with your confirmation: download your account export, then send legal_records_consent { exported: true, accepts_duty: true } with the erasure. The apps whose records it concerns: ${apps.join(', ')}.`);
  }
}

/** The records a law asks to keep of one app the erasure deletes. */
async function legalRecordsOf(storage: Storage, nodeId: string, name: string, ghii: string, filename: string): Promise<MemoryRecord[]> {
  const out: MemoryRecord[] = [];
  const add = async (owner: string, prefix: string, exact?: string) => {
    for (const r of await storage.listMemoryKeysByPrefix(prefix)) {
      if (r.ownerGaii !== owner) continue;
      if (exact !== undefined && r.key !== exact && !r.key.startsWith(`${exact}.archive.`) && !r.key.startsWith(`${exact}.`)) continue;
      const rec = await storage.getMemory(owner, r.key);
      if (rec) out.push(rec);
    }
  };
  await add(ghii, `audit.apps.${filename}`, `audit.apps.${filename}`);
  const slug = appTarget(name, filename).key;
  const systemHolder = `system@${nodeId}`;
  for (const r of await storage.listMemoryKeysByPrefix('compliance.')) {
    const m = /^compliance\.[^.]+\.app\.([^.]+)\.(.+)$/.exec(r.key);
    if (r.ownerGaii !== systemHolder || !m || m[1] !== name || m[2] !== slug) continue;
    const rec = await storage.getMemory(r.ownerGaii, r.key);
    if (rec) out.push(rec);
  }
  await add(PRODUCT_PURCHASE_NS, `appprodpur.${appKeySegment(`${name}/${filename}`)}.`);
  return out;
}

/** The person's name and identity in a held record become the erasure's pseudonym. */
function pseudonymised(value: unknown, name: string, ghii: string, pseudonym: string, nodeId: string): unknown {
  const text = JSON.stringify(value ?? null)
    .split(ghii).join(`${pseudonym}@${nodeId}`)
    .split(`"${name}/`).join(`"${pseudonym}/`)
    .split(`"${name}"`).join(`"${pseudonym}"`);
  return JSON.parse(text) as unknown;
}

export async function handAppsOnBeforeErasure(
  deps: { storage: Storage; config: AimeatConfig },
  input: { name: string; ghii: string; pseudonym: string; choices?: Record<string, ErasureChoice>; consent?: LegalConsent | null; by: string },
): Promise<string[]> {
  const { storage, config } = deps;
  const log: string[] = [];
  const plan = await erasurePlanOf(deps, input.ghii, input.choices ?? {});
  const deleting = plan.filter(p => p.will === 'delete');

  // Records a law asks to keep, of the apps the erasure deletes.
  const held: Array<{ filename: string; records: MemoryRecord[] }> = [];
  for (const p of deleting) {
    const records = await legalRecordsOf(storage, config.nodeId, input.name, input.ghii, p.filename);
    if (records.length) held.push({ filename: p.filename, records });
  }
  const system = `system@${config.nodeId}`;
  const now = new Date();
  if (held.length && config.appLegalRecords === 'export-and-consent') {
    if (!input.consent?.exported || !input.consent.accepts_duty) throw new LegalRecordsConsentRequired(held.map(h => h.filename));
    const text = 'I downloaded the export of these records and take on the legal duty to keep them; none stays with the operator.';
    await storage.setMemory({
      key: `${CONSENT_PREFIX}${input.pseudonym}`, ownerGaii: system, visibility: 'private', tags: ['legal-consent'], ttlHours: null, version: 1,
      createdAt: now.toISOString(), updatedAt: now.toISOString(),
      value: { by: input.pseudonym, at: now.toISOString(), text, apps: held.map(h => h.filename), records: held.reduce((n, h) => n + h.records.length, 0) },
    });
    log.push(`legal_records_consent:${held.length}`);
  } else if (held.length) {
    const holder = config.appLegalRecords === 'operator-holds' ? 'operator' : 'node';
    const retainUntil = new Date(now.getTime() + HOLD_YEARS * 365 * 86_400_000).toISOString();
    let n = 0;
    for (const h of held) {
      for (const rec of h.records) {
        const id = createHash('sha256').update(`${rec.ownerGaii}\u0000${rec.key}`).digest('hex').slice(0, 24);
        await storage.setMemory({
          key: `${HOLD_PREFIX}${input.pseudonym}.${id}`, ownerGaii: system, visibility: 'private', tags: ['legal-hold'], ttlHours: null, version: 1,
          createdAt: now.toISOString(), updatedAt: now.toISOString(),
          value: {
            holder, heldAt: now.toISOString(), retainUntil, app: `${input.pseudonym}/${h.filename}`,
            source: { namespace: rec.ownerGaii === input.ghii ? 'owner' : rec.ownerGaii, key: String(pseudonymised(rec.key, input.name, input.ghii, input.pseudonym, config.nodeId)) },
            value: pseudonymised(rec.value, input.name, input.ghii, input.pseudonym, config.nodeId),
          },
        });
        n++;
      }
    }
    log.push(`legal_records_held:${n}`);
  }

  // An organism's apps: to the one who holds them until the organism names a new responsible person.
  let organismApps = 0;
  for (const p of plan.filter(x => x.will === 'organism')) {
    const app = await storage.getAppIdentity(p.app_id);
    if (app && await handBoundAppOnErasure(deps, app, input.name, input.by)) organismApps++;
    else log.push(`app_organism_refused:${p.filename}`);
  }
  if (organismApps) log.push(`apps_to_organism:${organismApps}`);

  // Apps handed on: to the custody account, and an offer from there for a named recipient.
  let custody = 0;
  for (const p of plan.filter(x => x.will === 'operator' || x.will === 'give')) {
    const app = await storage.getAppIdentity(p.app_id);
    if (!app) continue;
    const placed = await placeInCustody(deps, app, input.by);
    if (!placed) { log.push(`app_custody_refused:${p.filename}`); continue; }
    custody++;
    if (p.will === 'give' && p.give_to) {
      const to = await storage.getOwner(p.give_to);
      const moved = await storage.getAppIdentity(app.appId);
      if (to && moved) {
        await writeOffer(storage, {
          appId: moved.appId, filename: moved.filename, from: { ownerGhii: moved.ownerGhii, ownerName: moved.ownerName },
          to: { ownerGhii: `${to.name}@${config.nodeId}`, ownerName: to.name }, choices: { domains: 'remove', opening: 'end', formerOwner: 'none' },
          offeredBy: input.by, fromCustody: true, offeredAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + config.appTransferOfferDays * 86_400_000).toISOString(),
        });
        await notify(storage, `${to.name}@${config.nodeId}`, {
          type: 'app_transfer_offer', title: `The app ${moved.filename} is offered to you`,
          body: 'Its owner deleted their account and chose to give the app to you. An operator holds it until you accept or decline.',
        }).catch((err: unknown) => logger.warn('app transfer: the recipient of an app of an erased account was not told', { appId: moved.appId, error: String(err) }));
      }
    }
  }
  if (custody) log.push(`apps_to_custody:${custody}`);
  return log;
}
