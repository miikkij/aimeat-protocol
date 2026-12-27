/**
 * @file oidc-client.test.ts
 * @description Unit tests for the generic OIDC client service
 * @version-history
 *   2026-12-27 — A failed discovery logs the provider's name and no value from the settings.
 *   v1.0.0 — 2026-05-02 — Initial test suite
 */

import { describe, it, expect, vi } from 'vitest';
import { createOidcClient } from '../../src/services/sign-in/oidc-client.js';
import { logger } from '../../src/utils/logger.js';

describe('OIDC Client', () => {
  const baseConfig = {
    provider: 'FTN',
    issuerUrl: 'https://fake-issuer.example.com',
    clientId: 'test-client',
    clientSecret: 'test-secret',
    redirectUri: 'http://localhost:40050/v1/ghii/verify/ftn/callback',
    scopes: ['openid', 'profile', 'personal_identity_code'],
  };

  it('reports not initialized before initialize() is called', () => {
    const client = createOidcClient(baseConfig);
    expect(client.initialized).toBe(false);
  });

  it('throws when createAuthRequest is called before initialization', () => {
    const client = createOidcClient(baseConfig);
    expect(() => client.createAuthRequest()).toThrow('not initialized');
  });

  it('throws when exchangeCode is called before initialization', async () => {
    const client = createOidcClient(baseConfig);
    await expect(client.exchangeCode('code', 'state', 'nonce')).rejects.toThrow('not initialized');
  });

  it('initialize() fails gracefully with unreachable issuer', async () => {
    const client = createOidcClient({
      ...baseConfig,
      issuerUrl: 'https://unreachable.invalid',
    });
    await expect(client.initialize()).rejects.toThrow();
    expect(client.initialized).toBe(false);
  });

  it('names the provider in the log when discovery fails, and not the address from the settings', async () => {
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => logger);
    try {
      const client = createOidcClient({ ...baseConfig, issuerUrl: 'https://key:secret@unreachable.invalid' });
      await expect(client.initialize()).rejects.toThrow();
      expect(logged).toHaveBeenCalledWith('OIDC discovery failed', expect.objectContaining({ provider: 'FTN' }));
      expect(JSON.stringify(logged.mock.calls)).not.toContain('key:secret');
    } finally {
      logged.mockRestore();
    }
  });
});
