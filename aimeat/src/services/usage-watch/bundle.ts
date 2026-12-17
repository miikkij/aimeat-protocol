/**
 * @file src/services/usage-watch/bundle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two reads of the usage watch for someone outside the Security page:
 *
 *   THE INVESTIGATION BUNDLE (D5). One finding with everything it rests on, as one JSON document an
 *   investigator, an insurer or an authority can keep: the finding, its steps, and the timeline of
 *   its caller or network around it (the usage calls and the refusal log's lines). The node signs the
 *   SHA-256 of the bundle's canonical JSON with its Ed25519 and ML-DSA-65 keys (services/attestation.ts),
 *   so anyone who holds the attestation id checks at GET /v1/attestations/:id that the bundle is the
 *   one the node made, unchanged. The making is written to the operator's log.
 *
 *   A PERSON'S OWN FINDINGS (G6). What the watch recorded about the person's own account or agents:
 *   the rule's title, the reason in plain words, the class, severity, times and count, and never
 *   another caller's address or evidence. A finding whose step the operator still holds back from the
 *   person (a notice deferred during an open case) is left out until the notice goes.
 * @structure investigationBundle · findingsOfPerson · BUNDLE_ATTESTATION_KIND
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 6).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config-types.js';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { canonicalJson, createNodeAttestation } from '../attestation.js';
import { getFinding, listFindings } from './findings-store.js';
import { logLook, readTimeline, type WatchActor } from './investigate.js';
import { readSteps } from './steps-store.js';

export const BUNDLE_ATTESTATION_KIND = 'usage-watch-bundle';
const AROUND_MS = 60 * 60_000;

/** One finding with its steps and timeline, signed by the node; null for an unknown id. */
export async function investigationBundle(config: AimeatConfig, storage: Storage, by: WatchActor, id: string) {
  const f = await getFinding(storage, config.nodeId, id);
  if (!f) return null;
  const from = new Date(Date.parse(f.first_at) - AROUND_MS).toISOString();
  const to = new Date(Date.parse(f.last_at) + AROUND_MS).toISOString();
  const timeline = await readTimeline(config, storage, by, {
    ...(f.actor ? { actor: f.actor } : { source: f.source }), from, to, limit: 1000,
  });
  const steps = (await readSteps(storage, config.nodeId)).filter(s => s.finding === f.id);
  const madeAt = new Date().toISOString();
  const bundle = {
    type: 'aimeat.usage-watch-bundle/v1', node: config.nodeId, made_at: madeAt, made_by: by.principal,
    finding: f, steps, timeline: { from, to, ...timeline },
  };
  const sha256 = createHash('sha256').update(canonicalJson(bundle)).digest('hex');
  const attestation = await createNodeAttestation(storage, config, {
    kind: BUNDLE_ATTESTATION_KIND, reference: f.id,
    payload: { type: bundle.type, node: config.nodeId, finding: f.id, made_at: madeAt, bundle_sha256: sha256, lines: timeline.lines.length, steps: steps.length },
  });
  logLook(by, 'usage_watch.bundle', { finding: f.id, attestation: attestation.id });
  return {
    bundle, sha256, attestation: attestation.id, verify_url: `${config.baseUrl}/v1/attestations/${attestation.id}`,
    how_to_verify: 'Compute the SHA-256 of the canonical JSON of `bundle` (keys sorted, no spaces) and compare it with bundle_sha256 in the attestation; GET verify_url says whether the node\'s signatures hold.',
  };
}

/** Whether a finding is about this person: their own account, or one of their agents. */
const isPersons = (f: { owner: string; actor: string }, ghii: string) => f.owner === ghii || (!!f.actor && ownerGhiiOf(f.actor) === ghii);

/** The findings about a person's own account and agents, without anyone else's details (G6). */
export async function findingsOfPerson(storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'usageWatchRetentionDays'>, ghii: string) {
  const now = Date.now();
  const steps = await readSteps(storage, config.nodeId);
  const heldBack = new Set(steps.filter(s => s.finding && s.notify_after && Date.parse(s.notify_after) > now).map(s => s.finding as string));
  const { items } = await listFindings(storage, config.nodeId, config.usageWatchRetentionDays, { limit: 1000 });
  return items
    .filter(f => isPersons(f, ghii) && !heldBack.has(f.id))
    .map(f => ({
      id: f.id, title: f.title, reason: f.reason, class: f.class, severity: f.severity, mode: f.mode, status: f.status,
      count: f.count, first_at: f.first_at, last_at: f.last_at, ...(f.own_automation ? { own_automation: true } : {}),
    }));
}
