/**
 * @file src/services/usage-watch/person-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a step or a finding of the usage watch names a person, and the same step or
 *   finding with a pseudonym there. Pure: the erasure (usage-watch/erasure.ts) and the write of a
 *   finding whose account went meanwhile (findings-store.ts) read and write the store. Full identities,
 *   and the account of `name/thing`, are read by the incidents' own renamer (incident/person-names.ts);
 *   this file adds the places only the watch has:
 *   - a target or a group value that is the account (`account:alice`, or the bare name of a registration);
 *   - a segment of a request path (`/v1/owners/alice/exports`). The first segment after the version is
 *     the route's own word, and an account can have the name of one, so it stays;
 *   - the networks of a step or a finding about the person, which are the person's own addresses;
 *   - the note of the person's review request, which is their own words.
 *   An incident that a confirmed finding opened holds a copy of the finding, which loses the same places
 *   (incidentRenamer, used by incident/erasure.ts and security-incident.ts).
 * @structure watchRenamer(person, pseudonym) -> { theirs, step, finding, line, target } · incidentRenamer · Person
 * @usage const next = watchRenamer({ name, ghii }, pseudonym).finding(f);
 * @version-history
 *   v1.1.0 — 2026-12-23 — incidentRenamer: the copy of a finding in its incident (change-prover, security review portion 49).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49, F-7f5bf55523).
 */
import type { SecurityIncidentValue } from '../security-incident.js';
import { decodeUriSegment } from '../../utils/uri-decode.js';
import { renamer } from '../incident/person-names.js';
import type { EvidenceLine, WatchFinding, WatchStep } from './types.js';

export interface Person { name: string; ghii: string }

export type WatchRenamer = ReturnType<typeof watchRenamer>;

export function watchRenamer(person: Person, pseudonym: string) {
  const r = renamer(person, pseudonym);
  /** Every full identity, and the bare name where the incidents' renamer reads it, in any value. */
  const known = <T>(v: T): T => (r.incident({ actor: '', v } as unknown as SecurityIncidentValue) as unknown as { v: T }).v;
  /** Whether a value is the person: their account, their agent, or `account:` and the like before the name. */
  const theirs = (id: string | undefined): boolean => !!id && r.names(id.replace(/^(?:account|person|owner):/, ''));
  /** A segment that is no valid encoding is compared as it is. */
  const decoded = (s: string): string => (decodeUriSegment(s) ?? s).toLowerCase();
  const path = (s: string): string => s.replace(/(^|\s)(\/[^\s?#]*)/g, (_m, before: string, p: string) => {
    const parts = p.split('/');
    const first = /^v\d+$/.test(parts[1] ?? '') ? 3 : 2;
    return before + parts.map((x, i) => (i >= first && theirs(decoded(x)) ? pseudonym : x)).join('/');
  });
  const text = (s: string): string => path(known(s));
  /** A field whose whole value can be the account. */
  const target = (s: string): string => (theirs(s) ? s.replace(/^((?:account|person|owner):)?.*$/s, `$1${pseudonym}`) : text(s));
  const line = (e: EvidenceLine): EvidenceLine => ({ ...known(e), act: text(e.act), target: target(e.target), ...(theirs(e.actor) ? { source: '' } : {}) });

  const step = (s: WatchStep): WatchStep => {
    const mine = theirs(s.target.account) || theirs(s.target.actor);
    const next = known(s);
    return {
      ...next, target: { ...next.target, ...(s.target.act ? { act: text(s.target.act) } : {}), ...(mine && s.target.source ? { source: '' } : {}) },
      ...(next.review && mine ? { review: { ...next.review, note: '' } } : {}),
    };
  };
  const finding = (f: WatchFinding): WatchFinding => {
    const mine = theirs(f.owner) || theirs(f.actor);
    const next = known(f);
    return {
      ...next, evidence: f.evidence.map(line),
      group: Object.fromEntries(Object.entries(f.group).map(([k, v]) => [k, mine && k === 'source' ? '' : target(v)])),
      ...(mine ? { source: '', related: { ...next.related, sources: [] } } : {}),
    };
  };
  return { theirs, step, finding, line, target };
}

/** The incidents' renamer, which takes the person out of the finding an incident of the watch holds too. */
export function incidentRenamer(person: Person, pseudonym: string): ReturnType<typeof renamer> {
  const r = renamer(person, pseudonym);
  const watch = watchRenamer(person, pseudonym);
  const incident = (value: SecurityIncidentValue): SecurityIncidentValue => {
    const next = r.incident(value);
    const found = value.type === 'usage_watch' ? value.report?.finding as WatchFinding | undefined : undefined;
    if (!found || !Array.isArray(found.evidence)) return next;
    const finding = watch.finding(found);
    // Without an actor the incident names the network, which is the person's when the finding is about them.
    const network = !!found.source && !finding.source && value.actor === found.source;
    return { ...next, ...(network ? { actor: pseudonym } : {}), report: { ...next.report, finding: finding as unknown as Record<string, unknown> } };
  };
  return { ...r, incident };
}
