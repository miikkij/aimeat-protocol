/**
 * @file src/services/home/waiting.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What waits for one person, across every place that holds something for them, in one
 *   answer. GET /v1/home/waiting and the MCP tool aimeat_home_waiting both call homeWaitingFor, so the
 *   Home page's first block and the person's own AI read the same list.
 *
 *   WHY ONE READ. Nine places each said "something waits for you" (agent proposals, agent sign-ins,
 *   message threads, help questions, teams, organism invitations, publish requests, workflow
 *   questions, open items) and none showed all of it; an AI needed five or more tool calls to learn it.
 *
 *   EACH SOURCE IS ONE ENTRY IN WAITING_SOURCES. It calls the service function the source's own route
 *   calls (no second query for what a service already answers), and says which permission word that
 *   route asks. A caller that does not hold the word does not read the source: the kind is named in
 *   `withheld`, never counted as zero. A source that throws does not fail the answer: its kind is
 *   named in `partial`. A kind is added later by adding one entry.
 *
 *   THE ANSWER. Items are grouped: `decide` (a yes or no), `answer` (someone waits for words), `look`
 *   (a count to open). Decide first, then answer, then look; newest first inside a group; capped at
 *   `limit`. `total` counts the decide and answer rows before the cap, `to_open` sums the look rows'
 *   counts, and `by_kind` has every kind before the cap. The two are apart because a count repeats
 *   things the other rows name: a proposal also makes an open item, and a thread that waits for an
 *   answer also holds unread messages. A row's `from`, `subject` and
 *   `detail` are data (names, previews), never sentences: the page words a row from its `kind`.
 *
 *   STATEMENTS. Each source is a fixed number of reads, except where its own service reads per item
 *   (help questions per routed question, workflow runs per active run, teams per team, the app of an
 *   app-bundled agent proposal per distinct app). Shown names of
 *   people are read after the cap, so they are bounded by `limit`, never by the number of items.
 * @structure WaitingKind · WaitingGroup · WaitingFromKind · HomeWaitingItem · HomeWaitingAnswer · WaitingSource ·
 *   WAITING_SOURCES · homeWaitingFor(deps, caller, opts) · WAITING_LIMIT_DEFAULT · WAITING_LIMIT_MAX
 * @usage const answer = await homeWaitingFor({ storage, config }, callerOf(req, config.nodeId, storage), { limit: 20 });
 * @version-history
 *   2026-12-29 — An `agent_proposal` row carries the permissions its approval gives (`holds`,
 *     `place_default`, `beyond_place`), so the row shows them and the approval names them; when they
 *     cannot be read, the row has no `decide` and opens the proposal's page (security review portion 90).
 *   2026-12-26 — An `agent_proposal` row carries `schedule`, the rhythm its approval starts.
 *   2026-12-26 — The help questions are read unmarked: this list marks its own rows.
 *   2026-12-26 — An agent reads the waiting tasks of the person's other agents only when it may read
 *     those agents' task lists; otherwise its own, and `withheld` names the kind. Questions, join
 *     requests, invitations and ordered tasks that another account wrote carry their content risk marks
 *     for an AI reader (security review, F-6672d838f2 and F-bd9609ade1).
 *   2026-12-25 — Kind `publish_request` also names the posts that wait on the person's connected accounts, one
 *     row per account (services/connections/waiting-posts.ts; security review, decisions of portions 53 and 54).
 *   2026-12-24 — Kind `team_handover`: work that came to a team of theirs, and their own work that came back
 *     (services/team/handover-view.ts).
 *   2026-12-24 — Kind `team_unit`: teams that ask to belong to a unit, blockers nobody has taken and the
 *     unit's decisions without an answer (services/team/unit-waiting.ts).
 *   2026-12-24 — Kind `team_proposal`: what the person's AI proposes to a team of theirs, one row per
 *     team (services/team/proposals.ts).
 *   2026-12-23 — The workflow questions source hands the node's config on, for the workspace read rule (security
 *     review portion 40, F-c0afb3d73c).
 *   2026-12-23 — Kind `learned_rule`: a rule an AI proposed, or one in force to look at again
 *     (services/learned-rules/view.ts).
 *   2026-12-23 — Kind `matter`: a shared matter that needs the person (services/matters/view.ts).
 *   2026-12-15 — A reply row whose last message came from outside the account carries its content risk
 *     marks for an AI reader, from the conversation list (services/owner/mailbox-reads.ts, F-93689d5dd5).
 *   2026-12-13 — The invitations source leaves out an organism that does not admit the calling agent
 *     (organism-read/name-invitations.ts, F-a5f3e4fbf8).
 *   v1.4.0 — 2026-12-13 — `from_kind` says what `from` names (an agent, an app, a person) on agent
 *     proposals and publish requests, and those two name an agent by its shown name. A proposal the
 *     person's own session made names the app its agent came with, or nobody: a package install
 *     proposes its apps' agents in the installer's name, and the home read "<the owner> proposes an
 *     agent" to the owner. A publish request named its agent by its handle and its person by the GHII.
 *   v1.3.0 — 2026-12-12 — A reply row and a help question row open their own conversation: `href` is the
 *     conversation's path on the Messages page and `url` the whole address (services/message/address.ts,
 *     TARGET-098). Until then a reply row opened the list, and the person looked for the thread.
 *   v1.2.0 — 2026-12-02 — Kind `agent_task`: a task of the person's agent that waits for their OK with
 *     its plan in hand, with a one-press start and no one-press no (`decide.decline` is optional now).
 *     Until then the Home said nothing waits over a first run that waited all day (Solo walk, A2).
 *   v1.1.3 — 2026-11-28 — An agent sign-in row clips its shown name as the reply row clips its subject, and
 *     carries the content risk marks of the shown name and the description for an AI reader
 *     (services/agent/sign-in-text.ts; secaudit2026nov26).
 *   v1.1.2 — 2026-11-27 — An agent sign-in for an operator service's name is not listed
 *     (services/operator-services/pending.ts).
 *   v1.1.1 — 2026-11-26 — An approval row names no `act_with`: the tool it named reads the approval
 *     inbox and cannot resolve anything, and the answer's note tells an AI to act with the tool a row
 *     names.
 *   v1.1.0 — 2026-11-26 — Two kinds more, so the Settings overview draws this list and keeps none of
 *     its own: `approval` (the pending approvals of an organism the person can decide, per workspace,
 *     outside their teams) and `join_request` (a request to join an organism the person owns or
 *     administers). Both read services/organism-read/waiting.ts, which GET /v1/organisms/waiting calls.
 *   v1.0.0 — 2026-11-25 — Initial: ten kinds, one answer for the Home page and aimeat_home_waiting.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { logger } from '../../utils/logger.js';
import { localAccountName, localAccountOf } from '../../utils/gaii.js';
import { HELP_ASK_SCOPE, HELP_ANSWER_SCOPE, MATTERS_WRITE_SCOPE, RULES_WRITE_SCOPE } from '../../utils/scope-coverage.js';
import { listMatters, matterPath, type MatterWait } from '../matters/view.js';
import { readRules, rulePath } from '../learned-rules/view.js';
import { listProposals, approvalPreviews, type ApprovalPreview } from '../agent/proposals.js';
import { mailboxReaderOf, readOwnerConversations, readOwnerInbox } from '../owner/mailbox-reads.js';
import { listInbox } from '../help/questions.js';
import { teamWaitingFor } from '../team/waiting.js';
import { proposalsWaiting, teamProposalPath } from '../team/proposals.js';
import { teamUnitPath } from '../team/unit-links.js';
import { unitWaiting } from '../team/unit-waiting.js';
import { teamHandoverPath } from '../team/handovers.js';
import { handoverWaiting } from '../team/handover-view.js';
import { nameInvitationsOf } from '../organism-read/name-invitations.js';
import { approvalsToDecideFor, joinRequestsToReviewFor } from '../organism-read/waiting.js';
import { listPublishRequestsFor } from '../publish-decisions/decide.js';
import { requesterName } from '../publish-requests/store.js';
import { answersFor } from '../connections/waiting-posts.js';
import { WAITING_POSTS_LINK } from '../connections/waiting-notices.js';
import { pendingHumanInputs } from '../workflow/lifecycle.js';
import { HUMAN_TIMEOUT_MIN_DEFAULT } from '../workflow/engine-human.js';
import { openCount } from '../open-items/open-items.js';
import { displayNamesOf } from '../app/member-roster.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { offeredPending } from '../operator-services/pending.js';
import { riskForRead, withRisk } from '../content/risk-read.js';
import { withOutsideRisk } from './internal/waiting-risk.js';
import { organismOwners } from '../place/owners.js';
import { mayManageSiblingTasks } from '../agent/task-rules.js';
import type { ContentRisk } from '../content-risk/risk-types.js';
import { signInRiskItems } from '../agent/sign-in-text.js';
import { isStopped } from '../agent-record/stop-rules.js';
import { conversationPath, conversationAddress } from '../message/address.js';
import { appDisplayName } from '../app/agent-surfaces.js';

export type WaitingKind =
    | 'agent_proposal' | 'agent_sign_in' | 'reply' | 'help_question' | 'team'
    | 'invitation' | 'publish_request' | 'workflow_input' | 'open_item' | 'unread'
    | 'approval' | 'join_request' | 'agent_task' | 'matter' | 'learned_rule' | 'team_proposal' | 'team_unit' | 'team_handover';

/** decide: a yes or no · answer: someone waits for words · look: a count to open. */
export type WaitingGroup = 'decide' | 'answer' | 'look';

