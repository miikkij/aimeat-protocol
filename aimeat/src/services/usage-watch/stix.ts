/**
 * @file src/services/usage-watch/stix.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch's findings as threat intelligence (F6): a STIX 2.1 bundle, and a
 *   read-only TAXII 2.1 collection that serves the same objects to a threat intelligence platform
 *   (OpenCTI, MISP's TAXII client, a SIEM's TAXII feed).
 *
 *   WHAT IS SHARED. Only findings that name a network (a caller's address, cut to the node's
 *   precision), and of them only those the operator asks for: confirmed ones by default. For each:
 *   an `indicator` whose pattern is the network (`[ipv4-addr:value ISSUBSET '198.51.100.0/24']`),
 *   valid from the finding's first act and for 30 days, labelled with the class and severity; an
 *   `attack-pattern` per MITRE ATT&CK id with its external reference; and a `relationship`
 *   `indicates` from the indicator to each pattern. The node is the `identity` that created them.
 *   Never a person's account, an agent, a path or evidence: a network is what another organisation
 *   can act on, and nothing else of a person's leaves the node here.
 * @structure stixBundle · TAXII_COLLECTION_ID · taxiiDiscovery · taxiiApiRoot · taxiiCollections
 * @version-history
 *   v1.0.2 — 2026-12-23 — Only a valid address or network becomes a pattern, and a finding stored without
 *     tags does not end the bundle (security review portion 49, F-542494f5c9).
 *   v1.0.1 — 2026-12-18 — Ids are UUID version 8 over SHA-256, not version 5 over SHA-1 (code scanning #1895).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 6).
 */
import { createHash } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import type { WatchFinding } from '../usage-watch-record/types.js';

export const TAXII_MEDIA = 'application/taxii+json;version=2.1';
export const STIX_MEDIA = 'application/stix+json;version=2.1';
export const TAXII_COLLECTION_ID = '4f1c6d2e-9a3b-5c7d-8e1f-a0b2c4d6e8f0';
const VALID_DAYS = 30;

/**
 * A STIX id whose UUID part is derived from a name, so one finding always gets the same ids. The UUID is
 * version 8 (RFC 9562, a name hashed with SHA-256), not version 5, whose SHA-1 the id does not need.
 */
function sid(type: string, name: string): string {
  const h = createHash('sha256').update(`aimeat:${name}`).digest('hex');
  return `${type}--${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * The STIX pattern of a network: an IPv4 or IPv6 range, or one address. Null for anything that is not
 * one: the text goes into a pattern another organisation's tools run, and a caller can choose the
 * address behind a proxy that passes a header on.
 */
function patternOf(source: string): string | null {
  const m = /^([^/%]+)(?:\/(\d{1,3}))?$/.exec(source);
  if (!m) return null;
  const v = isIPv4(m[1]) ? 4 : isIPv6(m[1]) ? 6 : 0;
  const whole = v === 4 ? 32 : 128;
  const bits = m[2] === undefined ? whole : Number(m[2]);
  return v && bits <= whole ? `[ipv${v}-addr:value ISSUBSET '${m[1]}/${bits}']` : null;
}

/** The node's findings as one STIX 2.1 bundle; a finding without a network is left out. */
export function stixBundle(findings: readonly WatchFinding[], node: { nodeId: string; baseUrl: string }): { type: 'bundle'; id: string; objects: Array<Record<string, unknown>> } {
  const identity = sid('identity', node.nodeId);
  const now = new Date().toISOString();
  const objects: Array<Record<string, unknown>> = [{
    type: 'identity', spec_version: '2.1', id: identity, created: now, modified: now,
    name: `AIMEAT node ${node.nodeId}`, identity_class: 'system', contact_information: node.baseUrl,
  }];
  const patterns = new Map<string, Record<string, unknown>>();
  for (const f of findings) {
    const pattern = f.source ? patternOf(f.source) : null;
    if (!pattern) continue;
    const created = f.first_at || now;
    const indicator = sid('indicator', f.id);
    objects.push({
      type: 'indicator', spec_version: '2.1', id: indicator, created_by_ref: identity, created, modified: f.last_at || created,
      name: f.title, description: f.reason, indicator_types: [f.class === 'attack' ? 'malicious-activity' : f.class === 'harmless' ? 'benign' : 'anomalous-activity'],
      pattern, pattern_type: 'stix', valid_from: created,
      valid_until: new Date(Date.parse(created) + VALID_DAYS * 86_400_000).toISOString(),
      labels: [`class:${f.class}`, `severity:${f.severity}`, `rule:${f.rule}`],
      confidence: f.status === 'confirmed' ? 85 : 50,
      external_references: [{ source_name: 'aimeat-usage-watch', external_id: f.id }],
    });
    for (const tech of f.tags?.attack ?? []) {
      const ap = sid('attack-pattern', tech);
      if (!patterns.has(tech)) {
        patterns.set(tech, {
          type: 'attack-pattern', spec_version: '2.1', id: ap, created_by_ref: identity, created: now, modified: now, name: tech,
          external_references: [{ source_name: 'mitre-attack', external_id: tech, url: `https://attack.mitre.org/techniques/${tech.replace('.', '/')}/` }],
        });
      }
      objects.push({
        type: 'relationship', spec_version: '2.1', id: sid('relationship', `${f.id}:${tech}`), created_by_ref: identity,
        created, modified: created, relationship_type: 'indicates', source_ref: indicator, target_ref: ap,
      });
    }
  }
  objects.push(...patterns.values());
  return { type: 'bundle', id: sid('bundle', `${node.nodeId}:${now}`), objects };
}

/** TAXII 2.1 discovery: one API root, the usage watch's. */
export function taxiiDiscovery(base: string) {
  return { title: 'AIMEAT usage watch', description: 'Findings of this node\'s usage watch, as STIX 2.1.', default: `${base}/`, api_roots: [`${base}/`] };
}

/** TAXII 2.1 API root information. */
export function taxiiApiRoot() {
  return { title: 'AIMEAT usage watch', versions: [TAXII_MEDIA], max_content_length: 10_485_760 };
}

/** The one collection: read-only. */
export function taxiiCollections() {
  return {
    collections: [{
      id: TAXII_COLLECTION_ID, title: 'Usage watch findings', description: 'Networks the usage watch found attacking or misusing this node, with their ATT&CK techniques.',
      can_read: true, can_write: false, media_types: [STIX_MEDIA],
    }],
  };
}
