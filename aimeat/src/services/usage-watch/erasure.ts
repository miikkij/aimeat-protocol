/**
 * @file src/services/usage-watch/erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account in the usage watch (security review portion 49,
 *   F-7f5bf55523). The steps and the findings are the node's own security record, so they stay with
 *   their rule, their time and their counts until their retention ends, and hold the erasure's
 *   pseudonym where they held the person (person-names.ts has which places). A step on the person, an
 *   agent of theirs included, ends: an account name is free for a new person after the erasure, and a
 *   step kept active by its name held that person.
 *
 *   Called twice, as services/incident/erasure.ts is: in the erasure's transaction as a step, and
 *   after the commit for what was written meanwhile, up to a line, so the next holder's own steps and
 *   findings are not touched. The second call also writes what this process still had in its queue and
 *   takes the person out of the counts it holds in memory. Another process has at most its own queue:
 *   the write of a finding asks for the account once more (findings-store.ts forgetIfGone).
 * @structure forgetPersonInWatch(storage, nodeId, person, pseudonym, opts)
 * @usage const n = await forgetPersonInWatch(storage, nodeId, { name, ghii }, pseudonym);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49, F-7f5bf55523).
 */
import type { Storage } from '../../storage/interface.js';
import { UNCHANGED } from '../record-cas.js';
import { changeEveryFinding, flushFindings } from './findings-store.js';
import { readSteps, writeSteps } from '../usage-watch-record/steps-store.js';
import { watchRenamer, type Person } from './person-names.js';
import { forgetPersonInCounters } from './watch.js';
import type { WatchStep } from '../usage-watch-record/types.js';

/** Take the person out of every step and finding. Answers how many changed; throws when one could not. */
export async function forgetPersonInWatch(
  storage: Storage, nodeId: string, person: Person, pseudonym: string, opts: { /** Only what is from this time or before. */ line?: string } = {},
): Promise<number> {
  const rename = watchRenamer(person, pseudonym);
  const later = (at: string): boolean => !!opts.line && at > opts.line;
  if (opts.line) {
    await flushFindings();
    forgetPersonInCounters(rename, opts.line);
  }

  let steps = 0;
  const over = new Date().toISOString();
  const forgotten = (s: WatchStep): WatchStep => {
    if (later(s.created_at)) return s;
    const next = rename.step(s);
    const mine = rename.theirs(s.target.account) || rename.theirs(s.target.actor);
    // Nobody is left to tell of a step whose notice was held back.
    if (mine) delete next.notify_after;
    if (mine && (s.status === 'active' || s.status === 'proposed')) Object.assign(next, { status: 'expired', ended_at: over, ended_by: 'watch' });
    return JSON.stringify(next) === JSON.stringify(s) ? s : next;
  };
  // Read first, so an erasure on a node with no step writes no record.
  if ((await readSteps(storage, nodeId)).length) {
    await writeSteps(storage, nodeId, cur => {
      const next = cur.map(forgotten);
      steps = next.filter((s, i) => s !== cur[i]).length;
      return steps ? next : UNCHANGED;
    });
  }

  const findings = await changeEveryFinding(storage, nodeId, f => {
    if (later(f.first_at)) return f;
    const next = rename.finding(f);
    return JSON.stringify(next) === JSON.stringify(f) ? f : { ...next, forgotten: true };
  });
  return steps + findings;
}
