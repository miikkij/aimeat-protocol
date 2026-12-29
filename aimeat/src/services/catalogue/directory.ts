/**
 * @file src/services/catalogue/directory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Directory service — builds and searches the public people/organism directory:
 *   filtering by type, location (city/area/country and geo radius), and interests, with facet
 *   aggregation (cities, interests) over the indexed directory entries.
 *
 * @structure
 *   - DirectoryService: class that indexes GHII/organism entries and answers search queries
 *   - DirectoryEntry / DirectorySearchOpts / DirectorySearchResult / DirectoryStats: public types
 *   - registerDirectoryNotifier() / notifyDirectoryChange(): the one refresh every write calls
 *   - nodeDirectory(): the service this node runs, for a surface that is built without it
 *
 * @version-history
 *   2026-12-29 — The agent a listed person is shown with is never the holder of a computer's connection.
 *   2026-12-28 — isActiveFederationConsent is exported: services/known/account.ts asks whether a person is in the
 *     directory (security review portion 87).
 *   2026-12-28 — An organism's row holds its owners: it is out of the answers when all of them are closed
 *     (security review portion 85, C-3).
 *   2026-12-27 — No search and no count shows a closed account, or its organisms; the index keeps the row, so it
 *     is back when the account opens (standing(); consumer accounts phase 5).
 *   2026-12-26 — rebuildIndex() reads every organism, in pages; it had read the 20 newest. search() reads
 *     the matched organisms again many at a time (security review U4-16; Jouni, 2026-12-26).
 *   2026-12-26 — A profile record is used only at a level its reader may read: a public one for anyone, one
 *     kept to signed-in accounts for them (accountReader), and no other. search() reads the matched
 *     people's profile records and the matched organisms again, so a record or an organism made private
 *     or deleted is out of the answer at once. A location field that is not text or a number is left out
 *     (security review portion 63, F-94b3e404f4, F-32d4d91399, F-b578c66600).
 *   2026-10-20 — nodeDirectory(): the MCP tool aimeat_catalogue_directory reads this service instead
 *     of listing every GHII itself, so both doors ask the same federation-consent opt-in
 *     (secaudit 2026-10, mcp/catalogue.ts:aimeat_catalogue_directory:no-consent-opt-in).
 *   2026-10-20 — registerDirectoryNotifier()/notifyDirectoryChange(): the refresh is part of the
 *     state change instead of an optional callback one caller passed. A federation consent revoked
 *     through aimeat_consent_revoke, or expired by the background job, left the person listed with
 *     their display name, bio, city and coordinates until something else rebuilt the index
 *     (secaudit 2026-10, consent-write:revoke-directory-refresh-optional). search() also drops an
 *     entry whose federation consent is no longer active, so a stale index cannot serve one.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-07-16 — rebuildIndex batches owner-agents + consents (was O(owners×agents))
 *   v1.2.0 — 2026-09-08 — A person's location is read in the shape its own schema documents
 *     (`geo: [lat, lon]`) as well as `lat`/`lon`; radius queries had skipped everyone who filled
 *     the field in as told. A federation consent the person granted themselves (owner session,
 *     stored under the GHII) opts them in; only an agent's grant had counted.
 */
