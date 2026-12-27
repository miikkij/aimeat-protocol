/**
 * @file src/services/compliance/data-map-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The decisions behind the data map, in one place that takes the CALLER and returns a
 *   refusal or a result. The HTTP route and the MCP tools both call these and neither decides
 *   anything of its own.
 *
 *   WHY IT IS SHAPED THIS WAY. Writing a capability twice is what produced 315 measured differences
 *   between the MCP surface and REST in the August 2026 audit. The lint rule that refuses
 *   `storage.*` inside an MCP tool is what sent this file into existence, and it was right to.
 * @structure readProgramMap · stateProgramMap · putProgramMap · changeProgramMap · handsOnKey · splitAppRef
 * @usage import { readProgramMap } from './data-map-access.js';
 * @version-history
 *   2026-12-26 — readProgramMap answers `about`, the app's own name and the permissions it asks for, which
 *     the four answers for a person are made from (person-answer-read.ts).
 *   2026-12-26 — Security review portion 72. An outside app is refused a hosted app's map, and an agent opens
 *     a part of the app's space to more people only with app:write or memory:write-as-owner; otherwise the
 *     space stays and the answer says so (F-bca65f6aec). Every map write states the version it read and
 *     starts again on a conflict, and the app is read again after it (changeProgramMap, F-217f7fcb26).
 *     The read hands the record to map-risk.ts for a reader who is not the owner (F-e1256bed3f).
 *   2026-12-24 — The map of an app that is not open to anyone is stored private (mapIsClosed).
 *   2026-12-24 — handsOnKey asked as the owner is noted for the person's feed line (security review, item 49.5).
 *   2026-12-24 — The address `owner/eco:<app>` reads and states the map of an outside app the account
 *     connected (outside-app-map.ts), for that account and the app alone: a hosted app of the account gets
 *     the 404 of a missing one, and a map stored while the app is being removed goes with it.
 *   2026-12-24 — Whether a row is personal and what the maker answered come from map-read.ts, as in every
 *     compliance read (security review portion 52, coherence C2 and F-69c6e23fb5).
 *   2026-12-24 — Which EU AI Act questions are open comes from register.ts openQuestions, with the answers
 *     the register holds first, as every other read does (security review portion 52, coherence C4), for the
 *     app's owner, what acts for them and a reader of the register; not for another reader of the map.
 *   2026-12-22 — The rows of packages that are not public go only to the owner and to a principal of theirs
 *     that may read data products, on a read and in the answer of a write (mapToldTo); a writer that was
 *     not shown them does not delete them. readMap refuses a `held` row that is no object and keeps its
 *     texts as text: a number in `what` was stored, and every later read of the owner's data products
 *     answered INTERNAL_ERROR.
 *   2026-12-22 — readProgramMap answers the data products made from the app (dataproduct/data-links.ts),
 *     and a reader who is not the owner gets the map's `reads` without the packages that are not public.
 *   2026-12-22 — readMap keeps the optional `reads`, the data packages the app reads, and refuses it
 *     when it is no list.
 *   2026-12-16 — Another person's read of an app's map asks services/app-access/visibility.ts mayViewApp, which
 *     asks the app's audience too; the copy here did not (security review portion 23, C3).
 *   2026-12-15 — readMap refuses machinery, leaves, held or elsewhere sent as anything but a list,
 *     naming the row it holds; it stored an empty list with no word (ninth walk, 15.12).
 *   2026-12-08 — readMap keeps `space.rows`, the row spaces the app's users append to, with their
 *     defaults, and refuses a malformed one with the reason (app-space-rows.ts).
 *   2026-12-08 — readMap keeps the app-level `space` field (who reads each part of the app's own space)
 *     and refuses a malformed one with the reason (app-space-parts.ts).
 *   2026-12-02 — A map write emits the change domain `apps`: the stamp in the app's row and what the
 *     law asks of the app (services/app/internal/compliance-check.ts) changed, and an open page heard nothing.
 *   2026-11-28 — readProgramMap answers `privacyNoticeRecommended`: whether the app's reach and its
 *     map call for a privacy notice (app-build/legal-readiness.ts), so a page says "no privacy
 *     notice yet" only for an app that is recommended one.
 *   2026-11-21 — readProgramMap answers `regulatedAi`: for each regulated domain the map's rows or a
 *     register of the app name, the mode an outside AI model gets of the app's data and whether a
 *     register puts it in force yet (compliance/regulated-ai.ts appDomainModes; plan doc-mwnnp9xz9814).
 *   2026-11-21 — putProgramMap drops the owner's cached app key prefixes (services/data-map-record/declared-key-prefixes.ts).
 *   2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead of a regex
 *     of this file's own; no change in behaviour.
 *   2026-11-19 — The refusal points at the Atelier spec's data-map section (build-app-atelier/data-map).
 *   2026-11-15 — The hands coverage note says "the writes a person, an agent or an app made", not a door.
 *   2026-11-13 — stateProgramMap answers `balancingTest` when the written map makes the app need a
 *     balancing test it has no approved one of (services/compliance/lia-write.ts).
 *   2026-11-01 — The map carries the optional `registers` statement, and an app whose party signup is open
 *     gets DATAMAP_REGISTERS_UNSTATED until its map says whom it registers (plan doc-mvwxcas3dom3, D4.4).
 *   2026-10-29 — The AI Act questions answer `asked` too: the ones the maker's answers so far make the
 *     node ask (askedWhen), and `unanswered` is of those.
 *   2026-10-28 — The map carries the maker's optional `aiAct` answers through a write (readAiAct), and
 *     readProgramMap answers an app that uses AI with the node's EU AI Act questions and which of
 *     them the map leaves unanswered, so the maker's AI reads the questions where it writes the answers.
 *   2026-10-24 — readProgramMap answers the app's records of processing (title, type, purpose, legal
 *     basis, data, regulated data, retention) and whether it has a privacy notice, to whoever may read
 *     the map (plan doc-mvlftkh9zmc9, C1.7).
 *   2026-10-22 — handsOnKey takes the CallerContext and answers by the owner-scope read rule: the full union for the owner in person, an app grant and an agent holding memory:read-as-owner; for any other same-owner caller its own namespace plus the records a same-owner reader may see; for an ecosystem app or a visitor its own namespace only. The organism rule applies, the rows are newest first, and the REST route calls it too (secaudit 2026-10, v88).
 *   2026-10-18 — The map carries the optional `invites` statement through a write, and every read and write checks the map against the app's declared scopes (declaredScopesOf), so an app asking for organism:invite whose map does not say it invites people has the finding DATAMAP_INVITES_UNSTATED. putProgramMap answers the findings too (wish-datakarttaan-ja-agentin-kuvaukseen-tieto-kutsuista-ja-tilien).
 *   2026-10-16 — readProgramMap answers the map of an app an operator hid, an app behind an access code, an unlisted app or a community-listed app only to a caller who may see that app (the owner's account, an operator, and for a community listing any signed-in member of this node); everyone else gets the 404 of an app that does not exist. The caller 'node' is the node's own check (decide service) and passes. (QA audit list review).
 *   v2.1.2 — 2026-09-26 — readProgramMap takes the owner's account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v2.1.1 — 2026-09-24 — readProgramMap strips the stamp's `gap` for everyone but the owner, as it
 *     already did `findings` (A6-10). The REST read and aimeat_datamap_get both come through here.
 *   v2.1.0 — 2026-09-14 — putProgramMap: validate, write, restamp, with no opinion about who may do
 *     it. The package installer is its second caller, so an installed app arrives with the map its
 *     author wrote instead of being stamped as having none.
 *   v2.0.0 — 2026-08-25 — spec/2. No derivation to fall back on: an app with no map reads as having
 *     none, which is the honest answer and the one that gets it written.
 *   v1.0.0 — 2026-08-25 — Extracted the moment the same rules needed a second door.
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { MemoryWriteCaller } from '../memory/write.js';
import { buildGEAI, isOwnerInPerson, localAccountName } from '../../utils/gaii.js';
import { COMPLIANCE_READ_SCOPE, WRITE_AS_OWNER_SCOPE, scopeIsCovered } from '../../utils/scope-coverage.js';
import { CAS_ATTEMPTS, casPause } from '../record-cas.js';
import { isOperatorCaller, type OperatorAuth } from '../operator/override.js';
import type { AppRecord } from '../../storage/types/apps.js';
import { mayViewApp } from '../app-access/visibility.js';
import { closeMapWithApp, mapIsClosed, readMapWithVersion, writeAppDataMap } from '../data-map/data-map-store.js';
import { OUTSIDE_APP_MAP_KEY, forgetOutsideAppMap, mayStateOutsideAppMap, outsideAppOf, readOutsideAppMap, writeOutsideAppMap } from '../data-map/outside-app-map.js';
import { checkMap, stampFor, type MapCheck } from '../data-map/data-map-check.js';
import { aiAnswersOf, heldRows, personalMarkOf, textOf } from '../data-map-record/map-read.js';
import { DATA_MAP_SPEC, type AiActStatement, type DataMap, type DataMapRow, type DataMapStamp, type InvitesStatement, type RegistersStatement } from '../data-map-record/data-map-types.js';
import { readAppParties, signupOpen } from '../app-parties/store.js';
import { appAiSignals } from '../data-map-record/app-signals.js';
import { answersOver, askedQuestions, effectiveQuestionnaire, openQuestions, type ComplianceQuestion } from '../compliance-record/register.js';
import { savedAnswersOf } from './usecase-answers.js';
import { builtInQuestionIds } from '../../data/compliance-questionnaire.js';
import { parseAppScopes } from '../subdomain/protected-resource.js';
import type { CallerContext } from '../caller-context.js';
import { readsAsOwner, visibleToSameOwnerReader, READ_AS_OWNER_NOTE } from '../owner-scope/scope-read.js';
import { noteServiceRead } from '../operator-services/read-log.js';
import { organismReadableRecords } from '../place/namespace-access.js';
import { ecoMayReadKey } from '../ecosystem-record/access.js';
import { readDoc } from '../compliance-record/docs.js';
import type { ComplianceRegister } from '../compliance-record/docs-schemas.js';
import { balancingTestStep, type BalancingTestStep } from './lia-write.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { forgetOwnerAppKeyPrefixes } from '../data-map-record/declared-key-prefixes.js';
import { appDomainModes, type AppDomainMode } from './regulated-ai.js';
import { legalReadiness } from '../app-build/legal-readiness.js';
import { emitChange } from '../event-bus.js';
import { productsOfApp, publicReads, withUnseenReads, type AppDataProduct } from '../dataproduct/data-links.js';
import { appSpacePartProblems } from '../data-map-record/app-space-parts.js';
import { appRowSpaceProblems, normalizeRowSpaces, opensSpaceWider } from '../data-map-record/app-space-rows.js';

export interface DataMapRefusal {
  refusal: { status: number; code: string; message: string };
}

export interface ProgramMapResult {
  app: string;
  /** Null when the app has no map. The surfaces render that as a sentence, never as a blank. */
  dataMap: DataMap | null;
  stamp: DataMapStamp;
  /** The app's own name and the permissions its page asks for. Read only; absent for an outside app. */
  about?: { name: string; scopes: string[] };
  /** Owner-only: everything still missing from the map, worst first. */
  findings?: MapCheck['findings'];
  /**
   * The app's records of processing as whoever may read the map reads them (plan doc-mvlftkh9zmc9,
   * C1.7): what personal data it keeps, why, on what basis and for how long. The register's other
   * fields (controller details, processors, security) stay with its owner and the operator. Answered
   * by the read; a write answers the map alone.
   */
  records?: Array<Pick<ComplianceRegister, 'title' | 'type' | 'purpose' | 'purposeText' | 'legalBasis' | 'dataCategories' | 'domains' | 'retentionMonths' | 'retentionText'>>;
  /** Whether the app publishes a privacy notice of its own (its `legal.privacy` page). Read only. */
  privacyNotice?: boolean;
  /**
   * Whether a privacy notice is recommended for this app: by who it is offered to and whether its
   * map says it keeps personal data (legalReadiness). A page says "no privacy notice yet" only then.
   */
  privacyNoticeRecommended?: boolean;
  /**
   * For an app that uses AI: the node's EU AI Act questions, which of them are still as shipped
   * (a page shows those in its reader's language), and which the map's `aiAct` has not answered.
   * The maker answers them in the map. Read only; absent for an app that does not use AI.
   */
  aiAct?: { questions: Array<Omit<ComplianceQuestion, 'implies'>>; builtIn: string[]; asked: string[]; unanswered: string[] };
  /**
   * For each regulated domain the map's rows or a register of the app name: what an outside AI model
   * gets of the app's data (the mode), and whether a register puts that mode in force yet. Read only;
   * absent when nothing names a domain.
   */
  regulatedAi?: Record<string, AppDomainMode>;
  /**
   * Answered by a write, and only when the app needs a balancing test (legitimate interests) and has
   * no approved one: what to tell the person, and where the draft is.
   */
  balancingTest?: BalancingTestStep;
  /**
   * The data products made from this app's data, worked out from their definitions and the places the
   * map and the install state (dataproduct/data-links.ts); the map holds no list of them. The owner,
   * and a principal of theirs that may read data products, get every one with its readers; everybody
   * else the public ones alone. Read only, and not for the node's own check.
   */
  dataProducts?: AppDataProduct[];
  /** For a reader that is not told them all (mapToldTo): how many packages the app reads that are not public, unnamed. */
  readsNotPublic?: number;
  /** Answered by a write that did not change who reads the app's space: the sentence that says why (SPACE_KEPT). */
  spaceKept?: string;
  /**
   * The stored record, for a reader who is not the app's owner: map-risk.ts asks the content risk rules
   * about it, as the plain memory read of the record does. No surface answers it.
   */
  mapRecord?: MemoryRecord;
}

