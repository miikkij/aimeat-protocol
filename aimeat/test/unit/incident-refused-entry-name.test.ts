/**
 * @file test/unit/incident-refused-entry-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name of a refused archive entry, which the person chose, in the incident of the
 *   refusal: an account erasure takes it out with their file (F-b62b4dcc14), a long one is cut before it
 *   is stored, and the renamer reads a text of that length in linear time (F-ddc5b42ad9). The usage
 *   cases: the node's own words about the refusal stay, another person's incident is not touched, and the
 *   members a write role incident lists are still renamed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-refused-entry-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72).
 */
import { describe, it, expect } from 'vitest';
import { ZipArchive } from 'archiver';
import { twoProviders, people, NODE } from './erasure-test-kit.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { renamer } from '../../src/services/incident-record/person-names.js';
import { safeUnzip, ZipSecurityError, BACKUP_ZIP_LIMITS } from '../../src/services/compression/safe-zip.js';
import { recordSecurityIncident, findSecurityIncident, type SecurityIncidentValue } from '../../src/services/security-incident.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const { storageOf } = twoProviders(['sqlite']);
const config = { nodeId: NODE } as AimeatConfig;
const valueOf = async (s: Storage, id: string) => (await findSecurityIncident(s, config, id))?.value as SecurityIncidentValue;
const ENTRY = 'letters/to-doctor-carol-about-my-back.txt';
const DETAIL = `Unexpected entry for this format: ${ENTRY}`;

/** The refusal of an archive whose one entry has this name. */
async function refusalOf(name: string): Promise<ZipSecurityError> {
  const zip = new ZipArchive({ zlib: { level: 6 } });
  const chunks: Buffer[] = [];
  const built = new Promise<Buffer>((resolve, reject) => {
    zip.on('data', (c: Buffer) => chunks.push(c));
    zip.on('end', () => resolve(Buffer.concat(chunks)));
    zip.on('error', reject);
  });
  zip.append('x', { name });
  void zip.finalize();
  const data = await built;
  return safeUnzip(data, { ...BACKUP_ZIP_LIMITS, allowName: () => false }).then(
    () => { throw new Error('the archive was not refused'); },
    (e: unknown) => { if (e instanceof ZipSecurityError) return e; throw e; },
  );
}

describe('the entry name of a refused archive', () => {
  it('leaves the incident with the account that uploaded it, file kept or not', async () => {
    const s = storageOf('sqlite');
    const p = await people(s);
    const refused = (actorGhii: string, actorName: string, blob?: Buffer) =>
      recordSecurityIncident(s, config, { type: 'zip_import', code: 'BAD_FORMAT', actorGhii, actorName, detail: DETAIL, source: 'organism_import', blob });
    const withFile = await refused(p.aliceGhii, p.alice, Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]));
    const byAgent = await refused(p.star, p.alice);
    const bobs = await refused(p.bobGhii, p.bob);
    const before = await valueOf(s, bobs.id);

    await eraseOwner(s, NODE, p.alice, config);

    for (const id of [withFile.id, byAgent.id]) {
      const kept = await valueOf(s, id);
      expect(kept).toMatchObject({ type: 'zip_import', code: 'BAD_FORMAT', source: 'organism_import' });
      expect(JSON.stringify(kept)).not.toContain('doctor-carol');
      // The operator still reads what the incident is.
      expect(kept.detail).toContain('BAD_FORMAT');
    }
    expect(await valueOf(s, bobs.id)).toEqual(before);
  });

  it('is cut in the message, and the error still carries the whole name', async () => {
    const long = `${'a'.repeat(5000)}.txt`;
    const e = await refusalOf(long);
    expect(e.code).toBe('BAD_FORMAT');
    expect(e.message.length).toBeLessThan(400);
    expect(e.entry).toBe(long);
    // An ordinary name is in the message whole.
    expect((await refusalOf(ENTRY)).message).toBe(DETAIL);
  });
});

describe('the renamer on a text a member wrote', () => {
  const rename = renamer({ name: 'abc', ghii: `abc@${NODE}` }, 'erased:x');
  const incident = (over: Partial<SecurityIncidentValue>) => ({
    id: 'i', type: 'other', code: 'C', actor: `bob@${NODE}`, actor_name: 'bob', detail: '', source: '', quarantine_key: null,
    size_bytes: 0, status: 'open', createdAt: '2026-12-01T00:00:00.000Z', ...over,
  } as SecurityIncidentValue);

  it('takes time in proportion to the length of the text', () => {
    // No clock is read: the texts are so long that reading them in the square of their length takes
    // minutes, past the limit of this test, and reading them once takes milliseconds on a busy machine too.
    // The pattern it replaced took 1.9 seconds on 13 000 accounts, and 200 000 are 15 times as many.
    const many = 200_000;
    const list = 'abc, '.repeat(many);
    const sentence = `write it, and ${'abc, '.repeat(many)}bob wrote there as members`;
    expect(rename.incident(incident({ detail: `write it, and ${list}` })).detail).toBe(`write it, and ${list}`);
    expect(rename.incident(incident({ detail: list })).detail).toBe(list);
    expect(rename.incident(incident({ detail: sentence })).detail).toBe(sentence.replaceAll('abc', 'erased:x'));
    const halves = 'write it, and wrote there as members'.repeat(many / 10);
    expect(rename.incident(incident({ detail: halves })).detail).toBe(halves);
    expect(rename.incident(incident({ params: { writers: `${list}bob` } })).params).toEqual({ writers: `${'erased:x, '.repeat(many)}bob` });
  }, 120_000);

  it('usage: the members a sentence or a list names are renamed at every place in it', () => {
    const say = (detail: string) => rename.incident(incident({ detail })).detail;
    const around = (list: string) => `lets organism admins write it, and ${list} wrote there as members; more text`;
    for (const [list, next] of [
      ['abc', 'erased:x'], ['abc, bob', 'erased:x, bob'], ['bob, abc', 'bob, erased:x'], ['bob, abc, carol and 2 more', 'bob, erased:x, carol and 2 more'],
      ['bob, abc and 3 more', 'bob, erased:x and 3 more'], ['abcd, x-abc', 'abcd, x-abc'],
    ]) expect(say(around(list))).toBe(around(next));
    // Two such sentences in one text, and one that is no list of members.
    expect(say(`${around('abc')} ${around('bob, abc')}`)).toBe(`${around('erased:x')} ${around('bob, erased:x')}`);
    expect(say('write it, and tell abc that carol wrote there as members')).toBe('write it, and tell abc that carol wrote there as members');
    expect(say('abc, bob')).toBe('abc, bob');
    const writers = (v: string) => rename.incident(incident({ params: { writers: v } })).params!.writers;
    expect(writers('bob, abc and 2 more')).toBe('bob, erased:x and 2 more');
    expect(writers('abc')).toBe('erased:x');
    expect(writers('bob, abcd')).toBe('bob, abcd');
  });
});
