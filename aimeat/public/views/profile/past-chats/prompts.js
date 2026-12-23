/**
 * @file public/views/profile/past-chats/prompts.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The prompts of the Past conversations page, written in English for any AI to read.
 *   buildPastPrompt is for an AI that is connected here: it names the skill, which has the way of
 *   working, so a correction to the skill reaches the copies people already took. buildPastPastePrompt
 *   is for an AI that cannot connect: it carries everything itself, and its answer is pasted back
 *   (material.js parseFindings reads it).
 * @structure buildPastPrompt(origin, owner, { material }) · buildPastPastePrompt()
 * @usage buildPastPrompt(window.location.origin, session.owner, { material: true })
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */

/**
 * @param {string} origin
 * @param {string} owner
 * @param {{ material?: boolean }} [opts] material: the page has kept the conversations the person chose.
 */
export function buildPastPrompt(origin, owner, { material = false } = {}) {
  return [
    'Talk to me in the language I use with you.',
    `Use my connected AIMEAT at ${origin}. My account is ${owner}. If its tools are not in your visible tool list, search your tools and connectors for "aimeat" and load them.`,
    'Find what I left unfinished in my past conversations with AI, and finish one thing with me today. Load the skill aimeat-past-conversations first (aimeat_skill_get) and follow it.',
    material
      ? 'I have chosen the conversations: they are in my own memory under the prefix "past-chats.material." (aimeat_memory_list and aimeat_memory_read, owner_scope true). Read those.'
      : 'Look through our past conversations with your own search of past conversations. Ask me first how far back to look. If you have no such search, say so and give me the address in the next line.',
    `The page for this is ${origin}/v1/profile?tab=past-chats.`,
  ].join('\n\n');
}

/** For an AI that cannot connect: it uses no tool, and its answer comes back through the paste box. */
export function buildPastPastePrompt() {
  return [
    'Talk to me in the language I use with you.',
    'Look through our past conversations from the last three months, as far as you can see them. If you cannot see past conversations, say so and ask me to tell you in my own words what I have been working on with AI lately.',
    'Find at most five things I started and did not finish, and at most three jobs I do again and again. Leave out health, relationships and other private matters, and never include a password, a key or an account number. Show me the list, let me correct it, and then finish the easiest of them with me right away.',
    'After that, give me the list once more as JSON in one code block and nothing after it, in my language, in exactly this form:',
    '{"open":[{"title":"what it is, in a few words","left":"where it was left","next":"the next step, with the person\'s name when it needs somebody else"}],"repeats":[{"title":"what I do again and again","how_often":"how often","next":"what could be done for me"}]}',
    'Leave out what we finished today. I will paste your answer into my AIMEAT.',
  ].join('\n\n');
}
