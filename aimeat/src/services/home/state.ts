/**
 * @file src/services/home/state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an account stands on the new path (aimeat_remake/06-koti-feed-suostumus.md).
 *   One computed answer, read by every remake surface — the home view, the welcome-mat endpoint,
 *   the feed and the funnel — so none of them can disagree about whether a home exists.
 *
 *   "Initialized" is derived from a live agent and a connection of the person's own AI (the Hello
 *   MCP proof, or an agent of theirs that called over MCP). The person's own webpage is optional:
 *   making or removing it never gates access to their connected home.
 *
 *   The `onboarding.home_initialized` marker is written the first time the derived state comes out
 *   true. It is a funnel timestamp, not the source of truth: deleting it would change the numbers
 *   and not the person's home.
 * @structure
 *   - readHomeState(storage, config, owner) → HomeState
 *   - HOME_STEPS: connection prerequisite
 * @usage
 *   import { readHomeState } from './state.js';
 *   const state = await readHomeState(storage, config, req.auth!.owner);
 * @version-history
 *   2026-12-29 — The holder of a computer's connection is not the person's agent: a bought computer alone does
 *     not put an agent on the card or a live agent in the home.
 *   2026-12-13 — `packageStarts`: where each package installed for the person starts, read from its
 *     install record (package-starts.ts; wish-omistajan-kotin-kym-paketin-paikalla-paketin-aloitus-ensin-e).
 *   2026-12-10 — `welcome`: whether the new account's welcome is open, until an AI of the person's own
 *     writes `home.welcome` (welcome.ts; wish-uuden-k-ytt-j-n-tervetuloviesti-kotin-kym-ss).
 *   2026-11-30 — `connected`, one rule for the person's own AI connection, which both `initialized`
 *     and the journey's "connect" step read. `initialized` asked for the proof key alone while the
 *     step also took an agent that called over MCP, so a person whose AI used MCP but never wrote the
 *     key saw "connection verified" on a home that stayed in setup.
 *   2026-11-13 — The onboarding marker keys and recordOnboardingEvent come from onboarding/markers.ts,
 *     not from onboarding-funnel.ts, which loads this file in its rescue pass; portfolioStandaloneUrl
 *     comes from portfolio/standalone-url.ts, not from a route file (structure programme 2026-11, unit 4).
 *   2026-11-09 — The welcome page is looked for under every identity in one query
 *     (storage.storageFileHolders), and the agents' onboarding records are one shared query
 *     (loadOwnerOnboardings): 161 single reads at 79 agents, one round trip each on PostgreSQL.
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   v1.4.5 — 2026-11-01 — helloMcp leaves out a proof key the node's own chat or basic agents wrote.
 *   v1.4.4 — 2026-10-19 — The card's agent carries `avatar` (services/agent-avatar.ts), null when it has none.
 *   v1.4.3 — 2026-10-18 — The portfolio keys come from services/portfolio-config.ts.
 *   v1.4.2 — 2026-10-11 — needsBetterApp passes the person's answer to the conditions question
 *     (`meets_conditions`): the Gemini app connects in the United States only.
 *   v1.4.1 — 2026-09-18 — needsBetterApp passes the person's own answer to the branch decision, so
 *     "I use the Gemini app" holds them on the prompt-driven road and a model's claim does not.
 *   v1.4.0 — 2026-09-09 — Connect first; the welcome page is optional (approved home journey).
 *   v1.3.0 — 2026-09-06 — The card's verdict reads the owner's live sockets too, so a home whose
 *     agents all run on a spawner stops reporting trouble the moment they finish a job.
 *   v1.2.0 — 2026-08-27 — `switched` left the state with the home-or-profile switch it counted.
 *   v1.1.0 — 2026-08-09 — The agent card carries the SAME health verdict the Agents tab shows
 *     (services/agent-health.ts), plus how many agents there are and how many are in trouble.
 *     It carried none: the card was derived from agents.length, so the home said "connected and
 *     at home" about an agent the Agents tab was calling a problem. It also showed agents[0] of
 *     an unordered list; the shown agent is now the WORST one, and the list is ordered by both
 *     providers. `initialized` requires a LIVE agent — an account whose every agent was dead
 *     still read "your home is ready".
 *   v1.0.0 — 2026-08-07 — Initial (remake phases 2–3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { hasHelloMcpProof, isOutsideMcpAgent, firstMcpCallBeforeAgentMarks } from '../node/resident-agent.js';
import {
    ONBOARDING_KEYS, recordOnboardingEvent, type OnboardingTrack, type OnboardingBranch,
    type OnboardingRoom,
} from '../onboarding/markers.js';
import { resolveAiClient, decideBranch } from '../ai/tool-branch.js';
import { portfolioStandaloneUrl } from '../portfolio/standalone-url.js';
import { portfolioReadGaiis, PORTFOLIO_HTML_KEY } from '../portfolio-record/config.js';
import { logger } from '../../utils/logger.js';
import { computeAgentHealthMany, isLiveState, type AgentHealth } from '../agent/health.js';
import { nodeContext } from '../node/context.js';
import { loadOwnerAgents, loadOwnerOnboardings } from '../owner-scope/owner-identity.js';
import { withoutAnchors } from '../agent-record/anchor.js';
import { runInReadScope } from '../../storage/read-scope/read-scope.js';
import { readAvatarsOrEmpty, type AvatarView } from '../agent/avatar.js';
import { readWelcome, type HomeWelcome } from './welcome.js';
import { packageStartsFor, type PackageStart } from './internal/package-starts.js';

/** The connection prerequisite; useful tasks and the optional webpage are available alongside it. */
export const HOME_STEPS = ['first-agent'] as const;
export type HomeStep = typeof HOME_STEPS[number];

