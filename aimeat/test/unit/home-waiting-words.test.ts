/**
 * @file test/unit/home-waiting-words.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description public/views/shared/waiting-band.js wordsOf: the sentence a row of "Waiting for you" says.
 *   Who asks is said as what it is (an agent of the person, an app), an agent that came with an app is
 *   said to come with it rather than proposed by the person to themself, and a publish request says
 *   what it would publish in words, never the kind's code word. Read with the English fallbacks.
 * @version-history
 *   v1.1.0 — 2026-12-26 — A proposal that names a rhythm says it on its row.
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-13 — Initial (sold places' walk 2026-12-13: "concierge pyytää lupaa julkaista:
 *     chat.commands / memory", "<owner> ehdottaa agenttia").
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { wordsOf } from '../../public/views/shared/waiting-band.js';

describe('wordsOf: agent proposals', () => {
    it('says an agent that came with an app came with it, without the app named twice', () => {
        const w = wordsOf({ kind: 'agent_proposal', from: 'FAMILY MEMORIES', from_kind: 'app', subject: 'story-collector (FAMILY MEMORIES)', detail: 'Interviews the elders.' });
        expect(w.name).toBe('An agent came with the app FAMILY MEMORIES: story-collector');
        expect(w.desc).toBe('Interviews the elders.');
    });

    it('names an agent of the person as their agent', () => {
        expect(wordsOf({ kind: 'agent_proposal', from: 'Claude', from_kind: 'agent', subject: 'Morning digest' }).name)
            .toBe('Your agent Claude proposes an agent: Morning digest');
    });

    it('says when the agent would work, because approving starts it on that clock', () => {
        const row = { kind: 'agent_proposal', from: 'Claude', from_kind: 'agent', subject: 'Morning digest', detail: 'Reads the orders.' };
        // The rhythm's own words come from cron-words.js; with no locale loaded they read as their key.
        expect(wordsOf({ ...row, schedule: '0 7 * * 1-5' }).desc)
            .toBe('Reads the orders. · On a schedule, profile.scheduler.words.weekdaysAt');
        expect(wordsOf(row).desc).toBe('Reads the orders.');
    });

    it('names nobody when the person proposed it in their own session', () => {
        expect(wordsOf({ kind: 'agent_proposal', subject: 'Morning digest' }).name).toBe('Proposed agent: Morning digest');
    });
});

describe('wordsOf: publish requests', () => {
    it('says what a record request publishes and that anyone can read it, without the kind word', () => {
        const w = wordsOf({ kind: 'publish_request', from: 'Concierge', from_kind: 'agent', subject: 'chat.commands', detail: 'memory' });
        expect(w.name).toBe('Your agent Concierge asks your permission to publish a record');
        expect(w.desc).toBe('chat.commands. Anyone can read it once it is public.');
        expect(`${w.name} ${w.desc}`).not.toMatch(/\bmemory\b/);
    });

    it('says an app asks, for an app grant', () => {
        expect(wordsOf({ kind: 'publish_request', from: 'quiz', from_kind: 'app', subject: 'scores.csv', detail: 'file' }).name)
            .toBe('The app quiz asks your permission to publish a file');
    });

    it('reads a request that makes nothing public as a permission, not as publishing', () => {
        const w = wordsOf({ kind: 'publish_request', from: 'Helper', from_kind: 'agent', subject: 'the model for the crew', detail: 'crew-model' });
        expect(w.name).toBe('Your agent Helper asks for your permission: the model for the crew');
        expect(w.desc).toBe('');
    });

    it('keeps the general sentence for a kind it has no word for, and still leaves the kind word out', () => {
        const w = wordsOf({ kind: 'publish_request', from: 'Bob Builder', from_kind: 'person', subject: 'Plan desk', detail: 'organism' });
        expect(w.name).toBe('Bob Builder asks to make public: Plan desk');
        expect(w.desc).toBe('');
    });
});
