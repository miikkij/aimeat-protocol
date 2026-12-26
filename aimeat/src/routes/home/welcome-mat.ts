/**
 * @file src/routes/home/welcome-mat.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The welcome-mat paste (aimeat_remake/03-welcome-mat.md, phase 2). A person copies a
 *   prompt into their own AI chat and pastes the answer here. This is step 1 of the new path and
 *   there is no way past it: without a mat there is no home.
 *
 *   What the endpoint does with a paste:
 *     1. reads a page out of it (five attempts, first hit wins — the paste arrives wrapped in
 *        whatever the model said around it);
 *     2. stores that page as the person's PORTFOLIO — the mat is not a new page type, it is the
 *        first version of the portfolio they already have;
 *     3. reads the four ai-* fields and decides the branch from `ai-client`, because MCP is a
 *        property of the client app and not of the model;
 *     4. writes the funnel markers;
 *     5. writes the interview's answers, when the page carries the private profile block, into the
 *        person's `journey.state` (services/journey-state.ts mergeJourneyProfile). The parser has
 *        already taken the block out of the page, so the answers are never published.
 *
 *   A rejected paste is a 400 that NAMES what was missing and says how many attempts have been
 *   made. The person's text is never echoed back and never cleared: the box keeps it client-side,
 *   because a cleared box after a failed paste loses work their AI may not reproduce.
 * @structure registerWelcomeMatRoutes(router, ctx): POST /v1/home/welcome-mat, POST /v1/home/ai-client
 * @usage Registered from src/routes/home.ts.
 * @version-history
 *   v1.4.3 — 2026-12-26 — The settings go to the record the page is served from (savePortfolioConfig;
 *     security review portion 64).
 *   v1.4.4 — 2026-12-26 — A mat that does not fit in the account's file quota answers 413 QUOTA_EXCEEDED.
 *   v1.4.3 — 2026-12-26 — A new mat keeps who may open the page, also when the settings are stored under
 *     another identity, and only the accepted bytes may read the owner's memory (security review U9).
 *   v1.4.2 — 2026-10-31 — A mat the owner accepted in person is recorded as a page that reads their
 *     memory (services/portfolio-read-hold.ts allowOwnersOwnPage; audit H-9).
 *   v1.4.1 — 2026-10-19 — The portfolio settings are merged on the record's version (mergePortfolioConfig)
 *     (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.4.0 — 2026-10-11 — POST /v1/home/ai-client takes `meets_conditions`, the answer to the
 *     `conditions` question the Gemini app raises (region-dependent, Jouni's ruling 2026-10-11).
 *   v1.3.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.3.0 — 2026-10-03 — The copy-prompt road keeps the interview: the pasted card's private
 *     profile block is merged into `journey.state`, and the response names the fields as `profile_saved`.
 *   v1.2.1 — 2026-09-24 — The federated test is isForeignPrincipal(), the one question (secaudit 2026-09, F-1).
 *   v1.2.0 — 2026-09-24 — requireOwnerSession refuses a federated session: a visitor from another
 *     node carries roles:['owner'] and passed the person test, so the home step served the local
 *     namesake's home to a stranger (secaudit 2026-09: A3-1).
 *   v1.1.0 — 2026-09-18 — The branch payload carries `family` and `variant_options` with the
 *     which-variant question (Gemini, Microsoft Copilot), and a named variant records a real
 *     `mcp: yes|no`. See services/ai-tool-setup.ts v1.6.0.
 *   v1.0.0 — 2026-08-07 — Initial (remake phase 2).
 */
import type { Router, RequestHandler } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireRole } from '../../auth/middleware.js';
import { isOwnerInPerson } from '../../utils/gaii.js';
import { success, error } from '../../middleware/envelope.js';
import { emitChange } from '../../services/event-bus.js';
import { logger } from '../../utils/logger.js';
import { parseWelcomeMat } from '../../services/welcome/mat-parse.js';
import {
    resolveAiClient, decideBranch, capabilityOf, aiClientVariantOptions, type BranchDecision, type AiClientResolution,
} from '../../services/ai/tool-branch.js';
import {
    ONBOARDING_KEYS, recordOnboardingEvent, recordWelcomeMatPasted, recordAiModelDetected,
} from '../../services/onboarding/funnel.js';
import { readHomeState } from '../../services/home/state.js';
import { mergeJourneyProfile, type ProfileField } from '../../services/journey-state.js';
import { savePortfolioConfig } from '../../services/portfolio/config.js';
import { allowOwnersOwnPage } from '../../services/portfolio/read-hold.js';
import {
    portfolioWriteGaii, portfolioStandaloneUrl, writePortfolioHtml,
} from '../portfolio.js';

