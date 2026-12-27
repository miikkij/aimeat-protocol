/**
 * @file src/services/design-book/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Design Book (TARGET-074 phase 5): the shared, living library of proven parts —
 *   arrangements and starting shapes that anyone's AI proposes, the bench proves, a human
 *   publishes, and every later build adopts by address instead of re-inventing. The second AEB
 *   measurement is the reason this exists: the same brief produced a look score of 8 or 4
 *   depending on which choices one builder happened to make, and the Book turns a good choice
 *   into an address every build gets.
 *
 *   A PART IS A MEMORY RECORD, NOT A TABLE ROW: `atelier.book.part.<id>` under the NODE'S OWN
 *   SYSTEM IDENTITY (`system@{nodeId}`, the compliance-register pattern), public once published,
 *   `trackable: true` — so the evolution timeline (versions, diffs, restore) is the same free
 *   machinery every stored layout already has, and the record is self-describing
 *   (`spec: 'aimeat.designbook.part/v1'`). The system identity is not an account anyone can hold
 *   a token for, so THE ONLY WAY IN IS THROUGH THIS SERVICE'S BENCH: no owner, app grant or
 *   delegated agent can forge a part — or its `published` status — with a direct memory write.
 *   Who proposed it is a FIELD (`proposed_by` + `proposed_by_owner`), not the storage address.
 *   Usage lives in a SEPARATE untracked record (`atelier.book.usage.<id>`), because an adopt is
 *   not an edit and must not pollute the part's history.
 *
 *   THE EARNED PATH: propose (anyone, agents included) → the bench runs AT PROPOSE TIME
 *   (validate.ts, the same validator every adopt runs) → the record lands as `proposed` → the
 *   NODE OPERATOR publishes. The proposer may keep editing their own part (re-benched every
 *   time) and may retire it; only the operator flips anything else. A part id is claimed
 *   node-wide on first proposal: the address must answer the same part for everyone.
 *
 *   ONE CAPABILITY, ONE IMPLEMENTATION: REST routes and the node MCP call this class; the
 *   connector and CLI doors proxy the routes. Adoption WRITES THROUGH AppUiService — the same
 *   validated, versioned, provenance-stamped path every layout write takes.
 * @structure DesignBookService — propose() · get() · storedPart() · list() · adopt() · setStatus() · partKey() · noticeKey()
 * @usage
 *   const book = new DesignBookService(storage, config);
 *   const out = await book.propose(callerGaii, raw, provenance);
 * @version-history
 *   2026-12-27 — map() names the account behind a part that is not the node's, and reads the node's own
 *     parts before the limit of 200, which newer parts of the accounts could fill (security review portion 84).
 *   2026-12-26 — propose() and setStatus() write on the version that was read and decide the holder,
 *     retired and the status again on a record changed meanwhile. A proposal keeps the status only of a
 *     part the whole node read: a kit kept to its owner went out published under a new kind.
 *     setStatus() takes `onlyFrom`, for adopt() and the aging job (security review portion 84).
 *   2026-12-26 — A part its caller may not know of answers as a missing one everywhere: setStatus() and
 *     delete() answered 403, and get() had a sentence of its own for a missing id (noSuchPart;
 *     consumer accounts phase 3).
 *   2026-12-26 — propose() refuses a part past the ceiling of one account, list() asks partShownTo, which
 *     the public discovery asks too, and a limit that is not a number gives the default page (shelf.ts;
 *     security review portion 63, F-b6e0e6c5a2 and L1).
 *   2026-12-15 — propose(), get(), list() and adopt() hand the caller's principal to kitReadable and
 *     kitPublishing, so an agent an organism does not admit reads, lists, takes and proposes no kit for
 *     that organism (security review M15, F-eb86ccc3b2).
 *   v1.17.0 — 2026-12-04 — ADDITIVE: keep() ends its `next` with the offer of a harvest reading,
 *     because the owner saying an app turned out well is the moment a Cultivar part can be
 *     harvested from it (design-book/atelier-cultivar.ts).
 *   v1.16.0 — 2026-12-03 — list() rows and get() carry `preview_unavailable` ({ code, why }) for a
 *     grown genre whose preview cannot be shown (grown-genre.ts grownGenrePreviewGap): the gallery
 *     framed the preview route's 404 JSON for a genre whose app was parked or closed for forking.
 *   v1.15.0 — 2026-11-19 — grownGenre(), grownGenres() and map() take the reader, and list() and get()
 *     leave out a grown genre whose app's audience does not admit the reader (grown-genre.ts
 *     genreAudienceAdmits): an app opened to one organism offered its source to every builder on the
 *     node (feature audit 2026-11-19, 1.2).
 *   2026-11-04 — No single-key delete for a storage without deleteMemorySubtree: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.14.1 — 2026-10-30 — A kit's list row says its reach (and organism), for the gallery's chips.
 *   v1.14.0 — 2026-10-30 — The KIT kind (kit.ts): get, list, adopt and recordUse answer a kit narrower
 *     than the node only inside its reach (a reader outside it meets a missing part), its record is
 *     stored private, its status follows its reach, and adopt answers what to build with and writes
 *     nothing. list() takes the reader. componentPublishing moved to propose-checks.ts (pure extraction).
 *   v1.13.1 — 2026-10-30 — list() returns the newest parts first, so the 23 seeded ornaments cannot
 *     push a fresh proposal off the default page on a provider whose storage order puts it last.
 *   v1.13.0 — 2026-10-29 — The ORNAMENT kind (ornament.ts): adopt() answers the line that puts the
 *     figure on an element, writes nothing and counts the take.
 *   v1.12.1 — 2026-10-19 — countUse() counts on the usage record's version (record-cas.ts) (check:atomic-writes).
 *   v1.12.0 — 2026-10-19 — The AVATAR kind (avatar.ts): adopt() answers the SVG and writes nothing,
 *     as for a component. proposeChecksFor moved to propose-checks.ts (pure extraction, 800 lines).
 *   v1.11.0 — 2026-10-17 — A part in proposal is stored for signed-in members, published parts public (V0.4).
 *   v1.10.2 — 2026-10-08 — setStatus() keeps the part's provenance record when it rewrites the part
 *     with its new status. setMemory writes the column whole, so leaving it out erased the record of
 *     who wrote the part, and the gallery label went with it (aiprov E2).
 *   v1.10.1 — 2026-09-26 — PART_KEY_PREFIX is defined in utils/own-door-keys.ts, beside the refusal the
 *     generic memory doors give for a part, and exported from here as before.
 *   v1.10.0 — 2026-09-26 — A COMPONENT is benched again when it is read (component.ts componentBench):
 *     get() answers `bench`, and a component that no longer passes keeps its markup and stylesheet
 *     from every reader but its proposer; list(), and so the search and the map, leave it out, and
 *     only the aging round asks for it too. storedPart() is the part as stored, for the node's own
 *     renderers. delete() takes the part's notice record with it (component-notice.ts). keep()
 *     says a component's markup closes every element it opens and a nested rule starts with "&".
 *   v1.9.1 — 2026-09-26 — adopt() and keep() take the caller's account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.9.0 — 2026-09-20 — A genre may grow out of an app (grown-genre.ts): propose answers whether
 *     it earned the shelf, the map lists the ones whose app still stands, and grownGenre() is what
 *     the template doors and the preview ask.
 *   v1.8.0 — 2026-09-20 — The COMPONENT kind. Taking one answers its snippet and writes nothing,
 *     before the taker's app exists. A proposal is PUBLISHED BY ITSELF on three things together:
 *     the bench, its builder judging it general, and the owner's word about the app it came from
 *     (componentPublishing). Nothing here takes a part down; that stays the operator's.
 *   v1.7.0 — 2026-09-20 — The reasons (reasons.ts): get() answers what builders wrote about a part,
 *     keep() is the owner saying an app turned out well, reasonsQueue() is what the Book should
 *     grow next. A count says an AI favoured a part; only a kept app says somebody was satisfied.
 *   v1.6.0 — 2026-09-20 — recordUse(): a published app that names the parts it was built from is
 *     counted, once per app (app-book-parts.ts). The usage record remembers which apps.
 *   v1.5.0 — 2026-09-19 — map(): the published shelf as one page of text (map.ts). Three measured
 *     builds searched the Book in none of them, because a search serves a builder that already
 *     knows what the Book holds.
 *   v1.4.0 — 2026-09-05 — The EFFECT kind (wish-atelier-post-process-effects, stage 5): the
 *     propose bench is named effect-valid (no words sit under a hero band, a figure or the
 *     layer, so the matrix runs at the write that lands it on words); adopt MERGES the effect
 *     onto the first block of the component it names, or as a pass on the arrangement's ambient
 *     (the newest two kept), and refuses with words when there is no such block or no layer.
 *   v1.3.0 — 2026-09-05 — The AMBIENT kind in the lifecycle (wish-atelier-ambient-visuals):
 *     propose stamps ambient-valid and contrast-matrix (plus tokens-valid when a sheet rides
 *     along); adopt MERGES the layer as the arrangement's `ambient` and its tokens, never its
 *     look — an ambient is seasoning, and a background that repainted the whole app on adopt
 *     would be the surprise the merge rule exists to prevent — and the no-arrangement refusal
 *     names the way an app carries one in its own code. The bench's viewport rows carry the
 *     layer counts, and a list row says when it was published.
 *   v1.2.0 — 2026-08-29 — Retired parts leave every default listing: dead is invisible, and
 *     only an explicit ?status=retired asks for the graveyard.
 *   v1.1.0 — 2026-08-28 — The new kinds land in the lifecycle: propose stamps the checks the
 *     kind's own bench ran (tokens-valid / contrast-matrix / style-valid), and adopt() MERGES a
 *     look, motion recipe or illustration style into the app's existing arrangement (refusing
 *     with words when there is none) instead of replacing it — the whole-layout replace stays
 *     the layout/fill behaviour.
 *   v1.0.0 — 2026-08-28 — Initial (TARGET-074 phase 5, slice 1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { resolveAppOwnerScope } from '../app-rights/owner-scope.js';
import { systemGhiiFor } from '../compliance-record/register.js';
import { updateMemoryRecord, UNCHANGED, casPause, CAS_ATTEMPTS } from '../record-cas.js';
import { provenanceForWrite } from '../ai-provenance/provenance.js';
import { AppUiService, type WriteProvenance } from '../app-ui-service/ui-service.js';
import {
  DesignBookError, validatePartInput, PART_STATUSES,
  type PartInput, type PartKind, type PartStatus,
} from './validate.js';
import { POST_MAX } from '../../data/atelier-effects.js';
import { getAppTemplateIndex } from '../../data/app-templates.js';
import { buildDesignBookMap } from './map.js';
import { DesignBookReasons } from '../design-book-record/reasons.js';
import { componentAsRead, componentBench, componentSnippet, type ComponentBenchRead, type ComponentBody } from './component.js';
import { assertShelfRoom, genreShownTo, partShownTo, proposedByFirst, shelfReaderOf } from './shelf.js';
import { genreReaderOf, grownGenrePage, grownGenrePreviewGap, grownGenrePublishing, isGrownGenreBody, type GrownGenrePage, type GenreReader, type PreviewUnavailable } from './grown-genre.js';
import { componentPublishing, kitPublishing, proposeChecksFor } from './internal/propose-checks.js';
import { ornamentSnippet, type OrnamentBody } from './internal/ornament.js';
import { kitReach, kitReadable, kitSnippet, kitStatusOnPropose, kitVisibility, type KitBody } from './kit.js';
import { avatarPartSnippet, type AvatarBody } from './internal/avatar.js';
// Where a part is stored lives beside what a generic memory door answers for one (utils/own-door-keys.ts).
import { DESIGN_BOOK_PART_PREFIX as PART_KEY_PREFIX } from '../../utils/own-door-keys.js';
import { CULTIVAR_HARVEST_OFFER_AFTER_KEEP } from './atelier-cultivar.js';

export { PART_KEY_PREFIX };
export const USAGE_KEY_PREFIX = 'atelier.book.usage.';
/** Which stored body of a component its proposer was told no longer passes (component-notice.ts). */
export const NOTICE_KEY_PREFIX = 'atelier.book.notice.';
/** How many apps a usage record remembers, so a republish is not counted as a new use. */
const USAGE_APPS_KEPT = 200;
export const PART_KEY_RE = /^atelier\.book\.part\.[a-z0-9][a-z0-9-]{2,60}$/;

