/**
 * @file src/mcp/organisms-email-invites.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP email-invitation tools for organisms (invite_email, invitations_email,
 *   invitation_email_cancel) plus the shared creator/admin gate. Extracted from organisms.ts to
 *   satisfy max-file-lines.
 * @structure registerOrganismEmailInviteTools() — orgForAdmin() gate + aimeat_organism_invite_email,
 *   aimeat_organism_invitations_email, aimeat_organism_invitation_email_cancel.
 * @usage registerOrganismEmailInviteTools(mcp, storage, config, getOwnerName);
 * @version-history
 *   2026-12-22 — aimeat_organism_invite_email answers `language_note` without a chosen locale, as REST
 *     does, and the live event is the service's own, sent after the write (security review portion 37).
 *   2026-12-16 — aimeat_organism_invite_email takes sign_in, home and external_days (federation phase D.1).
 *   2026-12-15 — aimeat_organism_invite_email takes dry_run: what would be sent, to whom, with which
 *     role and workspaces, writing and sending nothing, as POST /v1/organisms/:id/invitations/email does.
 *   2026-11-13 — The manager gate and the pending list ask services/organism-read/manager.ts, as the
 *     REST email invitation routes do (structure programme 2026-11, unit 2b).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.3.0 — 2026-09-30 — aimeat_organism_invite_email takes `locale` for the email's language and
 *     answers `email_locale`, as the REST route does.
 *   v1.2.0 — 2026-09-28 — aimeat_organism_invite_email takes return_url, as the REST route does, and
 *     answers with the return target it kept. Without it an invitation sent over MCP always landed the
 *     invitee on the profile page instead of in the app they were invited to work in.
 *   v1.1.0 — 2026-08-11 — invitation_email_cancel calls cancelEmailInvitation() instead of flipping
 *     the record itself, so it and the REST cancel route share one write (August 2026 MCP audit
 *     step 8).
 *   v1.0.0 — 2026-07-13 — Extracted from mcp/organisms.ts (max-file-lines)
 */

import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage, OrganismRecord } from '../storage/interface.js';
import { organismForManager, pendingEmailInvitationsFor } from '../services/organism-read/manager.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { cancelEmailInvitation, invitePublic, normalizeOrgRole, normalizeWorkspaceGrants, InvitationError } from '../services/invitations.js';
import { createEmailInvitation, previewEmailInvitation } from '../services/invitation/email.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';

export function registerOrganismEmailInviteTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getOwnerName: () => string,
): void {
    /** Creator/admin gate shared by the email-invitation tools. Returns the organism or an error result. */
    async function orgForAdmin(organism_id: string): Promise<{ organism: OrganismRecord } | { error: string }> {
        // The read and the owner-or-admin rule are services/organism-read/manager.ts, which the
        // REST email invitation routes ask too (requireOrgAdmin).
        const gate = await organismForManager(storage, organism_id, { owner: getOwnerName() });
        return gate.ok ? { organism: gate.organism } : { error: adminRefusal(gate.code) };
    }
    /** The sentence each refusal of the manager rule reads, as on the REST routes. */
    function adminRefusal(code: 'NOT_FOUND' | 'ACCESS_DENIED'): string {
        return code === 'NOT_FOUND' ? 'Organism not found' : 'Only the creator or an admin can manage invitations';
    }

    // ── Tool: aimeat_organism_invite_email ── (invite an external email into an organism + workspaces)
    // Mirrors POST /v1/organisms/:id/invitations/email. Creator/admin only. The org-admin gate implies
    // the right to grant any of the organism's workspaces, so grants pass straight to the shared core.
    mcp.registerTool(
        'aimeat_organism_invite_email',
        {
            description: descriptionFor('aimeat_organism_invite_email'),
            inputSchema: zodShapeFor('aimeat_organism_invite_email'),
            annotations: annotationsFor('aimeat_organism_invite_email'),
        },
        async ({ organism_id, email, org_role, workspaces, message, expires_in_days, return_url, locale, dry_run, sign_in, home, external_days }) => {
            const gate = await orgForAdmin(organism_id);
            if ('error' in gate) return { content: [{ type: 'text' as const, text: gate.error }], isError: true };
            try {
                const input = {
                    organism: gate.organism!,
                    inviterGhii: getOwnerName(),
                    email,
                    orgRole: normalizeOrgRole(org_role),
                    workspaces: normalizeWorkspaceGrants(workspaces),
                    message,
                    expiresInDays: expires_in_days,
                    returnUrl: return_url, // allowlisted in createEmailInvitation, as on the REST route
                    locale, // validated in createEmailInvitation, as on the REST route
                    // The person's sign-in way and outsider's days (federation phase D.1), checked there too.
                    signIn: sign_in, home, externalDays: external_days,
                };
                // dry_run: what would be sent, writing and sending nothing, as on the REST route.
                if (dry_run === true) {
                    return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'preview', sent: false, preview: await previewEmailInvitation(storage, config, input) }) }] };
                }
                // The service emits `organisms` once the invitation is written, for REST and MCP alike.
                const { invitation, acceptUrl, emailSent, emailLocale, languageNote } = await createEmailInvitation(storage, config, input);
                return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'invited', invitation: invitePublic(invitation), email_sent: emailSent, email_locale: emailLocale, ...(languageNote ? { language_note: languageNote } : {}), accept_url: acceptUrl, return_url: invitation.returnUrl ?? null }) }] };
            } catch (e) {
                if (e instanceof InvitationError) return { content: [{ type: 'text' as const, text: e.message }], isError: true };
                throw e;
            }
        },
    );

    // ── Tool: aimeat_organism_invitations_email ── (list pending email invitations for an organism)
    mcp.registerTool(
        'aimeat_organism_invitations_email',
        {
            description: descriptionFor('aimeat_organism_invitations_email'),
            inputSchema: zodShapeFor('aimeat_organism_invitations_email'),
            annotations: annotationsFor('aimeat_organism_invitations_email'),
        },
        async ({ organism_id }) => {
            // The manager rule and the read are services/organism-read/manager.ts, which
            // GET /v1/organisms/:id/invitations/email asks too.
            const out = await pendingEmailInvitationsFor(storage, organism_id, { owner: getOwnerName() });
            if (!out.ok) return { content: [{ type: 'text' as const, text: adminRefusal(out.code) }], isError: true };
            const invitations = out.invitations;
            return { content: [{ type: 'text' as const, text: JSON.stringify(invitations) }] };
        },
    );

    // ── Tool: aimeat_organism_invitation_email_cancel ── (cancel a pending email invitation)
    mcp.registerTool(
        'aimeat_organism_invitation_email_cancel',
        {
            description: descriptionFor('aimeat_organism_invitation_email_cancel'),
            inputSchema: zodShapeFor('aimeat_organism_invitation_email_cancel'),
            annotations: annotationsFor('aimeat_organism_invitation_email_cancel'),
        },
        async ({ organism_id, invitation_id }) => {
            const gate = await orgForAdmin(organism_id);
            if ('error' in gate) return { content: [{ type: 'text' as const, text: gate.error }], isError: true };
            try {
                // Shared with POST /:id/invitations/email/:invId/cancel (services/invitations.ts).
                await cancelEmailInvitation(storage, { organismId: organism_id, invitationId: invitation_id });
            } catch (e) {
                if (e instanceof InvitationError) return { content: [{ type: 'text' as const, text: e.message }], isError: true };
                throw e;
            }
            return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'cancelled', organism_id, invitation_id }) }] };
        },
    );
}
