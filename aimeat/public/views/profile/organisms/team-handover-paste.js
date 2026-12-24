/**
 * @file public/views/profile/organisms/team-handover-paste.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answer of an AI with no connection to this node, read into the form that sends work to
 *   another team: a TITLE line, a TEXT that runs over several lines, REF lines, and one numbered line per
 *   term, "2: met | what it rests on". Text outside the tags is left out. Pure, so it is tested in Node.
 * @structure parseWorkAnswer
 * @usage const got = parseWorkAnswer(pasted, terms); // { title, text, refs, checks: { [termId]: { state, basis } } }
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
const STATES = { met: 'met', missing: 'missing', not_needed: 'not_needed', 'not needed': 'not_needed' };

/**
 * @param {string} answer
 * @param {{ id: string }[]} terms
 */
export function parseWorkAnswer(answer, terms) {
  const out = { title: '', text: '', refs: [], checks: {} };
  const text = [];
  let inText = false;
  for (const raw of String(answer ?? '').split(/\r?\n/)) {
    // A chat often makes a list or bold of the tags.
    const line = raw.replace(/^\s*(?:[-*]\s+)?\*{0,2}(TITLE|TEXT|REF|\d{1,2})\*{0,2}\s*:\s*\*{0,2}/i, '$1:');
    const tag = /^(TITLE|TEXT|REF|\d{1,2}):\s*(.*)$/i.exec(line);
    const check = tag && /^\d/.test(tag[1]) ? /^(met|missing|not[_ ]needed)\s*\|\s*(.*)$/i.exec(tag[2]) : null;
    const word = tag?.[1].toUpperCase();
    if (word === 'TITLE') { out.title = tag[2].trim(); inText = false; }
    else if (word === 'TEXT') { inText = true; if (tag[2]) text.push(tag[2]); }
    else if (word === 'REF') { inText = false; if (tag[2].trim()) out.refs.push(tag[2].trim()); }
    else if (check) {
      inText = false;
      const term = terms[Number(tag[1]) - 1];
      if (term) out.checks[term.id] = { state: STATES[check[1].toLowerCase()], basis: check[2].trim() };
    } else if (inText) text.push(raw);
  }
  out.text = text.join('\n').trim();
  return out;
}
