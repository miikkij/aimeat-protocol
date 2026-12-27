/**
 * @file src/mcp/oauth-metadata.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP OAuth discovery documents: the protected resource metadata of the origin and of
 *   the MCP endpoint (RFC 9728), and the authorization server metadata (RFC 8414) with the auth.md
 *   agent-registration block. Moved out of src/mcp/oauth.ts unchanged, to keep that file under the
 *   800-line limit.
 * @structure registerOAuthMetadataRoutes(router, config, storage)
 * @usage registerOAuthMetadataRoutes(router, config, storage) inside registerOAuthRoutes
 * @version-history
 *   v1.4.0 — 2026-12-18 — `/mcp` and every `/v2/mcp/<role>` have their own protected-resource
 *     document at the RFC 9728 §3.1 address, as `/v1/mcp` has; an unknown role answers 404.
 *   v1.3.0 — 2026-12-08 — token_endpoint_auth_methods_supported lists client_secret_basic as well
 *     (mcp/oauth-client-auth.ts v1.1.0).
 *   v1.2.0 — 2026-12-05 — While MCP Enterprise-Managed Authorization is live, the authorization server
 *     metadata lists the jwt-bearer grant and authorization_grant_profiles_supported names the ID-JAG
 *     profile (services/sso/ema/grant.ts).
 *   v1.1.0 — 2026-11-25 — token_endpoint_auth_methods_supported lists "none" beside client_secret_post:
 *     a client that registers as public is one (mcp/oauth-client-auth.ts).
 *   v1.0.0 — 2026-10-27 — Moved from src/mcp/oauth.ts unchanged (max-file-lines; secaudit2026oct26).
 */
