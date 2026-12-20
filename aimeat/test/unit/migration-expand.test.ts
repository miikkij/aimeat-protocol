/**
 * @file test/unit/migration-expand.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description scripts/check-migration-expand.ts: a Postgres migration from RULE_FROM on only expands
 *   the schema, so the previous release's code keeps working while both versions serve on one database
 *   during a deploy (wish-node-prerequisites-for-a-deploy-of-aimeat-io-without-a-gap). The refusals are
 *   the five earlier files that would have broken the code before them (0018, 0033, 0046, 0055, 0155),
 *   read as if they were new; the designed uses are the expansions every migration makes, a table and
 *   its constraints created in the same file, and a contraction in a file that names its reason.
 * @usage cd aimeat && pnpm exec vitest run test/unit/migration-expand.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expandFindings, stripSql, RULE_FROM } from '../../scripts/check-migration-expand.js';

const DIR = path.resolve(__dirname, '../../src/storage/providers/postgres-kysely/migrations');
const NEW = `${RULE_FROM}_example.sql`;
const reasons = (sql: string) => expandFindings(NEW, sql).map(f => f.why);

describe('a new migration only expands the schema', () => {
    it('the earlier files that would have broken the code before them are each refused, read as new', () => {
        for (const n of ['0018', '0033', '0046', '0055', '0155']) {
            const file = readdirSync(DIR).find(f => f.startsWith(`${n}_`))!;
            const found = expandFindings(`${RULE_FROM}_${file.slice(5)}`, readFileSync(path.join(DIR, file), 'utf-8'));
            expect(found.length, file).toBeGreaterThan(0);
        }
    });

    it('the files on main before the rule are left as they are, and every file from the rule on passes', () => {
        for (const file of readdirSync(DIR).filter(f => f.endsWith('.sql'))) {
            expect(expandFindings(file, readFileSync(path.join(DIR, file), 'utf-8')), file).toEqual([]);
        }
    });

    it('refuses each contraction, with its reason', () => {
        expect(reasons('DROP TABLE old_things;')).toHaveLength(1);
        expect(reasons('ALTER TABLE agents DROP COLUMN legacy;')[0]).toMatch(/drops a column/);
        expect(reasons('ALTER TABLE agents RENAME COLUMN a TO b;')[0]).toMatch(/renames/);
        expect(reasons('ALTER TABLE agents RENAME TO bots;')[0]).toMatch(/renames/);
        expect(reasons('ALTER TABLE agents ALTER COLUMN owner SET NOT NULL;')[0]).toMatch(/NOT NULL/);
        expect(reasons('ALTER TABLE agents ALTER COLUMN score TYPE bigint;')[0]).toMatch(/type/);
        expect(reasons('ALTER TABLE agents ALTER COLUMN score DROP DEFAULT;')[0]).toMatch(/default/);
        expect(reasons('ALTER TABLE agents ADD COLUMN tier text NOT NULL;')[0]).toMatch(/without a default/);
        expect(reasons('ALTER TABLE agents ADD CONSTRAINT agents_pk PRIMARY KEY (gaii);')[0]).toMatch(/constraint/);
        expect(reasons('ALTER TABLE agents DROP CONSTRAINT agents_pk;')[0]).toMatch(/constraint/);
        expect(reasons('CREATE UNIQUE INDEX agents_name ON agents (name);')[0]).toMatch(/unique index/);
        expect(reasons('DROP INDEX IF EXISTS agents_name;')[0]).toMatch(/index/);
    });

    it('use kept: the expansions pass', () => {
        expect(reasons([
            'CREATE TABLE IF NOT EXISTS work_items (id text PRIMARY KEY, owner text NOT NULL, UNIQUE (owner, id));',
            'CREATE UNIQUE INDEX work_items_owner ON work_items (owner);',
            'ALTER TABLE work_items ADD CONSTRAINT work_items_owner_check CHECK (owner <> \'\');',
            'ALTER TABLE agents ADD COLUMN IF NOT EXISTS tier text;',
            'ALTER TABLE agents ADD COLUMN tier2 text NOT NULL DEFAULT \'basic\';',
            'CREATE INDEX IF NOT EXISTS agents_tier ON agents (tier);',
        ].join('\n'))).toEqual([]);
    });

    it('a comment, a quoted text or a function body that names a contraction is not one', () => {
        expect(reasons('-- we never DROP TABLE here\nCOMMENT ON TABLE agents IS \'do not DROP COLUMN\';')).toEqual([]);
        expect(reasons('CREATE OR REPLACE FUNCTION f() RETURNS void AS $$ BEGIN DROP TABLE x; END $$ LANGUAGE plpgsql;')).toEqual([]);
        expect(stripSql('a /* DROP TABLE x */ b').includes('DROP')).toBe(false);
    });

    it('a contraction one release later passes in a file that says which release stopped using it', () => {
        const sql = '-- contract: 0172 stopped reading agents.legacy; this release no longer names it\nALTER TABLE agents DROP COLUMN legacy;';
        expect(reasons(sql)).toEqual([]);
        expect(reasons('-- contract: later\nALTER TABLE agents DROP COLUMN legacy;')).toHaveLength(1);
    });

    it('names the line a contraction starts on', () => {
        const found = expandFindings(NEW, 'ALTER TABLE a ADD COLUMN x text;\n\nALTER TABLE a\n  DROP COLUMN y;');
        expect(found.map(f => f.line)).toEqual([3]);
    });
});