export interface HomeState {
    owner: string;
    ghii: string;
    displayName: string | null;
    track: OnboardingTrack;
    /** The step the person is ON. `null` once the home is initialized. */
    step: HomeStep | null;
    mat: {
        done: boolean;
        /** How many pastes it took. Grades the prompt, never the person. */
        attempts: number;
        result: 'ok' | 'failed' | null;
        /** Where the mat can be looked at, once there is one. */
        url: string | null;
        standaloneUrl: string | null;
    };
    /** What the mat said about the AI that wrote it, or what the person answered. */
    ai: {
        model: string | null;
        vendor: string | null;
        client: string | null;
        /** The /v1/ai-tools id the claim resolved to, or null when nothing matched. */
        resolvedClient: string | null;
        mcp: 'yes' | 'no' | 'unknown' | null;
        source: 'meta' | 'asked' | null;
    } | null;
    /** How the account ARRIVED — the funnel's value, write-once, historical. */
    branch: OnboardingBranch | null;
    /**
     * Whether the person is STILL waiting on an app that can connect. Recomputed from what is
     * currently known about their AI, never stored: `branch` is write-once and stays 'B' forever
     * once they arrive that way, so reading it as "are they stuck?" would trap someone on the
     * branch-B screen for good the moment they fixed the very thing it asked for.
     */
    needsBetterApp: boolean;
    /**
     * The agent the card shows, plus how many there are and how many are in trouble.
     *
     * `health` is the SAME verdict the Agents tab renders (services/agent/health.ts). The card used
     * to carry no status at all — it was derived from `agents.length`, so the home said "connected
     * and at home" about an agent the Agents tab was calling a problem, one click away.
     */
    agent: {
        name: string;
        gaii: string;
        /** The agent's picture (services/agent/avatar.ts), null when it has none. */
        avatar: AvatarView | null;
        connectedAt: string | null;
        health: AgentHealth;
        /** How many agents the owner has, so one card cannot imply there is only one. */
        total: number;
        /** How many are in the `issue` bucket. A number the card can say out loud. */
        problems: number;
    } | null;
    /** Whether an agent has written the proof key through its own MCP connection. */
    helloMcp: boolean;
    /**
     * Whether an AI of the person's own has used this node: the proof key, an agent of theirs that
     * called over MCP (not the place's chat or a basic agent), or an early first-MCP-call marker.
     */
    connected: boolean;
    /** A live agent and `connected`. The optional webpage does not gate this. */
    initialized: boolean;
    /** The FIRST room entered, once one has been. */
    room: OnboardingRoom | null;
    /** The new account's welcome: open until an AI of the person's own acknowledges it (welcome.ts). */
    welcome: HomeWelcome;
    /** Where each package installed for the person starts, as its install names it (package-starts.ts). */
    packageStarts: PackageStart[];
}

const val = (rec: { value?: unknown } | null): Record<string, unknown> =>
    (rec && rec.value && typeof rec.value === 'object' ? rec.value as Record<string, unknown> : {});
const str = (o: Record<string, unknown>, k: string): string | null =>
    (typeof o[k] === 'string' && o[k] ? o[k] as string : null);

/**
 * Read the whole state in one pass.
 *
 * Deliberately reads rather than caches: this runs on a page load and a paste, not in a loop, and
 * a cached onboarding state that lags behind the agent the person just approved is the exact
 * "nothing happened" moment the remake exists to remove.
 */
