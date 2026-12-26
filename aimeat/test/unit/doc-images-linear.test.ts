/**
 * @file test/unit/doc-images-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The image addresses of a workspace document (services/doc-images.ts): reading them costs
 *   time in proportion to the document's size, finds what the pattern the reader replaced found, and
 *   an address that cannot be decoded stops nothing after the write.
 * @usage cd aimeat && pnpm exec vitest run test/unit/doc-images-linear.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65, F-cc58c9c4b5 and F-c24c59037c).
 */
import { describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { normalizeDocImageUrls, scopeDocImagesToWorkspace } from '../../src/services/doc-images.js';

const config = { nodeId: 'node' } as AimeatConfig;
const OWNER = 'alice@node';
const WRITER = { principal: OWNER, ownerName: 'alice', ownerGhii: OWNER };

/** Storage where alice holds every file whose key is asked, and the keys opened to a workspace. */
function files() {
  const opened: string[] = [];
  const held = async (owner: string, key: string) => (owner === OWNER ? { ownerGaii: owner, key, visibility: 'owner', rowVersion: 1 } : null);
  const storage = {
    async getAgentsByOwner() { return []; },
    getStorageFile: held,
    getStorageFileMeta: held,
    async updateFileVisibility(_owner: string, key: string, visibility: string, ref: string) { opened.push(`${key} ${visibility} ${ref}`); return true; },
  } as unknown as Storage;
  return { storage, opened };
}

const ms = async (work: () => Promise<unknown>): Promise<number> => {
  const from = performance.now();
  await work();
  return performance.now() - from;
};

/** The pattern the reader replaced, kept here as the reference for what an image address is. */
const REFERENCE = /(!\[[^\]]*\]\()(\/v1\/(?:storage\/|memory\/files\/|pub\/[^/)\s]+\/)[^\s)]+)(\))/g;
const asBefore = (text: string): string => text.replace(REFERENCE, (_all, pre: string, url: string, post: string) => {
  const bare = url.split(/[?#]/)[0];
  const m = /^\/v1\/(?:storage|memory\/files)\/(.+)$/.exec(bare) ?? /^\/v1\/pub\/[^/]+\/(.+)$/.exec(bare);
  if (!m) return `${pre}${url}${post}`;
  const key = m[1].split('/').map(s => encodeURIComponent(decodeURIComponent(s))).join('/');
  return `${pre}/v1/pub/${encodeURIComponent(OWNER)}/${key}${post}`;
});

describe('the time it takes to read a document\'s image addresses', () => {
  // The pattern the reader replaced took 0.5 s and more on each of the first three.
  const cases: Record<string, string> = {
    'image marks that never close': '/v1/' + '!['.repeat(16_000),
    'addresses that never close': '![](/v1/storage/a'.repeat(5_000),
    'public addresses that never close': '![](/v1/pub/o/a'.repeat(5_000),
    'other addresses before one close': `${'![](/v1/x'.repeat(8_000)})`,
  };
  for (const [name, text] of Object.entries(cases)) {
    it(name, async () => {
      const took = await ms(async () => expect(await normalizeDocImageUrls(files().storage, config, text, 'alice')).toBe(text));
      expect(took).toBeLessThan(250);
    });
    it(`${name}, after the write`, async () => {
      expect(await ms(() => scopeDocImagesToWorkspace(files().storage, config, { markdown: text }, WRITER, 'org/ws'))).toBeLessThan(250);
    });
  }

  it('an ordinary large document with a thousand images', async () => {
    const text = Array.from({ length: 1000 }, (_, i) => `## Part ${i}\n\nSome [text](https://example.com/${i}) and ![Figure ${i}](/v1/storage/figures/f-${i}.png) here.\n`).join('\n');
    const out = await normalizeDocImageUrls(files().storage, config, text, 'alice');
    expect(out).toBe(asBefore(text));
    expect(out.match(/\/v1\/pub\/alice%40node\/figures\//g)).toHaveLength(1000);
  });
});

describe('what an image address is', () => {
  const documents = [
    '![a](/v1/storage/x.png)', '![](/v1/memory/files/a/b%20c.png?v=3#x)', '![a](/v1/pub/bob%40node/k.png)',
    'text ![one](/v1/storage/1.png) and ![two](/v1/storage/2.png), again ![one](/v1/storage/1.png)',
    '![![inner](/v1/storage/x.png)', '![a [b](/v1/storage/x.png)', '![a] (/v1/storage/x.png)', '[a](/v1/storage/x.png)',
    '![a](/v1/storage/)', '![a](/v1/pub/x/)', '![a](/v1/pub//k)', '![a](/v1/other/k)', '![a](https://example.com/v1/storage/x)',
    '![a](/v1/storage/x y.png)', '![a](/v1/storage/x.png "title")', '![a\nb](/v1/storage/x.png)', '![a]](/v1/storage/x.png)',
    '![a](![b](/v1/storage/x.png)', '/v1/ and nothing', '', '![a](/v1/storage/x.png', '!![a](/v1/storage/x(1).png)',
  ];
  it('is the same as before for the forms a document holds', async () => {
    for (const text of documents) expect(await normalizeDocImageUrls(files().storage, config, text, 'alice'), text).toBe(asBefore(text));
  });

  it('is the same as before for 20,000 texts made of the parts of an address', async () => {
    const parts = ['![', '![', '[', ']', '](', '](/v1/storage/a', '](/v1/pub/', ')', ')', '/v1/storage/', '/v1/pub/bob/', '/v1/pub/', '/v1/memory/files/', 'a', 'b/', ' ', '\n', '!', '/'];
    let seed = 7;
    const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const { storage } = files();
    let changed = 0;
    for (let i = 0; i < 20_000; i++) {
      const text = Array.from({ length: 3 + next(14) }, () => parts[next(parts.length)]).join('');
      const out = await normalizeDocImageUrls(storage, config, text, 'alice');
      if (out !== asBefore(text)) expect(out, JSON.stringify(text)).toBe(asBefore(text));
      if (out !== text) changed++;
    }
    expect(changed, 'texts that held an address').toBeGreaterThan(200);
  });
});

describe('an address that cannot be decoded', () => {
  const markdown = '![broken](/v1/pub/%zz/a.png) ![good](/v1/storage/good.png)';

  it('stops nothing after the write, and the other image is still opened to the workspace', async () => {
    const { storage, opened } = files();
    await scopeDocImagesToWorkspace(storage, config, { markdown }, WRITER, 'org/ws');
    expect(opened).toEqual(['good.png workspace org/ws']);
  });

  it('keeps its text, and the other image gets its loadable address', async () => {
    expect(await normalizeDocImageUrls(files().storage, config, markdown, 'alice'))
      .toBe('![broken](/v1/pub/%zz/a.png) ![good](/v1/pub/alice%40node/good.png)');
  });
});