export interface HomeRouteCtx {
    config: AimeatConfig;
    storage: Storage;
}

/**
 * The home is the PERSON's, so its routes need a person's session.
 *
 * requireRole('owner') is not that fence: an agent token inherits its owner's roles on this node
 * (the scope list is what fences an agent), so an agent would sail through it. The test for exactly
 * this is isOwnerInPerson (utils/gaii.ts): `owner` present, and no agent, ecosystem or app role, which
 * are the principals that act "as" an owner.
 *
 * It matters most on the welcome mat: the mat doubles as evidence that a human has an AI and
 * understands copy-paste, and an agent pasting it on their behalf would prove neither while
 * marking the gate passed.
 */
export function requireOwnerSession(nodeId: string): RequestHandler {
    return (req, res, next) => {
        // isOwnerInPerson also refuses a federated session: the home is the LOCAL person's, and a
        // visitor from another node whose name matches a local account has none here (secaudit
        // 2026-09: A3-1).
        if (!isOwnerInPerson(req.auth)) {
            res.status(403).json(error(nodeId, 'ACCESS_DENIED',
                'This is the account holder\'s own step. Sign in as yourself to do it.'));
            return;
        }
        next();
    };
}

/** The branch as the client sees it: what to show, and what still needs asking. */
function branchPayload(decision: BranchDecision) {
    return {
        branch: decision.branch,
        reason: 'reason' in decision ? decision.reason : null,
        question: decision.branch === 'ask' ? decision.question : null,
        tool_id: 'toolId' in decision ? decision.toolId ?? null : null,
        /** Set with the which-variant question, and with a B that a variant answer decided. */
        family: 'family' in decision ? decision.family ?? null : null,
        variant_options: decision.branch === 'ask' && decision.question === 'which-variant' && decision.family
            ? aiClientVariantOptions(decision.family) : null,
    };
}

/**
 * Store the page as the owner's portfolio and turn the portfolio on.
 *
 * One write path with PUT /v1/portfolio/upload by construction: both call writePortfolioHtml, so
 * a mat made before the first agent lands under the GHII and a later one under the agent, and the
 * reader finds either. A page that does not fit in the account's file quota stores nothing and switches
 * nothing on; the caller answers with the reason.
 */
async function storeMatAsPortfolio(
    ctx: HomeRouteCtx, owner: string, html: string, title: string | null,
): Promise<Awaited<ReturnType<typeof writePortfolioHtml>>> {
    const { storage, config } = ctx;
    const target = await portfolioWriteGaii(storage, owner, config.nodeId);
    const data = Buffer.from(html, 'utf-8');

    const stored = await writePortfolioHtml({ storage, config }, target, data);
    if (!stored.ok) return stored;
    // The owner accepted this mat in person, so it reads their memory as before (audit H-9): these
    // bytes, and no page another writer stored meanwhile.
    await allowOwnersOwnPage({ storage, config }, owner, data);

    // Enable the portfolio, preserving whatever settings are already there. The mat is meant to be
    // looked at the moment it lands — an accepted mat behind a disabled portfolio would be the
    // "nothing happened" screen this whole step exists to avoid. mergePortfolioConfig starts from
    // the settings in force, also when they are stored under another identity of the owner, and merges
    // on the record's version, so a settings save that lands meanwhile is kept.
    await mergePortfolioConfig(storage, target, { enabled: true, source: 'welcome-mat', ...(title ? { title } : {}) });
    return stored;
}