export function partKey(id: string): string { return `${PART_KEY_PREFIX}${id}`; }
function usageKey(id: string): string { return `${USAGE_KEY_PREFIX}${id}`; }
export function noticeKey(id: string): string { return `${NOTICE_KEY_PREFIX}${id}`; }

/** The one answer for an id the Book does not hold, and for a part its reader may not know of. */
export const noSuchPart = (id: string): DesignBookError => new DesignBookError('NOT_FOUND',
  `No Design Book part "${id}". List what exists with the search: the Book only answers for addresses it holds.`, 404);


/** The stored record value — self-describing, per the memory-contracts rule. */
export interface DesignBookPart {
  spec: 'aimeat.designbook.part/v1';
  id: string;
  kind: PartKind;
  title: string;
  summary: string;
  body: Record<string, unknown>;
  tags: string[];
  status: PartStatus;
  proposed_by: string;
  /** The proposer's owner GHII — the identity the ownership rules compare against. */
  proposed_by_owner: string;
  bench: {
    checks: string[];
    passed_at: string;
    /** The automated guarantee bench's last browser run (design-book/bench.ts), when one ran. */
    browser?: {
      ran: boolean; passed?: boolean; reason?: string; at: string;
      viewports?: Array<{
        viewport: string; overflow_px: number; units_rendered: number; controls_below_touch_min: number;
        ambient_layers?: number; ambient_painted?: number; fx_applied?: number; fx_running?: number;
        ornaments_drawn?: number;
      }>;
    };
  };
  created_at: string;
  updated_at: string;
  published_at?: string;
}

