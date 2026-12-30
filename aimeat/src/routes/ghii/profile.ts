/**
 * @file src/routes/ghii/profile.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GHII directory + profile management routes: GET /v1/ghii/list, /directory, CORS
 *   get/put, GET /v1/ghii/me, GET /v1/ghii/:ghii, PUT /v1/ghii, DELETE /v1/ghii. Extracted from
 *   src/routes/ghii.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-30 — PUT /v1/ghii refuses a new display name with a character that cannot be seen (isShownName;
 *     security review portion 98).
 *   2026-12-30 — GET /v1/ghii/list refuses a level that is not a whole number of at most four digits.
 *   2026-12-29 — The owner's agent list here leaves out the holder of a computer's connection, as GET /v1/agents does.
 *   2026-12-28 — With visibility.hide_accounts_from_strangers on, GET /v1/ghii/:ghii answers a stranger as for a
 *     name nobody has (services/known/account.ts; security review portion 87).
 *   2026-12-27 — GET /v1/ghii/list and GET /v1/ghii/:ghii leave out a closed account, as for a name
 *     nobody has (consumer accounts phase 5).
 *   2026-12-26 — PUT /v1/ghii/cors takes at most 300 origins of 300 characters (utils/origin-list.ts;
 *     security review portion 76).
 *   2026-12-15 — PUT /v1/ghii/cors checks the origin list with utils/origin-list.ts, the rule the memory
 *     record's list asks; same answers (coherence R9).
 *   2026-12-02 — The GET /v1/ghii/me answer is built by ownProfileAnswer() and registered as a part of
 *     GET /v1/shell (routes/shell/shell.ts); same body on both.
 *   2026-11-04 — No per-user getMemory for a storage without getMemoryByKeysAnyOwner: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-10-27 — PUT /v1/ghii checks its body with validateBody (models/write-body-schemas.ts): a
 *     too-long or junk display name, bio or avatar is a 400 naming the field.
 *   2026-10-26 — GET /v1/ghii/list on a node with members see each other on lists every active person of
 *     the node without the opt-in, for a caller of this node (services/contact/colleagues.ts).
 *   2026-10-21 — GET /v1/ghii/list refuses the shared anonymous principal by identity
 *     (refuseAnonymousPrincipal), and GET /v1/ghii/:ghii gives the agent roster only to an owner that
 *     isAnonymousPrincipal says is not the anonymous account: the minted anonymous token carries no
 *     anonymous claim (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.7.0 — 2026-10-19 — The agent roster on GET /v1/ghii/:ghii carries each agent's `avatar` (services/agent-avatar.ts), one batched read.
 *   v1.6.0 — 2026-10-18 — GET /v1/ghii/me/adult: verified adult yes or no, the method and the time (Comicland v3 A-3).
 *   v1.5.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.4.1 — 2026-09-24 — The federated test is isForeignPrincipal(), the one question (secaudit 2026-09, F-1).
 *   v1.4.0 — 2026-09-12 — GET /v1/ghii/me splits its response instead of taking a gate, which closes
 *     the last DEBT line in the route-scope ratchet. The door is open to everything acting in the
 *     person's name and always was safe across people: it reads the record by req.auth.owner, so
 *     another human's agent gets that human's row and never this one's. The account-security half
 *     (recovery address, whether a password exists, verification state, the public key) now renders
 *     only for the person and their own agents; a hosted app grant or an ecosystem app gets the
 *     identity half unless it holds ACCOUNT_SECURITY_SCOPE. Ruled by the developer 2026-09-12,
 *     against the alternative the exemption entry had proposed: requiring the scope of every
 *     principal would have refused every agent on the node until each owner ticked a box.
 *   v1.3.0 — 2026-09-04 — The read halves catch up with the writes H-7 fenced. GET /v1/ghii/cors is
 *     behind requireOwnerPrincipal() beside its PUT: it names the web origins that already hold
 *     credentialed access to this account, which is the reconnaissance for the attack the PUT was
 *     closed against. GET /v1/ghii/list is gated on catalogue:read — a default scope for agents,
 *     anonymous sessions and federation, so what it refuses is an app grant approved for one
 *     unrelated word browsing every opted-in member of the node. GET /v1/ghii/me is deliberately
 *     NOT gated; its exemption entry says why, and what the fix actually is.
 *   v1.2.0 — 2026-08-11 — Security audit H-1/H-7: PUT /v1/ghii/cors and DELETE /v1/ghii are behind
 *     requireOwnerPrincipal(). The rest of PUT /v1/ghii deliberately is not — an agent keeping the
 *     person's details current is what this platform is for, and the note at the notification_email
 *     branch says which part of that is not ordinary profile data.
 *   v1.1.0 — 2026-08-10 — Security audit H-5: a new notification_email arrives unverified, so the
 *     recovery rail stays closed until it is confirmed. Any principal of the owner may still set it.
 *   v1.1.0 — 2026-07-16 — GET /v1/ghii/list resolves the directory opt-in with ONE cross-owner key-IN read
 *     (getMemoryByKeysAnyOwner) instead of a getMemory per listed user (Phase 3).
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/ghii.ts (max-file-lines)
 */
