/**
 * @file src/storage/erased-seller-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What becomes of an erased account's name where it stands inside an address in somebody
 *   else's record: the product a call used (`apptool:<name>/shop.html/quote`, `datapkg:<name>/prices/read`),
 *   the skill it loaded (`skill:<name>/notes`), the app it was made in (`<name>/shop.html`), the app that
 *   acted for the person (`meta.app` of a call), the same in the lines of a person's event list, and the
 *   app a fork was made from (`manifest.forkedFrom.owner`). The name becomes the erasure's pseudonym and
 *   the rest of the address stays, so the same product still reads as one product, with its sums and times.
 *
 *   Both providers read and write the rows (repos/seller-names-erasure.ts, methods/seller-names-erasure.ts);
 *   what a row becomes is decided here.
 *
 *   A VALUE THAT ONLY LOOKS THE SAME STAYS. A usage coordinate without a kind may be `<app owner>/<file>`,
 *   `<account>/<extension>/<action>`, `<MCP server>/<tool>` or `<extension>/<action>`, and the last two hold
 *   a name anybody chose. So a bare first part is taken for the account only where the row says it is one.
 *   A row whose other party is an account of another node names that node's account.
 * @structure SELLER_USAGE_TABLES · APP_USAGE_TABLES · EVENT_TABLES · SellerSide · sellerPrefixes(name) ·
 *   usageWithoutSeller(row, name, ghiis, pseudonym) · EventNames · eventPatterns(name, ghiis) · eventWithoutParty(row, who)
 * @usage const left = usageWithoutSeller(row, 'alice', ['alice@node'], pseudonym); // { coordinate, appId } | null
 * @version-history
 *   v1.2.0 — 2027-01-02 — The app that made a call for the person (`meta.app`, middleware/trail-recorder.ts).
 *   v1.1.0 — 2026-12-30 — The coordinate of a loaded skill too.
 *   v1.0.0 — 2026-12-26 — Initial (Jouni; security review U3-3, U3-4).
 */
import { ACCOUNT_COORDINATES } from '../utils/coordinate-kinds.js';
import { decodeUriSegment } from '../utils/uri-decode.js';
import { ERASED_PARTY_PREFIX } from './erased-party.js';
import { ACCOUNT_NAME_FIELDS, mapJsonStrings, type ErasedNames } from './erased-names.js';

/** When a row of a usage table was written: a time as text, or the bucket (a day or an hour) it counts. */
export type UsageTime = 'ts' | 'bucket';

/** The usage tables whose rows name a product and an app, in coordinate, appId and the other party. A call (`ts`) also has `meta.app`. */
export const SELLER_USAGE_TABLES: ReadonlyArray<{ pg: string; sqlite: string; at: UsageTime }> = [
  { pg: 'UsageCall', sqlite: 'usage_calls', at: 'ts' },
  { pg: 'UsageCallArchive', sqlite: 'usage_calls_archive', at: 'ts' },
  { pg: 'UsageRollup', sqlite: 'usage_rollup', at: 'bucket' },
];

/** The AI usage of other accounts, which names the app the AI ran in (`<name>/shop.html`). */
export const APP_USAGE_TABLES: ReadonlyArray<{ pg: string; sqlite: string }> = [
  { pg: 'AgentUsageEvent', sqlite: 'agent_usage_event' },
  { pg: 'AgentUsageEventArchive', sqlite: 'agent_usage_event_archive' },
];

/** The two tables of the account events: the last ones and the older ones. */
export const EVENT_TABLES: ReadonlyArray<{ pg: string; sqlite: string }> = [
  { pg: 'AccountEvent', sqlite: 'account_events' },
  { pg: 'AccountEventArchive', sqlite: 'account_events_archive' },
];

const KINDS = ACCOUNT_COORDINATES;

/** Every start a coordinate of a product of `name` can have: with each kind, and with none. */
export const sellerPrefixes = (name: string): string[] => ['', ...KINDS].map(k => `${k}${name}/`);

/** The parts of a usage row that can name the seller. */
export interface SellerSide { surface: string; coordinate: string; appId: string; counterpartyGhii: string }