export interface PartSummaryRow {
  id: string; kind: PartKind; title: string; summary: string; tags: string[];
  status: PartStatus; proposed_by: string; updated_at: string; version: number;
  usage: number;
  /** A kit only: who reads it (kit.ts), and the organism when that is its reach, so a gallery can say so. */
  reach?: 'own' | 'organism' | 'node'; organism?: string;
  /** When it was last published — so a gallery can say "new this week" from the truth. */
  published_at?: string;
  /** A grown genre whose preview cannot be shown: the condition that fails and why. */
  preview_unavailable?: PreviewUnavailable;
}

/** A genre that grew out of an app and still stands, with the page a fork starts from. */
interface GrownGenreRow { id: string; title: string; summary: string; proposed_by: string; page: GrownGenrePage }

export class DesignBookService {
  constructor(private storage: Storage, private config: AimeatConfig) {}

  /** The caller's owner GHII — where their proposals live. The REST door hands in a resolved
   *  identity, which for an owner session is ALREADY the GHII (no `#`); only an agent-shaped
   *  principal needs resolving to the owner it acts for. */
  private async ownerOf(caller: string): Promise<string> {
    const owner = await this.ownerOrNull(caller);
    if (!owner) throw new DesignBookError('BAD_IDENTITY', 'Failed to parse the caller identity.', 401);
    return owner;
  }

  /** The same owner GHII, or null for an identity that does not parse. */
  private async ownerOrNull(caller: string): Promise<string | null> {
    if (!caller.includes('#')) return caller;
    return (await resolveAppOwnerScope(this.storage, this.config, caller))?.ownerGhii ?? null;
  }

  /** The Book's single home: the node's own system identity, which no token can act as. */
  private bookOwner(): string {
    return systemGhiiFor(this.config.nodeId);
  }

  /** The one record holding this id — the id is a NODE-WIDE address in the system namespace. */
  private async findRecord(id: string): Promise<MemoryRecord | null> {
    return this.storage.getMemory(this.bookOwner(), partKey(id));
  }

  private parsePart(record: MemoryRecord): DesignBookPart {
    try {
      const v = typeof record.value === 'string' ? JSON.parse(record.value) : record.value;
      return v as DesignBookPart;
    } catch {
      throw new DesignBookError('PART_UNREADABLE',
        'The stored part is not readable JSON. The proposer can overwrite it with a fresh proposal.', 422);
    }
  }

  private async usageOf(id: string): Promise<number> {
    const rec = await this.storage.getMemory(this.bookOwner(), usageKey(id));
    if (!rec) return 0;
    const v = typeof rec.value === 'string' ? JSON.parse(rec.value) : rec.value;
    return typeof (v as { count?: number }).count === 'number' ? (v as { count: number }).count : 0;
  }