import type { AimeatConfig } from '../../config.js';
import type { GHIIRecord, MemoryRecord, OrganismRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { ownerWithheld } from '../../storage/withheld.js';
import { withoutAnchors } from '../agent-record/anchor.js';
import { organismAsSeenBy, organismWithheld } from '../place/withheld.js';

export interface DirectoryEntry {
  entryType?: 'person' | 'organism';  // defaults to 'person' for backward compat
  ghii: string;
  displayName: string;
  bio?: string;
  avatar?: string;
  interests: string[];
  city?: string;
  area?: string;
  country?: string;
  lat?: number;
  lon?: number;
  semantic?: Record<string, unknown>;
  organismId?: string;     // only set for organism entries
  memberCount?: number;    // only set for organism entries
  joinPolicy?: string;     // only set for organism entries
}

/** Who the answer is for. */
export interface DirectoryReader {
  /**
   * The reader has an account on this node, so a profile record kept to signed-in accounts
   * (visibility `members`, which is what a node open to signed-in people only stores a public one at,
   * services/closed-node-level.ts) is shown too. Left out, only public records are.
   */
  accountReader?: boolean;
}

export interface DirectorySearchOpts extends DirectoryReader {
  type?: 'people' | 'organisms';
  city?: string;
  area?: string;
  country?: string;
  interest?: string;
  interests?: string[];
  radiusKm?: number;
  lat?: number;
  lon?: number;
  page?: number;
  perPage?: number;
}

export interface DirectorySearchResult {
  entries: DirectoryEntry[];
  total: number;
  facets: {
    cities: Array<{ name: string; count: number }>;
    interests: Array<{ name: string; count: number }>;
  };
}

export interface DirectoryStats {
  totalPeople: number;
  totalOrganisms?: number;
  topInterests: Array<{ name: string; count: number }>;
  topCities: Array<{ name: string; count: number }>;
  updatedAt: string;
}

/**
 * Build schema.org semantic annotation for a directory entry.
 * Enriches the entry with structured Person + Place data per Phase 1.7.
 */
function buildDirectorySemantic(entry: {
  interests: string[];
  city?: string;
  area?: string;
  country?: string;
  existingSemantic?: Record<string, unknown>;
}): Record<string, unknown> {
  const semantic: Record<string, unknown> = {
    '@context': { schema: 'https://schema.org/' },
    '@type': 'schema:Person',
  };

  // Map interests → schema:knowsAbout
  if (entry.interests.length > 0) {
    semantic['schema:knowsAbout'] = entry.interests;
  }

  // Map location → schema:homeLocation
  if (entry.city || entry.area || entry.country) {
    const address: Record<string, unknown> = { '@type': 'schema:PostalAddress' };
    if (entry.city) address['schema:addressLocality'] = entry.city;
    if (entry.area) address['schema:addressRegion'] = entry.area;
    if (entry.country) address['schema:addressCountry'] = entry.country;

    semantic['schema:homeLocation'] = {
      '@type': 'schema:Place',
      'schema:address': address,
    };
  }

  // Merge with any existing semantic annotations from GHII record
  if (entry.existingSemantic) {
    return { ...semantic, ...entry.existingSemantic };
  }

  return semantic;
}

/**
 * The consent that puts a person in the directory: scope `federation`, active, and not past its
 * expiry. The expiry is read here as well as the status, because a row is marked `expired` only when
 * the background job next runs (services/consent/consent.ts expireConsents).
 */
export function isActiveFederationConsent(c: { scope: string; status: string; expires?: string | null }): boolean {
  return c.scope === 'federation' && c.status === 'active' && (!c.expires || new Date(c.expires) > new Date());
}

/**
 * The node's directory, for the services that change what belongs in it. Registered once at
 * bootstrap (server-bootstrap/service-init.ts).
 *
 * A write that changes who is listed calls notifyDirectoryChange() itself, instead of depending on
 * its caller to pass a callback: services/consent/write.ts and the consent expiry in
 * services/consent/consent.ts both reach the index through this, whichever door or job ran them.
 */
let directoryNotifier: (() => void) | null = null;

/** Name the directory the node runs. The last registration wins, which is what a restart needs. */
export function registerDirectoryNotifier(notify: () => void): void {
    directoryNotifier = notify;
}

/** Tell the directory that who belongs in it has changed. Does nothing before bootstrap registers one. */
export function notifyDirectoryChange(): void {
    directoryNotifier?.();
}

/**
 * The directory this node runs, for a surface that is not handed one when it is built. The MCP tool
 * group is registered with the storage and the config alone (mcp/register-all.ts), so before this
 * `aimeat_catalogue_directory` had its own listing over listGHIIs, with neither the federation
 * consent this service asks for nor the profile keys it reads: two doors on one listing, two opt-in
 * policies (secaudit 2026-10). A service registers itself when it is constructed, and the last one
 * wins, as with the notifier above.
 */
let nodeDirectoryService: DirectoryService | null = null;

/** Name the directory the node runs. The constructor calls it; the last registration wins. */
function registerNodeDirectory(service: DirectoryService): void {
    nodeDirectoryService = service;
}

/** The directory this node runs, or null before bootstrap has built one. */
export function nodeDirectory(): DirectoryService | null {
    return nodeDirectoryService;
}

/** What an entry says about interests and place. */
type EntryProfile = Pick<DirectoryEntry, 'interests' | 'city' | 'area' | 'country' | 'lat' | 'lon'>;

/** A listed person as the storage holds them, with the agent whose profile records stand in for missing ones. */
interface ListedPerson { ghii: GHIIRecord; agentGaii: string }

/** A person's two profile records, each the person's own when they have one and else their agent's. */
interface ProfileRecords { interests?: MemoryRecord; location?: MemoryRecord }

/**
 * One row of the index: the entry as a reader with an account here sees it, and as anyone else does.
 * A person's row also has what search() reads again before it serves them, kept beside the entries
 * because they are served and an agent's GAII is no part of them: the person, and the identity that
 * holds the federation consent putting them here (their own GHII, or the agent's GAII). An organism's row
 * has its id and owners, which say whether it is kept from the public.
 */
interface IndexedEntry {
  forAccounts: DirectoryEntry; forAnyone: DirectoryEntry; person?: ListedPerson; consentHolder?: string;
  organism?: Pick<OrganismRecord, 'id' | 'owners' | 'creatorGhii'>;
}

const forReader = (row: IndexedEntry, reader: DirectoryReader): DirectoryEntry => (reader.accountReader ? row.forAccounts : row.forAnyone);

/** How many keys one read asks for (the bind limit of a query is far above it). */
const PROFILE_KEYS_PER_READ = 1000;
/** How many organisms one read asks for, in the rebuild and in a search. */
const ORGANISMS_PER_READ = 500;

const textOf = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const numberOf = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const textsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((i): i is string => typeof i === 'string') : []);