import { type Request, type Response, type Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { buildAgentAuthMetadata } from '../services/node-docs/auth-md.js';
import { buildProtectedResourceMetadata, mcpResourceMetadata, MCP_RESOURCE_METADATA_PATH } from '../services/subdomain/protected-resource.js';
import { TOKEN_ENDPOINT_AUTH_METHODS } from './oauth-client-auth.js';
import { isV2Role, V2_ROLES } from '../tool-catalog/surfaces.js';
import { error } from '../middleware/envelope.js';
import { JWT_BEARER_GRANT } from '../services/sso/ema/grant.js';
import { mcpAccessLive } from '../services/sso-record/trust.js';

/** The grant profile an authorization server names when it accepts an ID-JAG (draft-ietf-oauth-identity-assertion-authz-grant, 7.2). */
const ID_JAG_GRANT_PROFILE = 'urn:ietf:params:oauth:grant-profile:id-jag';

export function registerOAuthMetadataRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
    // GET /.well-known/oauth-protected-resource — Resource metadata (RFC 9728)
    // MCP clients discover this URL from the WWW-Authenticate header on 401 responses.
    // It tells them WHERE the authorization server is and WHAT scopes are needed.
    //
    // Answered PER ORIGIN (services/subdomain/protected-resource.ts). The apex keeps the document it has
    // always served; an app origin (`<sub>.apps.<apex>`) and a portfolio origin describe
    // themselves, because each is a distinct protected resource with its own grant and scopes.
    // Serving the apex's identifier there was a wrong answer: RFC 9728 §3.3 has the client reject
    // metadata whose `resource` is not the resource it is talking to.
    router.get('/.well-known/oauth-protected-resource', async (req: Request, res: Response) => {
        res.json(await buildProtectedResourceMetadata(req, config, storage));
    });

    // THE MCP ENDPOINT'S OWN DOCUMENT, at the address RFC 9728 gives a resource that has a path.
    // The bare URL above describes the ORIGIN; this one describes `${apex}/v1/mcp`, and it is the
    // one the 401 challenge names, so a client following the challenge reads a `resource` that
    // matches what it is talking to. Registered AFTER the bare path, which Express matches exactly,
    // so neither shadows the other.
    router.get(MCP_RESOURCE_METADATA_PATH, (_req: Request, res: Response) => {
        res.json(mcpResourceMetadata(config));
    });

    // The same for the other MCP addresses, each its own resource identifier: the `/mcp` alias and
    // every `/v2/mcp/<role>` surface. Until 2026-12-18 these answered 404 and the 401 on them named
    // the `/v1/mcp` document, so a client that connected to `/v2/mcp/primitives` and follows RFC 9728
    // §3.3 found no document it could accept (Copilot Studio refused to add the server). An unknown
    // role answers 404 here as the surface itself answers it 400: there is no such resource.
    router.get('/.well-known/oauth-protected-resource/mcp', (_req: Request, res: Response) => {
        res.json(mcpResourceMetadata(config, '/mcp'));
    });
    router.get('/.well-known/oauth-protected-resource/v2/mcp/:role', (req: Request, res: Response) => {
        const role = req.params.role as string;
        if (!isV2Role(role)) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No MCP surface "${role}" on this node. The surfaces are: ${V2_ROLES.join(', ')}.`));
            return;
        }
        res.json(mcpResourceMetadata(config, `/v2/mcp/${role}`));
    });

    // GET /.well-known/oauth-authorization-server — OAuth metadata (RFC 8414), extended with
    // the agent-registration discovery of the auth.md convention (github.com/workos/auth.md):
    // `skill` points at the human/agent-readable /auth.md document, and `agent_auth` is the
    // machine-readable summary of how agents get identities on THIS node — the RFC 8628 device
    // flow (register → owner approval → claim), the Ed25519 re-auth token endpoint, revocation,
    // and the three identity types (GHII/GAII/GEAI) with their registration entry points.
    // Keep in sync with services/node-docs/auth-md.ts, which narrates the same flow.
    router.get('/.well-known/oauth-authorization-server', (_req: Request, res: Response) => {
        const baseUrl = config.baseUrl;
        // Read on every request: the setting is changed at run time, and a client must not be told
        // about a grant this server refuses. The metadata names the profile only, never an issuer:
        // which identity providers are trusted is not public (the draft, 9.4).
        const idJag = mcpAccessLive(config);
        res.json({
            issuer: baseUrl,
            authorization_endpoint: `${baseUrl}/v1/mcp/authorize`,
            token_endpoint: `${baseUrl}/v1/mcp/token`,
            registration_endpoint: `${baseUrl}/v1/mcp/register`,
            // A client may hand us an https URL as its `client_id` and let the document there say
            // who it is. Declared, because a client cannot try a mechanism it has no way to learn
            // about: without this line the only discoverable road in is the registration endpoint
            // above, which 2026-07-28 deprecates. Both work; this one stores nothing and goes stale
            // for nobody. → services/oauth/client-metadata.ts
            client_id_metadata_document_supported: true,
            revocation_endpoint: `${baseUrl}/v1/mcp/token/revoke`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token', ...(idJag ? [JWT_BEARER_GRANT] : [])],
            ...(idJag ? { authorization_grant_profiles_supported: [ID_JAG_GRANT_PROFILE] } : {}),
            // "none" is a public client: it registered with it, holds no secret and proves itself with PKCE.
            token_endpoint_auth_methods_supported: [...TOKEN_ENDPOINT_AUTH_METHODS],
            // PKCE with S256, which the MCP authorization spec has a client check for before it starts.
            // Required (mcp/oauth-binding.ts).
            code_challenge_methods_supported: ['S256'],
            // RFC 8707: a client names the resource it wants a token for, and the token names it back
            // as its audience. Not a registered RFC 8414 field; read by clients that look for it, and
            // harmless to the rest. The protected resource document names the identifier to send.
            resource_indicators_supported: true,
            scopes_supported: ['aimeat:full'],
            skill: `${baseUrl}/auth.md`,
            agent_auth: buildAgentAuthMetadata(config),
        });
    });
}