export interface WaitingAction { method: 'POST'; url: string }

/** What a row's `from` names: one of the person's agents, an app, or a person. */
export type WaitingFromKind = 'agent' | 'app' | 'person';

export interface HomeWaitingItem {
    kind: WaitingKind;
    id: string;
    group: WaitingGroup;
    /** The shown name of who or what asks: an agent's shown name, a person's display name, a team's name. */
    from?: string;
    /** What `from` names, on the rows where it can be more than one thing (agent proposals, publish requests). */
    from_kind?: WaitingFromKind;
    /** The thing itself: a proposal's name, a thread's subject or first words, an organism's name. */
    subject: string;
    /** One more line of data, at most DETAIL_MAX characters. */
    detail?: string;
    /** The rhythm an agent proposal names (a five-field cron): approving it makes this schedule. */
    schedule?: string;
    /**
     * The permissions approving an agent proposal gives the agent (agent/proposals.ts ApprovalPreview). A
     * client that approves shows them and sends `holds` as `seen_scopes`.
     */
    holds?: ApprovalPreview['holds'];
    place_default?: ApprovalPreview['place_default'];
    beyond_place?: ApprovalPreview['beyond_place'];
    /** ISO time it began to wait. */
    at?: string;
    /**
     * What a `matter` row waits for first (joining, an answer, approval, a new proposal, or a task that is
     * due), whether a `learned_rule` row is a proposal to approve or a rule in force to look at again, and
     * on a `team_unit` row what a lead decides: a team that asks to belong, a blocker, or a unit's decision.
     * On a `team_handover` row: work to `take` or return, or the person's own work to `fix`.
     */
    needs?: MatterWait['what'] | 'approve' | 'look' | 'ask' | 'blocker' | 'decision';
    /** How many, on `look` rows, team rows and approval rows. */
    count?: number;
    /** The path on this node where a person opens it. */
    href: string;
    /** The whole address with the node's base, on a row about one conversation (services/message/address.ts). */
    url?: string;
    /** Present only when the yes (and the no, when there is one) need nothing more than the press. */
    decide?: { approve: WaitingAction; decline?: WaitingAction };
    /** The MCP tool an AI acts on it with. Absent when only the person decides it, on the page at `href`. */
    act_with?: string;
    /**
     * The content risk marks of words from outside the account (an agent sign-in's shown name and
     * description), for an AI reader only (services/content/risk-read.ts). A marked row is prepare-only.
     */
    content_risk?: ContentRisk;
}