/** Said to an agent whose map would open the app's space to more people and that may not do so. */
const SPACE_KEPT = 'The map is stored, and its `space` field stays as it was: the new one opens a part of the app\'s own space to more people, '
  + 'and that needs the app:write permission. The owner adds it to this agent on the Agents page, or states the map in person.';

/** Who is asking, in the terms every door already resolves. */
export interface DataMapCaller {
  principal: string;
  ownerName: string;
  roles: string[];
  scopes: string[];
  /**
   * A signed-in person of this node or a principal acting for one: not the anonymous credential and
   * not a session from another node. Only a member is ever the app's owner here, and a member reads
   * the map of an app listed to the community. Absent counts as not a member.
   */
  member?: boolean;
  /** May this principal read the owner's data products (`storage:read`, as GET /v1/dataproducts asks)? Absent: no. */
  readsDataProducts?: boolean;
  /** The session for the operator question (operator-override.ts). Absent: never an operator. */
  auth?: OperatorAuth;
}

/** The node itself reading a map for its own check (decide service): no person, no visibility gate. */
export const NODE_READ = 'node' as const;

const appIdOf = (filename: string): string => appDataMapId(filename);

/**
 * The words of the app's `<meta name="aimeat-scopes">`, read from its stored bytes. They decide
 * whether the map has to say that the app invites people (data-map-check.ts DATAMAP_INVITES_UNSTATED).
 */
