/**
 * @file test/unit/organism-shape-node-default.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The level of an organism made from a starting shape, on real SQLite storage: on a node
 *   whose organism default is `private` a shape's own level does not go above it, a level the caller
 *   names always wins, and on every other node the shape keeps the level it has. The page that makes an
 *   organism preselects the same levels: it reads them from GET /v1/organisms/shapes.
 * @structure the club shape per node default · the caller's own word · the shapes that are private · the page
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/organism-shape-node-default.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial. Red on the code before: the club shape was listed on a private-default node.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { ORGANISM_SHAPES } from '../../src/data/organism-shapes.js';
import { organismsRouter } from '../../src/routes/organisms.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { createLevel } from '../../public/views/profile/organisms/create-level.js';
import { createOrganismRecord, type CreateOrganismInput } from '../../src/services/organism/lifecycle.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'node-a';
let storage: SqliteStorage;

beforeEach(async () => { storage = new SqliteStorage(':memory:'); await standingAccount(storage, 'alice'); });
afterEach(async () => { await storage.close(); });

/** Create as alice on a node with this organism default, and answer the level stored. */
async function levelOf(nodeDefault: string | undefined, input: CreateOrganismInput): Promise<string> {
  const config = { nodeId: NODE, baseUrl: 'http://localhost:40050', ...(nodeDefault ? { defaultOrganismVisibility: nodeDefault } : {}) } as unknown as AimeatConfig;
  const out = await createOrganismRecord({ storage, config }, 'alice', { name: 'Chess evenings', ...input });
  if (!out.ok) throw new Error(out.message);
  return (await storage.getOrganism(out.organism.id))!.visibility;
}

describe('an organism made from a shape', () => {
  it('is private on a node whose organism default is private, whatever the shape says', async () => {
    expect(await levelOf('private', { shape: 'club' })).toBe('private');
  });

  it('has the level the caller names, also on that node', async () => {
    expect(await levelOf('private', { shape: 'club', visibility: 'listed' })).toBe('listed');
    expect(await levelOf('private', { shape: 'club', visibility: 'public' })).toBe('public');
    expect(await levelOf('private', { visibility: 'listed' })).toBe('listed');
  });

  it('keeps the shape\'s level on every other node', async () => {
    expect(await levelOf(undefined, { shape: 'club' })).toBe('listed');
    expect(await levelOf('public', { shape: 'club' })).toBe('listed');
    expect(await levelOf('listed', { shape: 'club' })).toBe('listed');
  });

  it('that starts private stays private on an open node', async () => {
    for (const shape of ORGANISM_SHAPES.filter(s => s.visibility === 'private')) {
      expect(await levelOf(undefined, { shape: shape.id }), shape.id).toBe('private');
    }
  });
});

describe('the page that makes an organism', () => {
  type ShapesAnswer = { default_visibility?: string; shapes: Array<{ id: string; visibility: string }> };
  /** What GET /v1/organisms/shapes answers on a node with this organism default. */
  async function shapesOn(nodeDefault: string | undefined): Promise<ShapesAnswer> {
    const config = { ...loadConfig().config, nodeId: NODE, defaultOrganismVisibility: nodeDefault } as unknown as AimeatConfig;
    const app = express();
    app.use(organismsRouter(config, storage));
    const server = await new Promise<http.Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/organisms/shapes?lang=en`);
      return (await res.json() as { data: ShapesAnswer }).data;
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(() => resolve(null)));
    }
  }

  it('reads the node\'s default level, and for each shape the level a create call gives it', async () => {
    for (const nodeDefault of [undefined, 'public', 'listed', 'private']) {
      const answer = await shapesOn(nodeDefault);
      expect(answer.default_visibility, String(nodeDefault)).toBe(await levelOf(nodeDefault, {}));
      for (const shape of answer.shapes) expect(shape.visibility, `${nodeDefault} ${shape.id}`).toBe(await levelOf(nodeDefault, { shape: shape.id }));
    }
  });

  it('preselects that default for an open type, and private for a team, a company and the like', () => {
    expect(createLevel('', 'community', 'private')).toBe('private');
    expect(createLevel('', 'club', 'listed')).toBe('listed');
    for (const type of ['team', 'cooperative', 'project', 'company', 'family']) expect(createLevel('', type, 'public'), type).toBe('private');
  });

  it('keeps what the person or a shape chose, and preselects public where the operator set nothing', () => {
    expect(createLevel('public', 'community', 'private')).toBe('public');
    expect(createLevel('listed', 'team', 'private')).toBe('listed');
    for (const type of ['community', 'club', '__custom']) expect(createLevel('', type, 'public'), type).toBe('public');
  });

  it('names no level before it has read the default, so the node decides', () => {
    expect(createLevel('', 'community', '')).toBeUndefined();
    expect(createLevel('', 'team', '')).toBe('private');
  });
});
