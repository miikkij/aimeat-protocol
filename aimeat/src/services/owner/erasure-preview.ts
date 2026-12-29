/**
 * @file src/services/owner/erasure-preview.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What deleting an account would do, read before the person decides: what goes, what
 *   happens to each app, which organisms get another owner, what stays and where, whether there is an
 *   export, and how the person confirms it. The Data Wallet page (GET /v1/owners/:name/erasure) and the
 *   MCP tool aimeat_account_delete answer from here, so the person reads the same thing on both.
 *
 *   It reads with the functions the erasure itself decides with (erasurePlanOf, nextPersonOf,
 *   countPlaceContent), so the preview and the act cannot say different things. It writes nothing.
 * @structure ERASURE_STAYS · organismsAtErasure · erasurePreviewFor
 * @usage const out = await erasurePreviewFor({ storage, config }, caller, name, sessionId);
 * @version-history
 *   2026-12-29 — The agents that go are the ones the person has: the holder of a computer's connection is not counted.
 *   2026-12-28 — The rows in shared places are read once for both counts (security review portion 88).
 *   2026-12-27 — A privacy proof and the name in it are among what stays (security review portion 72, item 7).
 *   2026-12-26 — On a node that protects account names, the reserved name is among what stays.
 *   2026-12-25 — The outside apps' records and files are counted by the export's own measure (security
 *     review, decisions of portions 53 and 54).
 *   v1.0.0 — 2026-12-24 — Initial (wish-poista-tilini-painike-data-wallet-sivulle-ja-mcp-ty-kaluksi).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { erasurePlanOf } from '../app/transfer/erasure-plan.js';
import { organismOwners } from '../place/owners.js';
import { listOperatorGhiis } from '../operators.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { readExportJob } from '../export-files/job-store.js';
import { exportPrincipals, measureExport } from '../owner-export/parts.js';
import { countPlaceContent, countRowsThatStay, departingIdentities, placeRowsOf } from '../workspace/place-held.js';
import { withoutAnchors } from '../agent-record/anchor.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { confirmationFor, RECENT_SIGN_IN_MINUTES } from './erasure-confirmation.js';
import { nextPersonOf } from './internal/erasure-organisms.js';

interface Deps { storage: Storage; config: AimeatConfig }
type Outcome = { ok: true; data: Record<string, unknown> } | { ok: false; status: number; code: string; message: string };

const refuse = (status: number, code: string, message: string): Outcome => ({ ok: false, status, code, message });

/** What stays after an erasure besides the content of shared places, and why (docs/data-ownership.md, section 6). */
export const ERASURE_STAYS = [
  { id: 'records_of_others', what: 'Records that are also another person\'s: sales and fees already booked, finished work and disputes, other people\'s receipts. They show a pseudonym in place of the name.' },
  { id: 'signed_documents', what: 'A document somebody has signed, with the names in it, because it is the signers\' evidence.' },
  { id: 'privacy_proofs', what: 'A privacy proof the person made, with the name written into it. Anyone who has its address sees the name, because a signed proof cannot be changed.' },
  { id: 'messages', what: 'Notifications other people received. They are those people\'s own copies and expire within 90 days.' },
  { id: 'outside', what: 'What is not on this server: files in the person\'s own file store, data an app keeps on another service, and copies another AIMEAT server or a partner holds.' },
  { id: 'request_line', what: 'One line with the account name and the time of the deletion, as proof that it was done.' },
] as const;

/** Only on a node that protects account names (registration.protect_names; services/account-name/). */
const NAME_STAYS = { id: 'name_reserved', what: 'The account name stays reserved: nobody else gets it, and the person cannot take it again either. For this the server keeps a keyed hash of the name.' } as const;

export interface OrganismAtErasure {
  id: string; name: string;
  /** The account that becomes its owner, or null when nobody in it can: then the operator appoints one. */
  next_owner: string | null;
}

