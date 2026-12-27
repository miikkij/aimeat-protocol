/**
 * @file src/services/credentials/credential-search-reindex.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A once-per-node step: every credential record stored before the search text left out
 *   its value is written again, so both backends rebuild its search text without it.
 *
 *   WHY. Search matches a word at its start, and the search text of a credential record (the AI
 *   provider and decision keys, the per-agent keys and the payment provider record) held its whole
 *   value: the stored ciphertext, and on a node without an encryption key the payment secrets. A caller
 *   that searched the owner's records learned the value a character at a time from a hit or a miss on
 *   the record's key, which every read door shows only as configured (secaudit2026oct26,
 *   search-text.ts:searchableValue:secret-record-values-indexed). storage/search-text.ts leaves the
 *   value out from now on; this step rebuilds the text of the records already stored.
 *
 *   HOW. Each credential key prefix is listed across every namespace and each record found is stored
 *   again on the version that was read (record-cas.ts storeAgain), which recomputes the search text. The
 *   value is unchanged. A record its owner changed meanwhile is read again, and a removed one stays
 *   removed. Nothing else is written.
 *
 *   WHEN. Once, recorded under `system@<nodeId>` (CREDENTIAL_SEARCH_REINDEX_KEY), before the node
 *   serves; a run that failed is tried again while it serves (server-bootstrap/closing-step.ts).
 * @structure CREDENTIAL_SEARCH_REINDEX_KEY · reindexCredentialSearchTextOnce(storage, config)
 * @usage await reindexCredentialSearchTextOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — Stores on the version read, and pages by key (security review portion 77).
 *   2026-12-25 — The records are read in pages by the last row read (security review portion 59, F-bc9dc1a667).
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { isIndexedCredentialKey } from '../../storage/search-text.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { storeAgain } from '../record-cas.js';

/** The record under `system@<nodeId>` that says the step has run. */
export const CREDENTIAL_SEARCH_REINDEX_KEY = 'migrations.secaudit2026oct26.credential-search-reindex';

/** The prefixes every credential key starts with (storage/search-text.ts isIndexedCredentialKey). */
const PREFIXES = ['openrouter.apikey', 'decide.apikey', 'commerce.psp', 'ai.apikey.'];

/** How many records one read takes. */
const PAGE = 500;

/**
 * Store every credential record again, so its search text is rebuilt without its value, and record
 * the run. Throws when a write fails, and then leaves no record, so the next start tries again.
 * @returns how many records were written again, or null on a node that ran the step before
 */
export async function reindexCredentialSearchTextOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<number | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, CREDENTIAL_SEARCH_REINDEX_KEY);
  if (!claim) return null;
  try {
    let written = 0;
    for (const prefix of PREFIXES) {
      // Paged by key: a record removed meanwhile moves no other one out of the read.
      const { items } = await listAllMemoryPages(storage, { prefix, archived: 'include', excludeVersionRows: true }, PAGE);
      for (const rec of items) if (isIndexedCredentialKey(rec.key) && await storeAgain(storage, rec)) written++;
    }
    await claim.finish({ at: new Date().toISOString(), written });
    if (written) logger.info(`Rebuilt the search text of ${written} credential record(s) without their value`);
    return written;
  } catch (err) {
    await claim.release();
    throw err;
  }
}
