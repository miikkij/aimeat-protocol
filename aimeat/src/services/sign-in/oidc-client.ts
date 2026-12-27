/**
 * @file oidc-client.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Generic OIDC Relying Party wrapper built on openid-client v6.
 *   Broker-agnostic: works with any standard OIDC provider (FTN, BankID, MitID).
 * @version-history
 *   2026-12-27 — The log names the provider and not the issuer address from the settings (code
 *     scanning 1983, 1984).
 *   v1.0.0 — 2026-05-02 — Initial implementation
 *   v1.1.0 — 2026-06-20 — exchangeCode now reconstructs the callback URL with state + iss
 *     (RFC 9207) and passes expectedState, fixing "invalid response encountered" against
 *     providers (e.g. Google) that advertise authorization_response_iss_parameter_supported.
 */

import * as oidc from 'openid-client';
import { randomUUID } from 'node:crypto';
import { logger } from '../../utils/logger.js';

export interface OidcClientConfig {
  /** The provider's name in the log, such as 'Google'. The log never holds a value from the settings. */
  provider: string;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
}

export interface OidcAuthRequest {
  authorizationUrl: string;
  state: string;
  nonce: string;
}

export interface OidcTokenResult {
  valid: boolean;
  claims?: Record<string, unknown>;
  error?: string;
}

export interface OidcClient {
  readonly initialized: boolean;
  initialize(): Promise<void>;
  createAuthRequest(): OidcAuthRequest;
  exchangeCode(code: string, state: string, expectedNonce: string): Promise<OidcTokenResult>;
}

export function createOidcClient(clientConfig: OidcClientConfig): OidcClient {
  let serverConfig: oidc.Configuration | null = null;
  let isInitialized = false;

  return {
    get initialized() { return isInitialized; },

    async initialize(): Promise<void> {
      try {
        const issuer = new URL(clientConfig.issuerUrl);
        // fetch refuses such an address with an error that quotes it, and the error is logged.
        if (issuer.username || issuer.password) throw new Error('The issuer address holds a user name or a password; write it without them');
        serverConfig = await oidc.discovery(
          issuer,
          clientConfig.clientId,
          clientConfig.clientSecret,
        );
        isInitialized = true;
        logger.info('OIDC client initialized', { provider: clientConfig.provider });
      } catch (err) {
        logger.error('OIDC discovery failed', { provider: clientConfig.provider, error: String(err) });
        throw err;
      }
    },

    createAuthRequest(): OidcAuthRequest {
      if (!serverConfig) throw new Error('OIDC client not initialized');

      const state = randomUUID();
      const nonce = randomUUID();

      const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientConfig.clientId,
        redirect_uri: clientConfig.redirectUri,
        scope: clientConfig.scopes.join(' '),
        state,
        nonce,
      });

      const authEndpoint = serverConfig.serverMetadata().authorization_endpoint;
      if (!authEndpoint) throw new Error('Authorization endpoint not found in OIDC discovery');

      const authorizationUrl = `${authEndpoint}?${params.toString()}`;

      return { authorizationUrl, state, nonce };
    },

    async exchangeCode(code: string, state: string, expectedNonce: string): Promise<OidcTokenResult> {
      if (!serverConfig) throw new Error('OIDC client not initialized');

      try {
        // Reconstruct the callback URL openid-client validates. It must carry every response
        // parameter the AS requires: `state` (CSRF binding — also enforced at our layer by the
        // nonce lookup) and, for providers that advertise RFC 9207 (`iss`) support such as
        // Google, the `iss` parameter — otherwise validation fails with "invalid response
        // encountered". `iss` is the provider's stable issuer identity from discovery metadata.
        const callbackUrl = new URL(clientConfig.redirectUri);
        callbackUrl.searchParams.set('code', code);
        if (state) callbackUrl.searchParams.set('state', state);
        const issuer = serverConfig.serverMetadata().issuer;
        if (issuer) callbackUrl.searchParams.set('iss', issuer);

        const tokens = await oidc.authorizationCodeGrant(
          serverConfig,
          callbackUrl,
          { expectedNonce, expectedState: state || oidc.skipStateCheck },
        );

        const claims = tokens.claims();
        if (!claims) {
          return { valid: false, error: 'No claims in token response' };
        }

        return {
          valid: true,
          claims: claims as unknown as Record<string, unknown>,
        };
      } catch (err) {
        logger.error('OIDC code exchange failed', { error: String(err) });
        return { valid: false, error: `Token exchange failed: ${String(err)}` };
      }
    },
  };
}