export function declaredScopesOf(record: AppRecord | null): string[] {
  const data = record?.data as Buffer | Uint8Array | string | undefined;
  if (!data) return [];
  return parseAppScopes(typeof data === 'string' ? data : Buffer.from(data).toString('utf-8'));
}

/** "owner/filename.html" → the pair every app address uses, or null when it is not that shape. */
export function splitAppRef(ref: string): { owner: string; filename: string } | null {
  const slash = ref.indexOf('/');
  if (slash <= 0 || slash === ref.length - 1) return null;
  return { owner: ref.slice(0, slash), filename: ref.slice(slash + 1) };
}

/**
 * One app's map.
 *
 * The map of a public app is public — it is what an AI reads before it touches the app — and the
 * findings are not: what is still missing is the owner's own unfinished business. The map of an app
 * that is not public goes only to whoever may see that app (mayReadMap below).
 */
export async function readProgramMap(
  storage: Storage, config: AimeatConfig, caller: DataMapCaller | typeof NODE_READ | null, appRef: string, at: string,
): Promise<ProgramMapResult | DataMapRefusal> {
  const ref = splitAppRef(appRef);
  if (!ref) {
    return { refusal: { status: 400, code: 'INVALID_INPUT', message: 'Name the app as "owner/name", e.g. "alice/shop".' } };
  }
  const notFound: DataMapRefusal = {
    refusal: { status: 404, code: 'NOT_FOUND', message: `No app "${appRef}" on this node. Check the owner name and the filename.` },
  };
  const bare = localAccountName(ref.owner);
  const outside = outsideAppOf(ref.filename);
  if (outside) return await readOutsideProgramMap(storage, config, caller, { appRef, owner: bare, app: outside }, at) ?? notFound;
  const record = await storage.getAppByOwnerName(bare, ref.filename);
  if (!record) return notFound;

  const person = caller === NODE_READ ? null : caller;
  // Only a member of this node is ever the owner: a visitor's or the anonymous credential's owner
  // field is not a local account name, whatever its text.
  const isOwn = !!person && person.member === true && person.ownerName === record.ownerName;
  // The same 404 as an app that does not exist, so a refusal does not tell that the app is there.
  if (caller !== NODE_READ && !isOwn && !(await mayReadMap(storage, config, person, record))) return notFound;

  const appId = appIdOf(ref.filename);
  const { map, record: mapRecord } = await readMapWithVersion(storage, record.ownerGaii, appId);
  const scopes = declaredScopesOf(record);
  const check = checkMap(map, at, scopes, { registersParties: await registersParties(storage, config, record.ownerGaii, record.ownerName, ref.filename) });

  // The stamp carries the worst finding as `gap`, and that is the same unfinished business as
  // `findings`, so it is stripped for everyone but the owner here, where every door reads the map.
  // It reached anybody who asked, a caller with no token included (A6-10). stampFor builds a new
  // object on every call, so removing the field touches nothing that is stored.
  const stamp = stampFor(map, appId, at, scopes);
  if (!isOwn) delete stamp.gap;

  const registers = (await readDoc(storage, config.nodeId, 'registers', { kind: 'app', ownerName: record.ownerName, app: ref.filename })).items;
  // What the operator answered in the node's register is told to the app's owner, whose app it is about,
  // and to whoever may read the register; another reader gets the questions by the maker's answers alone.
  const readsRegister = caller === NODE_READ || isOwn || await isOperatorCaller(storage, person?.auth, COMPLIANCE_READ_SCOPE);
  const aiAct = await aiActQuestions(storage, config, map, record, readsRegister);
  const regulatedAi = await appDomainModes({ storage, config }, record.ownerName, ref.filename,
    heldRows(map).flatMap(r => (Array.isArray(r.domains) ? r.domains : [])));
  const deps = { storage, config };
  const dataProducts = caller === NODE_READ ? undefined
    : await productsOfApp(deps, record.ownerGaii, appId, map, isOwn && person?.readsDataProducts === true);
  const told = caller === NODE_READ ? { dataMap: map } : await mapToldTo(deps, record.ownerGaii, isOwn ? person : null, map);
  return {
    app: appRef,
    ...told,
    ...(dataProducts ? { dataProducts } : {}),
    stamp,
    about: { name: textOf(record.manifest?.name) || record.filename, scopes },
    ...(isOwn ? { findings: check.findings } : {}),
    ...(caller !== NODE_READ && !isOwn && map && mapRecord ? { mapRecord } : {}),
    records: registers.map(r => ({
      title: r.title, type: r.type, purpose: r.purpose, purposeText: r.purposeText, legalBasis: r.legalBasis,
      dataCategories: r.dataCategories, domains: r.domains, retentionMonths: r.retentionMonths, retentionText: r.retentionText,
    })),
    privacyNotice: !!record.manifest?.legal?.privacy,
    // By who the app is offered to, and never for an app whose map says it keeps no personal data
    // (app-build/legal-readiness.ts): an app only its owner or one organism opens is recommended none.
    privacyNoticeRecommended: legalReadiness(record, map ? { personalData: heldRows(map).some(r => personalMarkOf(r) === 'yes') } : undefined)
      .recommended.includes('privacy'),
    ...(aiAct ? { aiAct } : {}),
    ...(Object.keys(regulatedAi).length ? { regulatedAi } : {}),
  };
}

