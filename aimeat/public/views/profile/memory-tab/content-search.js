/**
 * @file views/profile/memory-tab/content-search.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Memory page's content search (server-side: key, value and tags), and which answer
 *   may go on the page. A search is one object: its words, its key prefix and the agent whose memory is
 *   searched. Another search, or another agent, is another object, so an answer that arrives late is
 *   known by its object and dropped. The rows of one agent's memory were put on the page of the agent
 *   picked after it, with their values.
 * @structure
 *   - useContentSearch({ selectedAgent, keepValues, showToast }) — the state the views draw, and
 *     runServerSearch(query, prefix), searchAgain(), searchIn(agent), clearServerSearch()
 * @usage
 *   const search = useContentSearch({ selectedAgent, keepValues: (rows) => keepValues(rows), showToast });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the search of memory-tab.js, with late answers dropped.
 */
import { useState, useRef } from 'preact/hooks';
import * as memoryService from '/js/services/memory.js';
import { swallowed } from '/js/swallowed.js';
import { t } from '/js/i18n.js';

/**
 * @param {{ selectedAgent: string, keepValues: (rows: any[]) => void, showToast: (msg: string, isError?: boolean) => void }} page
 */
export function useContentSearch({ selectedAgent, keepValues, showToast }) {
  const [searchInput, setSearchInput] = useState('');
  const [searchResults, setSearchResults] = useState(null);        // null = not searching; array = results
  const [searchScopePrefix, setSearchScopePrefix] = useState('');  // optional namespace/group scope
  const [searchLoading, setSearchLoading] = useState(false);
  // The search on the page: { q, prefix, agent, asked, shown }. `asked` numbers its reads, and `shown`
  // is the read whose rows are on the page.
  const searched = useRef(null);

  /** One read of a search. Its rows go on the page only while it is the search there, and never over a later read's. */
  async function readSearch(search) {
    const turn = ++search.asked;
    try {
      const list = await memoryService.searchMemory(search.q, search.agent || undefined, search.prefix);
      if (searched.current !== search || turn < search.shown) return;
      search.shown = turn;
      setSearchResults(list);
      // Search results carry their values: kept, so opening a result shows its value at once.
      keepValues(list);
    } finally { if (searched.current === search) setSearchLoading(false); }
  }

  /** Search the content (key + value + tags), optionally scoped to a namespace/group prefix. */
  async function runServerSearch(query, prefix) {
    const q = (query ?? searchInput).trim();
    setSearchScopePrefix(prefix || '');
    const search = q ? { q, prefix: prefix || undefined, agent: selectedAgent, asked: 0, shown: 0 } : null;
    searched.current = search;
    setSearchLoading(!!search);
    if (!search) { setSearchResults(null); return; }
    try { await readSearch(search); } catch (e) {
      if (searched.current !== search) return;
      showToast(e.message || t('profile.error'), true);
      if (!search.shown) setSearchResults([]);
    }
  }

  /** The search on the page again after a change: its rows carry the versions a write names. */
  async function searchAgain() {
    if (!searched.current) return;
    try { await readSearch(searched.current); } catch (err) { swallowed('memory-tab: searchAgain', err); }
  }

  /** Another agent's memory is picked: no result stays, and searchAgain makes the same search there. */
  function searchIn(agent) {
    setSearchResults(null);
    if (searched.current) searched.current = { ...searched.current, agent, asked: 0, shown: 0 };
  }

  function clearServerSearch() {
    searched.current = null;
    setSearchLoading(false);
    setSearchInput('');
    setSearchResults(null);
    setSearchScopePrefix('');
  }

  return {
    searchInput, setSearchInput, searchResults, searchScopePrefix, setSearchScopePrefix, searchLoading,
    runServerSearch, searchAgain, searchIn, clearServerSearch,
  };
}