import type { Request, Router } from 'express';
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { validateBody } from '../../models/schemas.js';
import { ProfileUpdateBody } from '../../models/write-body-schemas.js';
import { hiddenCharRefusal, isShownName } from '../../models/input-limits.js';
import { isOwnerPrincipal, isThirdPartyPrincipal, requireAuth, requireOwnerPrincipal, requireScope } from '../../auth/middleware.js';
import { isForeignPrincipal } from '../../utils/gaii.js';
import { success, error } from '../../middleware/envelope.js';
import { isAnonymousPrincipal, refuseAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { isValidRegion, isValidTimeZone } from '../../services/display-prefs.js';
import { emitChange } from '../../services/event-bus.js';
import { isOperatorCaller } from '../../services/operator/override.js';
import { readAdult, NOT_VERIFIED } from '../../services/account-facts/adult-assurance.js';
import { callerOf } from '../../middleware/caller.js';
import { readAvatarsOrEmpty } from '../../services/agent/avatar.js';
import { logger } from '../../utils/logger.js';
import { membersSeeEachOther, nodeColleagues } from '../../services/contact/colleagues.js';
import { registerShellPart, sendAnswer } from '../shell/shell.js';
import { originListRefusal } from '../../utils/origin-list.js';
import { accountHiddenFrom } from '../../services/known/account.js';
import { agentAskerOf } from '../../services/known/agent.js';
import { ownerWithheld } from '../../storage/withheld.js';
import { withoutAnchors } from '../../services/agent-record/anchor.js';

export function registerProfileRoutes(
    router: Router,
    config: AimeatConfig,
    storage: Storage,
    onDirectoryChange: (() => void) | undefined,
): void {
    // GET /v1/ghii/list — Search/list human identities (Tier 0, no auth)
    // Note: renamed from /v1/ghii/directory to avoid confusion with /v1/catalogue/directory
    // Must be registered BEFORE the /:ghii param route
    // The member directory ("phone book"). Two privacy guarantees:
    //  1. requireAuth() — you must be a SIGNED-IN user to browse it (the anonymous internet, incl.
    //     the shared anonymous identity, is rejected 401). Was previously world-readable.
    //  2. Opt-in — only members who explicitly listed themselves (PUT /v1/ghii { directory_listed:
    //     true } → the profile.{username}.directory_listed memory key) appear. Default = unlisted.
    // refuseAnonymousPrincipal: requireAuth() refuses the injected anonymous identity and not the
    // token POST /v1/auth/anonymous mints, which listed the members here until 2026-10-20 (secaudit
    // 2026-10, anonymous-claim-not-signed).
    router.get('/v1/ghii/list', requireAuth(), refuseAnonymousPrincipal(), requireScope('catalogue:read'), async (req, res) => {
        const q = typeof req.query.q === 'string' ? req.query.q : undefined;
        const given = req.query.level;
        if (given !== undefined && (typeof given !== 'string' || !/^\d{1,4}$/.test(given))) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'level is a whole number, such as 1'));
            return;
        }
        const level = given === undefined ? undefined : Number(given);

        const all = await storage.listGHIIs({
            q,
            level,
        });

        // Keep only members who opted in. The opt-in key profile.{username}.directory_listed is unique per
        // user and owned by that user's GHII, so ONE cross-owner key-IN read replaces the per-profile
        // getMemory scan over every listed user. A caller always sees THEIR OWN entry regardless (so they
        // can confirm their listing took effect). Only a record OWNED BY a user's GHII opts that user in —
        // a forged copy under another owner self-lists at most the forger, never its subject.
        const callerOwner = req.auth!.owner;
        const others = all.filter(r => r.ownerName !== callerOwner);
        const optInGaiis = new Set<string>();
        // A company node (members see each other, services/contact/colleagues.ts) lists every active person of
        // the node without the opt-in. A visitor from another node is not a colleague and keeps the
        // opt-in list.
        if (membersSeeEachOther(config) && !isForeignPrincipal(req.auth!)) {
            for (const r of await nodeColleagues(storage, config.nodeId)) optInGaiis.add(r.ghii);
        } else if (others.length) {
            const keys = others.map(r => `profile.${r.username}.directory_listed`);
            const recs = await storage.getMemoryByKeysAnyOwner(keys);
            for (const m of recs) if (m.value === true) optInGaiis.add(m.ownerGaii);
        }
        const listed = all.filter(r => r.ownerName === callerOwner || (optInGaiis.has(r.ghii) && !ownerWithheld(r.ghii)));

        res.json(success(config.nodeId, {
            humans: listed.map(r => ({
                ghii: r.ghii,
                display_name: r.displayName,
                bio: r.bio,
                avatar: r.avatar,
                locale: r.locale,
                verification_level: r.verificationLevel,
                created_at: r.createdAt,
            })),
            total: listed.length,
        }));
    });

    // Backward-compatible redirect: /v1/ghii/directory → /v1/ghii/list
    router.get('/v1/ghii/directory', (req, res) => {
        const qs = Object.keys(req.query).length > 0
            ? '?' + new URLSearchParams(req.query as Record<string, string>).toString()
            : '';
        res.redirect(301, `/v1/ghii/list${qs}`);
    });

    // ── CORS per-GHII management ──

    // GET /v1/ghii/cors — Get your CORS allowed origins
    //
    // requireOwnerPrincipal since 2026-09-04, matching the PUT below. Audit H-7 fenced the write and
    // left the read beside it open, and the read is the reconnaissance for the same attack: it tells
    // any principal in the person's name — a third-party app holding one unrelated scope included —
    // exactly which web origins already hold credentialed access to this account.
    router.get('/v1/ghii/cors', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
        const ownerName = req.auth!.owner;
        const ghiiRecord = await storage.getGHIIByOwner(ownerName);
        if (!ghiiRecord) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No GHII profile found'));
            return;
        }

        res.json(success(config.nodeId, {
            ghii: ghiiRecord.ghii,
            allowed_origins: ghiiRecord.allowedOrigins ?? null,
            effective: ghiiRecord.allowedOrigins ?? config.corsAllowedOrigins,
            inherited: !ghiiRecord.allowedOrigins,
        }));
    });

    // PUT /v1/ghii/cors — Set your CORS allowed origins (account holder only)
    //
    // SECURITY (audit H-7): this decides which web origins may read this account's API with its
    // credentials. A principal that can add its own origin here can keep reading the account from a
    // page the person never visited, long after the token that set it was revoked.
    router.put('/v1/ghii/cors', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
        const ownerName = req.auth!.owner;
        const ghiiRecord = await storage.getGHIIByOwner(ownerName);
        if (!ghiiRecord) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No GHII profile found'));
            return;
        }

        const { allowed_origins } = req.body ?? {};

        // null = inherit from node default, array = explicit origins (utils/origin-list.ts)
        const originsRefused = originListRefusal(allowed_origins, ghiiRecord.allowedOrigins);
        if (originsRefused) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', originsRefused));
            return;
        }

        // `null` rather than `undefined` for "inherit the node default". Undefined is the absence of
        // an instruction, and a provider is entitled to read it as "leave this column alone"; null is
        // the instruction to clear. The two backends disagreed on that for as long as this route has
        // existed, and the disagreement only surfaced when a test finally drove it on both.
        const updates: Record<string, unknown> = {
            allowedOrigins: allowed_origins === null ? null : allowed_origins,
        };

        const updated = await storage.updateGHII(ghiiRecord.ghii, updates);
        if (!updated) {
            res.status(500).json(error(config.nodeId, 'INTERNAL', 'This one is on us — the change could not be saved. It is already reported; try again in a moment.'));
            return;
        }

        res.json(success(config.nodeId, {
            ghii: updated.ghii,
            allowed_origins: updated.allowedOrigins ?? null,
            effective: updated.allowedOrigins ?? config.corsAllowedOrigins,
            inherited: !updated.allowedOrigins,
        }));
        emitChange('ghii');
    });

    // GET /v1/ghii/me/adult — Is the account holder a verified adult: yes or no, the method and the time,
    // never a birth date (Comicland v3 A-3). Any principal acting for the account asks: the person, an
    // app they opened, their agent, an ecosystem app. A visitor from another node is answered "not
    // verified": their verification lives on their home node.
    // memory:read: the answer is a record of the account (identity.adult.status), read for whoever acts for it.
    router.get('/v1/ghii/me/adult', requireAuth(), requireScope('memory:read'), async (req, res) => {
        const status = isForeignPrincipal(req.auth) ? NOT_VERIFIED : await readAdult(storage, callerOf(req, config.nodeId, storage).ownerGhii);
        res.json(success(config.nodeId, { verified: status.verified, method: status.method, verified_at: status.at }, [
            ...(status.verified ? [] : [{ description: 'Verify with an EUDI wallet', method: 'GET', url: '/v1/ghii/verify/eudiw/request' }]),
        ]));
    });

    // GET /v1/ghii/me — Own profile with private fields (auth required)
    // Must be registered before GET /v1/ghii/:ghii to avoid :ghii matching "me"
    const ownProfile = (req: Request) => ownProfileAnswer(config, storage, req.auth!);
    router.get('/v1/ghii/me', requireAuth(), async (req, res) => { sendAnswer(res, await ownProfile(req)); });
    registerShellPart(storage, '/v1/ghii/me', ownProfile);

    // GET /v1/ghii/:ghii — Public profile (Tier 0, no auth)
    router.get('/v1/ghii/:ghii', async (req, res) => {
        const ghii = req.params.ghii as string;
        const record = await storage.getGHII(ghii);
        if (!record) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `GHII "${ghii}" not found`));
            return;
        }

        // The AGENT ROSTER (each agent's GAII) is not public data — same principle as the organism
        // roster. Only the profile's OWNER (a real signed-in principal) or an operator gets it; the
        // shared anonymous identity and other users get the profile without the agent list.
        const isOwner = !!req.auth && !isAnonymousPrincipal(req.auth) && req.auth.owner === record.ownerName;
        // The operator half asks isOperatorCaller, as the MCP tools do: the operator's agent holding
        // operator:admin passes too. A profile read writes no operator trail; asked only when not owner.
        const includeAgents = isOwner || await isOperatorCaller(storage, req.auth);
        if (!includeAgents && (ownerWithheld(record.ghii) || await accountHiddenFrom(storage, config, record.ghii, agentAskerOf(req.auth, config.nodeId)))) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `GHII "${ghii}" not found`));
            return;
        }
        const agents = includeAgents ? withoutAnchors(await storage.getAgentsByOwner(record.ownerName)) : [];
        const avatars = await readAvatarsOrEmpty(storage, agents.map(a => a.gaii), logger.warn.bind(logger), 'GET /v1/ghii/:ghii');

        res.json(success(config.nodeId, {
            ghii: record.ghii,
            display_name: record.displayName,
            bio: record.bio,
            avatar: record.avatar,
            locale: record.locale,
            verification_level: record.verificationLevel,
            semantic: record.semantic,
            created_at: record.createdAt,
            ...(includeAgents ? {
                agents: agents.map(a => ({ gaii: a.gaii, display_name: a.displayName, avatar: avatars.get(a.gaii) ?? null, trust_score: a.trustScore })),
            } : {}),
        }));
    });

    // PUT /v1/ghii — Update own profile (requires JWT auth as owner)
    router.put('/v1/ghii', requireAuth(), requireScope('memory:write-reserved'), validateBody(ProfileUpdateBody, config.nodeId), async (req, res) => {
        const ownerName = req.auth!.owner;
        const ghiiRecord = await storage.getGHIIByOwner(ownerName);
        if (!ghiiRecord) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No GHII profile found for your identity'));
            return;
        }

        const { display_name, bio, avatar, locale, region, timezone, notification_email, directory_listed } = req.body ?? {};
        // A name stored before the rule may be sent back with another change.
        if (typeof display_name === 'string' && display_name !== ghiiRecord.displayName && !isShownName(display_name)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', hiddenCharRefusal('display_name')));
            return;
        }
        const updates: Record<string, unknown> = {};
        if (typeof display_name === 'string') updates.displayName = display_name;
        if (typeof bio === 'string') updates.bio = bio;
        if (typeof avatar === 'string') updates.avatar = avatar;
        if (typeof locale === 'string') updates.locale = locale;

        // HOW THIS PERSON WRITES A DATE, AND WHICH CLOCK THEY READ — separate from `locale` above,
        // which is the LANGUAGE and also decides the language of their email. An empty string is
        // how a person says "go back to following my browser", and it is stored as null so the
        // absent case and the cleared case are one state rather than two.
        for (const [key, value, ok] of [
            ['region', region, isValidRegion],
            ['timezone', timezone, isValidTimeZone],
        ] as const) {
            if (value === undefined) continue;
            if (value === null || value === '') { updates[key] = null; continue; }
            if (!ok(value)) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                    key === 'region'
                        ? 'That is not a language tag this node can format with. Use something like fi-FI, en-GB or sv-SE.'
                        : 'That is not a time zone this node knows. Use an IANA name like Europe/Helsinki; an offset such as GMT+2 is refused because it cannot know about summer time.'));
                return;
            }
            updates[key] = value;
        }
        // SECURITY (audit H-5): the recovery address is not ordinary profile data. The unauthenticated
        // password-reset flow mails its code to notificationEmail and gates only on emailVerifiedAt,
        // a mark left from the PREVIOUS address, so repointing it here used to be a complete
        // account-takeover step. Any principal of the owner may still set it (an agent updating the
        // person's details is the point of this platform), but a new address arrives UNVERIFIED and
        // the recovery rail stays closed until POST /v1/ghii/email/verify confirms it.
        if (typeof notification_email === 'string') {
            const normalized = notification_email.toLowerCase().trim();
            updates.notificationEmail = notification_email;
            const newHash = normalized ? createHash('sha256').update(normalized).digest('hex') : '';
            if (ghiiRecord.emailHash !== newHash) {
                updates.emailVerifiedAt = null;
                updates.magicLinkEnabled = false;
            }
        }

        // Directory opt-in (the member "phone book"). Stored as an owner-controlled memory key
        // rather than a profile column: default OFF (unlisted), and only GET /v1/ghii/list entries
        // whose key is true appear — and that list itself requires a signed-in caller. Toggling it
        // is a valid standalone update (no other field required).
        const togglingDirectory = typeof directory_listed === 'boolean';
        if (!togglingDirectory && Object.keys(updates).length === 0) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'No valid fields to update'));
            return;
        }

        let updated = ghiiRecord;
        if (Object.keys(updates).length > 0) {
            const u = await storage.updateGHII(ghiiRecord.ghii, updates);
            if (!u) {
                res.status(500).json(error(config.nodeId, 'INTERNAL', 'Failed to update profile'));
                return;
            }
            updated = u;
        }

        if (togglingDirectory) {
            const now = new Date().toISOString();
            await storage.setMemory({
                key: `profile.${ghiiRecord.username}.directory_listed`,
                ownerGaii: ghiiRecord.ghii,
                value: directory_listed,
                visibility: 'public',
                tags: ['profile', 'directory'],
                ttlHours: null,
                version: 1,
                createdAt: now,
                updatedAt: now,
            });
        }

        res.json(success(config.nodeId, {
            ghii: updated.ghii,
            display_name: updated.displayName,
            bio: updated.bio,
            avatar: updated.avatar,
            locale: updated.locale,
            region: updated.region ?? null,
            timezone: updated.timezone ?? null,
            verification_level: updated.verificationLevel,
            ...(togglingDirectory ? { directory_listed } : {}),
            updated_at: updated.updatedAt,
        }));
        emitChange('ghii');

        // Notify directory of profile changes (Phase 1.4 — event-driven refresh)
        if (onDirectoryChange) onDirectoryChange();
    });

    // DELETE /v1/ghii — Delete own GHII profile (account holder only)
    // Destroying the identity record is the person's decision, not something they delegate by
    // connecting an agent.
    router.delete('/v1/ghii', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
        const ownerName = req.auth!.owner;
        const ghiiRecord = await storage.getGHIIByOwner(ownerName);
        if (!ghiiRecord) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No GHII profile found'));
            return;
        }

        await storage.deleteGHII(ghiiRecord.ghii);

        res.json(success(config.nodeId, {
            deleted: true,
            ghii: ghiiRecord.ghii,
            note: 'GHII profile deleted. Your owner account and agents are not affected.',
        }));
        emitChange('ghii');
    });
}

