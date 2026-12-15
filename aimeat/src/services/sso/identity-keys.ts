/**
 * @file src/services/sso/identity-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The names of the keys under which an SSO connection's sign-in and provisioning file a
 *   person's identity in GHIIRecord.externalIdentities. The SAML sign-in writes the NameID under
 *   `saml:<connection>`, SCIM writes the directory's externalId under `scim:<connection>` and the
 *   userName under `scimuser:<connection>`, and the MCP token exchange reads all three. A key renamed in
 *   one of those places would leave every existing link unread, so the names have this one home
 *   (coherence R11). The adoption marker `scimadopted:<connection>` is adoption-notice.ts adoptedMarkerKey.
 * @structure samlKey · scimExternalKey · scimUserKey
 * @usage await storage.getGHIIByExternalId(samlKey(conn.id), nameId);
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial: the three key builders moved here from scim-users.ts, ema/grant.ts and
 *     routes/saml-login.ts, with no change in the keys (coherence R11).
 */

/** The SAML NameID of a person who signed in through the connection. Also the sign-in's provider id. */
export const samlKey = (connectionId: string): string => `saml:${connectionId}`;

/** The directory's externalId of a person SCIM provisioned (the NameID in the usual Entra rollout). */
export const scimExternalKey = (connectionId: string): string => `scim:${connectionId}`;

/** The userName the directory sent for a person SCIM provisioned, verbatim. */
export const scimUserKey = (connectionId: string): string => `scimuser:${connectionId}`;
