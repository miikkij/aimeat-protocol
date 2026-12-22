/**
 * @file views/profile/memory-tab/record-values.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The values of the records the Memory page shows and edits. The page's lists carry no
 *   values, so an opened record's value is read by its key, and it is kept WITH the version it was read
 *   at: when the record's row gets another version (this page saved it, an import or a bulk act changed
 *   it, an agent wrote it), the value is read again.
 *
 *   The edit dialog never takes the shown value. It opens on one read of the record, so its text and the
 *   version its save names belong together, and a change made meanwhile is refused by the server instead
 *   of being written over. The dialog used to take the first value read and the row's newest version:
 *   the version check then passed for the old text.
 * @structure
 *   - editDraft(record) — what the edit dialog opens with, from one read
 *   - useRecordValues({ openKey, openVersion, fullLoaded, selectedAgent }) — valueOf(row),
 *     keepValues(rows), clearValues(), readRecord(key), loadingValueKeys
 * @usage
 *   const values = useRecordValues({ openKey, openVersion: rowOf(openKey)?.version, fullLoaded, selectedAgent });
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial: ensureValue and the value cache of memory-tab.js, with the version.
 */
import { useState, useRef, useEffect } from 'preact/hooks';
import * as memoryService from '/js/services/memory.js';
import { swallowed } from '/js/swallowed.js';

/**
 * What the edit dialog opens with: the text, the visibility and the version of one read.
 * @param {{ key: string, value: any, visibility?: string, version: number }} record the `data` of GET /v1/memory/{key}
 */
export function editDraft(record) {
  const v = record.value;
  const isJson = typeof v === 'object' && v !== null;
  return {
    key: record.key,
    value: isJson ? JSON.stringify(v, null, 2) : String(v ?? ''),
    visibility: record.visibility || 'private',
    version: record.version,
    isJson,
  };
}

/**
 * @param {{ openKey: string|null, openVersion: number|undefined, fullLoaded: boolean, selectedAgent: string }} page
 *   the record that is open, the version its row has now, and whether the list carries values
 */
export function useRecordValues({ openKey, openVersion, fullLoaded, selectedAgent }) {
  const [kept, setKept] = useState({});       // key → { value, version }
  const [loadingValueKeys, setLoadingValueKeys] = useState(new Set());
  const reads = useRef({});                   // key → the number of its latest read; an older answer is dropped

  /** The record as it is now: the `data` of the read, with `exists: false` when the key holds nothing. */
  const readRecord = async (key) => (await memoryService.getMemory(key, { soft: true, agent: selectedAgent || undefined }))?.data;

  async function readValue(key) {
    const turn = (reads.current[key] || 0) + 1;
    reads.current[key] = turn;
    setLoadingValueKeys(prev => new Set(prev).add(key));
    let read = { value: null, version: undefined };
    try {
      const data = await readRecord(key);
      read = { value: data?.value ?? null, version: data?.version };
    } catch (err) { swallowed('memory-tab: readValue', err); }
    if (reads.current[key] !== turn) return;
    setKept(prev => ({ ...prev, [key]: read }));
    setLoadingValueKeys(prev => { const n = new Set(prev); n.delete(key); return n; });
  }

  // AN OPEN RECORD KEEPS ITS VALUE, AND THE VALUE KEEPS UP WITH THE RECORD.
  //
  // The list underneath is read again on live updates and on filter changes, without values, and that
  // may clear what was kept: the open record is then read again, so a person reading a long transcript
  // does not lose it. The same read follows a new version on the record's row. It runs once per change:
  // a value whose version never meets the row's (an agent's record under a key the owner also has) is
  // not read in a loop.
  const held = openKey ? kept[openKey] : undefined;
  useEffect(() => {
    if (!openKey || fullLoaded) return;
    if (held && (openVersion === undefined || held.version === openVersion)) return;
    readValue(openKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a read answers with another `held`; only a missing one starts a read
  }, [openKey, openVersion, !held, fullLoaded, selectedAgent]);

  return {
    readRecord,
    loadingValueKeys,
    /** The value to show for a row: the list's own, the one kept for its key, or undefined while it loads. */
    valueOf: (row) => (fullLoaded ? row.value : kept[row.key]?.value),
    /** Rows that came with their values (a search), so an opened one shows its value at once. */
    keepValues: (rows) => setKept(prev => {
      const next = { ...prev };
      for (const r of rows) next[r.key] = { value: r.value, version: r.version };
      return next;
    }),
    clearValues: () => setKept({}),
  };
}
