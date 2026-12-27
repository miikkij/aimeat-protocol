/**
 * @file public/js/home-state.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one read of GET /v1/home/state, named. Four blocks want it — the nameplate, the
 *   mat line, the fleet line and the playbooks — and it is one endpoint, so it is one read.
 *
 *   A thin naming of shared-read.js rather than a second mechanism beside it: one way to share a
 *   read on these pages, not two that drift.
 * @structure useHomeState
 * @usage const { state, playbooks, view, ready } = useHomeState();
 * @version-history
 *   v1.2.0 — 2026-12-26 — Carries `view`: which view of the signed-in pages this account sees.
 *   2026-12-27 — Moved from views/surface/ (folder boundaries).
 *   v1.1.0 — 2026-10-01 — Carries `journey`, the seven stages of the person's path.
 *   v1.0.0 — 2026-08-26 — Initial.
 */
import { useShared } from '/js/shared-read.js';

/** Domains that can change what /v1/home/state says. */
const DOMAINS = ['home', 'agents', 'portfolio', 'agent-onboarding', 'ghii'];

export function useHomeState() {
  const { data, ready } = useShared('home-state', '/v1/home/state', DOMAINS, (d) => ({
    state: d?.state ?? null,
    journey: d?.journey ?? null,
    view: d?.view ?? null,
    playbooks: Array.isArray(d?.playbooks) ? d.playbooks : [],
    steps: Array.isArray(d?.steps) ? d.steps : [],
    question: d?.question ?? null,
    clientOptions: d?.client_options ?? null,
  }));
  return {
    state: data?.state ?? null,
    journey: data?.journey ?? null,
    view: data?.view ?? null,
    playbooks: data?.playbooks ?? [],
    steps: data?.steps ?? [],
    question: data?.question ?? null,
    clientOptions: data?.clientOptions ?? null,
    ready,
  };
}