/**
 * The place a stored location names. The fields are free JSON, so each is taken only when it has the
 * type the entry declares. The locked schema for profile.*.location (profile-schemas.ts) documents the
 * coordinates as `geo: [latitude, longitude]`, an organism's location has the same shape, and `lat`
 * and `lon` are read as well.
 */
function placeOf(value: unknown): Omit<EntryProfile, 'interests'> {
  if (typeof value !== 'object' || value === null) return {};
  const loc = value as Record<string, unknown>;
  const geo = Array.isArray(loc.geo) && typeof loc.geo[0] === 'number' && typeof loc.geo[1] === 'number' ? loc.geo as number[] : [];
  return {
    city: textOf(loc.city), area: textOf(loc.area), country: textOf(loc.country),
    lat: numberOf(loc.lat) ?? geo[0], lon: numberOf(loc.lon) ?? geo[1],
  };
}

/** The interests a stored record names: a list, or an object with the list under `items` or `interests`. */
function interestsOf(value: unknown): string[] {
  if (Array.isArray(value)) return textsOf(value);
  if (typeof value !== 'object' || value === null) return [];
  const val = value as Record<string, unknown>;
  return Array.isArray(val.items) ? textsOf(val.items) : textsOf(val.interests);
}

/**
 * The value of a profile record this reader may be shown, or undefined. Being listed is one choice
 * (the federation consent) and the level of each record is another, and the consent does not raise it.
 */
function shownTo(record: MemoryRecord | undefined, reader: DirectoryReader): unknown {
  if (!record) return undefined;
  if (record.visibility === 'public') return record.value;
  return record.visibility === 'members' && reader.accountReader === true ? record.value : undefined;
}

function personEntry(person: ListedPerson, records: ProfileRecords, reader: DirectoryReader): DirectoryEntry {
  const { ghii } = person;
  const profile: EntryProfile = { interests: interestsOf(shownTo(records.interests, reader)), ...placeOf(shownTo(records.location, reader)) };
  return {
    ghii: ghii.ghii,
    displayName: ghii.displayName,
    bio: ghii.bio,
    avatar: ghii.avatar,
    ...profile,
    semantic: buildDirectorySemantic({ ...profile, existingSemantic: ghii.semantic as Record<string, unknown> | undefined }),
  };
}

/** The index row of a listed person. */
function personRow(person: ListedPerson, records: ProfileRecords, consentHolder: string): IndexedEntry {
  return {
    person, consentHolder,
    forAccounts: personEntry(person, records, { accountReader: true }),
    forAnyone: personEntry(person, records, {}),
  };
}

/** The index row of an organism the directory lists; null for a private or an archived one. */
function organismRow(org: OrganismRecord): IndexedEntry | null {
  if (org.visibility === 'private' || org.archived) return null;
  const interests = textsOf(org.interests);
  const entry: DirectoryEntry = {
    entryType: 'organism',
    ghii: `organism:${org.id}`,  // synthetic GHII for organisms
    displayName: org.name,
    bio: org.description,
    interests,
    ...placeOf(org.location),
    organismId: org.id,
    memberCount: organismAsSeenBy(org, null).members.length,
    joinPolicy: org.joinPolicy,
    semantic: {
      '@context': { schema: 'https://schema.org/' },
      '@type': 'schema:Organization',
      'schema:name': org.name,
      'schema:description': org.description,
      ...(interests.length > 0 ? { 'schema:knowsAbout': interests } : {}),
    },
  };
  return { forAccounts: entry, forAnyone: entry, organism: { id: org.id, owners: org.owners, creatorGhii: org.creatorGhii } };
}