/** Record what we learned about the person's AI. Never carries the mat's content (05-mittaus.md). */
async function recordAiDetection(
    ctx: HomeRouteCtx, owner: string,
    fields: { model: string | null; vendor: string | null; client: string | null },
    resolution: AiClientResolution,
    source: 'meta' | 'asked',
    answers: { hasPaidPlan?: boolean; meetsConditions?: boolean } = {},
    supersedes = false,
): Promise<void> {
    const { hasPaidPlan, meetsConditions } = answers;
    await recordAiModelDetected(ctx.storage, ctx.config, owner, {
        model: fields.model,
        vendor: fields.vendor,
        client: fields.client,
        // Our reading of the app, not the model's claim about its own capability.
        // A named variant of a two-app name (the Copilot app) is the one case we know a NO; the
        // Gemini app depends on where the person is, so it reads as unknown.
        mcp: resolution.kind === 'known' ? (resolution.capability === 'yes' ? 'yes' : 'unknown')
            : resolution.kind === 'variant'
                ? (!resolution.variant.mcp ? 'no' : capabilityOf(resolution.variant.id) === 'region-dependent' ? 'unknown' : 'yes')
                : 'unknown',
        source,
        // The unmatched name is the list from which the alias map grows.
        unknownClient: resolution.kind === 'unknown' ? resolution.claim : null,
        resolvedClient: resolution.kind === 'known' ? resolution.id : null,
        hasPaidPlan: typeof hasPaidPlan === 'boolean' ? hasPaidPlan : null,
        meetsConditions: typeof meetsConditions === 'boolean' ? meetsConditions : null,
        supersedes,
    });
}

/** Write branch_taken once a real branch (not a question) has been settled on. */
async function recordBranch(ctx: HomeRouteCtx, owner: string, decision: BranchDecision): Promise<void> {
    if (decision.branch === 'ask') return;
    await recordOnboardingEvent(ctx.storage, ctx.config, owner, ONBOARDING_KEYS.branchTaken, {
        branch: decision.branch,
    });
}

