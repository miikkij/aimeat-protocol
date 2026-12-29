/**
 * @file test/unit/atelier-2-node-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address of the node that an Atelier 2 app gives a person's AI to connect to
 *   (sdk-libs/atelier-2/projects.js nodeAddress): the node's own, on every origin an app opens on.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-2-node-address.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

const SRC = '../../src/static/sdk-libs/';
const BLOCK = { app: 'desk', name: 'Desk', what: 'Shared work.', kinds: {
  task: { label: 'Task', plural: 'Tasks', store: 'app', why: 'What is to be done', title: 'name', tools: ['list', 'save'], writers: ['person', 'ai'], fields: { name: { type: 'text', label: 'Name', required: true } } },
} };

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });

/** The library loaded in a page at `href`, from a node at `baseUrl`. */
async function page(href: string, baseUrl: string) {
  vi.resetModules();
  const at = new URL(href);
  restore = installGlobals({ motion: 'less', baseUrl, location: { protocol: at.protocol, origin: at.origin, href, hostname: at.hostname, host: at.host, pathname: at.pathname, port: at.port } });
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  window.AIMEAT = { auth: { getSession: () => ({ owner: 'bob', ghii: 'bob@n' }) } };
  const { nodeAddress } = await import(SRC + 'atelier-2/projects.js');
  const { startText } = await import(SRC + 'atelier-2/ai-start.js');
  const { appModel } = await import(SRC + 'data/model.js');
  const model = appModel({}, { load: async () => ({ task: [] }), save: async (_k: string, r: unknown) => r, remove: async () => undefined });
  return { address: nodeAddress() as string, text: startText(model, { title: 'Desk' }) as string };
}

describe('the address an app gives an AI to connect to', () => {
  it('is the node, for an app on a domain of its own', async () => {
    const p = await page('https://desk.example/', 'https://node.example');
    expect(p.address).toBe('https://node.example');
    expect(p.text).toContain('https://node.example/v1/mcp');
    expect(p.text).not.toContain('https://desk.example/v1/mcp');
  });

  it('is the node, for a domain of its own that has the word apps in it', async () => {
    expect((await page('https://desk.apps.garden.example/', 'https://node.example')).address).toBe('https://node.example');
  });

  it('USE KEPT: is the node, for an app under the node\'s own app address', async () => {
    const p = await page('https://desk.apps.node.example/', 'https://node.example');
    expect(p.address).toBe('https://node.example');
    expect(p.text).toContain('https://node.example/v1/mcp');
  });

  it('USE KEPT: is the address the person opened, for an app the node serves on its own origin', async () => {
    expect((await page('http://192.0.2.7:40050/v1/apps/alice/desk.html', 'http://localhost:40050')).address).toBe('http://192.0.2.7:40050');
  });

  it('USE KEPT: is read from the page when the library does not know its node', async () => {
    expect((await page('https://desk.apps.node.example/', '')).address).toBe('https://node.example');
    restore?.(); restore = null;
    expect((await page('https://node.example/', '')).address).toBe('https://node.example');
  });
});