/** The row's coordinate and app with the name replaced, or null when neither names this account. */
export function usageWithoutSeller(row: SellerSide, name: string, ghiis: readonly string[], pseudonym: string): Pick<SellerSide, 'coordinate' | 'appId'> | null {
  const party = row.counterpartyGhii;
  const node = party.includes('@') ? party.slice(party.lastIndexOf('@')) : null;
  if (node !== null && !ghiis.some(g => g.endsWith(node))) return null;
  const own = `${name}/`;
  const inTheirApp = row.appId.startsWith(own);
  const appId = inTheirApp ? pseudonym + row.appId.slice(name.length) : row.appId;
  const kind = KINDS.find(k => row.coordinate.startsWith(k)) ?? '';
  const rest = row.coordinate.slice(kind.length);
  const theirs = rest.startsWith(own) && (kind !== '' || inTheirApp || row.surface === 'app'
    // `<account>/<extension>/<action>`; an extension's own bare name has no second slash.
    || (row.surface === 'extension' && rest.includes('/', own.length))
    || party.startsWith(ERASED_PARTY_PREFIX) || ghiis.some(g => party === g || party.endsWith(`#${g}`)));
  const coordinate = theirs ? kind + pseudonym + rest.slice(name.length) : row.coordinate;
  return theirs || inTheirApp ? { coordinate, appId } : null;
}

/** The parts of an account event that can name a person. */
export interface EventNames { at: string; actorGaii: string; subject: string; link: string; data: unknown }

/** The fields of an event's data that hold an account's bare name, beside those of every record. */
const EVENT_PARTY_FIELDS: ReadonlySet<string> = new Set(['who', 'seller', 'buyer']);

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, m => `\\${m}`);
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * LIKE patterns, escaped with a backslash, that find the events which may name the account. `any` is asked
 * first of the four columns joined: every other pattern holds one of its names, and one test for each row
 * costs a tenth of all of them.
 */
export function eventPatterns(name: string, ghiis: string[]): { any: string[]; data: string[]; subject: string[]; link: string[] } {
  const n = escapeLike(name);
  const full = [...new Set(ghiis)].map(g => `%${escapeLike(g)}%`);
  // An identity with the name in it is found by the name; one from another name is asked as it stands.
  const any = [name, ...new Set(ghiis.filter(g => !g.includes(name)))].map(s => `%${escapeLike(s)}%`);
  // A link may hold the identity percent-encoded, so any link with the name in it is read.
  return { any, data: [`%"${n}"%`, `%"${n}/%`, `%:${n}/%`, ...full], subject: [`${n}/%`, `%:${n}/%`, ...full], link: [`%${n}%`] };
}

/** The path parts after which a link of the node names an account by its bare name. */
const LINK_OWNER = new Set(['apps', 'app', 'dataset', 'pub', 'fork']);

/** Whether a link leads to something of the account: that page is gone, and the next holder's could take its place. */
function leadsToParty(link: string, who: ErasedNames): boolean {
  // A part whose percent sign does not decode is that part as it stands.
  const parts = link.split(/[?#]/, 1)[0]!.split('/').map(p => decodeUriSegment(p) ?? p);
  return parts.some((p, i) => (p === who.name ? LINK_OWNER.has(parts[i - 1] ?? '') : who.is(p)));
}

/**
 * A line of somebody else's event list without the account's name, or null when it does not name it. The
 * kind, the time, the amounts and the titles stay. A title a person wrote may hold the name as a word, so
 * a bare name is replaced only as a whole value of a field for a name, or as the owner in an address.
 */
export function eventWithoutParty(row: EventNames, who: ErasedNames): EventNames | null {
  if (!who.within(row.at)) return null;
  const product = new RegExp(`(^|[\\s,(])(${KINDS.map(escapeRegExp).join('|')})${escapeRegExp(who.name)}(?=/)`, 'g');
  const whole = new RegExp(`^((?:[a-z]+:)?)${escapeRegExp(who.name)}(?=/\\S+$)`);
  const text = (s: string): string => who.text(s).replace(product, `$1$2${who.pseudonym}`).replace(whole, `$1${who.pseudonym}`);
  const next: EventNames = {
    at: row.at,
    actorGaii: who.is(row.actorGaii) ? who.pseudonym : row.actorGaii,
    subject: text(row.subject),
    link: row.link && leadsToParty(row.link, who) ? '' : row.link,
    data: mapJsonStrings(row.data, false, (nameField, key) => (key === null ? nameField : ACCOUNT_NAME_FIELDS.has(key) || EVENT_PARTY_FIELDS.has(key)),
      (s, nameField) => (nameField && s === who.name ? who.pseudonym : text(s))),
  };
  const same = next.actorGaii === row.actorGaii && next.subject === row.subject && next.link === row.link && next.data === row.data;
  return same ? null : next;
}