/**
 * The map of an outside app, for its owner's account, the app itself and the node's own check. Null is
 * the caller's 404: nobody else is told that the account has such an app.
 */
async function readOutsideProgramMap(
  storage: Storage, config: AimeatConfig, caller: DataMapCaller | typeof NODE_READ | null,
  named: { appRef: string; owner: string; app: string }, at: string,
): Promise<ProgramMapResult | null> {
  const geai = buildGEAI(named.app, named.owner, config.nodeId);
  const own = caller === NODE_READ || (!!caller && caller.member === true && caller.ownerName === named.owner
    && mayStateOutsideAppMap(caller, geai));
  if (!own || !await storage.getEcosystemApp(geai)) return null;
  const map = await readOutsideAppMap(storage, geai);
  return {
    app: named.appRef, dataMap: map, stamp: { ...stampFor(map, named.app, at), docKey: OUTSIDE_APP_MAP_KEY },
    ...(caller === NODE_READ ? {} : { findings: checkMap(map, at).findings }),
  };
}

/**
 * A map as this reader is told it. A package that is not public has a name only its owner, and a
 * principal of theirs that may read data products, is told; every other reader gets the rows of the
 * public ones and how many it was not shown. `own` is the caller when it acts for the app's owner.
 */
export async function mapToldTo(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, own: DataMapCaller | null, map: DataMap | null,
): Promise<Pick<ProgramMapResult, 'dataMap' | 'readsNotPublic'>> {
  if (!map || !Array.isArray(map.reads) || own?.readsDataProducts === true) return { dataMap: map };
  const { reads, notPublic } = await publicReads(deps, ownerGhii, map.reads);
  return { dataMap: { ...map, reads }, ...(notPublic ? { readsNotPublic: notPublic } : {}) };
}

/** The links to data products as the REST read and aimeat_datamap_get answer them. */
export function dataLinksOut(out: ProgramMapResult): { data_products: AppDataProduct[]; reads_not_public?: number } {
  return { data_products: out.dataProducts ?? [], ...(out.readsNotPublic ? { reads_not_public: out.readsNotPublic } : {}) };
}

/** `regulatedAi` as the REST read and aimeat_datamap_get answer it: { health: { mode, in_force } }. */
export function regulatedAiOut(modes: Record<string, AppDomainMode>): Record<string, { mode: string; in_force: boolean }> {
  return Object.fromEntries(Object.entries(modes).map(([d, m]) => [d, { mode: m.mode, in_force: m.inForce }]));
}

/**
 * The questions an app that uses AI answers, by its own statements: its map, or its ai:use
 * permission and declared generation. The question set is the node's, so the maker's AI reads it
 * here instead of being sent to an operator-only tool.
 */
async function aiActQuestions(
  storage: Storage, config: AimeatConfig, map: DataMap | null, record: AppRecord, readsRegister: boolean,
): Promise<ProgramMapResult['aiAct'] | null> {
  if (!appAiSignals(map, record.manifest?.aiPosture).usesAi) return null;
  const [set, saved] = await Promise.all([
    effectiveQuestionnaire(storage, config.nodeId),
    readsRegister ? savedAnswersOf(storage, config.nodeId, `${record.ownerName}/${record.filename}`) : {},
  ]);
  const given = aiAnswersOf(map);
  // Only what the maker's answers so far make it ask (askedWhen): outside an Annex III area the area
  // and the two transparency questions, not twelve (Jouni, 2026-10-29).
  const state = askedQuestions(set, answersOver(set, given, saved));
  return {
    questions: set.questions.map(({ implies: _implies, ...q }) => q),
    builtIn: builtInQuestionIds(set),
    asked: set.questions.filter(q => state.get(q.id) === 'asked').map(q => q.id),
    unanswered: openQuestions(set, given, saved),
  };
}

