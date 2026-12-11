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
});
