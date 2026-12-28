/**
 * @file public/views/profile/organisms/import-notes.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an import of a workspace or of a whole shared place did with the permission to use AI
 *   and with the classifications, in a dialog the person closes. It reads the answer's `carried`, one entry
 *   per place, and words it in the reader's language; the answer's `considerations` say the same in English
 *   for an AI. The page shows it only when the answer has `carried`.
 * @structure ImportNotes
 * @usage <${ImportNotes} title=${t('organisms.imported')} carried=${carried} onOpen=${openIt} onClose=${close} />
 * @version-history
 *   v1.0.0 -- 2026-12-28 -- Initial (security review portion 88).
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { date } from '/js/format.js';
import { Modal } from '/components/Modal.js';
import { Box } from '/components/Box.js';
import { Note } from '/components/Note.js';
import { Loud } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import { permissionWords } from '/views/profile/organisms/ai-permission.js';

const html = htm.bind(h);
const w = (key, vars) => t(`organisms.importNotes.${key}`, vars);

/** A rule in words: which AI may have the material, who gave the permission and its last day. */
const ruleWords = (rule) => [
  permissionWords(rule),
  rule.given_by ? t('organisms.aiPermission.givenBy', { who: rule.given_by }) : null,
  rule.until && !rule.ended ? t('organisms.aiPermission.until', { date: date(rule.until) }) : null,
].filter(Boolean).join(' ');

/** The lines about the permission: what happened, the rule, what holds here and whom to ask. */
function permissionLines({ state, rule, here, ask }) {
  const came = state === 'set' || state === 'narrowed';
  return [
    w(`permission.${state}`),
    came ? ruleWords(rule) : w('inBackup', { rule: ruleWords(rule) }),
    came ? null : here ? w('here', { rule: ruleWords(here) }) : w('hereFree'),
    ask?.length ? w('ask', { who: ask.join(', ') }) : null,
  ];
}

const labelLines = ({ items, workspace }) => [items ? w('items', { n: items }) : null, workspace ? w('workspaceToo') : null, w('labels')];

/** The dialog. `onOpen` opens the imported place; `onClose` stays on the list. */
export function ImportNotes({ title, carried, onOpen, onClose }) {
  return html`
    <${Modal} open=${true} onClose=${onClose} size="md" title=${title}
      footer=${html`<${Loud} control onClick=${onOpen}>${t('organisms.open')}<//>`}>
      <${Stack}>
        ${carried.map((c) => html`
          <${Box} key=${c.ws ?? ''} tone="row" name=${c.name}>
            ${[...(c.permission ? permissionLines(c.permission) : []), ...(c.labels ? labelLines(c.labels) : [])]
              .filter(Boolean).map((line, i) => html`<${Note} key=${i}>${line}<//>`)}
          <//>`)}
      <//>
    <//>`;
}