/**
 * Whether somebody other than the app's owner may read this app's map: whoever may see the app's
 * detail (services/app-access/visibility.ts mayViewApp, the rule aimeat_app_get asks), which applies the
 * app's own gates as the app read routes do: the hide, the access code, the listing and the app's
 * audience. The operator's read of another person's private map writes the operator trail. This
 * was a copy of that rule without the audience, so an app opened to one organism gave its map to a
 * request with no token (security review portion 23, C3).
 */
async function mayReadMap(
  storage: Storage, config: AimeatConfig, caller: DataMapCaller | null, record: AppRecord,
): Promise<boolean> {
  const viewer = caller ? { ownerName: caller.ownerName, member: caller.member === true, ...(caller.auth ? { auth: caller.auth } : {}) } : null;
  return mayViewApp(storage, config, viewer, record, 'data map');
}

/**
 * The optional `invites` statement as stored: the acts kept as written (an open list, like every
 * axis), the text cut to a sane length. Anything that is not an object is no statement at all.
 */
function readInvites(v: unknown): InvitesStatement | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const raw = v as { does?: unknown; into?: unknown };
  const does = Array.isArray(raw.does)
    ? raw.does.filter((d): d is string => typeof d === 'string' && d.trim().length > 0).map(d => d.trim().slice(0, 80)).slice(0, 20)
    : [];
  const into = typeof raw.into === 'string' ? raw.into.trim().slice(0, 500) : '';
  return { does, into };
}

/** The optional `registers` statement as stored, cut to sane lengths; anything else is no statement. */
function readRegisters(v: unknown): RegistersStatement | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const raw = v as { who?: unknown; keeps?: unknown };
  const who = typeof raw.who === 'string' ? raw.who.trim().slice(0, 500) : '';
  const keeps = Array.isArray(raw.keeps)
    ? raw.keeps.filter((k): k is string => typeof k === 'string' && k.trim().length > 0).map(k => k.trim().slice(0, 120)).slice(0, 20) : [];
  return who || keeps.length ? { who, keeps } : null;
}

/** Is this app's party signup open now (services/app-parties/)? Then its map says whom it registers. */
async function registersParties(storage: Storage, config: AimeatConfig, ownerGhii: string, owner: string, filename: string): Promise<boolean> {
  return signupOpen(config, (await readAppParties(storage, ownerGhii, `${owner}/${filename}`)).registration);
}

const QUESTION_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

/**
 * The maker's AI Act answers, kept to the shape the register reads: a question id, and a yes/no or
 * an option value; a note of up to 2000 characters per question. Anything else is left out rather
 * than refused, as `invites` is: the map is a statement, and a malformed part of it must not cost
 * the rest. An id the node's question set does not ask is kept, because the set is data an
 * administrator edits; the draft reads only the ids the set asks.
 */
export function readAiAct(v: unknown): AiActStatement | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const raw = v as { answers?: unknown; notes?: unknown };
  const entries = (o: unknown): Array<[string, unknown]> =>
    (o && typeof o === 'object' && !Array.isArray(o) ? Object.entries(o) : []).filter(([k]) => QUESTION_ID.test(k)).slice(0, 50);
  const answers: Record<string, boolean | string> = {};
  for (const [k, a] of entries(raw.answers)) {
    if (typeof a === 'boolean') answers[k] = a;
    else if (typeof a === 'string' && a.trim()) answers[k] = a.trim().slice(0, 80);
  }
  const notes: Record<string, string> = {};
  for (const [k, n] of entries(raw.notes)) if (typeof n === 'string' && n.trim()) notes[k] = n.trim().slice(0, 2000);
  if (Object.keys(answers).length === 0 && Object.keys(notes).length === 0) return null;
  return { answers, ...(Object.keys(notes).length ? { notes } : {}) };
}

/** The map's four lists and the row each one holds, as the refusal of a list that is not one names them. */
const MAP_LISTS: ReadonlyArray<readonly ['machinery' | 'leaves' | 'reads' | 'held' | 'elsewhere', string]> = [
  ['machinery', 'machinery words such as ["ai-generation", "scheduling"]'],
  ['leaves', 'one row per thing the app sends out: [{ "what": "...", "to": "...", "recallable": false }]'],
  ['reads', 'one row per data package the app reads: [{ "package": "...", "fields": ["..."], "what": "..." }]'],
  ['held', 'one row per key family: [{ "what": "...", "holds": "...", "kind": "...", "usedFor": "...", "where": "...", "owner": "...", "readers": "...", "writers": [] }]'],
  ['elsewhere', 'one row per copy kept outside this node: [{ "what": "...", "status": "...", "where": "...", "controlledBy": "...", "deletion": "..." }]'],
];

