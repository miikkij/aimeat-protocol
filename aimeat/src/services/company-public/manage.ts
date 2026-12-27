/**
 * @file src/services/company-public/manage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's side of a company's public agent: read what is set, and write the public
 *   facts and the booking settings. PUT /v1/companies/:id/public and the company MCP tool
 *   (aimeat_company_update with `public_facts` or `booking`) both call setCompanyPublic, so the
 *   validation, the publish gate and the workspace check happen once.
 *
 *   REFUSE BEFORE YOU WRITE. The facts are parsed, the settings merged and validated, and a booking
 *   workspace is proven readable and a row space, before either record is written. The facts go
 *   through the node's memory write with `gatePublic`, so on a node that asks the owner before
 *   something becomes public an agent's write is stored at the level the record had and answers with
 *   the publish request; the public route serves the facts once the owner allowed it.
 *
 *   A BOOKING WORKSPACE IS NAMED, NEVER MADE HERE. Creating a workspace needs organism:write, and
 *   this endpoint is behind company:write. The refusal BOOKING_NEEDS_WORKSPACE carries the manifest to
 *   create with the workspace tools, so a caller holding that permission does it in one more call.
 * @structure CompanyPublicView · PublicWriter · getCompanyPublic · checkCompanyPublic · setCompanyPublic ·
 *   removeCompanyPublicData · BOOKING_SPACE_MANIFEST
 * @usage const out = await setCompanyPublic(deps, writer, company, { facts, booking });
 * @version-history
 *   2026-12-27 — An address loses its trailing slashes in one pass (CodeQL js/polynomial-redos).
 *   2026-12-26 — checkCompanyPublic(): the checks of a save without the save (security review portion 78).
 *   2026-12-26 — One save of a company's public settings runs at a time (security review portion 79, F-e1dd4ae99b).
 *   v1.1.0 — 2026-12-05 — `answers`: the owner's switch for answering with no sign-in. Off writes the
 *     facts record at the owner's level; on writes it public through the same publish gate.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import type { CompanyRecord } from '../../models/company-schemas.js';
import type { Storage } from '../../storage/interface.js';
import { stripTrailingSlashes } from '../../utils/url-validator.js';
import { writeMemoryRecord, type MemoryWriteFanout } from '../memory/write.js';
import { readRows, WorkspaceRowError } from '../workspace-rows/row-service.js';
import { readerForCaller } from '../classification/reader.js';
import {
  CompanyPublicError, buildFactsValue, featureState, parseFactsInput, publicFactsKey, readOwnFacts,
  type CompanyFacts, type CompanyFactsInput, type CompanyPublicDeps,
} from './facts.js';
import { answersOf, bookingInfoOf, deleteSettings, mergeSettings, readSettings, writeSettings, type CompanySettings } from './settings.js';
import { bookingCaller } from './booking.js';
import { deleteCompanyContacts, withSettingsLock } from './booking-store.js';
import { mailEnabled } from './internal/booking-mail.js';

/** The row space a booking is written to, as the workspace tools take it. */
export const BOOKING_SPACE_MANIFEST = {
  objectTypes: [{
    name: 'bookings', schemaRef: 'schema:company-booking@1', namespace: 'company.bookings', backing: 'rows', writeRole: 'owner',
    indexOn: ['status', 'service_id'], retention: { maxDays: 800 },
  }],
} as const;

/** Who writes: the session's resolved identity and what it holds. */
export interface PublicWriter {
  principal: string;
  scopes: string[];
  roles: string[];
  federated?: boolean;
  app?: string;
  /** Which interface wrote it: 'rest.company_public' or 'mcp.company_public'. */
  pipeline: string;
}

export interface CompanyPublicView {
  company_id: string;
  slug: string;
  /** The facts as stored, or null when none were written. */
  facts: CompanyFacts | null;
  /** The stored record's visibility: the public route serves the facts only when it is `public`. */
  facts_visibility: string | null;
  settings: CompanySettings;
  /** What this node has switched on, and whether it can send the confirmation mail. */
  node: { facts: boolean; booking: boolean; mail: boolean };
  /** Where anyone reads the facts. */
  public_url: string;
  memory_key: string;
  /** The row space a booking workspace is made with (the workspace tools' manifest). */
  booking_manifest: typeof BOOKING_SPACE_MANIFEST;
}

const base = (deps: CompanyPublicDeps): string => stripTrailingSlashes(deps.config.baseUrl);
export const publicUrlOf = (deps: CompanyPublicDeps, slug: string): string => `${base(deps)}/v1/public/companies/${encodeURIComponent(slug)}`;

export async function getCompanyPublic(deps: CompanyPublicDeps, company: CompanyRecord): Promise<CompanyPublicView> {
  const [own, settings] = await Promise.all([readOwnFacts(deps, company), readSettings(deps.storage, company)]);
  const node = featureState(deps.config);
  return {
    company_id: company.id, slug: company.slug, facts: own.facts, facts_visibility: own.visibility, settings: { ...settings, answers: answersOf(settings) },
    node: { facts: node.facts, booking: node.booking, mail: mailEnabled() },
    public_url: publicUrlOf(deps, company.slug), memory_key: publicFactsKey(company.slug),
    booking_manifest: BOOKING_SPACE_MANIFEST,
  };
}