  /**
   * Propose a part, or update your own. The bench runs first; a body the validator refuses never
   * lands. A fresh id lands as `proposed`; re-proposing your own part keeps its status when the
   * whole node read it already (a minor flows to every adopter's NEXT adopt) — someone else's id
   * is refused with its owner named.
   */
  async propose(
    callerGaii: string, raw: unknown, provenance: WriteProvenance,
  ): Promise<{ id: string; status: PartStatus; version: number; replaced_version: number | null; publishing?: { earned: boolean; why: string } }> {
    const input: PartInput = validatePartInput(raw);
    const ownerGhii = await this.ownerOf(callerGaii);
    const grown = input.kind === 'genre' && isGrownGenreBody(input.body) ? input.body : null;
    if (grown) {
      // Its id is the name a fork writes into its own head, so it reads like every genre's, and it
      // may not shadow a page the node ships: the template doors answer the shipped one first.
      if (!input.id.startsWith('genre-')) {
        throw new DesignBookError('BODY_INVALID', `A genre's id starts with "genre-" (a fork names it in its head as its aimeat-register). Propose it as "genre-${input.id}".`, 422);
      }
      if (getAppTemplateIndex().some(t => t.id === input.id)) {
        throw new DesignBookError('ID_TAKEN', `"${input.id}" is a genre this node ships. Pick a name of its own.`, 409);
      }
    }
    const publishing = input.kind === 'component' ? await componentPublishing(this.storage, this.config, ownerGhii, input.body as unknown as ComponentBody)
      : input.kind === 'kit' ? await kitPublishing(this.storage, this.config, ownerGhii, input.body as unknown as KitBody, (g) => this.grownGenre(g, callerGaii), callerGaii)
        : grown ? await grownGenrePublishing(this.storage, this.config, ownerGhii, grown) : undefined;

    // Written on the version that was read: who holds the id, whether it is retired and the status it
    // keeps are decided again on the record another write stored meanwhile (record-cas.ts).
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      if (attempt) await casPause(attempt - 1);
      const out = await this.storeProposal(callerGaii, ownerGhii, input, provenance, !!publishing?.earned);
      if (out) return { ...out, ...(publishing ? { publishing } : {}) };
    }
    throw new DesignBookError('CONFLICT', `"${input.id}" is being changed by somebody else right now. Read it again, then propose.`, 409);
  }

  /**
   * True when everybody on the node reads the part already: any part but a kit kept to its owner or an
   * organism, and a genre grown out of an app only when that app is open to everybody, unless the
   * proposal is still a grown genre, whose page keeps following its app's audience.
   */
  private async nodeReadsAlready(prev: DesignBookPart, input: PartInput): Promise<boolean> {
    if (kitReach(prev) !== 'node') return false;
    if (input.kind === 'genre' && isGrownGenreBody(input.body)) return true;
    return genreShownTo(this.storage, this.config, prev, null);
  }

  /** One try at storing a proposal, on the record read here; null when another write got in between. */
  private async storeProposal(
    callerGaii: string, ownerGhii: string, input: PartInput, provenance: WriteProvenance, earned: boolean,
  ): Promise<{ id: string; status: PartStatus; version: number; replaced_version: number | null } | null> {
    const existing = await this.findRecord(input.id);
    const prev = existing ? this.parsePart(existing) : null;
    if (prev && prev.proposed_by_owner !== ownerGhii) {
      // Whose a kit narrower than the node is stays inside its reach.
      const whose = (await kitReadable(this.storage, this.config.nodeId, prev, ownerGhii, callerGaii)) ? ` proposed by ${prev.proposed_by_owner}` : '';
      throw new DesignBookError('ID_TAKEN',
        `The id "${input.id}" is already a part${whose}. A part id is a node-wide address — pick another.`, 409);
    }
    if (prev && prev.status === 'retired') {
      throw new DesignBookError('PART_RETIRED',
        `"${input.id}" is retired. A retired address stays retired — propose under a new id.`, 409);
    }

    const now = new Date().toISOString();
    // What the part keeps of its place on the shelf. A kit's status follows its reach (kit.ts); any
    // other part keeps its own only when everybody read it already, and is otherwise a new part here.
    const kept = prev && (input.kind === 'kit' || await this.nodeReadsAlready(prev, input)) ? prev : null;
    const publishedAt = kept?.published_at ?? (earned ? now : undefined);
    const part: DesignBookPart = {
      spec: 'aimeat.designbook.part/v1',
      id: input.id,
      kind: input.kind,
      title: input.title,
      summary: input.summary,
      body: input.body as unknown as Record<string, unknown>,
      tags: input.tags,
      // A component that earned it goes straight to the shelf; nothing here ever takes a part
      // DOWN from published, which stays the operator's call.
      status: input.kind === 'kit' ? kitStatusOnPropose(input.body as unknown as KitBody, prev, earned)
        : kept?.status === 'published' || kept?.status === 'aging' ? kept.status : (earned ? 'published' : 'proposed'),
      proposed_by: provenance.principal,
      proposed_by_owner: ownerGhii,
      bench: { checks: proposeChecksFor(input), passed_at: now },
      created_at: prev?.created_at ?? now,
      updated_at: now,
      ...(publishedAt ? { published_at: publishedAt } : {}),
    };
    const value = JSON.stringify(part);
    // The parts the node ships have no ceiling: only the node writes under its own identity.
    if (ownerGhii !== this.bookOwner()) {
      assertShelfRoom(await this.storage.listMemory(this.bookOwner(), { prefix: PART_KEY_PREFIX }), ownerGhii, partKey(input.id), value);
    }

    // Titles and summaries are text people read in the gallery: stamped like every other write.
    const aiProvenanceId = await provenanceForWrite(this.storage, {
      principal: provenance.principal,
      content: value,
      declaredId: provenance.declaredId,
      declared: provenance.declared,
      pipeline: 'design-book.propose',
      surface: { visibility: 'public', humanAudience: true },
      labelPolicy: this.config.aiLabelPublic,
      nodeId: this.config.nodeId,
      baseUrl: this.config.baseUrl,
      enabled: this.config.aiProvenance,
    });

    const record: MemoryRecord = {
      key: partKey(input.id),
      ownerGaii: this.bookOwner(),
      value,
      visibility: kitVisibility(part),
      tags: ['designbook', `kind:${part.kind}`, `status:${part.status}`],
      ttlHours: null,
      version: existing ? existing.version + 1 : 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      trackable: true,
      ...(aiProvenanceId ? { aiProvenanceId } : {}),
    };
    const written = existing ? await this.storage.setMemoryIfVersion(record, existing.version) : await this.storage.createMemoryIfAbsent(record);
    return written ? { id: input.id, status: part.status, version: record.version, replaced_version: existing?.version ?? null } : null;
  }

  /** The stored record version of one part, or null when the address is empty — the seeding
   *  probe, so the boot seeder never overrules an operator's Book. */
  async getRecordVersion(id: string): Promise<number | null> {
    const record = await this.findRecord(id);
    return record ? record.version : null;
  }

  /**
   * One part, whole, with its usage count and what builders wrote about it: `taken` is how often
   * a builder reached for it, `kept` how many of those apps an owner was satisfied with, and the
   * rows carry the reasons, the ones for passing it over included.
   *
   * A COMPONENT is benched again (component.ts componentBench) and answers `bench`. One that no
   * longer passes keeps its markup and its stylesheet from every `reader` but its proposer (the
   * proposer's owner, or an agent acting for them), who needs them to fix it. A reader with no
   * session is null, which is also what a caller that names nobody gets.
   */
  async get(id: string, reader: string | null = null): Promise<{
    part: DesignBookPart; version: number; usage: number; owner: string;
    reasons: Awaited<ReturnType<DesignBookReasons['forPart']>>;
    bench?: ComponentBenchRead;
    preview_unavailable?: PreviewUnavailable;
  }> {
    const record = await this.findRecord(id);
    if (!record) throw noSuchPart(id);
    let part = this.parsePart(record);
    // A kit narrower than the node answers only inside its reach, and like a missing part outside it.
    if (!(await kitReadable(this.storage, this.config.nodeId, part, reader === null ? null : await this.ownerOrNull(reader), reader))) throw noSuchPart(id);
    // A genre that grew out of an app opened to some people only answers to those people.
    const genreReader = await genreReaderOf(this.storage, this.config, reader);
    if (!(await genreShownTo(this.storage, this.config, part, genreReader))) throw noSuchPart(id);
    const gap = await this.previewGap(part, genreReader);
    let bench: ComponentBenchRead | undefined;
    if (part.kind === 'component') {
      const now = componentBench(part.body);
      const proposer = !now.passes && reader !== null && (await this.ownerOrNull(reader)) === part.proposed_by_owner;
      const read = componentAsRead(part.body, now, proposer);
      part = { ...part, body: read.body };
      bench = read.bench;
    }
    return {
      part, version: record.version, usage: await this.usageOf(id), owner: part.proposed_by_owner,
      reasons: await new DesignBookReasons(this.storage, this.config).forPart(id),
      ...(bench ? { bench } : {}),
      ...(gap ? { preview_unavailable: gap } : {}),
    };
  }

  /**
   * The part exactly as stored, for the node's own renderers (the preview and the browser bench),
   * which bench a component again before they show any of it. A reader is answered by get().
   */
  async storedPart(id: string): Promise<DesignBookPart> {
    const record = await this.findRecord(id);
    if (!record) throw noSuchPart(id);
    return this.parsePart(record);
  }

  /** Whether this signed-in caller may know of the part: a kit inside its reach, a grown genre whose app admits them, and every other part. */
  private async knownTo(part: DesignBookPart, ownerGhii: string, caller: string): Promise<boolean> {
    return await kitReadable(this.storage, this.config.nodeId, part, ownerGhii, caller)
      && await genreShownTo(this.storage, this.config, part, await genreReaderOf(this.storage, this.config, caller));
  }

  /**
   * The catalogue view: public parts, filtered in memory (the Book is a bounded, curated set). A
   * component that no longer passes the bench is left out, because nobody can take it; the aging
   * round alone asks for it too (`withFailing`), so it fades like any part nobody takes. A kit
   * narrower than the node is listed only to a `reader` inside its reach, and to the aging round.
   * `nodeFirst` puts the node's own parts before the others, so the limit leaves out none of them.
   */
  async list(
    filters: { kind?: string; status?: string; q?: string; limit?: number } = {},
    { withFailing = false, reader = null, nodeFirst = false }: { withFailing?: boolean; reader?: string | null; nodeFirst?: boolean } = {},
  ): Promise<PartSummaryRow[]> {
    // A limit that is not a number is no limit asked for, so the default page answers.
    const limit = Math.min(Math.max(Number.isFinite(filters.limit) ? filters.limit! : 50, 1), 200);
    const shelfReader = await shelfReaderOf(this.storage, this.config, reader);
    // Newest first, before the limit: the seeded shelf alone is past the default page, and
    // storage order differs per provider, so a part just proposed could fall off the first page.
    const items = (await this.storage.listMemory(this.bookOwner(), { prefix: PART_KEY_PREFIX, tags: ['designbook'] }))
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
    const rows: PartSummaryRow[] = [];
    for (const record of nodeFirst ? proposedByFirst(items, this.bookOwner()) : items) {
      if (!PART_KEY_RE.test(record.key)) continue;
      let part: DesignBookPart;
      // eslint-disable-next-line aimeat/no-silent-catch -- an unreadable part is excluded from the browse; reading it directly answers with the worded 422
      try { part = this.parsePart(record); } catch { continue; }
      if (filters.kind && part.kind !== filters.kind) continue;
      if (filters.status && part.status !== filters.status) continue;
      // A retired part is DEAD: nothing adopts it and no browse should show it. It survives
      // only so its address cannot be re-proposed. It appears in a listing only when asked
      // for by name (?status=retired) — the developer met his own retirees in the gallery,
      // which is exactly the shelf litter this line removes.
      if (!filters.status && part.status === 'retired') continue;
      if (filters.q) {
        const q = filters.q.toLowerCase();
        const hay = `${part.id} ${part.title} ${part.summary} ${part.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      if (!withFailing && !(await partShownTo(this.storage, this.config, part, shelfReader))) continue;
      const gap = withFailing ? null : await this.previewGap(part, shelfReader.genre);
      rows.push({
        id: part.id, kind: part.kind, title: part.title, summary: part.summary, tags: part.tags,
        status: part.status, proposed_by: part.proposed_by, updated_at: part.updated_at,
        version: record.version,
        usage: await this.usageOf(part.id),
        ...(part.kind === 'kit' ? { reach: kitReach(part), ...((part.body as unknown as KitBody).organism ? { organism: (part.body as unknown as KitBody).organism } : {}) } : {}),
        ...(part.published_at ? { published_at: part.published_at } : {}),
        ...(gap ? { preview_unavailable: gap } : {}),
      });
      if (rows.length >= limit) break;
    }
    return rows;
  }

  /**
   * The published shelf as ONE page of text: every part on a line, grouped by kind. What a
   * builder reads before it composes anything, and what a search with no word answers (map.ts).
   */
  async map(reader: string | null = null): Promise<{ map: string; count: number }> {
    const shelf = await this.list({ status: 'published', limit: 200 }, { nodeFirst: true });
    // Whose words a line holds: the account, for a part its agent proposed too.
    const by = (row: { proposed_by: string }) => (row.proposed_by === this.bookOwner() ? {} : { by: localAccountName(row.proposed_by) });
    // THE GENRES COME FROM THE SERVED TEMPLATES, which is what a fork reads. A genre part in the
    // Book only names a template, and the shelf lags the templates: production held 19 of 23 on
    // 2026-09-19 and a fresh node holds none, so a map of the shelf alone hid genres that fork.
    const genres = getAppTemplateIndex().filter(t => t.kind === 'genre');
    // AND THE ONES THAT GREW OUT OF AN APP, while the app still stands (grown-genre.ts).
    // Only the ones whose app's audience admits this reader (grown-genre.ts genreAudienceAdmits).
    const grown = await this.grownGenres(reader);
    const rows = [
      ...genres.map(g => ({ id: g.id, kind: 'genre', summary: g.description })),
      ...grown.map(g => ({ id: g.id, kind: 'genre', summary: g.summary, ...by(g) })),
      ...shelf.filter(r => r.kind !== 'genre').map(r => ({ id: r.id, kind: r.kind, summary: r.summary, ...by(r) })),
    ];
    const map = buildDesignBookMap(rows, {
      baseUrl: this.config.baseUrl,
      light: new Map([
        ...genres.map(g => [g.id, g.light === 'follows' ? 'follows' as const : 'fixed' as const] as const),
        ...grown.map(g => [g.id, g.page.light] as const),
      ]),
    });
    return { map, count: rows.length };
  }

  /**
   * Every published genre that grew out of an app and still stands for `reader` (the caller's
   * identity, null signed out), with the page a fork starts from.
   */
  async grownGenres(reader: string | null): Promise<GrownGenreRow[]> {
    const out: GrownGenreRow[] = [];
    const asker = await genreReaderOf(this.storage, this.config, reader);
    for (const row of await this.list({ kind: 'genre', status: 'published', limit: 200 }, { reader })) {
      const found = await this.grownGenreFor(row.id, asker);
      if (found) out.push(found);
    }
    return out;
  }

  /**
   * One genre that grew out of an app, or null: no such part, a genre the node ships, a part not
   * on the shelf, an app that no longer stands, or an app whose audience does not admit `reader`.
   * What the template doors and the preview ask.
   */
  async grownGenre(id: string, reader: string | null): Promise<GrownGenreRow | null> {
    return this.grownGenreFor(id, await genreReaderOf(this.storage, this.config, reader));
  }

  private async grownGenreFor(id: string, reader: GenreReader): Promise<GrownGenreRow | null> {
    const record = await this.findRecord(id);
    if (!record) return null;
    const part = this.parsePart(record);
    if (part.kind !== 'genre' || !isGrownGenreBody(part.body)) return null;
    if (part.status !== 'published' && part.status !== 'aging') return null;
    const page = await grownGenrePage(this.storage, this.config, part.proposed_by_owner, part.body, reader);
    return page ? { id: part.id, title: part.title, summary: part.summary, proposed_by: part.proposed_by, page } : null;
  }

  /** Why a grown genre's preview shows nothing for this reader; null for one that stands and every other part. */
  private async previewGap(part: DesignBookPart, reader: GenreReader): Promise<PreviewUnavailable | null> {
    if (part.kind !== 'genre' || !isGrownGenreBody(part.body)) return null;
    return grownGenrePreviewGap(this.storage, this.config, part.proposed_by_owner, part.body, reader);
  }

  /**
   * Adopt one part into one of the CALLER'S apps: the part's body becomes the app's stored
   * layout, through the same validated, versioned write every layout takes. Published parts are
   * adoptable by anyone; a proposed part only by its own proposer (testing your own proposal is
   * how it earns publishing).
   */
  async adopt(
    callerGaii: string, id: string, filename: string, provenance: WriteProvenance,
  ): Promise<{
    id: string; filename: string; version: number; replaced_version: number | null; kind: PartKind;
    /** A component only: the markup, the stylesheet and how to wire them. */
    snippet?: ReturnType<typeof componentSnippet>;
    /** An avatar only: the SVG and how to make it the agent's own. */
    avatar?: ReturnType<typeof avatarPartSnippet>;
    /** An ornament only: the one line that puts it on an element. */
    ornament?: ReturnType<typeof ornamentSnippet>;
    /** A kit only: what to fork, what to put in the head, and the lines to call. */
    kit?: ReturnType<typeof kitSnippet>;
  }> {
    const record = await this.findRecord(id);
    if (!record) throw noSuchPart(id);
    const part = this.parsePart(record);
    const ownerGhii = await this.ownerOf(callerGaii);
    if (!(await this.knownTo(part, ownerGhii, callerGaii))) throw noSuchPart(id);
    if (part.status !== 'published' && part.status !== 'aging' && part.proposed_by_owner !== ownerGhii) {
      throw new DesignBookError('NOT_PUBLISHED',
        `"${id}" is ${part.status}, and only its proposer can adopt it before it is published. The published catalogue is what everyone builds from.`, 403);
    }

    // A COMPONENT is taken BEFORE the app exists: it is two texts to build into the page, and
    // there is no stored arrangement for it to land in. So it needs no published app, writes
    // nothing, and is not counted here: the publish counts it when the page names it in its
    // build notes (`took`), which is also where the builder says why it chose it.
    if (part.kind === 'component') {
      return {
        id, filename, version: record.version, replaced_version: null, kind: part.kind,
        snippet: componentSnippet(part.body as unknown as ComponentBody),
      };
    }
    // An AVATAR belongs to an agent, not to an app: taking one answers the SVG and writes nothing.
    if (part.kind === 'avatar') {
      return { id, filename, version: record.version, replaced_version: null, kind: part.kind, avatar: avatarPartSnippet(part.body as unknown as AvatarBody) };
    }
    // An ORNAMENT lives in the app's own code, on the element the app chooses: like a component it
    // is taken before or after the app exists, writes nothing, and answers the line to call.
    if (part.kind === 'ornament') {
      await this.countUse(id, `${localAccountName(callerGaii)}/${filename}`, true);
      return { id, filename, version: record.version, replaced_version: null, kind: part.kind, ornament: ornamentSnippet(part.body as unknown as OrnamentBody) };
    }
    // A KIT is taken the same way: it lives in the app's own code, so it writes nothing (kit.ts).
    if (part.kind === 'kit') {
      await this.countUse(id, `${localAccountName(callerGaii)}/${filename}`, true);
      if (part.status === 'aging') await this.setStatus(callerGaii, true, id, 'published', 'aging');
      return { id, filename, version: record.version, replaced_version: null, kind: part.kind, kit: kitSnippet(part.body as unknown as KitBody, part.title) };
    }

    const apps = new AppUiService(this.storage, this.config);
    // The caller's OWN app, whichever door they came through: an owner session hands in a GHII
    // (name@node), an agent a GAII (agent#name@node) — the owner name is the account on this node
    // either way (an identity of another node stays whole and finds no app), and the app is looked
    // up under it, never under a client-supplied one.
    const callerOwnerName = localAccountName(callerGaii);
    const app = await this.storage.getAppByOwnerName(callerOwnerName, filename);
    if (!app) {
      throw new DesignBookError('NOT_FOUND',
        `No published app "${filename}" under your owner "${callerOwnerName}". A part is adopted into a published app — publish first, or check the filename.`, 404);
    }
    // A layout or leiska REPLACES the app's arrangement; a look, motion recipe, illustration
    // style or ambient MERGES into the one it already has — those kinds are seasoning, and
    // seasoning with no dish to land on refuses with words. Every path writes through the same
    // validated, versioned, provenance-stamped door, so an adopted accent pair re-proves its
    // matrix here, and an adopted ambient is proven again on the look it lands on.
    // A GENRE is a whole page: taking one home is a FORK of its template, never a merge into a
    // stored arrangement — adopting it would overwrite an app with a scaffold.
    if (part.kind === 'genre') {
      // A genre that grew out of an app is handed over under its own part id.
      const tid = (part.body as { template?: string }).template || part.id;
      throw new DesignBookError('GENRE_IS_FORKED',
        `A genre is forked, not adopted: fetch GET /v1/app-templates/${tid} , swap the words and sources for your app, and publish it as its own file. The Book shows it; the template registry returns it.`, 409);
    }
    let nextLayout: unknown = part.body;
    if (part.kind === 'look' || part.kind === 'motion' || part.kind === 'illustration' || part.kind === 'ambient' || part.kind === 'effect') {
      const current = await apps.read(app.ownerGaii, filename);
      if (!current.layout) {
        throw new DesignBookError('NO_LAYOUT',
          `"${filename}" has no stored arrangement to adopt a ${part.kind} into. Adopt a layout or fill first (or store one with the ui set tool), then adopt it.`
          + (part.kind === 'ambient' ? ' An app with no stored arrangement can still have an ambient in its own code: app({ ambient: "<preset>" }).' : '')
          + (part.kind === 'effect' ? ' An app with no stored arrangement can still use an effect in its own code: AIMEAT.atelier.fx(el, { id }).' : ''), 409);
      }
      if (part.kind === 'illustration') {
        nextLayout = { ...current.layout, imagery: part.body };
      } else if (part.kind === 'effect') {
        // The effect lands where the part says: as a pass on the arrangement's ambient (which
        // must be running one), or on the first block of the target component. No target
        // refuses with words rather than landing somewhere else; the write re-proves it there.
        const body = part.body as { effect: string; params?: Record<string, number | string>; on: 'hero' | 'figure' | 'layer' };
        const spec = { id: body.effect, ...(body.params ? { params: body.params } : {}) };
        if (body.on === 'layer') {
          const layer = current.layout.ambient;
          if (!layer || layer.preset === 'none') {
            throw new DesignBookError('NO_TARGET',
              `"${filename}" runs no ambient, and a pass runs over the layer's own field: adopt an ambient first (the Book's ambients), then this pass.`, 409);
          }
          const rest = (layer.post ?? []).filter((p) => (typeof p === 'string' ? p : p.id) !== body.effect);
          nextLayout = { ...current.layout, ambient: { ...layer, post: [...rest, spec].slice(-POST_MAX) } };
        } else {
          const blocks = current.layout.blocks;
          const idx = blocks.findIndex((b) => b.component === body.on);
          if (idx < 0) {
            throw new DesignBookError('NO_TARGET',
              `"${filename}" has no ${body.on} block for this effect to apply to. Add one (or adopt a layout that has it), then adopt the effect.`, 409);
          }
          nextLayout = { ...current.layout, blocks: blocks.map((b, i) => (i === idx ? { ...b, effect: spec } : b)) };
        }
      } else if (part.kind === 'ambient') {
        // The layer lands as the arrangement's `ambient` and the sheet merges; the part's look
        // says where it was proven and previewed, and never overwrites the app's own.
        const body = part.body as { ambient: string; alpha?: number; speed?: number; tokens?: Record<string, string> };
        nextLayout = {
          ...current.layout,
          ambient: {
            preset: body.ambient,
            ...(body.alpha !== undefined ? { alpha: body.alpha } : {}),
            ...(body.speed !== undefined ? { speed: body.speed } : {}),
          },
          ...(body.tokens && Object.keys(body.tokens).length > 0
            ? { tokens: { ...(current.layout.tokens ?? {}), ...body.tokens } }
            : {}),
        };
      } else {
        const body = part.body as { tokens?: Record<string, string>; look?: string };
        nextLayout = {
          ...current.layout,
          ...(part.kind === 'look' && body.look ? { look: body.look } : {}),
          tokens: { ...(current.layout.tokens ?? {}), ...(body.tokens ?? {}) },
        };
      }
    }
    const out = await apps.write(app.ownerGaii, filename, nextLayout, provenance);

    // Adoption is the heartbeat: an aging part someone still reaches for is not stale — one real
    // use lifts it straight back to published, without an operator round.
    if (part.status === 'aging') {
      await this.setStatus(callerGaii, true, id, 'published', 'aging');
    }

    // The adopt is the usage signal — a read is browsing, an adopt is a build. Untracked on
    // purpose: a counter's history is noise, and it must never pollute the part's own timeline.
    await this.countUse(id, `${callerOwnerName}/${filename}`, true);

    return { id, filename, version: out.version, replaced_version: out.replaced_version, kind: part.kind };
  }

  /**
   * One more use of a part, by one app. The record remembers the apps that used it (the last
   * USAGE_APPS_KEPT), which is what lets a publish that NAMES its parts count each app once
   * however often it is republished. An adopt counts every time, as it always has (`always`).
   */
  private async countUse(id: string, app: string, always: boolean): Promise<boolean> {
    // Counted on the record's version, again on a fresh read after a conflict (record-cas.ts).
    const written = await updateMemoryRecord(this.storage, this.bookOwner(), usageKey(id), (usageRec) => {
      let prev: { count?: number; apps?: string[] };
      // eslint-disable-next-line aimeat/no-silent-catch -- an unreadable counter starts again from zero; it is a counter
      try { prev = (usageRec ? (typeof usageRec.value === 'string' ? JSON.parse(usageRec.value) : usageRec.value) : {}) ?? {}; } catch { prev = {}; }
      const apps = Array.isArray(prev.apps) ? prev.apps.filter(a => typeof a === 'string') : [];
      if (apps.includes(app) && !always) return UNCHANGED;
      return {
        value: JSON.stringify({
          spec: 'aimeat.designbook.usage/v1', id, count: (typeof prev.count === 'number' ? prev.count : 0) + 1,
          last_adopted_at: new Date().toISOString(), apps: [...apps.filter(a => a !== app), app].slice(-USAGE_APPS_KEPT),
        }),
        visibility: 'public', tags: ['designbook', 'usage'], ttlHours: null,
      };
    });
    return written !== null;
  }

  /**
   * THE OWNER SAYS AN APP TURNED OUT WELL (or takes it back). The only moment anything is "kept":
   * a finished build is not one, because an app is often rebuilt before anybody likes it
   * (reasons.ts). Answers with what that version holds, which is what is worth putting into the
   * Book now: the parts it kept using, and what it had to make by hand.
   */
  async keep(callerGaii: string, filename: string, kept: boolean): Promise<{
    app: string; kept: boolean; version: number; took: Array<{ part: string; why: string }>;
    made: Array<{ name: string; what: string; why: string }>; next: string;
  }> {
    const ownerName = localAccountName(callerGaii);
    const app = await this.storage.getAppByOwnerName(ownerName, filename);
    if (!app) throw new DesignBookError('NOT_FOUND', `No published app "${filename}" under your owner "${ownerName}".`, 404);
    const out = await new DesignBookReasons(this.storage, this.config).keep({ ownerGhii: app.ownerGaii, ownerName, filename, kept });
    if (!out || out.version === null) {
      throw new DesignBookError('NO_NOTES',
        `"${filename}" has written down no build notes, so there is nothing to keep yet. A page keeps them in <script type="application/json" id="aimeat-build-notes"> `
        + '(what it took from the Design Book, what it passed over, what it made by hand, each with why) and the next publish stores them.', 409);
    }
    const next = !kept
      ? 'Taken back: this app no longer counts as one its owner was satisfied with.'
      : out.made.length
        ? `This version made ${out.made.length} thing${out.made.length === 1 ? '' : 's'} by hand because the Book had nothing for it: ${out.made.map(m => m.name).join(', ')}. `
          + 'NOW is when they are offered to the next builder, and you do it, in this conversation: for each one, take its markup and its styles out of the app (aimeat_app_get, then read the page) and propose it, '
          + `aimeat_designbook_propose with kind "component" and body { prefix, html, css, use, judgement: { reach, why }, from_app: "${filename}" }. `
          + 'The component has no script (the app that takes it wires the behaviour), every class starts with its prefix, its markup closes every element it opens, a rule nested inside another starts with "&", and every colour is a var(--ak-…) token so it takes the colours of whatever page it goes into. '
          + 'JUDGE EACH ONE HONESTLY: reach "general" when another kind of app would use it (a grid a person ticks), "special" when it belongs to this app alone (a flute fingering chart), with the reason. '
          + 'A general one from this app is published by itself; a special one stays listed and yours. An ARRANGEMENT you composed goes in as kind "fill", its own words turned back into <placeholders>. '
          + 'Tell the owner in a line what was published and what you judged special.'
        : 'Recorded. This version made nothing by hand, so there is nothing new to offer the Book; the parts it took now count as kept.';
    // A PAGE WITH A LOOK OF ITS OWN can become a genre the next builder starts from (grown-genre.ts).
    const genre = kept && out.register?.toLowerCase().startsWith('custom:')
      ? ` THE PAGE ITSELF has a look of its own (${out.register}), so it can be a GENRE the next builder forks. Judge it as honestly as a component: would a different kind of app start from this page ("general"), or is the look this app's own ("special")? `
        + `Propose it, aimeat_designbook_propose with kind "genre", id "genre-<name>" and body { app: { owner: "${ownerName}", filename: "${filename}" }, judgement: { reach, why } }. `
        + 'A general one is published by itself ONLY IF THE OWNER HAS OPENED THE APP FOR FORKING, because a genre gives the page\'s whole source to every builder on this node. That is theirs to allow and never yours: '
        + 'ask them in one plain sentence whether other people\'s AIs may start from this page, and if they say yes they turn forking on for the app. The answer to the propose says what is still missing.'
      : '';
    // The owner's word is also when a harvest reading is offered (design-book/atelier-cultivar.ts).
    return { app: out.app, kept: out.kept, version: out.version, took: out.took, made: out.made, next: next + genre + (kept ? CULTIVAR_HARVEST_OFFER_AFTER_KEEP : '') };
  }

  /** What builders wrote down about the Book, turned into what it should become next (reasons.ts). */
  async reasonsQueue(): Promise<Awaited<ReturnType<DesignBookReasons['queue']>>> {
    return new DesignBookReasons(this.storage, this.config).queue();
  }

  /**
   * A published app NAMED these parts as what it was built from (app-book-parts.ts). Counts each
   * part once per app. Only the published shelf counts: a part still in proposal, a retired one
   * and a genre (which is forked, and whose fork is the app's register) are answered as unknown.
   */
  async recordUse(app: string, ids: string[]): Promise<{ counted: string[]; already: string[]; unknown: string[] }> {
    const out = { counted: [] as string[], already: [] as string[], unknown: [] as string[] };
    for (const id of ids) {
      const record = await this.findRecord(id);
      let part: DesignBookPart | null;
      // eslint-disable-next-line aimeat/no-silent-catch -- an unreadable part is answered as unknown, which is what the builder can act on
      try { part = record ? this.parsePart(record) : null; } catch { part = null; }
      if (!part || part.kind === 'genre' || (part.status !== 'published' && part.status !== 'aging')) { out.unknown.push(id); continue; }
      // A kit narrower than the node counts only for an app of an owner inside its reach.
      if (!(await kitReadable(this.storage, this.config.nodeId, part, `${app.split('/')[0]}@${this.config.nodeId}`))) { out.unknown.push(id); continue; }
      ((await this.countUse(id, app, false)) ? out.counted : out.already).push(id);
    }
    return out;
  }

  /**
   * Flip a part's lifecycle state. The operator moves anything anywhere (publish, age, demote a
   * broken part back to proposed); the proposer may only RETIRE their own. The actor's authority
   * is decided here, against the resolved caller — never at the door alone.
   *
   * `onlyFrom` is for a change nobody asked for in words (an adoption, the aging job): it is made only
   * while the part has the status that was the reason for it, and otherwise nothing is written.
   */
  async setStatus(
    callerGaii: string, isOperator: boolean, id: string, status: string, onlyFrom?: PartStatus,
  ): Promise<{ id: string; status: PartStatus; previous: PartStatus }> {
    if (!(PART_STATUSES as readonly string[]).includes(status)) {
      throw new DesignBookError('UNKNOWN_STATUS', `A part is one of: ${PART_STATUSES.join(', ')}.`);
    }
    const out = { id, status: status as PartStatus, previous: status as PartStatus };
    // Written on the version that was read, so a text proposed meanwhile is kept. Every other field
    // stays, how the part was made included: a status is a decision about it, not new writing in it.
    await updateMemoryRecord(this.storage, this.bookOwner(), partKey(id), async (record) => {
      if (!record) throw noSuchPart(id);
      const part = this.parsePart(record);
      if (!isOperator) {
        const ownerGhii = await this.ownerOf(callerGaii);
        if (!(await this.knownTo(part, ownerGhii, callerGaii))) throw noSuchPart(id);
        const ownsIt = part.proposed_by_owner === ownerGhii;
        if (!ownsIt || status !== 'retired') {
          throw new DesignBookError('NOT_ALLOWED',
            'Publishing, aging and demoting are the node operator\'s calls. A proposer may retire their own part, nothing more.', 403);
        }
      }
      out.previous = part.status;
      if (onlyFrom && part.status !== onlyFrom) { out.status = part.status; return UNCHANGED; }
      out.status = status as PartStatus;
      const now = new Date().toISOString();
      const next: DesignBookPart = {
        ...part, status: out.status, updated_at: now,
        ...(status === 'published' ? { published_at: now } : {}),
      };
      return {
        value: JSON.stringify(next), visibility: kitVisibility(next),
        tags: ['designbook', `kind:${part.kind}`, `status:${next.status}`], ttlHours: null, trackable: true,
      };
    });
    return out;
  }

  /**
   * DELETE a part outright — the cleanup retire cannot be. A system that can be littered but
   * never cleaned drifts toward a graveyard nobody can read (the developer's words, after six
   * bad parts had only a "retired" to go to). The rule: junk with ZERO adoptions is deleted
   * whole, history included; a part some app has adopted keeps its address and is retired
   * instead, because the adopters' history points at it.
   */
  async delete(
    callerGaii: string, isOperator: boolean, id: string,
  ): Promise<{ id: string; deleted: true }> {
    const record = await this.findRecord(id);
    if (!record) throw noSuchPart(id);
    const part = this.parsePart(record);
    if (!isOperator) {
      const ownerGhii = await this.ownerOf(callerGaii);
      if (!(await this.knownTo(part, ownerGhii, callerGaii))) throw noSuchPart(id);
      if (part.proposed_by_owner !== ownerGhii) {
        throw new DesignBookError('NOT_ALLOWED',
          'Deleting is the node operator\'s call, or the proposer\'s on their own part.', 403);
      }
    }
    const usage = await this.usageOf(id);
    if (usage > 0) {
      throw new DesignBookError('PART_IN_USE',
        `"${id}" is adopted by ${usage} build${usage === 1 ? '' : 's'} whose history points at it — retire it instead of deleting it.`, 409);
    }
    // The subtree takes the version history with it — deleted means gone, not haunting.
    await this.storage.deleteMemorySubtree(this.bookOwner(), record.key);
    // And what the node remembered about telling the proposer it no longer passes (component-notice.ts).
    await this.storage.deleteMemory(this.bookOwner(), noticeKey(id));
    return { id, deleted: true };
  }
}
