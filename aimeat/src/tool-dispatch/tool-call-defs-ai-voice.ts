/**
 * @file tool-call-defs-ai-voice.ts
 * @description CLI voice dispatch forwards every declared field; server validates the shared contract.
 * @version-history
 *   2026-12-29 - Both tools name their route's own wait (security review portion 92, I-1).
 *   v1.0.0 - 2026-09-19 - Third voice tool surface.
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { voiceTools as catalog } from '../tool-catalog/definitions/ai-voice.js';
import { ROUTE_WAIT_MS } from '../services/ai/turn-timeout.js';

export const voiceTools: ConnectCliToolDefinition[] = [
  { ...catalog[0], waitMs: ROUTE_WAIT_MS['/v1/ai/stream'], handler: ({ client }, input) => client.post('/v1/ai/stream?json=1', input) },
  { ...catalog[1], waitMs: ROUTE_WAIT_MS['/v1/ai/speak'], handler: ({ client }, input) => client.post('/v1/ai/speak?json=1', input) },
];
