/**
 * @file test/unit/overview-reader-rights.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The overview (services/overview/overview-read.ts) follows the principal that asks: an
 *   organism that admits only listed agents is not in the answer to an agent that is not listed, and a
 *   workspace the reader may not read is its name only, with none of its writes in the organism's
 *   numbers. Everybody else reads the overview as before.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, F-6a098e3305 and F-2a3bcb0c06).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readOverview, overviewCallerOf } from '../../src/services/overview/overview-read.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { NODE, ORG, WS, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

const CLOSED = 'ws-closed';
let w: RiskWorld;

beforeEach(async () => {
  w = await makeRiskWorld();
  await w.put(ghii('dave'), `organism.${ORG}.meta.workspaces`, { workspaces: [
    { id: WS, name: 'Notes', createdBy: 'alice' }, { id: CLOSED, name: 'Closed notes', createdBy: 'alice' },
  ] }, { createdAt: old(3), updatedAt: old(3) });
  await w.put(ghii('alice'), `organism.${ORG}.w.${CLOSED}.meta.manifest`, { manifestVersion: '1', name: 'Closed notes', kind: 'project', objectTypes: [] });
  await w.put(ghii('alice'), `organism.${ORG}.w.${WS}.shared.notes.a.latest`, { title: 'a' }, { updatedAt: old(2) });
  for (const id of ['x', 'y']) await w.put(ghii('alice'), `organism.${ORG}.w.${CLOSED}.shared.notes.${id}.latest`, { title: id }, { updatedAt: old(1) });
});
afterEach(() => { w.close(); });

/** An instant some hours ago. */
const old = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();
const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, w.storage);
const agent = (name: string, scopes = ['agent:read', 'organism:read']) =>
  callerFromAuth({ sub: `claude#${ghii(name)}`, owner: name, roles: ['agent'], scopes }, NODE, w.storage);
const read = async (caller: ReturnType<typeof person>) => {
  const view = await readOverview(w.deps, overviewCallerOf(caller), '7d');
  expect(view.partial).toEqual(['agent-app-use']);
  return { view, item: (id: string) => view.items.find(i => i.id === id) };
};

describe('the write counts of a workspace the reader may not read', () => {
  it('a member without access gets the name of the workspace, and none of its writes or times', async () => {
    const { item } = await read(person('bob'));
    expect(item(`workspace:${ORG}/${CLOSED}`)).toMatchObject({ name: 'Closed notes', use: 0, last_at: null, quiet_days: null });
    // The one readable write is counted, and it is the organism's whole number.
    expect(item(`workspace:${ORG}/${WS}`)?.use).toBe(1);
    expect(item(`organism:${ORG}`)?.use).toBe(1);
  });

  it('the organism says no time of a write in the closed workspace', async () => {
    const newest = old(-0.1);
    await w.put(ghii('alice'), `organism.${ORG}.w.${CLOSED}.meta.comments.x.1`, { body: 'c' }, { updatedAt: newest });
    expect((await read(person('dave'))).item(`organism:${ORG}`)?.last_at).toBe(newest);
    expect((await read(person('bob'))).item(`organism:${ORG}`)?.last_at).not.toBe(newest);
  });

  it('a manager and the workspace\'s maker read every number, as before', async () => {
    for (const who of ['dave', 'alice']) {
      const { item } = await read(person(who));
      expect(item(`workspace:${ORG}/${CLOSED}`)?.use).toBe(2);
      expect(item(`organism:${ORG}`)?.use).toBe(3);
    }
  });

  it('an agent that may not see workspaces gets no sum of the closed one either', async () => {
    const { view, item } = await read(agent('bob', ['agent:read']));
    expect(view.items.some(i => i.kind === 'workspace')).toBe(false);
    expect(item(`organism:${ORG}`)?.use).toBe(1);
  });
});

describe('an organism that admits only listed agents', () => {
  const names = (view: { items: Array<{ id: string }>; edges: unknown[] }) => JSON.stringify([view.items, view.edges]);

  it('an agent that is not listed does not learn that the organism exists', async () => {
    await w.storage.updateOrganism(ORG, { agentAccess: 'listed', agentGaiis: [] });
    const { view } = await read(agent('bob'));
    expect(names(view)).not.toContain(ORG);
    expect(view.totals.organisms).toBe(0);
  });

  it('a listed agent, and the person in person, read it as before', async () => {
    await w.storage.updateOrganism(ORG, { agentAccess: 'listed', agentGaiis: [`claude#${ghii('bob')}`] });
    expect((await read(agent('bob'))).item(`workspace:${ORG}/${WS}`)?.use).toBe(1);
    await w.storage.updateOrganism(ORG, { agentGaiis: [] });
    expect((await read(person('bob'))).item(`organism:${ORG}`)?.use).toBe(1);
  });

  it('where every member\'s agent is admitted, an agent reads the organism and its workspaces', async () => {
    const { item } = await read(agent('bob'));
    expect(item(`organism:${ORG}`)?.name).toBe('Org');
    expect(item(`workspace:${ORG}/${WS}`)?.use).toBe(1);
  });
});