/** The organisms this account belongs to, and those it alone owns with the person who gets each. */
export async function organismsAtErasure(storage: Storage, name: string, ghii: string): Promise<{ member_of: number; handed_on: OrganismAtErasure[] }> {
  const erased = new Set([name, ghii]);
  // Both spellings and both records of a membership, as the erasure reads them (leaveOrganismsOf).
  const ids = new Set<string>();
  for (const spelling of erased) {
    for (const m of await storage.listMembershipsByGhii(spelling)) ids.add(m.organismId);
    for (const o of await storage.listOrganisms({ member: spelling })) ids.add(o.id);
  }
  const handedOn: OrganismAtErasure[] = [];
  let memberOf = 0;
  for (const id of ids) {
    const o = await storage.getOrganism(id);
    if (!o) continue;
    memberOf++;
    const owners = organismOwners(o);
    if (!owners.some(n => erased.has(n)) || owners.some(n => !erased.has(n))) continue;
    const next = await nextPersonOf(storage, [...(o.admins ?? []), ...(o.members ?? [])], erased, ghii.slice(name.length + 1));
    handedOn.push({ id: o.id, name: o.name, next_owner: next ?? null });
  }
  return { member_of: memberOf, handed_on: handedOn.sort((a, b) => a.name.localeCompare(b.name)) };
}

/** GET /v1/owners/:name/erasure, for the account holder and the agents of that account. */
export async function erasurePreviewFor(deps: Deps, caller: CallerContext, name: string, sessionId?: string): Promise<Outcome> {
  const { storage, config } = deps;
  if (caller.visitor || caller.anonymous || caller.kind === 'app' || caller.kind === 'ecosystem' || caller.owner !== name) {
    return refuse(403, 'ACCESS_DENIED', 'What deleting an account would do is read by the account holder and their own agents.');
  }
  if (!caller.has('memory:read')) return refuse(403, 'SCOPE_DENIED', 'This needs the permission memory:read.');
  const owner = await storage.getOwner(name);
  if (!owner) return refuse(404, 'NOT_FOUND', `Owner not found: ${name}`);

  const ghii = caller.ownerGhii;
  const principals = await exportPrincipals(storage, name);
  const sizes = principals ? await measureExport(storage, principals) : null;
  const who = await departingIdentities(storage, config.nodeId, name);
  // The export measures the account, its agents and its ecosystem apps; any other identity of it is added.
  let records = sizes?.memories.count ?? 0;
  for (const id of who.identities) {
    if (principals && id !== principals.ghii && !principals.agents.includes(id) && !principals.apps?.includes(id)) records += (await storage.getMemoryTotals(id)).keys;
  }
  const inPlaces = await placeRowsOf(deps, who);
  const organisms = await organismsAtErasure(storage, name, ghii);
  const job = await readExportJob(storage, ghii);
  const confirm = await confirmationFor(deps, caller, sessionId, name);
  const onlyOperator = isOperatorAccount(owner)
    && (await listOperatorGhiis(storage, config)).every(g => g === ghii);

  return {
    ok: true,
    data: {
      owner: name,
      immediate: true,
      goes: {
        memory_records: Math.max(0, records - await countRowsThatStay(deps, inPlaces)),
        files: (sizes?.files.count ?? 0) + (sizes?.files_own_store.count ?? 0),
        agents: withoutAnchors(await loadOwnerAgents(storage, name)).length,
        organism_memberships: organisms.member_of,
        what: 'The account and its sign-in, every agent, their records and files, consents, memberships, schedules, connections, keys and secrets. There is no bin and no waiting time: nobody can bring them back.',
      },
      apps: await erasurePlanOf(deps, ghii),
      legal_records: config.appLegalRecords,
      organisms_handed_on: organisms.handed_on,
      stays: {
        places: await countPlaceContent(deps, who, inPlaces),
        places_what: 'What this account wrote into the workspaces of shared places stays there, with "former member" in place of the name, and so do the files it uses, which goes.files still counts. Delete beforehand what should go.',
        other: config.protectAccountNames ? [...ERASURE_STAYS, NAME_STAYS] : ERASURE_STAYS,
      },
      export: job ? { state: job.state, ...(job.finished_at ? { finished_at: job.finished_at } : {}), ...(job.expires_at ? { expires_at: job.expires_at } : {}) } : null,
      only_operator: onlyOperator,
      confirm: {
        ...confirm,
        ...(confirm.with === 'recent_sign_in' ? { within_minutes: RECENT_SIGN_IN_MINUTES } : {}),
      },
      page: `${config.baseUrl.replace(/\/+$/, '')}/v1/profile?tab=dataWallet&section=dw-delete`,
    },
  };
}