/** Everything a stated map must carry before it is worth storing. */
function readMap(body: Partial<DataMap>, at: string): DataMap | string {
  // The refusal says what to send. Three measured cold builds in a row (2026-09-19) sent a map
  // without the spec, were told only that it must carry one, and had to find the shape elsewhere.
  // The spec stays REQUIRED: this write replaces the whole map, and a body without it is how a
  // half-written map would wipe a good one.
  if (body.spec !== DATA_MAP_SPEC) {
    return `A data map must have spec "${DATA_MAP_SPEC}". Send the WHOLE map in one object: `
      + `{ "spec": "${DATA_MAP_SPEC}", "what": "...", "usedFor": "...", "form": "one-person", "arrangement": "...", `
      + '"machinery": [], "leaves": [], "held": [ ...one row per key family... ], "elsewhere": [] }. '
      + 'This write REPLACES the map, which is why a body without the spec is refused rather than half-stored: read the map first '
      + '(aimeat_datamap_get, or GET on this address) and send all of it back. The fields of a `held` row and every allowed value are in '
      + 'the build specification: aimeat_handbook_get { tier: "build-app-atelier/data-map" }, or GET /v1/prompts/build-app-atelier/sections/data-map.';
  }
  // A list sent as anything but a list is refused with its shape. It was stored as an empty list
  // with no word: an AI wrote `leaves` as one sentence, and the map came back saying nothing leaves
  // (ninth walk, 15.12.2026). Left out or null still means an empty list.
  for (const [field, shape] of MAP_LISTS) {
    const v = body[field];
    if (v !== undefined && v !== null && !Array.isArray(v)) {
      return `The data map's "${field}" is a list (an array), and this one is a ${typeof v}: send [] for none, or ${shape}. Nothing was stored.`;
    }
  }
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  // A row is an object, and the texts every reader of a row works on are text: a number is kept as its digits.
  const rows = (Array.isArray(body.held) ? body.held : []) as unknown[];
  const notRow = rows.findIndex(r => !r || typeof r !== 'object' || Array.isArray(r));
  if (notRow >= 0) return `The data map's "held" has a row that is not an object (number ${notRow + 1}). Send ${MAP_LISTS.find(([f]) => f === 'held')![1]}. Nothing was stored.`;
  const rowText = (v: unknown): string => (typeof v === 'number' ? String(v) : str(v));
  const held = (rows as DataMapRow[]).map(r => ({
    ...r, what: rowText(r.what), why: rowText(r.why),
    ...(r.whereExactly === undefined ? {} : { whereExactly: rowText(r.whereExactly) }),
  }));
  // Who reads each part of the app's own space: refused with the reason when malformed, because a
  // part read with a wrong audience is content shown to the wrong people.
  const spaceProblems = [...appSpacePartProblems(body.space), ...appRowSpaceProblems((body.space as { rows?: unknown } | undefined)?.rows)];
  if (spaceProblems.length) return `The data map's space field: ${spaceProblems.join(' ')}`;
  const spaceRows = normalizeRowSpaces((body.space as { rows?: unknown } | undefined)?.rows);
  const spaceParts = Array.isArray(body.space?.parts) ? body.space.parts : [];
  const invites = readInvites(body.invites);
  const registers = readRegisters(body.registers);
  const aiAct = readAiAct(body.aiAct);
  return {
    spec: DATA_MAP_SPEC,
    what: str(body.what),
    usedFor: str(body.usedFor),
    form: body.form ?? 'unstated',
    arrangement: str(body.arrangement),
    machinery: Array.isArray(body.machinery) ? body.machinery : [],
    leaves: Array.isArray(body.leaves) ? body.leaves : [],
    ...(Array.isArray(body.reads) && body.reads.length ? { reads: body.reads } : {}),
    ...(invites ? { invites } : {}),
    ...(registers ? { registers } : {}),
    ...(aiAct ? { aiAct } : {}),
    ...(body.space ? {
      space: {
        parts: spaceParts.map(p => ({ kind: p.kind, prefix: p.prefix, audience: p.audience, ...(typeof p.holds === 'string' ? { holds: p.holds.slice(0, 200) } : {}) })),
        ...(spaceRows.length ? { rows: spaceRows } : {}),
      },
    } : {}),
    held,
    elsewhere: Array.isArray(body.elsewhere) ? body.elsewhere : [],
    // Somebody wrote this, so it is declared however it arrived. Nothing else may claim to be a map.
    source: 'declared',
    at,
  };
}

/**
 * State one app's map, replacing what it said before.
 *
 * The ACCOUNT is the check, not the role: an owner session and that owner's agent both write here
 * and a different PERSON never does. A granted app is refused outright — it is scoped to one app and
 * must not be able to restate another one's promises — and an outside app states its own map only.
 *
 * `space` is an access rule and not only a promise: it says who reads the app's own space. An agent
 * writes in that space with app:write (services/app-space/access.ts), so it opens a part to more people
 * with the same permission, or with the one that writes as the owner; without them the rest of the map
 * is stored, the space stays as it was and the answer says so.
 */
export async function stateProgramMap(
  storage: Storage, config: AimeatConfig, caller: DataMapCaller, appRef: string,
  body: Partial<DataMap>, at: string,
): Promise<ProgramMapResult | DataMapRefusal> {
  const ref = splitAppRef(appRef);
  if (!ref) {
    return { refusal: { status: 400, code: 'INVALID_INPUT', message: 'Name the app as "owner/name", e.g. "alice/shop".' } };
  }
  if (caller.ownerName !== ref.owner) {
    return { refusal: { status: 403, code: 'FORBIDDEN', message: 'This map belongs to another account.' } };
  }
  if (caller.roles.includes('app')) {
    return {
      refusal: {
        status: 403, code: 'FORBIDDEN',
        message: 'A granted app cannot write a data map. The owner states it.',
      },
    };
  }
  const parsed = readMap(body, at);
  if (typeof parsed === 'string') {
    return { refusal: { status: 400, code: 'INVALID_INPUT', message: parsed } };
  }
  const outside = outsideAppOf(ref.filename);
  if (outside) return stateOutsideProgramMap(storage, config, caller, { appRef, owner: ref.owner, app: outside }, parsed, at);
  if (caller.roles.includes('ecosystem')) return OUTSIDE_APP_OWN_MAP_ONLY;
  const record = await storage.getAppByOwnerName(ref.owner, ref.filename);
  if (!record) {
    return { refusal: { status: 404, code: 'NOT_FOUND', message: `No app "${appRef}" on this node.` } };
  }

  const deps = { storage, config };
  const opensSpace = isOwnerInPerson(caller) || scopeIsCovered(caller.scopes, 'app:write') || scopeIsCovered(caller.scopes, WRITE_AS_OWNER_SCOPE);
  let spaceKept = false;
  const put = await changeProgramMap(storage, config, caller, record.ownerGaii, ref.filename, async (now) => {
    // This write replaces the whole map, so a writer that was not shown every row keeps the ones it was not shown.
    const before: unknown = now?.reads;
    const reads = caller.readsDataProducts === true ? parsed.reads
      : await withUnseenReads(deps, record.ownerGaii, Array.isArray(before) ? before : [], parsed.reads ?? []);
    spaceKept = !opensSpace && opensSpaceWider(now?.space, parsed.space);
    return { ...body, reads: reads ?? [], ...(spaceKept ? { space: now?.space } : {}) };
  }, at);
  if ('refusal' in put) return put;
  // Who can see the app's data is read from this map, so a map that shares the data is where a
  // balancing test starts to be asked (services/compliance/lia-write.ts). Absent for every other app.
  const balancingTest = await balancingTestStep(deps, ref.owner, ref.filename);
  return { app: appRef, ...await mapToldTo(deps, record.ownerGaii, caller, put.map), stamp: put.stamp, findings: put.findings,
    ...(balancingTest ? { balancingTest } : {}), ...(spaceKept ? { spaceKept: SPACE_KEPT } : {}) };
}

