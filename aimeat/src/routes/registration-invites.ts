/**
 * @file src/routes/registration-invites.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent door (aimeat_remake/12-ai-rekisteroi.md): POST /v1/registration-invites.
 *
 *   An AI makes ONE call with a person's email address. The node emails that address a link; the
 *   person clicks it, picks a username, and has an account. The AI never creates the account and
 *   never chooses the username — a username is permanent, and it is not something to be guessed in
 *   a chat window by a model that cannot see whether it is free.
 *
 *   The call proves exactly one thing: this AI could make a POST request. That is not nothing —
 *   plenty cannot — but it is not MCP and does not replace it. The chain does not end at the
 *   account: the welcome mat and the first agent still follow.
 *
 *   This endpoint is OPEN and it sends email, which is a shape that has to be handled rather than
 *   hoped about:
 *     - the response NEVER reveals whether an address already has an account or a live invitation,
 *       so it cannot be used to test addresses. It does say `not_sent` when nothing could be sent
 *       (the node has no mail, or the send failed), because a person told to check their email
 *       for a message that is not coming is the worse failure, and neither fact is about an account;
 *     - one live invitation per address at a time, so an address cannot be buried in mail;
 *     - a per-IP limit, so one machine cannot mail a thousand strangers;
 *     - and the message itself carries the request's origin, which is what turns an open door into
 *       a traceable one.
 * @structure registrationInvitesRouter(config, storage): POST /v1/registration-invites
 * @usage app.use(registrationInvitesRouter(config, storage));
 * @version-history
 *   2026-12-22 — What an AI says about itself goes into the mail as one line (security review portion 37, F-81c0292c0b).
 *   2026-10-16 — A send that failed on a node with mail answers 200 not_sent with reason send_failed and the portal link, instead of 202 "sent"; the no-mail answer carries reason mail_disabled (QA audit F02a-04).
 *   2026-10-15 — A node whose email service is disabled answers 200 status not_sent with the portal link to register, instead of 202 "sent" and "Check your email" when nothing was sent (feature-list audit #23).
 *   v1.1.0 — 2026-08-18 — Registration-mode gate (open|invite|closed): the self-service door is direct, refused in invite AND closed modes.
 *   v1.0.0 — 2026-08-07 — Initial (remake phase 4b).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { logger } from '../utils/logger.js';
import { InvitationError } from '../services/invitations.js';
import { createRegistrationInvitation } from '../services/invitation/invitations-agent-door.js';
import { registrationRefusal } from '../services/owner/provisioning.js';
import { resolveAiClient } from '../services/ai/tool-branch.js';

/**
 * A claimed field as one line of text. The AI supplies these; none is trusted. The mail shows them on
 * one line each, beside what the server observed, so a line break or a character that is not seen is
 * one space: a claim cannot start a line of its own that reads as the node's words (security review
 * portion 37, F-81c0292c0b).
 */
export const claim = (v: unknown): string | null =>
    (typeof v === 'string' && v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, 120).trim()) || null;