/**
 * The answer of GET /v1/ghii/me as a status and an envelope, for the route and for GET /v1/shell,
 * which hands the shell the same body in its boot load (routes/shell/shell.ts).
 */
export async function ownProfileAnswer(
    config: AimeatConfig,
    storage: Storage,
    auth: NonNullable<Request['auth']>,
): Promise<{ status: number; body: unknown }> {
    const ownerName = auth.owner;
    // A visitor signed in from another node has no profile HERE, and the lookup below is by the
    // bare owner NAME: for a visitor that name is the local part of an account on their home
    // node, so it answered with the profile of whichever local account shares it — including
    // the account-security half. Their profile lives on their home node.
    if (isForeignPrincipal(auth)) {
        return { status: 404, body: error(config.nodeId, 'NOT_FOUND',
            `This account is on ${auth.homeNode ?? 'another node'}, and its profile is read there.`) };
    }
    const ghiiRecord = await storage.getGHIIByOwner(ownerName);
    if (!ghiiRecord) {
        return { status: 404, body: error(config.nodeId, 'NOT_FOUND', 'No GHII profile found') };
    }

    // Directory opt-in state (the member "phone book") — owner-controlled memory key.
    const dirKey = await storage.getMemory(ghiiRecord.ghii, `profile.${ghiiRecord.username}.directory_listed`);

    // WHO SEES THE ACCOUNT-SECURITY HALF. The route stays open to everything acting in this
    // person's name, because every caller needs the identity half to learn who it works for,
    // and no other person's account is reachable here at all: the record is looked up by
    // auth.owner, so another human's agent reads that human's own row. What is fenced is
    // the half that is the INPUT to taking an account over — the recovery address, whether a
    // password exists, how far verification got — which is the reconnaissance the H-5 work
    // closed the writes against while the read stayed open.
    //
    // A person and their own agents see it. Ruled 2026-09-12: an agent acting for someone
    // should be able to tell them the recovery address is stale or that they never set a
    // password, and gating that on a per-agent permission would refuse every agent on the node
    // until each owner went and ticked a box. Software a third party wrote and this person
    // merely approved does not see it, unless they granted it the account-security word
    // deliberately — the same word, tested the same way, as the routes that CHANGE the account.
    const showsAccount = !isThirdPartyPrincipal(auth) || isOwnerPrincipal(auth);
    return { status: 200, body: success(config.nodeId, {
        ghii: ghiiRecord.ghii,
        display_name: ghiiRecord.displayName,
        bio: ghiiRecord.bio,
        avatar: ghiiRecord.avatar,
        locale: ghiiRecord.locale,
        // Personal display preferences: only on the OWN-profile read and the write below. The
        // public reads of somebody else deliberately leave them out — which clock a person
        // keeps is nobody else's business.
        region: ghiiRecord.region ?? null,
        timezone: ghiiRecord.timezone ?? null,
        directory_listed: dirKey?.value === true,
        verification_level: ghiiRecord.verificationLevel,
        ...(showsAccount ? {
            notification_email: ghiiRecord.notificationEmail ?? null,
            email_verified_at: ghiiRecord.emailVerifiedAt ?? null,
            // Whether a password has been set. Accounts created via OAuth (e.g. Google
            // sign-in) start without one; the portal uses this to offer "set a password"
            // (no current password required) instead of "change password".
            has_password: !!ghiiRecord.passwordHash,
            // The Ed25519 PUBLIC key generated at registration (stored on the owner
            // record) — the Access tab shows it. The private key is never retrievable;
            // it was returned once at creation.
            public_key: (await storage.getOwner(ownerName))?.publicKey ?? null,
        } : {}),
    }) };
}
