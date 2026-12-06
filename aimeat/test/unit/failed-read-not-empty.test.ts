/**
 * @file test/unit/failed-read-not-empty.test.ts
 * @description An error is not an empty result, in the browser. Runs the shared load-state helper,
 *   the workspace view's state decision and the browser services against a read that fails: the view
 *   tells a failed read apart from "no manifest yet", and no write that replaces a whole record
 *   (the workspace registry, the organism config, a colour map, the sources) is sent after a failed
 *   read. Pages themselves were not driven in a browser; this covers the logic they call.
 * @version-history
 *   v1.1.0 — 2026-12-06 — F6-01's cases follow the server-kept registry: the browser creates through the
 *     create route and deletes with one request, and writes no registry copy.
 *   v1.0.0 — 2026-10-16 — Initial (QA audit F6-01, F6-02, F6-04, F6-05).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn(), apiPatch: vi.fn(), apiDelete: vi.fn(), api: vi.fn(),
}));
vi.mock('/js/api.js', () => api);
vi.mock('/js/services/auth.js', () => ({
  getSession: () => ({ owner: 'alice', ghii: 'alice@node-test', jwt: 'x' }),
  getStoredGhii: () => 'alice@node-test',
  getNodeId: () => 'node-test',
  getNodeUrl: () => '',
  authHeaders: () => ({}),
}));

import { loadPhase, readForWrite, isNotLoaded } from '../../public/js/load-state.js';
import { WS_FAILED, nextWorkspaceState } from '../../public/views/profile/organisms/workspace-load.js';
import * as org from '../../public/js/services/organisms.js';
import { getAgentGroups, getAgentGroupsStrict } from '../../public/js/services/agents.js';
import { materializeDocument, getNotebookSettingsStrict, getNotebookSettings } from '../../public/js/services/notebook.js';

const refused = () => Object.assign(new Error('Service unavailable'), { status: 503, code: 'UNAVAILABLE' });

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.apiPost.mockResolvedValue({ ok: true });
  api.apiDelete.mockResolvedValue({ ok: true });
});

describe('the three outcomes of a load', () => {
  it('is loading, then failed or loaded, and a failed reload of loaded data stays loaded', () => {
    expect(loadPhase({ loaded: false, error: null })).toBe('loading');
    expect(loadPhase({ loaded: false, error: new Error('x') })).toBe('failed');
    expect(loadPhase({ loaded: true, error: null })).toBe('loaded');
    expect(loadPhase({ loaded: true, error: new Error('x') })).toBe('loaded');
  });
  it('readForWrite turns a failed read into NOT_LOADED and keeps the cause', async () => {
    const cause = refused();
    const err = await readForWrite(() => Promise.reject(cause)).catch((e: unknown) => e);
    expect(isNotLoaded(err)).toBe(true);
    expect((err as Error).cause).toBe(cause);
    await expect(readForWrite(() => Promise.resolve(7))).resolves.toBe(7);
  });
});

describe('the workspace view after a read (F6-02)', () => {
  it('a failed first read is its own state, never "no manifest yet"', () => {
    expect(nextWorkspaceState(undefined, { ok: false })).toBe(WS_FAILED);
    expect(nextWorkspaceState(undefined, { ok: false })).not.toBeNull();
  });
  it('a failed read after "no manifest yet" no longer offers the set-up state', () => {
    expect(nextWorkspaceState(null, { ok: false })).toBe(WS_FAILED);
  });
  it('a failed reload keeps a workspace already on the page', () => {
    const w = { manifest: { name: 'Plan' } };
    expect(nextWorkspaceState(w, { ok: false })).toBe(w);
  });
  it('a read that worked: null without a manifest, the workspace with one', () => {
    expect(nextWorkspaceState(undefined, { ok: true, workspace: { manifest: null } })).toBeNull();
    const w = { manifest: { name: 'Plan' } };
    expect(nextWorkspaceState(WS_FAILED, { ok: true, workspace: w })).toBe(w);
  });
});

// Since 2026-12-06 the browser writes no copy of the workspace registry at all (F6-01's whole-record
// rewrite is gone): the server registers a workspace on POST /v1/organisms/:id/workspaces and takes it
// out of every registry copy on its delete, so a failed read can no longer replace the registry.
describe('the browser writes no workspace registry; the server keeps it (F6-01)', () => {
  it('createWorkspace: one request to the create route, no registry record written', async () => {
    api.apiPost.mockResolvedValue({ ok: true, data: { entry: { id: 'ws-c', name: 'C' } } });
    const entry = await org.createWorkspace('o1', 'C');
    expect(entry).toEqual({ id: 'ws-c', name: 'C' });
    expect(api.apiPost).toHaveBeenCalledTimes(1);
    expect(api.apiPost.mock.calls[0]).toEqual(['/v1/organisms/o1/workspaces', { name: 'C' }]);
  });
  it('createWorkspace: a refused create throws, and nothing else is sent', async () => {
    api.apiPost.mockRejectedValue(refused());
    await expect(org.createWorkspace('o1', 'New')).rejects.toThrow('Service unavailable');
    expect(api.apiPost).toHaveBeenCalledTimes(1);
    expect(api.apiGet).not.toHaveBeenCalled();
  });
  it('deleteWorkspace: the delete alone, with no read and no registry write', async () => {
    await org.deleteWorkspace('o1', 'ws-a');
    expect(api.apiDelete).toHaveBeenCalledTimes(1);
    expect(api.apiDelete.mock.calls[0][0]).toBe('/v1/organisms/o1/workspace?ws=ws-a');
    expect(api.apiGet).not.toHaveBeenCalled();
    expect(api.apiPost).not.toHaveBeenCalled();
  });
  it('the notebook new-workspace path: a refused create writes nothing at all', async () => {
    api.apiPost.mockRejectedValue(refused());
    const err = await materializeDocument({ organismId: 'o1', workspaceId: null, workspaceName: 'Notes', space: null, title: 't', markdown: 'm' })
      .catch((e: unknown) => e);
    expect((err as Error).message).toBe('Service unavailable');
    expect(api.apiPost).toHaveBeenCalledTimes(1);
    expect(api.apiPost.mock.calls[0][0]).toBe('/v1/organisms/o1/workspaces');
    expect(api.api).not.toHaveBeenCalled();
  });
  it('the forgiving read still answers [] for drawing', async () => {
    api.apiGet.mockRejectedValue(refused());
    await expect(org.listWorkspaces('o1')).resolves.toEqual([]);
    await expect(org.listWorkspacesStrict('o1')).rejects.toThrow('Service unavailable');
  });
});

describe('whole-record writes refuse a failed read (F6-04)', () => {
  it('the publish gate keeps the rest of the config, and writes nothing when the read fails', async () => {
    api.apiGet.mockRejectedValue(refused());
    await expect(org.setPublishGate('o1', true)).rejects.toMatchObject({ code: 'NOT_LOADED' });
    expect(api.apiPost).not.toHaveBeenCalled();
    api.apiGet.mockResolvedValue({ ok: true, data: { items: [{ key: 'organism.o1.meta.config', value: { other: 1 } }] } });
    await org.setPublishGate('o1', true);
    expect(api.apiPost.mock.calls[0][1].value).toEqual({ other: 1, gates: { publish: { enabled: true, approverRole: 'owner' } } });
  });
  it('a colour change writes nothing when the colour map cannot be read', async () => {
    api.apiGet.mockRejectedValue(refused());
    await expect(org.saveItemColor('o1', 'ws-a', 'goal', 'g1', 'red')).rejects.toMatchObject({ code: 'NOT_LOADED' });
    expect(api.apiPost).not.toHaveBeenCalled();
  });
  it('a colour change keeps the other items of the space', async () => {
    api.apiGet.mockResolvedValue({ ok: true, data: { items: [{ key: 'organism.o1.w.ws-a.meta.colors.goal', value: { colors: { g0: 'blue' } } }] } });
    const m = await org.saveItemColor('o1', 'ws-a', 'goal', 'g1', 'red');
    expect(m).toEqual({ g0: 'blue', g1: 'red' });
    expect(api.apiPost.mock.calls[0][1].value).toEqual({ colors: { g0: 'blue', g1: 'red' } });
  });
  it('adding or removing a source writes nothing when the sources cannot be read', async () => {
    api.apiGet.mockRejectedValue(refused());
    const keyOf = (s: { key: string }) => s.key;
    await expect(org.addWorkspaceSources('o1', 'ws-a', [{ id: 's1', key: 'k1' }], keyOf)).rejects.toMatchObject({ code: 'NOT_LOADED' });
    await expect(org.removeWorkspaceSource('o1', 'ws-a', 's0')).rejects.toMatchObject({ code: 'NOT_LOADED' });
    expect(api.apiPost).not.toHaveBeenCalled();
  });
  it('adding a source keeps the stored ones and skips one already there', async () => {
    api.apiGet.mockResolvedValue({ ok: true, data: { items: [{ key: 'organism.o1.w.ws-a.meta.sources', value: { sources: [{ id: 's0', key: 'k0' }] } }] } });
    const keyOf = (s: { key: string }) => s.key;
    const r = await org.addWorkspaceSources('o1', 'ws-a', [{ id: 's1', key: 'k1' }, { id: 's2', key: 'k0' }], keyOf);
    expect(r.added).toBe(1);
    expect(api.apiPost.mock.calls[0][1].value.sources.map((s: { id: string }) => s.id)).toEqual(['s0', 's1']);
  });
  it('agent groups and notebook settings: a strict read throws, the forgiving one answers empty', async () => {
    api.apiGet.mockRejectedValue(refused());
    await expect(getAgentGroupsStrict()).rejects.toThrow('Service unavailable');
    await expect(getAgentGroups()).resolves.toEqual([]);
    await expect(getNotebookSettingsStrict()).rejects.toThrow('Service unavailable');
    await expect(getNotebookSettings()).resolves.toEqual({});
  });
});