/** Is the person's account closed, or the organism kept from the public, so that no answer shows the row? */
const rowWithheld = (row: IndexedEntry): boolean =>
  (row.person ? ownerWithheld(row.person.ghii.ghii) : !!row.organism && organismWithheld(row.organism));

/** Does the entry pass every filter of the search. Text is compared whatever its letter case. */
function matchesSearch(entry: DirectoryEntry, opts: DirectorySearchOpts): boolean {
  if (opts.type === 'people' && entry.entryType === 'organism') return false;
  if (opts.type === 'organisms' && entry.entryType !== 'organism') return false;
  for (const field of ['city', 'area', 'country'] as const) {
    const wanted = opts[field];
    if (wanted && entry[field]?.toLowerCase() !== wanted.toLowerCase()) return false;
  }
  const has = (wanted: string[]) => entry.interests.some(i => wanted.includes(i.toLowerCase()));
  if (opts.interest && !has([opts.interest.toLowerCase()])) return false;
  // Several interests match when the entry has any of them.
  if (opts.interests && opts.interests.length > 0 && !has(opts.interests.map(i => i.toLowerCase()))) return false;
  // Geo filter, only when lat, lon and radiusKm are all given.
  if (opts.lat !== undefined && opts.lon !== undefined && opts.radiusKm !== undefined) {
    if (entry.lat === undefined || entry.lon === undefined) return false;
    if (haversineKm(opts.lat, opts.lon, entry.lat, entry.lon) > opts.radiusKm) return false;
  }
  return true;
}