/** The refusal an outside app gets for any map but its own, a hosted app's included. */
export const OUTSIDE_APP_OWN_MAP_ONLY: DataMapRefusal = {
  refusal: { status: 403, code: 'FORBIDDEN', message: 'An outside app states its own data map only.' },
};

/** State the map of an outside app of the caller's own account. */
async function stateOutsideProgramMap(
  storage: Storage, config: AimeatConfig, caller: DataMapCaller,
  named: { appRef: string; owner: string; app: string }, map: DataMap, at: string,
): Promise<ProgramMapResult | DataMapRefusal> {
  const geai = buildGEAI(named.app, named.owner, config.nodeId);
  if (!mayStateOutsideAppMap(caller, geai)) return OUTSIDE_APP_OWN_MAP_ONLY;
  const notConnected: DataMapRefusal = { refusal: { status: 404, code: 'NOT_FOUND', message: `No outside app "${named.app}" is connected to this account.` } };
  if (!await storage.getEcosystemApp(geai)) return notConnected;
  const written = await writeOutsideAppMap({ storage, config },
    { principal: caller.principal, targetGaii: geai, roles: caller.roles, scopes: caller.scopes }, geai, map);
  if (!written.ok) {
    return { refusal: { status: written.status, code: written.code ?? 'WRITE_REFUSED', message: written.message ?? 'The map could not be stored.' } };
  }
  // Removed while the map was being stored: the map goes too, or the next app of the name would have it.
  if (!await storage.getEcosystemApp(geai)) {
    await forgetOutsideAppMap(storage, geai);
    return notConnected;
  }
  emitChange('ecosystem-apps');
  return { app: named.appRef, dataMap: map, stamp: { ...stampFor(map, named.app, at), docKey: OUTSIDE_APP_MAP_KEY }, findings: checkMap(map, at).findings };
}

/**
 * Store a map beside an app that already exists, and stamp the manifest from it.
 *
 * The three steps that make a map real — validate it, write the record, restamp the app — with no
 * opinion about who may do it. Its two callers answer that differently and both are right:
 * stateProgramMap above is a person or their agent editing their own app's promises, and the
 * package installer is an app arriving from somewhere else carrying the map its author wrote.
 *
 * The stamp is computed HERE rather than carried, and that is the whole reason a package ships the
 * map document instead of the stamp: a stamp addresses `apps.<id>.datamap`, and the installed copy's
 * id is not the author's. Carried, it would point at a record that does not exist on this node.
 */
export async function putProgramMap(
  storage: Storage, config: AimeatConfig, caller: DataMapCaller,
  ownerGhii: string, filename: string, body: Partial<DataMap>, at: string,
): Promise<StoredMap | DataMapRefusal> {
  return changeProgramMap(storage, config, caller, ownerGhii, filename, () => body, at);
}

/** What a stored map write answers. */
interface StoredMap { map: DataMap; stamp: DataMapStamp; findings: MapCheck['findings'] }

/**
 * Store the map that `change` makes from the one that stands, on the version it was read at. When somebody
 * else stored the map meanwhile, the read and the change run again, so two writers of one map lose
 * neither's change: a tie does not bring back a part of the space the owner has just closed. `change` may
 * run more than once, so it depends only on what it is given; a refusal it answers ends the write.
 *
 * The app is read before the write, to store a closed app's map private, and again after it: an app
 * closed while the map was being stored closes this map too.
 */
export async function changeProgramMap(
  storage: Storage, config: AimeatConfig, caller: DataMapCaller, ownerGhii: string, filename: string,
  change: (now: DataMap | null) => Partial<DataMap> | DataMapRefusal | Promise<Partial<DataMap> | DataMapRefusal>, at: string,
): Promise<StoredMap | DataMapRefusal> {
  const appId = appIdOf(filename);
  const writeCaller: MemoryWriteCaller = {
    principal: caller.principal,
    targetGaii: `${caller.ownerName}@${config.nodeId}`,
    roles: caller.roles,
    scopes: caller.scopes,
  };
  for (let attempt = 0; ; attempt++) {
    const now = await readMapWithVersion(storage, writeCaller.targetGaii, appId);
    const body = await change(now.map);
    if ('refusal' in body) return body;
    const parsed = readMap(body, at);
    if (typeof parsed === 'string') {
      return { refusal: { status: 400, code: 'INVALID_INPUT', message: parsed } };
    }
    const app = await storage.getApp(ownerGhii, filename);
    const written = await writeAppDataMap({ storage, config }, writeCaller, appId, parsed, { keepPrivate: mapIsClosed(app), expectedVersion: now.version });
    if (!written.ok) {
      if (written.code === 'VERSION_CONFLICT' && attempt + 1 < CAS_ATTEMPTS) {
        await casPause(attempt);
        continue;
      }
      return {
        refusal: {
          status: written.status, code: written.code ?? 'WRITE_REFUSED',
          message: written.message ?? 'The map could not be stored.',
        },
      };
    }
    const after = await storage.getApp(ownerGhii, filename);
    if (after) await closeMapWithApp(storage, after, appId);

    // The app's declared scopes decide whether the map must say that the app invites people.
    const scopes = declaredScopesOf(app);
    const stamp = stampFor(parsed, appId, at, scopes);
    await storage.updateAppMeta(ownerGhii, filename, { dataMap: stamp });
    // The app's stamp changed, and with it what the law asks of the app: an open App Catalog reads both again.
    emitChange('apps');
    // The key prefixes an agent's write is checked against come from the maps (services/data-map-record/declared-key-prefixes.ts).
    forgetOwnerAppKeyPrefixes(ownerGhii);
    return { map: parsed, stamp, findings: checkMap(parsed, at, scopes, { registersParties: await registersParties(storage, config, ownerGhii, caller.ownerName, filename) }).findings };
  }
}

