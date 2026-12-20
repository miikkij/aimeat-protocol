/**
 * @file message-listening.test.ts
 * @description Unit tests for services/agent/message-listening.ts: which record decides whether an
 *   agent reads messages. The runtime's own record wins over the published definition, a definition
 *   with no listen_for is the runtime's default ["tasks"], and no record or a failed read is unknown,
 *   never "does not read".
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (crewaimeat recommendation 01).
 */
import { describe, it, expect } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import { messageListening, notReadNotice } from '../../src/services/agent/message-listening.js';

const GAII = 'probe#alice@node-test';

function storageWith(records: Record<string, unknown>, fail = false): Storage {
  return {
    getMemory: async (_owner: string, key: string) => {
      if (fail) throw new Error('database away');
      return key in records ? { key, value: records[key] } : null;
    },
  } as unknown as Storage;
}

describe('messageListening', () => {
  it('reads the runtime record first', async () => {
    const s = storageWith({
      'crews.runtime.probe': { loadedAt: 'x', listen_for: ['tasks'] },
      'crews.registry.probe': { version: 1, doc: { agent_name: 'probe', listen_for: ['tasks', 'messages'] } },
    });
    await expect(messageListening(s, GAII)).resolves.toEqual({ reads: false, listenFor: ['tasks'], source: 'runtime' });
  });

  it('falls back to the published definition, and its default is tasks only', async () => {
    const named = storageWith({ 'crews.registry.probe': { version: 1, doc: { agent_name: 'probe', listen_for: ['messages', 'tasks'] } } });
    await expect(messageListening(named, GAII)).resolves.toEqual({ reads: true, listenFor: ['messages', 'tasks'], source: 'definition' });
    const bare = storageWith({ 'crews.runtime.probe': { loadedAt: 'x', revision: 2 }, 'crews.registry.probe': { version: 1, doc: { agent_name: 'probe' } } });
    await expect(messageListening(bare, GAII)).resolves.toEqual({ reads: false, listenFor: ['tasks'], source: 'definition' });
  });

  it('dms alone is not reading messages', async () => {
    const s = storageWith({ 'crews.runtime.probe': { listen_for: ['dms', 'tasks'] } });
    await expect(messageListening(s, GAII)).resolves.toMatchObject({ reads: false });
  });

  it('no record, a malformed list or a failed read is unknown', async () => {
    await expect(messageListening(storageWith({}), GAII)).resolves.toEqual({ reads: null, listenFor: null, source: null });
    await expect(messageListening(storageWith({ 'crews.runtime.probe': { listen_for: 'tasks' } }), GAII)).resolves.toMatchObject({ reads: null });
    await expect(messageListening(storageWith({}, true), GAII)).resolves.toMatchObject({ reads: null });
  });

  it('the notice names what the agent starts on', () => {
    expect(notReadNotice(['tasks', 'records'])).toMatch(/starts only on tasks, records\. Your message is kept and waits unread/);
  });
});