export async function readHomeState(
    storage: Storage, config: AimeatConfig, owner: string,
): Promise<HomeState> {
    return runInReadScope(() => readHomeStateInScope(storage, config, owner));
}

/** The body. Split out so the read scope above wraps the WHOLE composite: the agent list is read
 *  once here and reused by anything else composed into the same request. */
async function readHomeStateInScope(
    storage: Storage, config: AimeatConfig, owner: string,
): Promise<HomeState> {
    const ghii = `${owner}@${config.nodeId}`;
    const [ghiiRecord, agents, markers] = await Promise.all([
        storage.getGHIIByOwner(owner),
        loadOwnerAgents(storage, owner).then(withoutAnchors),
        storage.listMemoryForOwners([ghii], { prefix: 'onboarding.' }),
    ]);

    const byKey = new Map<string, Record<string, unknown>>();
    for (const m of markers) {
        byKey.set(m.key, (m.value && typeof m.value === 'object' ? m.value : {}) as Record<string, unknown>);
    }
    const get = (key: string) => byKey.get(key) ?? {};

    const track = get(ONBOARDING_KEYS.track);
    const matMark = get(ONBOARDING_KEYS.welcomeMatPasted);
    const aiMark = get(ONBOARDING_KEYS.aiModelDetected);
    const firstAgent = get(ONBOARDING_KEYS.firstAgentConnected);

    // The mat is a FILE, not a marker: the marker says a paste happened, the file says a page
    // exists. A deleted portfolio must stop being offered as a link.
    // Asked of every identity at once: one round trip per agent, in turn, was 81 reads at 79 agents.
    const matHtmlExists = (await storage.storageFileHolders(
        await portfolioReadGaiis(storage, owner, config.nodeId), PORTFOLIO_HTML_KEY)).length > 0;

    // The proof key is written by the AGENT under its own GAII, so this must read owner-scope, and
    // a copy the node's own chat or basic agents wrote is not a connection the person made.
    const helloMcp = await hasHelloMcpProof(storage, config.nodeId, owner);

    // Which agent the card shows. The list is ordered by both providers now (createdAt, gaii), so
    // agents[0] is the FIRST agent rather than whatever the storage engine happened to return —
    // on Postgres that used to change after every heartbeat.
    //
    // The one shown is the worst one, not the first: a card that reports the oldest agent as
    // healthy while another is broken is the same lie in a different place. `problems` carries the
    // count so the card never implies the fleet is one agent.
    const nowMs = Date.now();
    const onboardingByGaii = await loadOwnerOnboardings(storage, owner, agents);
    // A daemon holding an agent's socket is that agent being available right now, which the home
    // has to know before it calls anybody stale: a spawn agent's runtime lives only while a worker
    // runs, so its lastSeen is old whenever it is between jobs.
    const connected = new Set(nodeContext().tunnel?.principalsForOwner(owner) ?? []);
    const healthByGaii = computeAgentHealthMany(agents, onboardingByGaii, nowMs, connected);

    const worst = agents.length
        ? agents.reduce((best, a) =>
            healthByGaii[a.gaii].rank < healthByGaii[best.gaii].rank ? a : best, agents[0])
        : null;
    const avatars = worst
        ? await readAvatarsOrEmpty(storage, [worst.gaii], logger.warn.bind(logger), 'home-state')
        : new Map<string, AvatarView>();

    const agent = worst
        ? {
            name: worst.name,
            gaii: worst.gaii,
            avatar: avatars.get(worst.gaii) ?? null,
            connectedAt: str(firstAgent, 'at') ?? worst.createdAt ?? null,
            health: healthByGaii[worst.gaii],
            total: agents.length,
            problems: agents.filter(a => healthByGaii[a.gaii].bucket === 'issue').length,
        }
        : null;

    // An agent EXISTING was enough before, so an account whose every agent was dead still read
    // "your home is ready". A home is not ready on the strength of a record.
    const hasLiveAgent = agents.some(a => isLiveState(healthByGaii[a.gaii].state));
    // The person's own AI has used this node: the proof key, an agent of theirs that called over
    // MCP, or a first-MCP-call marker from before agents carried their own mark. The journey's
    // "connect" step reads this same field, so the page cannot say "verified" over a setup home,
    // which it did while the home asked for the proof key alone.
    const ownAiConnected = helloMcp || agents.some(isOutsideMcpAgent)
        || firstMcpCallBeforeAgentMarks(byKey.get(ONBOARDING_KEYS.firstMcpCall));
    const initialized = hasLiveAgent && ownAiConnected;

    const branch = (typeof get(ONBOARDING_KEYS.branchTaken).branch === 'string'
        ? get(ONBOARDING_KEYS.branchTaken).branch as OnboardingBranch : null);

    // Are they STILL waiting on an app that can connect? Re-decided from what is currently known
    // about their AI, using the same function the paste used — so re-pasting with a capable app
    // moves them on by itself, with no separate "I upgraded" claim to make and nothing to reset.
    // Reading `branch === 'B'` instead would strand them: that marker is write-once.
    const paidAnswer = typeof aiMark.has_paid_plan === 'boolean' ? aiMark.has_paid_plan as boolean : undefined;
    const conditionsAnswer = typeof aiMark.meets_conditions === 'boolean' ? aiMark.meets_conditions as boolean : undefined;
    // The app named is the person's own answer only when they gave it. A variant that cannot
    // connect (the Copilot app, say) means B when THEY said so, and only a question otherwise.
    const theirAnswer = aiMark.source === 'asked' ? str(aiMark, 'client') ?? undefined : undefined;
    const needsBetterApp = matHtmlExists
        && decideBranch(resolveAiClient(str(aiMark, 'client')), { hasPaidPlan: paidAnswer, meetsConditions: conditionsAnswer, clientAnswer: theirAnswer }).branch === 'B';

    const state: HomeState = {
        owner,
        ghii,
        displayName: ghiiRecord?.displayName ?? null,
        track: track.track === 'remake' ? 'remake' : 'legacy',
        step: initialized ? null : 'first-agent',
        mat: {
            done: matHtmlExists,
            attempts: typeof matMark.attempts === 'number' ? matMark.attempts : 0,
            result: matMark.result === 'ok' ? 'ok' : matMark.result === 'failed' ? 'failed' : null,
            url: matHtmlExists ? `/v1/portfolio/${encodeURIComponent(owner)}` : null,
            standaloneUrl: matHtmlExists ? portfolioStandaloneUrl(config, owner) : null,
        },
        ai: Object.keys(aiMark).length
            ? {
                model: str(aiMark, 'model'),
                vendor: str(aiMark, 'vendor'),
                client: str(aiMark, 'client'),
                mcp: aiMark.mcp === 'yes' || aiMark.mcp === 'no' || aiMark.mcp === 'unknown' ? aiMark.mcp : null,
                // Which of the eight their claim resolved to, so a surface can point at THEIR app
                // rather than re-deriving it from a label and getting a near-miss.
                resolvedClient: str(aiMark, 'resolved_client'),
                source: (aiMark.source === 'asked' ? 'asked' : aiMark.source === 'meta' ? 'meta' : null),
            }
            : null,
        branch,
        needsBetterApp,
        agent,
        helloMcp,
        connected: ownAiConnected,
        initialized,
        room: (typeof get(ONBOARDING_KEYS.roomEntered).room === 'string'
            ? get(ONBOARDING_KEYS.roomEntered).room as OnboardingRoom : null),
        welcome: await readWelcome(storage, config, owner, ghiiRecord?.createdAt ?? null),
        // A read that fails costs the home its package starts, never the whole state.
        packageStarts: await packageStartsFor(storage, config, owner).catch((err: unknown) => {
            logger.warn('home-state: package starts could not be read', { owner, error: String(err) });
            return [];
        }),
    };

    // First time the three conditions line up, stamp the funnel. Fire-and-forget and write-once:
    // this is a timestamp for the numbers, not the thing that makes the home real.
    if (initialized && !byKey.has(ONBOARDING_KEYS.homeInitialized)) {
        void recordOnboardingEvent(storage, config, owner, ONBOARDING_KEYS.homeInitialized, {
            via: branch ?? 'A',
        }).catch(err => logger.warn('home-state: home_initialized marker failed', { owner, error: String(err) }));
        // An account the agent door started reaching a finished home is the door's own result.
        // Derived here rather than by a job: the outcome is a function of the same three conditions,
        // and a scheduler that had to guess when a chain "ended" would report abandonment for
        // people who simply took two days.
        if (byKey.has(ONBOARDING_KEYS.agentDoorStarted)) {
            void recordOnboardingEvent(storage, config, owner, ONBOARDING_KEYS.agentDoorResult, {
                result: 'home_initialized',
            }).catch(err => logger.warn('home-state: agent_door_result marker failed', { owner, error: String(err) }));
        }
    }

    return state;
}

/** `val`/`str` are exported for the sibling home routes that read the same markers. */
export { val as markerValue, str as markerString };
