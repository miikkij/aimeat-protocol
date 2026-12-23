/**
 * @file test/unit/ready-lanes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The lane count of pnpm ready's sweep follows the machine and, on PostgreSQL, the
 *   server's connection limit (scripts/lib/ready-lanes.ts).
 * @version-history
 *   v1.2.0 — 2026-12-23 — At most 6 lanes.
 *   v1.1.0 — 2026-11-24 — The numbers measured on 12 lanes (22 a lane, 120 beside), and the limit the
 *     note asks for is held above the measured peak.
 *   v1.0.0 — 2026-11-23 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { postgresLaneNote, postgresLanes, sweepLanes } from '../../scripts/lib/ready-lanes.js';

describe('sweepLanes', () => {
    it('takes one lane per 2.6 logical cores, from 4 to 6', () => {
        expect(sweepLanes(32, undefined)).toBe(6);
        expect(sweepLanes(14, undefined)).toBe(5);
        expect(sweepLanes(8, undefined)).toBe(4);
        expect(sweepLanes(2, undefined)).toBe(4);
        expect(sweepLanes(128, undefined)).toBe(6);
    });

    it('takes the number set by hand when it is one the runner accepts', () => {
        expect(sweepLanes(32, '8')).toBe(8);
        expect(sweepLanes(32, '16')).toBe(16);
        expect(sweepLanes(32, '17')).toBe(6);
        expect(sweepLanes(32, '0')).toBe(6);
        expect(sweepLanes(32, 'many')).toBe(6);
        expect(sweepLanes(32, '')).toBe(6);
    });
});

describe('postgresLanes', () => {
    it('stays at the package script\'s 4 on a server with the default limit of 100', () => {
        expect(postgresLanes(12, 100)).toBe(4);
    });

    it('takes as many lanes as the connection limit carries, 22 connections each and 120 kept back', () => {
        expect(postgresLanes(12, 200)).toBe(4);
        expect(postgresLanes(12, 250)).toBe(5);
        expect(postgresLanes(12, 300)).toBe(8);
        expect(postgresLanes(12, 383)).toBe(11);
        expect(postgresLanes(12, 384)).toBe(12);
        expect(postgresLanes(12, 500)).toBe(12);
        expect(postgresLanes(12, 1000)).toBe(12);
    });

    it('keeps more than the measured peak of a sweep under the limit it asks for', () => {
        // Measured on 2026-11-24 (ready-lanes.ts, MEASURED): the k busiest lanes of one second.
        const measured: Record<number, number> = { 1: 65, 4: 133, 8: 213, 12: 232 };
        for (const [lanes, peak] of Object.entries(measured)) {
            const asked = Number(/max_connections = (\d+)/.exec(postgresLaneNote(Number(lanes), 0, 100) ?? '')?.[1]);
            expect(asked).toBeGreaterThan(peak);
        }
    });

    it('runs 4 lanes when the limit could not be read', () => {
        expect(postgresLanes(12, null)).toBe(4);
        expect(postgresLanes(12, Number.NaN)).toBe(4);
    });

    it('never raises a lane count already at or under 4', () => {
        expect(postgresLanes(4, 1000)).toBe(4);
        expect(postgresLanes(2, 100)).toBe(2);
    });
});

describe('postgresLaneNote', () => {
    it('names the limit and the value that carries the machine\'s lanes when the server holds them back', () => {
        const note = postgresLaneNote(12, 4, 100);
        expect(note).toContain('PostgreSQL runs on 4 lanes, not the 12 this machine carries');
        expect(note).toContain('the server allows 100 connections');
        expect(note).toContain('max_connections = 384');
        expect(postgresLanes(12, 384)).toBe(12);
    });

    it('says the limit could not be read, and nothing when no lane is held back', () => {
        expect(postgresLaneNote(12, 4, null)).toContain('its connection limit could not be read');
        expect(postgresLaneNote(12, 12, 500)).toBeNull();
        expect(postgresLaneNote(4, 4, 100)).toBeNull();
    });
});