export function registerWelcomeMatRoutes(router: Router, ctx: HomeRouteCtx): void {
    const { config, storage } = ctx;

    /**
     * POST /v1/home/welcome-mat
     * Body: { paste: string }
     *
     * Owner role required. The mat is the person's own act and it doubles as the evidence that
     * they have an AI and understand copy-paste; an agent posting it on their behalf would prove
     * neither, so an agent or app token is refused here even though it can write memory.
     */
    router.post('/v1/home/welcome-mat', requireAuth(), requireRole('owner'), requireOwnerSession(config.nodeId), async (req, res) => {
        const owner = req.auth!.owner;
        const paste = (req.body ?? {}).paste;

        // Size cap before parsing: the same limit the portfolio itself enforces, applied early so a
        // multi-megabyte paste is refused rather than regex-scanned.
        const maxBytes = (config.portfolioMaxSizeKb ?? 512) * 1024;
        if (typeof paste === 'string' && Buffer.byteLength(paste, 'utf-8') > maxBytes) {
            res.status(413).json(error(config.nodeId, 'QUOTA_EXCEEDED',
                `That pasted text is larger than ${config.portfolioMaxSizeKb ?? 512}KB. Ask your AI for a shorter page.`));
            return;
        }

        const parsed = parseWelcomeMat(paste);

        if (!parsed.ok) {
            const { attempts } = await recordWelcomeMatPasted(storage, config, owner, 'failed');
            // 400 with the specifics, and NO skip offered anywhere in it. The client keeps the
            // text; we never echo it back, so a rejection cannot leak the page into a log.
            res.status(400).json(error(config.nodeId, 'WELCOME_MAT_UNREADABLE',
                parsed.reason === 'empty'
                    ? 'There was nothing in the box.'
                    : parsed.reason === 'empty_page'
                        ? 'That was a page, but it had nothing on it.'
                        : 'I could not find a page in what you pasted.',
                undefined, { reason: parsed.reason, missing: parsed.missing, attempts }));
            return;
        }

        const stored = await storeMatAsPortfolio(ctx, owner, parsed.html, parsed.meta.title);
        if (!stored.ok) {
            res.status(413).json(error(config.nodeId, 'QUOTA_EXCEEDED', stored.reason));
            return;
        }
        const { attempts } = await recordWelcomeMatPasted(storage, config, owner, 'ok');

        // The interview's answers, from the page's private profile block. The page is stored
        // already; a failed answers write is logged and does not undo it.
        let profileSaved: ProfileField[] = [];
        if (parsed.profile) {
            try {
                profileSaved = (await mergeJourneyProfile(ctx, owner, parsed.profile, 'home.welcome-mat')).updated;
            } catch (err) {
                logger.warn('welcome-mat: interview answers not saved', { owner, error: String(err) });
            }
        }

        // The branch comes from `ai-client`. The model's own `ai-can-mcp` claim is recorded and
        // deliberately not obeyed: models are confident about capabilities they do not have.
        const resolution = resolveAiClient(parsed.meta.client);
        const decision = decideBranch(resolution);
        // A paste is a NEW mat, so it replaces whatever was known — including a stale paid-tier
        // answer about the app they used last time.
        await recordAiDetection(ctx, owner, parsed.meta, resolution, 'meta', {}, true);
        await recordBranch(ctx, owner, decision);

        const state = await readHomeState(storage, config, owner);
        res.json(success(config.nodeId, {
            saved: true,
            attempts,
            /** Which of the five attempts read it — grades the prompt, not the person. */
            level: parsed.level,
            wrapped: parsed.wrapped,
            meta: parsed.meta,
            /** The interview answers this paste wrote into journey.state (empty when none). */
            profile_saved: profileSaved,
            ...branchPayload(decision),
            portfolio_url: `/v1/portfolio/${encodeURIComponent(owner)}`,
            standalone_url: portfolioStandaloneUrl(config, owner),
            state,
        }, [
            { description: 'Look at your introduction page', method: 'GET', url: `/v1/portfolio/${encodeURIComponent(owner)}` },
            { description: 'Where your home stands now', method: 'GET', url: '/v1/home/state' },
        ]));
        emitChange('portfolio');
    });

    /**
     * POST /v1/home/ai-client
     * Body: { client?: string, has_paid_plan?: boolean, meets_conditions?: boolean }
     *
     * The person's own answer to the questions the branch can raise: which app they talked in,
     * whether they have the tier that app needs, and whether they meet the vendor's conditions
     * (the Gemini app: the United States and the rest of its row). An answer here is more trustworthy than the
     * page's metadata (a model misreports its own app), so it is recorded with source 'asked' and
     * overwrites nothing — both readings stay in the funnel.
     */
    router.post('/v1/home/ai-client', requireAuth(), requireRole('owner'), requireOwnerSession(config.nodeId), async (req, res) => {
        const owner = req.auth!.owner;
        const body = req.body ?? {};
        const clientAnswer = typeof body.client === 'string' ? body.client.trim().slice(0, 200) : undefined;
        const hasPaidPlan = typeof body.has_paid_plan === 'boolean' ? body.has_paid_plan : undefined;
        const meetsConditions = typeof body.meets_conditions === 'boolean' ? body.meets_conditions : undefined;

        if (clientAnswer === undefined && hasPaidPlan === undefined && meetsConditions === undefined) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                'Answer with the app you talked in (client), whether you have a paid plan (has_paid_plan), or whether you meet the app\'s conditions (meets_conditions).'));
            return;
        }

        // Re-read from whatever we know: the person's answer where they gave one, the page's claim
        // otherwise. Their answer is run through the same alias map — it is not privileged.
        const state = await readHomeState(storage, config, owner);
        const base = resolveAiClient(clientAnswer ?? state.ai?.client ?? null);
        const decision = decideBranch(base, { clientAnswer, hasPaidPlan, meetsConditions });

        await recordAiDetection(ctx, owner, {
            model: state.ai?.model ?? null,
            vendor: state.ai?.vendor ?? null,
            client: clientAnswer ?? state.ai?.client ?? null,
        }, base, 'asked', { hasPaidPlan, meetsConditions });
        await recordBranch(ctx, owner, decision);

        res.json(success(config.nodeId, {
            ...branchPayload(decision),
            state: await readHomeState(storage, config, owner),
        }));
    });

    logger.debug('home: welcome-mat routes registered');
}