export interface HomeWaitingAnswer {
    /** What waits for a decision or an answer, before the cap: the rows of groups `decide` and `answer`, a team row and an approval row by its count. */
    total: number;
    /** The sum of the `look` rows' counts. Kept apart from `total`, because a count repeats things the other rows name. */
    to_open: number;
    /** Every kind read for this caller, zero included. A withheld or failed kind is not here. */
    by_kind: Partial<Record<WaitingKind, number>>;
    items: HomeWaitingItem[];
    /** Kinds whose source failed on this read. */
    partial?: WaitingKind[];
    /**
     * Kinds this caller's permissions do not let it read, or let it read only in part (an agent's own
     * waiting tasks and not its siblings'; such a kind is in `by_kind` too). The person in person reads every kind.
     */
    withheld?: WaitingKind[];
    note: string;
}

/** A source's row; `fromAccount` names a person whose shown name is read after the cap. */
export type WaitingRow = HomeWaitingItem & { fromAccount?: string };

export interface WaitingDeps {
    storage: Storage;
    config: AimeatConfig;
    /** The app of an app grant (req.auth.app), which the publish requests read as the viewer's. */
    app?: string;
}

export interface WaitingSource {
    kind: WaitingKind;
    /** Whether this caller may read the source: the word the source's own route asks. */
    readable(caller: CallerContext, deps: WaitingDeps): boolean;
    /** Whether this caller gets only a part of the kind, so `withheld` names it beside the rows. */
    inPart?(caller: CallerContext): boolean;
    read(deps: WaitingDeps, caller: CallerContext): Promise<WaitingRow[]>;
}

export const WAITING_LIMIT_DEFAULT = 20;
export const WAITING_LIMIT_MAX = 50;
const DETAIL_MAX = 200;
const SUBJECT_FROM_TEXT = 80;

const GROUP_RANK: Record<WaitingGroup, number> = { decide: 0, answer: 1, look: 2 };

