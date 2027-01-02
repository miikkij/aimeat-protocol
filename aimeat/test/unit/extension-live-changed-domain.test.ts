/**
 * @file extension-live-changed-domain.test.ts
 * @description The live domain ctx.changed sends (src/services/extension/live-changed.ts) is
 *   `ext:<installer>/<name>` for both forms an extension's name is stored in: `<name>` and
 *   `<installer>/<name>`. The stream itself is proved in test/e2e-sse.ts, phase 8.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-live-changed-domain.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { buildExtensionChanged } from '../../src/services/extension/live-changed.js';
import { offChangeEvent, onChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';

const config = { nodeId: 'n' } as AimeatConfig;
let stop = () => {};
beforeAll(() => setThisNodeId('n'));
afterEach(() => stop());
afterAll(() => setThisNodeId(null));

/** What one call sent: [domain, owner] of each event. */
async function sent(extName: string, opts?: { owners?: string[] }) {
  const seen: [string, string | undefined][] = [];
  const hear = (e: ChangeEvent) => { if (e.domain.startsWith('ext:')) seen.push([e.domain, e.ownerGaii]); };
  onChangeEvent(hear);
  stop = () => offChangeEvent(hear);
  const told = await buildExtensionChanged({ config, extName, extOwner: 'alice', callerOwner: 'bob' })(opts);
  return { seen, told };
}

describe('the domain of ctx.changed', () => {
  it('names the installer once when the extension is stored under its installer\'s name', async () => {
    expect(await sent('alice/books')).toEqual({ seen: [['ext:alice/books', 'bob@n']], told: 1 });
  });

  it('is the same for an extension stored under its short name', async () => {
    expect((await sent('books')).seen).toEqual([['ext:alice/books', 'bob@n']]);
  });

  it('EDGE: an extension named as its installer keeps its name', async () => {
    expect((await sent('alice/alice')).seen).toEqual([['ext:alice/alice', 'bob@n']]);
    stop();
    expect((await sent('alice')).seen).toEqual([['ext:alice/alice', 'bob@n']]);
  });

  it('FAILURE: an owner of another node and an empty list hear nothing', async () => {
    expect(await sent('alice/books', { owners: ['carol@elsewhere', ''] })).toEqual({ seen: [], told: 0 });
    stop();
    expect(await sent('alice/books', { owners: [] })).toEqual({ seen: [], told: 0 });
  });
});