export interface HandsAnswer {
  key: string;
  hands: {
    writer: string; writes: number; deletes: number;
    firstAt: string; lastAt: string; namespace: string;
  }[];
  notCovered: string[];
  /**
   * What this caller's answer leaves out, for a caller that does not read every record of the owner.
   * Given on every such answer, not only when rows were left out, so its presence says nothing about
   * whether a hidden record exists.
   */
  note?: string;
}

/** Said the same way wherever a tally number is rendered. */
export const HANDS_NOT_COVERED = [
  'Counting started when this was switched on. A key written before that and never written since has no writers counted here, and never will.',
  'It counts the writes a person, an agent or an app made. AIMEAT also writes to your store on its own, and those writes are not counted.',
];

/** The note of an answer that covers only the caller's own records: an ecosystem app or a visitor. */
export const HANDS_OWN_ONLY_NOTE = 'This answer covers the records this app or session keeps itself. '
  + 'The account owner sees the writers on every record of the account.';

/** The caller facts the tally needs: services/caller-context.ts, from callerOf(req) or the MCP session. */
export type HandsCaller = Pick<CallerContext, 'principal' | 'owner' | 'kind' | 'inPerson' | 'visitor' | 'has' | 'auth' | 'principalView'>;

/**
 * How many hands have been on one key.
 *
 * OWNER SCOPE, because a namespace is not an account. An agent writing its own copy of a key lands
 * under the AGENT, so an owner asking about their own key would otherwise be told nobody had touched
 * it while their agent was writing it every minute.
 *
 * THE SAME READ RULE AS GET /v1/memory/:key?owner_scope=true (routes/memory/key.ts) and MCP
 * aimeat_memory_read. The tally holds no visibility, so until 2026-10-22 an agent without
 * memory:read-as-owner and an ecosystem app learned that the owner or a sibling agent kept a private
 * record under a key, who wrote it and when, while every read path answered that record as absent
 * (secaudit 2026-10, v88). Now:
 *   - the owner in person, an app grant and an agent holding memory:read-as-owner get every namespace
 *     of the owner, as before (owner-scope-read.ts readsAsOwner);
 *   - any other same-owner caller gets its own namespace, and another namespace's rows only while that
 *     namespace's record of the key is one a same-owner reader may see (owner, members or public
 *     visibility); a hidden or deleted record of another namespace answers as an absent one;
 *   - an ecosystem app and a session from another node get their own namespace only, because the
 *     owner-scope read excludes both (an ecosystem app is fenced to its granted data areas, and a
 *     visitor's account name is the local part of an account on another node);
 *   - the organism rule applies to an `organism.` key outside the caller's own namespace, as on
 *     the read paths (organismReadableRecords, secaudit 2026-10, v57).
 */
export async function handsOnKey(
  storage: Storage, config: AimeatConfig, caller: HandsCaller, key: string,
): Promise<HandsAnswer> {
  const ownOnly = caller.kind === 'ecosystem' || caller.visitor;
  let namespaces: string[];
  if (ownOnly) {
    // An ecosystem app's organism key needs a granted read area, as on GET /v1/memory/:key.
    namespaces = caller.kind === 'ecosystem' && !(await ecoMayReadKey(storage, caller.auth.sub, key))
      ? [] : [caller.principal];
  } else {
    const ownerGhii = `${caller.owner}@${config.nodeId}`;
    const agents = await storage.getAgentsByOwner(caller.owner);
    namespaces = [...new Set([ownerGhii, caller.principal, ...agents.map(a => a.gaii)])];
  }
  const all = !ownOnly && readsAsOwner(caller);
  const organismOpen = ownOnly
    || (await organismReadableRecords({ storage, config }, caller, [{ key }])).length > 0;
  const shown = await Promise.all(namespaces.map(async (ns) => {
    if (ns === caller.principal) return true;
    if (!organismOpen) return false;
    if (all) return true;
    const record = await storage.getMemory(ns, key);
    return !!record && visibleToSameOwnerReader(record, caller.principal);
  }));
  const rows = (await Promise.all(
    namespaces.filter((_, i) => shown[i]).map(ns => storage.listMemoryWriteTally({ ownerGaii: ns, key })),
  )).flat();
  // Each namespace query is ordered on its own; the merged list is newest first, as the contract
  // states (feature-list audit #50).
  rows.sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));
  // An operator service's agent that learns who wrote the person's record writes their feed line.
  if (all) noteServiceRead(caller.principal, rows.filter(r => r.ownerGaii !== caller.principal).slice(0, 1).map(() => ({ key })));

  return {
    key,
    hands: rows.map(r => ({
      writer: r.writerPrincipal, writes: r.writeCount, deletes: r.deleteCount,
      firstAt: r.firstAt, lastAt: r.lastAt, namespace: r.ownerGaii,
    })),
    notCovered: HANDS_NOT_COVERED,
    ...(ownOnly ? { note: HANDS_OWN_ONLY_NOTE } : all ? {} : { note: READ_AS_OWNER_NOTE }),
  };
}