/** The booking workspace is one the owner reads and a row space, or the refusal with the row service's own reason. */
async function proveWorkspace(deps: CompanyPublicDeps, company: CompanyRecord, settings: CompanySettings): Promise<void> {
  const target = settings.booking.workspace;
  if (!target) {
    if (!settings.booking.enabled) return;
    throw new CompanyPublicError('BOOKING_NEEDS_WORKSPACE', 409,
      'Booking needs a workspace row space for the bookings. Create a workspace in an organism of the owner with the manifest in details, then send booking.workspace with its organism_id, ws and space.',
      { manifest: BOOKING_SPACE_MANIFEST, workspace_fields: ['organism_id', 'ws', 'space'] });
  }
  const caller = bookingCaller(company, deps.config.nodeId);
  try {
    await readRows({ storage: deps.storage, config: deps.config }, caller, {
      organismId: target.organism_id, wsId: target.ws, space: target.space, limit: 1,
      reader: readerForCaller({ storage: deps.storage, config: deps.config }, { gaii: caller.principal, owner: caller.owner, roles: ['receiver'], scopes: [] }),
    });
  } catch (err) {
    if (!(err instanceof WorkspaceRowError)) throw err;
    throw new CompanyPublicError('BOOKING_WORKSPACE_REFUSED', 409, `The booking workspace cannot be used: ${err.message}`, { reason: err.code, manifest: BOOKING_SPACE_MANIFEST });
  }
}

export interface SetCompanyPublicInput { facts?: unknown; booking?: unknown; answers?: boolean }

export type SetCompanyPublicResult = CompanyPublicView & { warnings: unknown[]; publish_request?: unknown };

/**
 * Write a company's public facts, its booking settings, or both. Only what is sent changes; the
 * facts are replaced whole when sent, and a booking setting that is not sent keeps its value. One save
 * of a company runs at a time: the facts' level and the settings record come from the same read, and a
 * second save that read before the first one wrote would put back what the first one switched off.
 */
export async function setCompanyPublic(
  deps: MemoryWriteFanout, writer: PublicWriter, company: CompanyRecord, input: SetCompanyPublicInput,
): Promise<SetCompanyPublicResult> {
  return withSettingsLock(company.id, () => saveCompanyPublic(deps, writer, company, input));
}

/**
 * Every check of a save, with nothing stored: what was sent validates and the booking workspace can be
 * used. Answers the settings as they would be, which a booking decision of the same call is checked with.
 */
export async function checkCompanyPublic(deps: CompanyPublicDeps, company: CompanyRecord, input: SetCompanyPublicInput): Promise<CompanySettings> {
  return (await planCompanyPublic(deps, company, input)).settings;
}

async function planCompanyPublic(deps: CompanyPublicDeps, company: CompanyRecord, input: SetCompanyPublicInput) {
  const hasFacts = input.facts !== undefined;
  const hasSettings = input.booking !== undefined;
  const hasAnswers = input.answers !== undefined;
  if (!hasFacts && !hasSettings && !hasAnswers) throw new CompanyPublicError('INVALID_INPUT', 400, 'Send public_facts, booking or public_answers.');

  const now = new Date().toISOString();
  const factsInput: CompanyFactsInput | null = hasFacts ? parseFactsInput(input.facts) : null;
  const current = await readSettings(deps.storage, company);
  const merged = hasSettings ? mergeSettings(current, input.booking, now) : current;
  const settings: CompanySettings = hasAnswers ? { ...merged, answers: input.answers, updated_at: now } : merged;
  if (hasSettings) await proveWorkspace(deps, company, settings);
  return { factsInput, settings, hasSettings, hasAnswers, now };
}

async function saveCompanyPublic(
  deps: MemoryWriteFanout, writer: PublicWriter, company: CompanyRecord, input: SetCompanyPublicInput,
): Promise<SetCompanyPublicResult> {
  const { factsInput, settings, hasSettings, hasAnswers, now } = await planCompanyPublic(deps, company, input);

  // The facts to store: the ones sent, or the stored ones with the reader's copy of the booking rules.
  const own = await readOwnFacts(deps, company);
  const stored = own.facts;
  const toWrite: CompanyFacts | null = factsInput
    ? buildFactsValue(company, factsInput, bookingInfoOf(settings), now)
    : stored && (hasSettings || hasAnswers) ? { ...stored, booking: bookingInfoOf(settings) } : null;

  const warnings: unknown[] = [];
  let publishRequest: unknown;
  if (toWrite) {
    const written = await writeMemoryRecord(deps, {
      principal: writer.principal, targetGaii: company.ownerGhii, scopes: writer.scopes, roles: writer.roles,
      ...(writer.federated !== undefined ? { federated: writer.federated } : {}), ...(writer.app ? { app: writer.app } : {}),
    }, {
      // The owner's switch decides the level: public while the company answers, the owner's own while it does not.
      key: publicFactsKey(company.slug), value: toWrite, visibility: answersOf(settings) ? 'public' : 'owner', tags: ['company-public'],
      pipeline: writer.pipeline, authorisingScope: 'company:write', gatePublic: true, ownerScoped: true,
    });
    if (!written.ok) throw new CompanyPublicError(written.code, written.status, written.message);
    warnings.push(...written.warnings);
    publishRequest = written.publishRequest;
  }
  if (hasSettings || hasAnswers) await writeSettings(deps.storage, company, settings);

  const view = await getCompanyPublic(deps, company);
  return { ...view, warnings, ...(publishRequest ? { publish_request: publishRequest } : {}) };
}

/**
 * Remove everything this feature keeps for a company that is being deleted: the public facts record,
 * the settings and the bookers' contact details. The booking rows stay in the owner's workspace,
 * which is theirs to keep or delete.
 */
export async function removeCompanyPublicData(storage: Storage, company: Pick<CompanyRecord, 'id' | 'slug' | 'ownerGhii'>): Promise<void> {
  await storage.deleteMemory(company.ownerGhii, publicFactsKey(company.slug));
  await deleteSettings(storage, company);
  await deleteCompanyContacts(storage, company.ownerGhii, company.id);
}
