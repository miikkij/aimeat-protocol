/**
 * @file living/account.js
 * @description WHOSE READINGS ARE ON THE SCREEN. A source reads as the signed-in account: its own
 *   memory key, or an address through its own hooks. When another account signs in on the same open
 *   page, or the account signs out, those readings belong to somebody who is no longer here. This
 *   file puts each source back to the value the record carries, asks the rest of the document to
 *   forget what it had under way, and reads again as whoever is signed in now.
 *
 *   ONLY WHAT THE DOCUMENT READ ITSELF. A value a person typed and the record that the app handed over
 *   stay: they are the app's to keep or replace.
 *
 *   IT DELIVERS NOTHING. An emptied reading can move a machine, and that move is not news to anybody,
 *   so the changes are drawn and never handed to the triggers.
 * @structure followAccount(spec) → stop()
 * @usage const stop = followAccount({ doc, graph, announce, forget, read });
 * @version-history
 *   v0.8.2 — 2026-12-25 — Initial (security review portion 57).
 */
import { onPersonChange } from '../_core/account-change.js';

/**
 * Follow the account for one mounted document.
 * @param {{ doc: any, graph: any, announce: (changed: string[]) => void, forget: () => string[],
 *   read: () => void }} spec  `forget` drops what is under way and answers the ids it emptied, `read`
 *   reads the sources again
 * @returns {() => void} stop
 */
export function followAccount(spec) {
  const nodes = ((spec.doc || {}).model || {}).nodes || {};
  return onPersonChange(function (next, left) {
    // A guest read nothing of anybody's, so there is nothing to put back.
    if (left) {
      const changed = [];
      const note = function (out) { for (const id of out.changed) if (changed.indexOf(id) < 0) changed.push(id); };
      for (const id of Object.keys(nodes)) {
        const node = nodes[id] || {};
        if (String(node.type) !== 'source' || !(node.key || node.url)) continue;
        note(spec.graph.set(id, node.value == null ? null : node.value));
        if (node.url) note(spec.graph.setField(id, 'stale', ''));
      }
      note({ changed: spec.forget() });
      spec.announce(changed);
    }
    spec.read();
  });
}
