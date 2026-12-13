/**
 * @file test/unit/structure-history-hidden-event.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover proof (F-dffed8c1b9 follow-up): the structure timeline a reader sees
 *   keeps the event label's own prefix, which the delete code paths write with the space name and the
 *   count or the record id of what was deleted (services/workspace/records-delete-op.ts,
 *   mcp/workspaces.ts object_delete). For a workspace the reader may not read, that prefix still counts
 *   what happened inside it, which history-view.ts says no line does.
 * @version-history
 *   2026-12-13 — A change made only inside the hidden workspace names no actor or time, and a past one
 *     leaves the timeline; a reader of every workspace gets every version as recorded (F-20e70d5a98).
 *   v1.0.0 — 2026-12-11 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { structureTimelineFor } from '../../src/services/structure/history-view.js';

const ws = (id: string, name: string, records: number) => ({
  id, name, totalRecords: records, totalDocuments: 0, spaces: [{ name: 'salaries', mode: 'rows', count: records }],
});
const fp = (hidden: number) => ({ workspaces: [ws('ws-open', 'Open', 2), ws('ws-board', 'Board', hidden)], memberCount: 2, agentCount: 0 });

describe('structure timeline for a reader who may not read a workspace', () => {
  it('no change line names a space or counts records of the hidden workspace', async () => {
    // As updateOrganismStructureInner writes them: _event = `${opts.event}: ${diff}`.
    const newer = { value: { fingerprint: fp(2), _diff: '-3 records in Board', _event: 'deleted 3 record(s) in salaries: -3 records in Board' } };
    const older = { value: { fingerprint: fp(5), _diff: 'initial snapshot', _event: 'organism created: initial snapshot' } };
    const [shown] = await structureTimelineFor([newer, older], async (id) => id !== 'ws-board');
    const v = shown!.value as { _event: string; _diff: string };
    expect(v._diff).not.toContain('Board');
    expect(v._event).not.toMatch(/salaries|3 record/);
  });

  // F-20e70d5a98: a version whose only change is inside the hidden workspace kept its _actor and
  // _recordedAt, so the reader learned who acted there and when.
  const open = (docs: number) => ({ id: 'ws-open', name: 'Open', totalRecords: 2, totalDocuments: docs, spaces: [{ name: 'notes', mode: 'document', count: docs }] });
  const fp2 = (docs: number, hidden: number) => ({ workspaces: [open(docs), ws('ws-board', 'Board', hidden)], memberCount: 2, agentCount: 0 });
  const version = (f: ReturnType<typeof fp2>, actor: string, at: string, diff: string) =>
    ({ value: { fingerprint: f, _actor: actor, _recordedAt: at, _diff: diff, _event: diff } });

  it('a change made only inside a hidden workspace names no actor and no time, and a past one leaves the timeline', async () => {
    const versions = [
      version(fp2(1, 9), 'bob@n', '2026-12-13T09:00:00.000Z', '+4 records in Board'),   // current: hidden only
      version(fp2(1, 5), 'alice@n', '2026-12-13T08:00:00.000Z', '+1 doc in Open'),       // visible
      version(fp2(0, 5), 'bob@n', '2026-12-13T07:00:00.000Z', '+3 records in Board'),    // hidden only
      version(fp2(0, 2), 'alice@n', '2026-12-13T06:00:00.000Z', 'initial snapshot'),
    ];
    const shown = await structureTimelineFor(versions, async (id) => id !== 'ws-board');
    const all = JSON.stringify(shown);
    expect(all).not.toContain('bob@n');
    expect(all).not.toContain('2026-12-13T09:00:00.000Z');
    expect(all).not.toContain('2026-12-13T07:00:00.000Z');
    // The current version stays (it is the structure now); the past hidden-only one is left out.
    expect(shown).toHaveLength(3);
    // USE: a visible change keeps who made it and when, and so does the oldest version.
    const values = shown.map(v => v.value as Record<string, unknown>);
    expect(values[1]).toMatchObject({ _actor: 'alice@n', _recordedAt: '2026-12-13T08:00:00.000Z', _diff: '+1 doc in Open' });
    expect(values[2]).toMatchObject({ _actor: 'alice@n', _recordedAt: '2026-12-13T06:00:00.000Z' });
  });

  it('a reader who may read every workspace gets every version as recorded', async () => {
    const versions = [
      version(fp2(1, 9), 'bob@n', '2026-12-13T09:00:00.000Z', '+4 records in Board'),
      version(fp2(1, 5), 'alice@n', '2026-12-13T08:00:00.000Z', '+1 doc in Open'),
    ];
    expect(await structureTimelineFor(versions, async () => true)).toEqual(versions);
  });
});
