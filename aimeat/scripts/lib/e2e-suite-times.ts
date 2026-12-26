/**
 * @file scripts/lib/e2e-suite-times.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one E2E suite costs: its measured seconds from test/e2e-suite-times.json, and whether the
 *   runner starts a node in front of it (RUNNER_NODE_FREE). The runner's plan (test/run-e2e-plan.ts) and the
 *   choice of suites for a change (e2e-reach.ts) weigh a suite with the same numbers.
 *
 *   IT IS HERE AND NOT IN test/ because `pnpm build` compiles scripts/ and the Docker image has no test/ folder.
 * @structure RUNNER_NODE_FREE · needsRunnerNode() · coverageRun() · suiteSeconds() · laneWeight()
 * @usage laneWeight('e2e-boards', 'postgres-kysely', 8.6)
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved from test/run-e2e-plan.ts, whose history says when a suite joined the list.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Suites that never reach the runner's node. Each was found by reading its source (no E2E_BASE, no
 * 40251, no server-db, no helper that reads either) and then run with no runner node on both backends.
 */
export const RUNNER_NODE_FREE: readonly string[] = [
    'e2e-account-events-task-keep',
    'e2e-ai-capabilities',
    'e2e-ai-catalog',
    'e2e-ai-ecosystem-caller',
    'e2e-ai-embed',
    'e2e-ai-extension-provider',
    'e2e-ai-functions',
    'e2e-ai-functions-compose',
    'e2e-ai-functions-guard',
    'e2e-ai-functions-federation',
    'e2e-ai-functions-pack',
    'e2e-ai-gen-rules',
    'e2e-ai-input-reach',
    'e2e-ai-jobs',
    'e2e-ai-node-key-metering',
    'e2e-ai-openrouter-region',
    'e2e-ai-provider-allowlist',
    'e2e-ai-provider-stub',
    'e2e-ai-roles',
    'e2e-anonymous-records-incident',
    'e2e-app-access',
    'e2e-app-frame',
    'e2e-app-origin',
    'e2e-app-parties',
    'e2e-app-scope-allowance',
    'e2e-app-silent',
    'e2e-atomic-access',
    'e2e-atomic-content-b',
    'e2e-atomic-money',
    'e2e-attachment-sweep',
    'e2e-auth-tarpit',
    'e2e-boot-lock',
    'e2e-boot-port-in-use',
    'e2e-catalogue-classification',
    'e2e-chat-agent',
    'e2e-chat-turn-limits',
    'e2e-classification-defaults',
    'e2e-config-setting-fallback',
    'e2e-consent-publish-gate',
    'e2e-contact-picker',
    'e2e-content-access-browser',
    'e2e-content-access-gate',
    'e2e-content-class',
    'e2e-core-jobs',
    'e2e-email-delivery',
    'e2e-exchange-mcp',
    'e2e-federation-book',
    'e2e-federation-contact-link',
    'e2e-federation-nodeinfo',
    'e2e-federation-peer-limits',
    'e2e-federation-policy',
    'e2e-federation-relay-claim',
    'e2e-federation-settlements-sync',
    'e2e-federation-visiting',
    'e2e-genesis-federation',
    'e2e-graceful-shutdown',
    'e2e-held-account-names',
    'e2e-iam-parties',
    'e2e-install-set-grants',
    'e2e-install-sets',
    'e2e-key-reencrypt',
    'e2e-magic-link-refusal',
    'e2e-magic-link-return',
    'e2e-mailbox-push',
    'e2e-mcp-orientation',
    'e2e-mcp-warn-only-scopes',
    'e2e-money-audit',
    'e2e-money-path-races',
    'e2e-operator-admin-migration',
    'e2e-own-key-roads',
    'e2e-pacing',
    'e2e-package-repository',
    'e2e-package-sale',
    'e2e-page-access',
    'e2e-party-invite',
    'e2e-peer-registration-proof',
    'e2e-portfolio-origin',
    'e2e-portfolio-read-hold',
    'e2e-presence',
    'e2e-privacy-proof',
    'e2e-proactive-mode',
    'e2e-production-posture',
    'e2e-public-feed-exposure',
    'e2e-publish-request-bin-takeover',
    'e2e-publish-request-content-swap',
    'e2e-rest-scope-keep-working',
    'e2e-sealed-config',
    'e2e-search-visibility',
    'e2e-setup-code',
    'e2e-sign-in-policy',
    'e2e-single-process-lease',
    'e2e-sse',
    'e2e-stray-agent-faces',
    'e2e-test-money-guard',
    'e2e-two-process-bus',
    'e2e-two-process-leases',
    'e2e-unattended-publish-gate',
    'e2e-workspace-transfer-gates',
];

export function needsRunnerNode(name: string): boolean {
    return !RUNNER_NODE_FREE.includes(name);
}

type Times = Record<string, Record<string, number>>;
let times: Times | null = null;

/**
 * Whether this run measures per-suite coverage (the nightly's coverage shards set
 * AIMEAT_COVERAGE_PER_SUITE). Coverage does not slow every suite alike: e2e-connect-cli took 1013 s
 * there on 2026-12-21 against 364-452 s in the sweep, so a plan from the sweep's times gave one
 * coverage shard 27 minutes while the others took 14 to 23.
 */
export function coverageRun(): boolean {
    return Boolean(process.env.AIMEAT_COVERAGE_PER_SUITE);
}

/**
 * A suite's measured seconds on `dbType`, from test/e2e-suite-times.json; in a coverage run, from its
 * `coverage` table first. A suite the file does not know (a new one) counts as the median, which is
 * what a new suite usually costs.
 */
export function suiteSeconds(name: string, dbType: string): number {
    if (!times) {
        const file = fileURLToPath(new URL('../../test/e2e-suite-times.json', import.meta.url));
        try { times = JSON.parse(readFileSync(file, 'utf-8')) as Times; } catch { times = {}; }
    }
    const underCoverage = coverageRun() ? times.coverage?.[name] : undefined;
    if (typeof underCoverage === 'number') return underCoverage;
    const table = times[dbType] ?? times.sqlite ?? {};
    const known = table[name];
    if (typeof known === 'number') return known;
    const all = Object.values(table).sort((a, b) => a - b);
    return all.length ? all[Math.floor(all.length / 2)] : 3;
}

/**
 * What a suite costs a lane: its own time plus the node start in front of it, which a suite on
 * RUNNER_NODE_FREE does not have.
 */
export function laneWeight(name: string, dbType: string, restartSeconds: number): number {
    return suiteSeconds(name, dbType) + (needsRunnerNode(name) ? restartSeconds : 0.5);
}