export function registrationInvitesRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();

    /**
     * POST /v1/registration-invites
     * Body: { email, agent: { model, vendor, client } }
     *
     * Per-IP limit on the route; the per-address limit is in the service, because it is a property
     * of the address rather than of the caller — an attacker rotating IPs still cannot bury one
     * inbox.
     */
    router.post('/v1/registration-invites',
        rateLimit(config.rateLimits.registrationInvites),
        async (req, res) => {
            // Registration mode: this is the SELF-SERVICE door (anyone may ask), so it counts as
            // direct — refused in 'invite' and 'closed'. Member-minted invitations are a different
            // door and stay open in 'invite' mode.
            const modeRefusal = registrationRefusal(config, 'direct');
            if (modeRefusal) {
                res.status(403).json(error(config.nodeId, 'REGISTRATION_CLOSED', modeRefusal));
                return;
            }

            const body = req.body ?? {};
            const email = typeof body.email === 'string' ? body.email.trim() : '';
            const agentIn = (body.agent ?? {}) as Record<string, unknown>;
            const agent = {
                model: claim(agentIn.model),
                vendor: claim(agentIn.vendor),
                client: claim(agentIn.client),
            };

            // The model is REQUIRED (12-ai-rekisteroi.md): it is how we learn which AIs can actually
            // do this, and without it the whole measurement is guesswork. Refusing here also means
            // the email can always say what asked for it.
            if (!agent.model) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                    'Tell us which model you are: "agent": { "model": "...", "vendor": "...", "client": "..." }. '
                    + 'It goes in the message so the person can see who asked.'));
                return;
            }

            const observed = {
                // Express resolves x-forwarded-for only when trust proxy is set; either way this is
                // the node's own reading, never the caller's claim.
                ip: req.ip || req.socket.remoteAddress || 'unknown',
                userAgent: typeof req.headers['user-agent'] === 'string'
                    ? req.headers['user-agent'].slice(0, 300) : null,
                at: new Date().toISOString(),
            };

            let result;
            try {
                result = await createRegistrationInvitation(storage, config, { email, agent, observed });
            } catch (err) {
                if (err instanceof InvitationError) {
                    res.status(err.status).json(error(config.nodeId, err.code, err.message));
                    return;
                }
                throw err;
            }

            // A node without mail sends nothing, for any address. Saying so is a fact about the
            // node, not about the address, so the non-enumeration property still holds; telling
            // the AI "check your email" here would leave the person waiting for a message that
            // never comes. The portal is where the person registers instead.
            if (result.mailUnavailable) {
                const registerUrl = `${config.baseUrl}/v1/portal`;
                res.status(200).json(success(config.nodeId, {
                    status: 'not_sent',
                    reason: 'mail_disabled',
                    email_sent: false,
                    register_url: registerUrl,
                    tell_the_person: `This service does not send email, so no message is on its way. `
                        + `Open ${registerUrl} and create your account there. Tell me when it is done.`,
                    next: 'After they have the account, connect yourself as their agent with device authorization.',
                }, [
                    { description: 'Where the person registers', method: 'GET', url: '/v1/portal' },
                    { description: 'How to connect yourself as an agent afterwards', method: 'GET', url: '/auth.md' },
                ]));
                return;
            }

            // The node has mail and the send failed. Nothing is on its way, and the invitation the
            // service wrote is cancelled, so a later retry can send again. Answering "sent" here
            // left the person waiting for a message that never came, and suppressed every retry for
            // a day (QA audit F02a-04). This says nothing about the address's account: the answer
            // is the same whether one exists or not.
            if (result.sendFailed) {
                logger.warn('registration invite: the email could not be sent', { ip: observed.ip, model: agent.model });
                const registerUrl = `${config.baseUrl}/v1/portal`;
                res.status(200).json(success(config.nodeId, {
                    status: 'not_sent',
                    reason: 'send_failed',
                    email_sent: false,
                    register_url: registerUrl,
                    tell_the_person: 'The email could not be sent just now, so no message is on its way. '
                        + `I can try again in a few minutes, or you can open ${registerUrl} and create your account there. Tell me which you prefer.`,
                    next: 'Retry this call later, or, after they have the account, connect yourself as their agent with device authorization.',
                }, [
                    { description: 'Where the person registers', method: 'GET', url: '/v1/portal' },
                    { description: 'How to connect yourself as an agent afterwards', method: 'GET', url: '/auth.md' },
                ]));
                return;
            }

            // Whether an address is new, already has an account, or already has a live invite, the
            // answer is the same sentence. Anything else makes this an address-checking machine.
            if (result.suppressed) {
                logger.info('registration invite suppressed', { reason: result.suppressed, ip: observed.ip });
            } else {
                logger.info('registration invite sent', {
                    ip: observed.ip, model: agent.model, client: agent.client, delivered: result.emailSent,
                });
            }

            // What the AI should say next. It cannot see the mailbox, so it is told what to tell the
            // person rather than left to invent it.
            const resolvedClient = resolveAiClient(agent.client);
            res.status(202).json(success(config.nodeId, {
                status: 'sent',
                tell_the_person: 'Check your email. There is a link in it that finishes the account — no code to type. '
                    + 'The message also shows the IP address and which AI asked, so you can see it was you.',
                expires_in_hours: 24,
                // If they said which app they are in and we know it, say so now: it is the field
                // that decides what they will be asked to do after the account exists.
                mcp_client_recognised: resolvedClient.kind === 'known' ? resolvedClient.id : null,
                next: 'The account is the beginning, not the end. After it: an introduction page, then connecting you as an agent.',
            }, [
                { description: 'What the person does after the link', method: 'GET', url: '/v1/home' },
                { description: 'How to connect yourself as an agent afterwards', method: 'GET', url: '/auth.md' },
            ]));
        });

    return router;
}