/** One line of text, cut to `max` characters with a mark. */
function clip(text: unknown, max = DETAIL_MAX): string {
    const s = String(text ?? '').replace(/\s+/g, ' ').trim();
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** `detail` when there is something to say, absent otherwise. */
const detailOf = (text: unknown) => {
    const d = clip(text);
    return d ? { detail: d } : {};
};

/** A workflow title is a string or { en, fi, … }; the data as written, English first. */
function titleText(title: unknown): string {
    if (typeof title === 'string') return title;
    if (title && typeof title === 'object') {
        const t = title as Record<string, unknown>;
        const first = t.en ?? Object.values(t).find(v => typeof v === 'string');
        return typeof first === 'string' ? first : '';
    }
    return '';
}

/** An agent's short name from its GAII (`name#owner@node`), or null for a person. */
function agentNameOf(principal: string): string | null {
    const hash = principal.indexOf('#');
    return hash > 0 ? principal.slice(0, hash) : null;
}

const isPersonOrAgent = (c: CallerContext) => c.kind === 'owner' || c.kind === 'agent';

// ── The sources. Each calls the function its own route calls. ──────────────────────────────────

/** The shown names of the owner's agents by name, as the Agents page shows them: one read. */
async function agentShownNames(deps: WaitingDeps, owner: string): Promise<Map<string, string>> {
    const agents = await loadOwnerAgents(deps.storage, owner);
    return new Map(agents.map(a => [a.name, a.displayName?.trim() || a.name]));
}

/** The shown name of the app an app-bundled proposal came with (`owner/filename`), or null when it is gone. */
async function bundledAppName(deps: WaitingDeps, appId: string): Promise<string | null> {
    const slash = appId.indexOf('/');
    if (slash <= 0) return null;
    const app = await deps.storage.getAppByOwnerName(appId.slice(0, slash), appId.slice(slash + 1));
    return app ? appDisplayName(app) : null;
}

/**
 * Who a proposal names as its proposer. An agent of the person by its shown name. A proposal the
 * person's own session made (an install proposes the agents its apps bring in the installer's name)
 * names the app the agent came with, or nobody: the person is not shown proposing to themself.
 */
type ProposerWords = { from: string; from_kind: WaitingFromKind } | { fromAccount: string } | Record<string, never>;

/** GET /v1/agents/v2/agent-proposals: memory:read, the account holder and their own agents. */
const agentProposals: WaitingSource = {
    kind: 'agent_proposal',
    readable: c => isPersonOrAgent(c) && c.has('memory:read'),
    async read(deps, caller) {
        const open = (await listProposals(deps, caller.owner)).filter(p => p.state === 'proposed');
        if (!open.length) return [];
        const byAgent = open.some(p => agentNameOf(p.proposed_by));
        const shown = byAgent ? await agentShownNames(deps, caller.owner) : new Map<string, string>();
        // One read per distinct app, for the proposals the person's own session made from an app.
        const self = (p: { proposed_by: string }) => !agentNameOf(p.proposed_by) && localAccountName(p.proposed_by) === caller.owner;
        const appIds = [...new Set(open.filter(p => self(p) && p.source_app?.app_id).map(p => p.source_app!.app_id))];
        const appNames = new Map(await Promise.all(appIds.map(async id => [id, await bundledAppName(deps, id)] as const)));
        const gives = await approvalPreviews(deps, caller.owner, open.map(p => p.scopes)).catch((err: Error) => {
            logger.warn('home-waiting: what the proposals\' approvals give could not be read', { error: err.message });
            return null;
        });
        return open.map((p, i) => {
            const agent = agentNameOf(p.proposed_by);
            const appName = p.source_app?.app_id ? appNames.get(p.source_app.app_id) : null;
            const proposer: ProposerWords = agent ? { from: shown.get(agent) ?? agent, from_kind: 'agent' }
                : !self(p) ? { fromAccount: p.proposed_by }
                    : appName ? { from: appName, from_kind: 'app' } : {};
            const base = `/v1/agents/v2/agent-proposals/${encodeURIComponent(p.id)}`;
            return {
                kind: 'agent_proposal' as const, id: p.id, group: 'decide' as const,
                ...proposer,
                subject: p.display_name || p.name,
                ...detailOf(p.purpose),
                ...(p.schedule ? { schedule: p.schedule } : {}),
                at: p.proposed_at,
                href: `/v1/home?new-agent=1&proposal=${encodeURIComponent(p.id)}`,
                // Approving is the person's own press (requireOwnerPrincipal); no tool approves it. Without the
                // permissions it gives, the row opens the proposal's page and offers no press here.
                ...(gives ? {
                    ...gives[i],
                    decide: { approve: { method: 'POST' as const, url: `${base}/approve` }, decline: { method: 'POST' as const, url: `${base}/decline` } },
                } : {}),
            };
        });
    },
};

/**
 * Pending device authorizations: the live "an agent is knocking" row of GET /v1/home/feed, which a
 * reader with memory:read sees. The user code is not given out: the person approves on the Agents
 * page, where they also choose what the agent may do.
 */
const agentSignIns: WaitingSource = {
    kind: 'agent_sign_in',
    readable: c => c.has('memory:read'),
    async read(deps, caller) {
        // A request for an operator service's name is never offered (services/operator-services/pending.ts).
        const pending = offeredPending(deps.config, await deps.storage.listPendingDeviceAuthByOwner(caller.owner));
        // The shown name and the description come from whoever sent the request, with no credential:
        // the shown name is clipped as a reply's subject is, and an AI reading the row gets the content
        // risk marks of both, read as an outside item (services/agent/sign-in-text.ts; secaudit2026nov26).
        const rr = await riskForRead(deps, caller, signInRiskItems(caller.ownerGhii, pending));
        return pending.map((r, i) => withRisk({
            kind: 'agent_sign_in' as const, id: r.agentName, group: 'decide' as const,
            subject: clip(r.displayName, DETAIL_MAX) || r.agentName,
            ...detailOf(r.description),
            at: r.createdAt,
            href: '/v1/profile?tab=agents',
        }, rr.items[i] ?? null, ['subject', 'detail']));
    },
};

/** GET /v1/messages/conversations?waiting=true: threads whose last message came in, outside the agents' mailboxes. */
const replies: WaitingSource = {
    kind: 'reply',
    readable: (c, deps) => !!mailboxReaderOf(c.auth, deps.config.nodeId),
    async read(deps, caller) {
        const reader = mailboxReaderOf(caller.auth, deps.config.nodeId)!;
        // A row whose last message came from outside the account carries its content risk marks for
        // an AI reader, as the conversation list does (services/owner/mailbox-reads.ts, F-93689d5dd5).
        const { conversations } = await readOwnerConversations(deps, reader);
        return conversations.filter(c => c.lastDirection === 'inbound' && !c.viaAgent).map(c => withRisk({
            kind: 'reply' as const, id: c.conversationId, group: 'answer' as const,
            ...(c.groupAlias ? { from: c.groupAlias } : { fromAccount: c.peerGhii }),
            subject: clip(c.subject, DETAIL_MAX) || clip(c.lastMessage, SUBJECT_FROM_TEXT),
            ...detailOf(c.lastMessage),
            at: c.updatedAt,
            href: conversationPath(c.conversationId),
            url: conversationAddress(deps.config.baseUrl, c.conversationId),
            act_with: 'aimeat_dm_send_as_owner',
        }, c.content_risk ?? null, ['subject', 'detail']));
    },
};

/**
 * GET /v1/matters: one row per shared matter that needs this person, with what it needs first. A task
 * of an agreement waits here from its due day on; before that it is on the matter's own page.
 */
const sharedMatters: WaitingSource = {
    kind: 'matter',
    readable: c => c.has(MATTERS_WRITE_SCOPE),
    async read(deps, caller) {
        const today = new Date().toISOString().slice(0, 10);
        const { matters } = await listMatters(deps, caller);
        return matters.flatMap(m => {
            const now = m.waits_for_you.filter(w => w.what !== 'task' || (!!w.due && w.due <= today));
            if (!now.length) return [];
            const decide = ['join', 'agree', 'send', 'take'].includes(now[0].what);
            return [{
                kind: 'matter' as const, id: m.id, group: decide ? 'decide' as const : 'answer' as const,
                from: m.with.name, subject: clip(m.title, DETAIL_MAX),
                ...detailOf(now[0].text), needs: now[0].what,
                at: m.updated_at,
                href: matterPath(m.id), url: m.url,
                act_with: 'aimeat_matter',
                ...(m.content_risk ? { content_risk: m.content_risk } : {}),
            }];
        });
    },
};

/**
 * GET /v1/learned-rules: a rule an AI proposed waits for a yes or a no, and a rule in force that is old
 * or did not suit waits for a look. A proposal the person wrote themselves waits on its page only.
 */
const learnedRules: WaitingSource = {
    kind: 'learned_rule',
    readable: c => c.has(RULES_WRITE_SCOPE) && c.kind !== 'ecosystem',
    async read(deps, caller) {
        const { rules } = await readRules(deps, caller, { corrections: false });
        return rules.flatMap(r => {
            const proposed = r.state === 'proposed' && r.proposed.ai;
            if (!proposed && !r.look_again) return [];
            return [{
                kind: 'learned_rule' as const, id: r.id, group: proposed ? 'decide' as const : 'look' as const,
                ...(proposed && r.proposed.name ? { from: r.proposed.name, from_kind: 'agent' as const } : {}),
                subject: clip(r.when ? `${r.when}: ${r.text}` : r.text, DETAIL_MAX), ...(proposed ? detailOf(r.why) : {}),
                needs: proposed ? 'approve' as const : 'look' as const, count: 1,
                at: proposed ? r.created_at : r.confirmed_at ?? r.updated_at,
                href: rulePath(r.id), act_with: 'aimeat_learned_rule',
            }];
        });
    },
};

/** GET /v1/help/inbox: the questions asked of this person that wait for them (`my_outcome` pending). */
const helpQuestions: WaitingSource = {
    kind: 'help_question',
    readable: c => c.has(HELP_ANSWER_SCOPE) || c.has(HELP_ASK_SCOPE),
    async read(deps, caller) {
        // Unmarked: the rows made of these carry their own marks (withOutsideRisk below).
        const got = await listInbox(deps, caller, { marks: false });
        // Switched off on this node, or for members only and the person is in no organism: nothing waits.
        if (!got.ok) return [];
        type Asked = { question_id: string; conversation_id: string; subject: string; question: string; asker: string; asker_name?: string; my_outcome: string; state: string; routed_at: string };
        return withOutsideRisk(deps, caller, (got.data.asked_of_me as Asked[]).filter(q => q.my_outcome === 'pending' && q.state === 'open').map(q => ({ row: {
            kind: 'help_question' as const, id: q.question_id, group: 'answer' as const,
            ...(q.asker_name ? { from: q.asker_name } : { fromAccount: q.asker }),
            subject: clip(q.subject, DETAIL_MAX),
            ...detailOf(q.question),
            at: q.routed_at,
            href: conversationPath(q.conversation_id),
            url: conversationAddress(deps.config.baseUrl, q.conversation_id),
            act_with: 'aimeat_help_respond',
        }, writer: q.asker, words: [q.subject, q.question] })));
    },
};

/** GET /v1/teams/waiting (organism:read): one row per team, with how many of its records and approvals wait. */
const teams: WaitingSource = {
    kind: 'team',
    readable: c => c.has('organism:read'),
    async read(deps, caller) {
        const { items, approvals } = await teamWaitingFor(deps, caller);
        const rows = new Map<string, WaitingRow>();
        const add = (organismId: string, team: string, href: string) => {
            const row = rows.get(organismId);
            if (row) { row.count = (row.count ?? 0) + 1; return; }
            rows.set(organismId, {
                kind: 'team', id: organismId, group: 'answer', from: team, subject: team, count: 1, href,
                act_with: 'aimeat_team_waiting',
            });
        };
        const at = (org: string, ws: string) => `/v1/profile?tab=organisms&org=${encodeURIComponent(org)}&ws=${encodeURIComponent(ws)}`;
        for (const i of items) add(i.organism_id, i.team, at(i.organism_id, i.workspace));
        for (const a of approvals) add(a.organism_id, a.team, a.decide_url);
        return [...rows.values()];
    },
};

/** GET /v1/teams/:id/proposals (organism:read): one row per team with what the person's AI proposes to it. */
const teamProposals: WaitingSource = {
    kind: 'team_proposal',
    readable: c => isPersonOrAgent(c) && c.has('organism:read'),
    async read(deps, caller) {
        return (await proposalsWaiting(deps, caller)).map(p => ({
            kind: 'team_proposal' as const, id: p.organism_id, group: 'decide' as const,
            from: p.team, subject: clip(p.first, DETAIL_MAX), count: p.count, at: p.at,
            href: teamProposalPath(p.organism_id), act_with: 'aimeat_team_proposal',
        }));
    },
};

/** GET /v1/teams/:id/unit (organism:read): what a lead decides between a unit and its teams, one row per team and need. */
const teamUnits: WaitingSource = {
    kind: 'team_unit',
    readable: c => isPersonOrAgent(c) && c.has('organism:read'),
    async read(deps, caller) {
        return (await unitWaiting(deps, caller)).map(w => ({
            kind: 'team_unit' as const, id: `${w.organism_id}:${w.needs}`, group: 'decide' as const, needs: w.needs,
            from: w.team, subject: clip(w.first, DETAIL_MAX), count: w.count, at: w.at,
            href: teamUnitPath(w.organism_id), act_with: 'aimeat_team_unit',
        }));
    },
};

/** GET /v1/teams/:id/handovers (organism:read): work between teams, one row per team and need. */
const teamHandovers: WaitingSource = {
    kind: 'team_handover',
    readable: c => isPersonOrAgent(c) && c.has('organism:read'),
    async read(deps, caller) {
        return (await handoverWaiting(deps, caller)).map(w => ({
            kind: 'team_handover' as const, id: `${w.organism_id}:${w.needs}`, group: 'decide' as const, needs: w.needs,
            from: w.team, subject: clip(w.first, DETAIL_MAX), count: w.count, at: w.at,
            href: teamHandoverPath(w.organism_id), act_with: 'aimeat_team_handover',
        }));
    },
};

/** GET /v1/organisms/invitations/mine (organism:read): invitations into an organism, accepted or declined with one press. */
const invitations: WaitingSource = {
    kind: 'invitation',
    readable: c => isPersonOrAgent(c) && c.has('organism:read'),
    async read(deps, caller) {
        const invited = await nameInvitationsOf(deps.storage, { owner: caller.owner, principal: caller.principal });
        return withOutsideRisk(deps, caller, invited.map(({ membership: m, organism: o }) => {
            const base = `/v1/organisms/${encodeURIComponent(o.id)}/invitations`;
            return { writer: m.invitedBy || organismOwners(o)[0], words: [o.name, o.description], row: {
                kind: 'invitation' as const, id: o.id, group: 'decide' as const,
                ...(m.invitedBy ? { fromAccount: m.invitedBy } : {}),
                subject: o.name,
                ...detailOf(o.description),
                at: m.joinedAt,
                href: '/v1/profile?tab=organisms',
                // Accepting is the person's own press (an agent is refused); declining an agent may do.
                decide: { approve: { method: 'POST' as const, url: `${base}/accept` }, decline: { method: 'POST' as const, url: `${base}/decline` } },
                act_with: 'aimeat_organism_invitation_respond',
            } };
        }));
    },
};

const organismHref = (org: string, ws?: string) =>
    `/v1/profile?tab=organisms&org=${encodeURIComponent(org)}${ws ? `&ws=${encodeURIComponent(ws)}` : ''}`;

/**
 * The read of GET /v1/organisms/waiting (organism:read), kept to what this person can decide: the
 * pending approvals of an organism, one row per workspace with how many. A team's approvals are in
 * its `team` row. No `decide`: the deciding route takes the decision in its body. No `act_with`
 * either: a person resolves an approval, never an agent (aimeat_organism_approvals only reads the
 * inbox), so the row is the person's own decision on the page at its `href`.
 */
const approvals: WaitingSource = {
    kind: 'approval',
    readable: c => isPersonOrAgent(c) && c.has('organism:read'),
    async read(deps, caller) {
        const rows = await approvalsToDecideFor(deps, { owner: caller.owner, principal: caller.principal });
        return rows.map(r => ({
            kind: 'approval' as const, id: `${r.orgId}/${r.wsId}`, group: 'decide' as const,
            from: r.orgName,
            subject: r.wsName || r.orgName,
            count: r.n,
            ...(r.at ? { at: r.at } : {}),
            href: organismHref(r.orgId, r.wsId),
        }));
    },
};

/**
 * The same read's join requests (organism:read): one row per person who asks to join an organism
 * this person owns or administers. No `decide`: the review route takes the decision in its body.
 */
const joinRequests: WaitingSource = {
    kind: 'join_request',
    readable: c => isPersonOrAgent(c) && c.has('organism:read'),
    async read(deps, caller) {
        const managed = await joinRequestsToReviewFor(deps, { owner: caller.owner, principal: caller.principal });
        return withOutsideRisk(deps, caller, managed.flatMap(({ organism, requests }) => requests.map(r => ({ row: {
            kind: 'join_request' as const, id: r.id, group: 'decide' as const,
            fromAccount: r.ghii,
            subject: organism.name,
            ...detailOf(r.message),
            at: r.createdAt,
            href: organismHref(organism.id),
            act_with: 'aimeat_organism_join_request_review',
        }, writer: r.ghii, words: [r.message] }))));
    },
};

/**
 * GET /v1/connections/waiting (connections:write): the posts made for the person's connected accounts,
 * one row per account with how many. They are asked permission to be published, so they are publish
 * requests here, with `detail` CONNECTION_POST. Their answer names the post that was read.
 */
async function connectionPostRows(deps: WaitingDeps, caller: CallerContext): Promise<WaitingRow[]> {
    const held = await deps.storage.listPublishAttempts({ channelOwner: caller.ownerGhii, status: 'held' });
    const byAccount = new Map<string, typeof held>();
    for (const a of held) byAccount.set(a.connectionId, [...(byAccount.get(a.connectionId) ?? []), a]);
    const rows = await Promise.all([...byAccount].map(async ([id, posts]): Promise<WaitingRow | null> => {
        const account = await deps.storage.getConnection(id);
        return account ? {
            kind: 'publish_request', id, group: 'decide', subject: account.accountLabel, detail: CONNECTION_POST, count: posts.length,
            at: posts[0]!.createdAt, href: WAITING_POSTS_LINK, act_with: 'aimeat_connection_waiting',
        } : null;
    }));
    return rows.filter(r => r !== null);
}
const CONNECTION_POST = 'connection-post';

/**
 * GET /v1/publish-requests (memory:write): the requests waiting for the owner's answer. No `decide`:
 * the decision route takes the decision in its body, so a bare POST is not a press.
 */
const publishRequests: WaitingSource = {
    kind: 'publish_request',
    readable: c => c.has('memory:write') || answersFor(c) === null,
    async read(deps, caller) {
        const posts = answersFor(caller) === null ? await connectionPostRows(deps, caller) : [];
        if (!caller.has('memory:write')) return posts;
        return [...posts, ...await publishRequestRows(deps, caller)];
    },
};

async function publishRequestRows(deps: WaitingDeps, caller: CallerContext): Promise<WaitingRow[]> {
    const out = await listPublishRequestsFor(deps, { caller, ...(deps.app ? { app: deps.app } : {}) });
    if (!out.ok) return [];
    const waiting = out.requests.filter(r => r.state === 'awaiting_owner');
    // An agent of the person is named as the Agents page names it, not by its handle.
    const shown = waiting.some(r => r.requested_by.kind === 'agent') ? await agentShownNames(deps, caller.owner) : new Map<string, string>();
    return waiting.map(r => {
        const handle = requesterName({ principal: r.requested_by.principal, kind: r.requested_by.kind, sub: '' });
        const asker = r.requested_by.kind === 'person'
            ? { fromAccount: r.requested_by.principal }
            : { from: (r.requested_by.kind === 'agent' && shown.get(handle)) || handle, from_kind: r.requested_by.kind };
        return { r, asker };
    }).map(({ r, asker }) => ({
        kind: 'publish_request' as const, id: r.id, group: 'decide' as const,
        ...asker,
        subject: r.name || r.title,
        detail: clip(r.kind),
        at: r.created_at,
        href: '/v1/profile?tab=notifications',
        act_with: 'aimeat_publish_requests',
    }));
}

/** GET /v1/workflows/pending-inputs (workflow:read): workflow steps waiting for the person's answer. */
const workflowInputs: WaitingSource = {
    kind: 'workflow_input',
    readable: c => c.has('workflow:read'),
    async read(deps, caller) {
        const pending = await pendingHumanInputs(deps.storage, deps.config.nodeId, caller.ownerGhii, HUMAN_TIMEOUT_MIN_DEFAULT, deps.config);
        return pending.map(p => {
            const q = (p.question ?? {}) as { prompt?: unknown };
            return {
                kind: 'workflow_input' as const, id: `${p.workflowId}/${p.runId}/${p.stepId}`, group: 'answer' as const,
                subject: clip(titleText(p.workflowTitle), DETAIL_MAX) || p.workflowId,
                ...detailOf(q.prompt),
                at: p.askedAt,
                href: '/v1/profile?tab=workflows',
                act_with: 'aimeat_workflow_answer',
            };
        });
    },
};

/** At most this many waiting tasks are read per answer; a person with more opens their agents. */
const AGENT_TASKS_READ = 50;

/**
 * GET /v1/agents/:name/tasks?status=queued (task:read), across the person's agents: a task that waits
 * for the owner's OK with its plan in hand. A queued task with a live plan is exactly that: the agent
 * proposed its steps, and the start decision (services/agent/task-rules.ts) held the task for the owner,
 * by the agent's setting, its permissions or the plan's declared effects. A queued task with no plan
 * waits for its agent, not for the person, and a stopped agent's task waits for the agent to be
 * started, so neither is listed. Until 2026-12-02 no source listed such a task, and the Home said
 * "Nothing waits for you" over a first run that waited all day (Solo purchase walk, item A2).
 * An agent reads its siblings' tasks here by the rule of the task lists (mayManageSiblingTasks: task:read
 * with agent:write), because their titles are the person's; without it, it reads its own.
 * The yes is POST .../start, the press the agent's page has; there is no one-press no, because the
 * person's other answers (ask for changes, remove the task) are on the task's page.
 */
/** An agent that may not read its siblings' tasks. The rule asks for a target, and answers the same for each of them. */
const ownTasksOnly = (c: CallerContext) => c.kind === 'agent' && !mayManageSiblingTasks(
    { ownerInPerson: c.inPerson, app: c.roles.includes('app'), principal: c.principal, scopes: c.scopes }, `other-agent#${c.ownerGhii}`, 'task:read');

const agentTasks: WaitingSource = {
    kind: 'agent_task',
    readable: c => isPersonOrAgent(c) && c.has('task:read'),
    inPart: ownTasksOnly,
    async read(deps, caller) {
        const { tasks } = await deps.storage.listAgentTasksByOwner(caller.ownerGhii, {
            status: 'queued', page: 1, perPage: AGENT_TASKS_READ, ...(ownTasksOnly(caller) ? { agentGaii: caller.principal } : {}),
        });
        const planned = tasks.filter(t => (t.todos ?? []).some(td => td.status !== 'outdated'));
        if (!planned.length) return [];
        const agents = new Map((await loadOwnerAgents(deps.storage, caller.owner)).map(a => [a.gaii, a]));
        return withOutsideRisk(deps, caller, planned.flatMap(t => {
            const agent = agents.get(t.agentGaii);
            if (!agent || isStopped(agent)) return [];
            const base = `/v1/agents/${encodeURIComponent(agent.name)}/tasks/${encodeURIComponent(t.id)}`;
            return [{ writer: t.createdBy, words: [t.title, t.description], row: {
                kind: 'agent_task' as const, id: t.id, group: 'decide' as const,
                from: agent.displayName?.trim() || agent.name,
                subject: clip(t.title, DETAIL_MAX) || t.id,
                ...detailOf(t.description),
                at: t.updatedAt,
                href: `/v1/home?agent=${encodeURIComponent(agent.name)}&work=${encodeURIComponent(t.id)}`,
                decide: { approve: { method: 'POST' as const, url: `${base}/start` } },
                act_with: 'aimeat_task_start',
            } }];
        }));
    },
};

/** GET /v1/open-items/count (the account holder): one row with the number the top bar shows. */
const openItems: WaitingSource = {
    kind: 'open_item',
    readable: c => c.inPerson,
    async read(deps, caller) {
        const count = await openCount(deps.storage, deps.config, caller.ownerGhii, caller.owner);
        return count > 0 ? [{ kind: 'open_item', id: 'open_items', group: 'look', subject: '', count, href: '/v1/profile' }] : [];
    },
};

/** GET /v1/messages/inbox?per_page=1: one row with the unread message count. */
const unread: WaitingSource = {
    kind: 'unread',
    readable: (c, deps) => !!mailboxReaderOf(c.auth, deps.config.nodeId),
    async read(deps, caller) {
        const reader = mailboxReaderOf(caller.auth, deps.config.nodeId)!;
        const { unread: count } = await readOwnerInbox(deps, reader, { page: 1, perPage: 1 });
        return count > 0 ? [{
            kind: 'unread', id: 'unread', group: 'look', subject: '', count, href: '/v1/profile?tab=messages',
            act_with: 'aimeat_dm_inbox_as_owner',
        }] : [];
    },
};

/** Every source, in the order the kinds are listed in `by_kind`. */
export const WAITING_SOURCES: readonly WaitingSource[] = [
    agentProposals, agentSignIns, agentTasks, invitations, publishRequests, approvals, joinRequests,
    sharedMatters, learnedRules, teamProposals, teamUnits, teamHandovers, replies, helpQuestions, workflowInputs, teams,
    openItems, unread,
];

const NOTE = 'Everything that waits for the person you act for, in one read. '
    + 'Group decide is a yes or no, answer is someone waiting for words, look is a count to open. '
    + 'total counts the decide and answer items; to_open sums the look counts, which can repeat those items. '
    + 'Act on an item with the MCP tool its act_with names; an item without act_with is decided by the person on the page at its href. '
    + 'withheld names kinds your permissions do not let you read, or let you read only in part; partial names kinds that could not be read this time.';

/** Newer first; a row without a time after the rows with one. */
function byGroupThenNewest(a: HomeWaitingItem, b: HomeWaitingItem): number {
    const g = GROUP_RANK[a.group] - GROUP_RANK[b.group];
    if (g) return g;
    return (b.at ?? '').localeCompare(a.at ?? '');
}

/** The shown names of the people the kept rows name: one read per distinct local account, at most `limit`. */
async function withShownNames(storage: Storage, rows: WaitingRow[]): Promise<HomeWaitingItem[]> {
    const accounts = [...new Set(rows.filter(r => !r.from && r.fromAccount).map(r => localAccountOf(r.fromAccount!)).filter((a): a is string => !!a))];
    const names = accounts.length ? await displayNamesOf(storage, accounts).catch((err: Error) => {
        logger.warn('home-waiting: shown names could not be read', { error: err.message });
        return new Map<string, string | null>();
    }) : new Map<string, string | null>();
    return rows.map(({ fromAccount, ...row }) => {
        if (row.from || !fromAccount) return row;
        const local = localAccountOf(fromAccount);
        return { ...row, from: (local && names.get(local)) || localAccountName(fromAccount) };
    });
}

/**
 * What waits for the caller's person. The caller is the owner in person, or something acting in their
 * name (an agent, an app grant), which reads the kinds its permissions cover. A visitor from another
 * node has no account here and is refused by the route and the tool before this is called.
 */
export async function homeWaitingFor(
    deps: WaitingDeps,
    caller: CallerContext,
    opts: { limit?: number; sources?: readonly WaitingSource[] } = {},
): Promise<HomeWaitingAnswer> {
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? WAITING_LIMIT_DEFAULT) || WAITING_LIMIT_DEFAULT, 1), WAITING_LIMIT_MAX);
    const sources = opts.sources ?? WAITING_SOURCES;
    const withheld: WaitingKind[] = [];
    const partial: WaitingKind[] = [];
    const failures: unknown[] = [];
    const by_kind: Partial<Record<WaitingKind, number>> = {};
    const readable = sources.filter(s => {
        const reads = s.readable(caller, deps);
        if (!reads || s.inPart?.(caller)) withheld.push(s.kind);
        return reads;
    });
    const results = await Promise.all(readable.map(s => s.read(deps, caller).then(
        rows => ({ kind: s.kind, rows }),
        (err: unknown) => {
            logger.warn('home-waiting: a source could not be read', { kind: s.kind, owner: caller.owner, error: err instanceof Error ? err.message : String(err) });
            partial.push(s.kind);
            failures.push(err);
            return null;
        },
    )));
    // When every kind this caller may read failed, there is no answer to give: an answer of zero
    // items would say "nothing waits" about an account nobody could read. The first failure goes to
    // the caller, so the route answers an error and the MCP tool flags it.
    if (readable.length > 0 && failures.length === readable.length) throw failures[0];
    const all: WaitingRow[] = [];
    for (const r of results) {
        if (!r) continue;
        by_kind[r.kind] = (by_kind[r.kind] ?? 0) + r.rows.reduce((n, row) => n + (row.count ?? 1), 0);
        all.push(...r.rows);
    }
    // A count row repeats things the other rows already name (an open item made for a proposal, an
    // unread message in a thread that waits for an answer), so it is counted apart: `total` is what
    // needs a yes, a no or words, and `to_open` is the sum of the counts.
    const weight = (row: WaitingRow) => row.count ?? 1;
    const total = all.filter(r => r.group !== 'look').reduce((n, r) => n + weight(r), 0);
    const to_open = all.filter(r => r.group === 'look').reduce((n, r) => n + weight(r), 0);
    const kept = all.sort(byGroupThenNewest).slice(0, limit);
    const items = await withShownNames(deps.storage, kept);
    return {
        total, to_open, by_kind, items,
        ...(partial.length ? { partial } : {}),
        ...(withheld.length ? { withheld } : {}),
        note: NOTE,
    };
}
