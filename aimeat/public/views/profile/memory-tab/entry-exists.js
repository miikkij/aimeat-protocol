/**
 * @file views/profile/memory-tab/entry-exists.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A new memory entry whose name is taken. The write says the entry must not exist yet, so a
 *   text already stored under that name is not replaced without a word; the form stays open with the
 *   typed text and offers two choices, each with what it does: open the stored entry, or replace it.
 *   Used by the Memory page's "+ New entry" and by an agent's stored keys (agents/tab-data-access.js).
 * @structure
 *   - createEntry(entry, version) — null when stored, else the version of the entry that is there
 *   - EntryExists({ name, tagged, onOpen, onReplace }) — the two choices
 * @usage
 *   const there = await createEntry({ key, value, visibility, tags, agent });
 *   if (there !== null) …show html`<${EntryExists} name=${key} onOpen=${…} onReplace=${() => createEntry(entry, there)} />`
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { h } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { refusalCode } from '/js/refusal-words.js';
import { createMemory } from '/js/services/memory.js';
import { Action } from '/components/Action.js';
import { ErrorNote } from '/components/ErrorNote.js';
import { Hint } from '/components/Hint.js';
import { Stack } from '/components/Layout.js';

const html = htm.bind(h);

/**
 * Store a new entry, or replace the one at `version`. Any refusal but a taken name is thrown.
 * @param {{ key: string, value: any, visibility: string, tags?: any, agent?: string }} entry `agent`: the
 *   agent whose memory the entry goes to (the owner's session only); the owner's own without it
 * @param {number} [version] the version it replaces; 0 = nothing may be stored under the name yet
 * @returns {Promise<number|null>} null when stored, else the version of the entry that is there now
 */
export async function createEntry(entry, version = 0) {
  try {
    await createMemory(entry.key, entry.value, entry.visibility, entry.tags, undefined, entry.agent, version);
    return null;
  } catch (err) {
    if (refusalCode(err) !== 'VERSION_CONFLICT') throw err;
    const there = err.response?.error?.details?.currentVersion ?? 0;
    // Deleted between the question and the answer: the name is free again.
    return !there && version ? createEntry(entry, 0) : there;
  }
}

/**
 * @param {{ name: string, tagged?: boolean, onOpen: () => void, onReplace: () => void }} props `tagged`: the
 *   form has a tags field, so the words say what happens to the tags too
 */
export function EntryExists({ name, tagged = false, onOpen, onReplace }) {
  const box = useRef(/** @type {HTMLElement | null} */ (null));
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest' }); }, []);   // it stands under a long form
  return html`<div ref=${box}><${ErrorNote} text=${t('profile.memory.exists.title', { key: name })}>
    <${Stack} gap="medium">
      <div>
        <${Action} small onClick=${onOpen}>${t('profile.memory.exists.open')}<//>
        <${Hint}>${t('profile.memory.exists.openDoes')}<//>
      </div>
      <div>
        <${Action} small tone="danger" onClick=${onReplace}>${t('profile.memory.exists.replace')}<//>
        <${Hint}>${t('profile.memory.exists.replaceDoes')}${tagged ? ` ${t('profile.memory.exists.replaceTags')}` : ''}<//>
      </div>
    <//>
  <//></div>`;
}