/** Haversine formula — distance between two lat/lon points in km */
function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // Earth radius in km
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export class DirectoryService {
  private index = new Map<string, IndexedEntry>();
  private lastUpdated = new Date().toISOString();
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly DEBOUNCE_MS = 2000;  // 2s debounce for batch changes

  constructor(private config: AimeatConfig, private storage: Storage) {
    // The node's one directory, reachable by a surface that is built without it (nodeDirectory()).
    registerNodeDirectory(this);
  }

  /**
   * Notify the directory that data relevant to its index has changed.
   * Triggers a debounced rebuild so rapid consecutive writes don't
   * cause an index rebuild storm.
   *
   * Call this when:
   * - A GHII profile is created, updated, or deleted
   * - A profile.*.interests or profile.*.location memory key is written
   * - A federation consent is granted or revoked
   */
  notifyChange(): void {
    if (this.rebuildTimer) {
      clearTimeout(this.rebuildTimer);
    }
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = null;
      this.rebuildIndex().catch(err =>
        logger.error('Directory index rebuild failed after change notification', { error: String(err) }),
      );
    }, DirectoryService.DEBOUNCE_MS);
  }

  /** Rebuild the entire directory index from storage */
  async rebuildIndex(): Promise<void> {
    // Boot-memory trace 2026-08-17: production RSS jumps ~1.3 GiB in the seconds around this
    // rebuild (one 1.38 GiB native allocation, invisible to the V8 heap), and the log lines
    // alone cannot say which read does it. Each phase below logs its RSS delta so the next
    // boot names the eater — or proves this function innocent. Remove once the culprit is fixed.
    const rssMb = () => Math.round(process.memoryUsage.rss() / 1048576);
    let rssPrev = rssMb();
    const tracePhase = (phase: string) => {
      const now = rssMb();
      logger.info('Directory rebuild phase', { phase, rssMb: now, deltaMb: now - rssPrev });
      rssPrev = now;
    };

    const newIndex = new Map<string, IndexedEntry>();
    const listed: Array<{ person: ListedPerson; consentHolder: string }> = [];

    const ghiis = await this.storage.listGHIIs();
    tracePhase('listGHIIs');

    // Batch the per-GHII agent + consent fan-out into two IN queries (was O(owners×agents)).
    const agentsByOwner = await this.storage.getAgentsByOwners([...new Set(ghiis.map(g => g.ownerName))]);
    tracePhase('getAgentsByOwners');
    const allAgentGaiis = Object.values(agentsByOwner).flat().map(a => a.gaii);
    // The person's own grant (an owner session writes consent under the GHII) counts as well as
    // one of their agents': until 2026-09-08 only agent-granted consent was read, so a consent
    // given from the profile page never reached the directory (e2e-directory-index).
    const consentsByAgent = await this.storage.listConsentsForAgents(
      [...allAgentGaiis, ...ghiis.map(g => g.ghii)], { status: 'active' },
    );
    tracePhase('listConsentsForAgents');

    for (const ghii of ghiis) {
      try {
        // Check that this GHII has an owner with an agent that has federation consent
        const agents = withoutAnchors(agentsByOwner[ghii.ownerName] ?? []);
        if (agents.length === 0) continue;

        // Check for federation consent by the person, then on any of the owner's agents
        let hasFederationConsent = (consentsByAgent[ghii.ghii] ?? []).some(isActiveFederationConsent);
        let consentAgentGaii = hasFederationConsent ? agents[0].gaii : '';
        // The identity the consent is filed under, which search() reads again before serving.
        let consentHolder = hasFederationConsent ? ghii.ghii : '';
        for (const agent of agents) {
          if (hasFederationConsent) break;
          const consents = consentsByAgent[agent.gaii] ?? [];
          const federationConsent = consents.find(isActiveFederationConsent);
          if (federationConsent) {
            hasFederationConsent = true;
            consentAgentGaii = agent.gaii;
            consentHolder = agent.gaii;
            break;
          }
        }

        if (hasFederationConsent) listed.push({ person: { ghii, agentGaii: consentAgentGaii }, consentHolder });
      } catch (err) {
        logger.warn('Failed to index GHII for directory', { ghii: ghii.ghii, error: String(err) });
      }
    }

    const records = await this.profileRecordsOf(listed.map(l => l.person));
    for (const { person, consentHolder } of listed) newIndex.set(person.ghii.ghii, personRow(person, records.get(person.ghii.ghii) ?? {}, consentHolder));

    // Index organisms (Phase 2.2 — directory unification). Archived organisms are read-only/retired —
    // never indexed into the public directory/catalogue/discover surfaces.
    tracePhase('profileLoop');
    // Read in pages until one is not full. A list without a size answers its first page alone, and the
    // directory then held only the newest organisms.
    for (let page = 1; ; page++) {
      const organisms = await this.storage.listOrganisms({ archived: 'exclude', page, perPage: ORGANISMS_PER_READ });
      for (const org of organisms) {
        // Only index public and listed organisms
        const row = organismRow(org);
        if (row) newIndex.set(row.forAnyone.ghii, row);
      }
      if (organisms.length < ORGANISMS_PER_READ) break;
    }
    tracePhase('listOrganisms');

    this.index = newIndex;
    this.lastUpdated = new Date().toISOString();
    tracePhase('organismLoop');
    logger.info('Directory index rebuilt', { entries: newIndex.size });
  }

  /** The rows an answer may show: every one but those of closed accounts, which stay in the index. */
  private standing(): IndexedEntry[] {
    return [...this.index.values()].filter(row => !rowWithheld(row));
  }

  /** Search the directory */
  async search(opts: DirectorySearchOpts): Promise<DirectorySearchResult> {
    const page = Math.max(1, opts.page ?? 1);
    const perPage = Math.min(100, Math.max(1, opts.perPage ?? 50));

    // Collect all entries that match filters
    const matched = this.standing().filter(row => matchesSearch(forReader(row, opts), opts));

    // The index is a cache of decisions people make, so each is read again before anyone is served,
    // whether or not a rebuild has happened yet: the consent that lists a person, the level of their
    // two profile records, and whether an organism is still listed. What no longer holds is taken out
    // of the index, and an entry that lost a field is matched against the filters once more.
    const live = (await this.asStoredNow(await this.stillConsented(matched)))
      .map(row => forReader(row, opts)).filter(entry => matchesSearch(entry, opts));

    // Build facets from matched results
    const cityCounts = new Map<string, number>();
    const interestCounts = new Map<string, number>();

    for (const entry of live) {
      if (entry.city) {
        cityCounts.set(entry.city, (cityCounts.get(entry.city) ?? 0) + 1);
      }
      for (const interest of entry.interests) {
        interestCounts.set(interest, (interestCounts.get(interest) ?? 0) + 1);
      }
    }

    const cities = [...cityCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20);

    const interests = [...interestCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20);

    // Paginate
    const start = (page - 1) * perPage;
    const entries = live.slice(start, start + perPage);

    return {
      entries,
      total: live.length,
      facets: { cities, interests },
    };
  }

  /**
   * The people among `rows` whose federation consent is still active, in one query, with an
   * organism's row kept as it is. A person who is no longer consented is removed from the index too,
   * so the stats and the next search agree with this answer.
   */
  private async stillConsented(rows: IndexedEntry[]): Promise<IndexedEntry[]> {
    const holders = new Set(rows.flatMap(r => (r.consentHolder ? [r.consentHolder] : [])));
    if (holders.size === 0) return rows;
    const consents = await this.storage.listConsentsForAgents([...holders], { status: 'active' });
    return rows.filter(row => {
      if (!row.consentHolder || (consents[row.consentHolder] ?? []).some(isActiveFederationConsent)) return true;
      this.index.delete(row.forAnyone.ghii);
      logger.info('Directory entry dropped: the federation consent is no longer active', { ghii: row.forAnyone.ghii });
      return false;
    });
  }

  /**
   * `rows` with each person's profile records and each organism read again, and the index brought to
   * the same state. An organism that is private, archived or gone is left out. The index holds every
   * listed organism of the node, so the matched ones are read many at a time.
   */
  private async asStoredNow(rows: IndexedEntry[]): Promise<IndexedEntry[]> {
    const records = await this.profileRecordsOf(rows.flatMap(r => (r.person ? [r.person] : [])));
    const organismIds = rows.flatMap(r => (r.person ? [] : [r.forAnyone.organismId!]));
    const organisms = new Map<string, OrganismRecord>();
    for (let i = 0; i < organismIds.length; i += ORGANISMS_PER_READ) {
      for (const org of await this.storage.getOrganismsByIds(organismIds.slice(i, i + ORGANISMS_PER_READ))) organisms.set(org.id, org);
    }
    const now = rows.map((row): IndexedEntry | null => {
      if (row.person) return personRow(row.person, records.get(row.person.ghii.ghii) ?? {}, row.consentHolder!);
      const org = organisms.get(row.forAnyone.organismId!);
      return org ? organismRow(org) : null;
    });
    now.forEach((row, i) => {
      const key = rows[i].forAnyone.ghii;
      // Only a row the index still holds is replaced: a rebuild may have finished during the reads.
      if (this.index.get(key) !== rows[i]) return;
      if (row) this.index.set(key, row); else this.index.delete(key);
    });
    return now.filter((row): row is IndexedEntry => row !== null);
  }

  /**
   * The interests and location records of these people, by GHII. The person's own record is used when
   * it has a value, whatever its level, and the record of the agent that listed them only when the
   * person has none: a level the person set is not undone by an older copy an agent holds.
   */
  private async profileRecordsOf(people: ListedPerson[]): Promise<Map<string, ProfileRecords>> {
    const keyOf = (p: ListedPerson, what: keyof ProfileRecords) => `profile.${p.ghii.username}.${what}`;
    const keys = [...new Set(people.flatMap(p => [keyOf(p, 'interests'), keyOf(p, 'location')]))];
    const byHolder = new Map<string, MemoryRecord>();
    for (let i = 0; i < keys.length; i += PROFILE_KEYS_PER_READ) {
      for (const r of await this.storage.getMemoryByKeysAnyOwner(keys.slice(i, i + PROFILE_KEYS_PER_READ))) byHolder.set(`${r.ownerGaii} ${r.key}`, r);
    }
    const pick = (p: ListedPerson, what: keyof ProfileRecords) =>
      [p.ghii.ghii, p.agentGaii].map(holder => byHolder.get(`${holder} ${keyOf(p, what)}`)).find(r => r?.value);
    return new Map(people.map(p => [p.ghii.ghii, { interests: pick(p, 'interests'), location: pick(p, 'location') }]));
  }

  /** Get directory statistics, over what `reader` may be shown: public records only when left out. */
  getStats(reader: DirectoryReader = {}): DirectoryStats {
    const interestCounts = new Map<string, number>();
    const cityCounts = new Map<string, number>();
    let totalOrganisms = 0;
    const rows = this.standing();

    for (const entry of rows.map(row => forReader(row, reader))) {
      if (entry.entryType === 'organism') totalOrganisms++;
      for (const interest of entry.interests) {
        interestCounts.set(interest, (interestCounts.get(interest) ?? 0) + 1);
      }
      if (entry.city) {
        cityCounts.set(entry.city, (cityCounts.get(entry.city) ?? 0) + 1);
      }
    }

    const topInterests = [...interestCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20);

    const topCities = [...cityCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20);

    return {
      totalPeople: rows.length - totalOrganisms,
      totalOrganisms,
      topInterests,
      topCities,
      updatedAt: this.lastUpdated,
    };
  }
}
