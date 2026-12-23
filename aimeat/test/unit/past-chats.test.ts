/**
 * @file test/unit/past-chats.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The browser modules of the Past conversations page (public/views/profile/past-chats/):
 *   the file a person downloaded from ChatGPT, Claude or Copilot is read into conversations, as a ZIP
 *   written by an independent library and as the file inside it; a file that cannot be read says why;
 *   the records kept for the AI stay inside their size and number; and an answer pasted back from an AI
 *   that cannot connect becomes open items.
 * @usage cd aimeat && pnpm exec vitest run test/unit/past-chats.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { ZipArchive } from 'archiver';
// @ts-expect-error a browser module under public/ with no declaration file
import { readExport, parseConversations, csvRows, ReadError, CLIP } from '../../public/views/profile/past-chats/parse.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { since, materialParts, parseFindings, MATERIAL_PREFIX } from '../../public/views/profile/past-chats/material.js';

interface Conversation { title: string; last: string; turns: number; asked: string; said: string; answered: string }

const DAY = 86_400;
const noon = Date.parse('2026-12-01T12:00:00Z') / 1000;

/** One ChatGPT conversation as its export writes it: a tree, with a branch the person left. */
const chatGpt = (title: string, at: number) => ({
  title, create_time: at - 60, update_time: at, current_node: 'd',
  mapping: {
    root: { id: 'root', message: null, parent: null, children: ['s'] },
    s: { id: 's', parent: 'root', message: { author: { role: 'system' }, content: { content_type: 'text', parts: ['system words'] } } },
    a: { id: 'a', parent: 's', message: { author: { role: 'user' }, content: { content_type: 'text', parts: ['Compare these three roof quotes'] } } },
    left: { id: 'left', parent: 'a', message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['an answer the person asked again'] } } },
    b: { id: 'b', parent: 'a', message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['Two are here, the third is missing'] } } },
    c: { id: 'c', parent: 'b', message: { author: { role: 'user' }, content: { content_type: 'multimodal_text', parts: [{ asset_pointer: 'file' }, 'I will ask Bob for it'] } } },
    d: { id: 'd', parent: 'c', message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['Good, then we compare all three'] } } },
  },
});
const claude = (name: string, at: string) => ({
  uuid: name, name, created_at: at, updated_at: at,
  chat_messages: [
    { sender: 'human', text: '', content: [{ type: 'text', text: 'Draft the letter to the housing company' }], created_at: at },
    { sender: 'assistant', text: 'Here is a draft', created_at: at },
  ],
});

function zipOf(files: Record<string, string>, password = false): Promise<File> {
  return new Promise((resolve, reject) => {
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const chunks: Buffer[] = [];
    archive.on('data', (c: Buffer) => chunks.push(c));
    archive.on('error', reject);
    archive.on('end', () => {
      const bytes = Buffer.concat(chunks);
      // The encryption bit of the list's first entry, as a ZIP with a password carries it.
      if (password) bytes[bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 8] |= 1;
      resolve(new File([bytes], 'export.zip'));
    });
    for (const [name, text] of Object.entries(files)) archive.append(text, { name });
    void archive.finalize();
  });
}
const code = async (file: File) => readExport(file).then(() => 'read', (e: Error & { code?: string }) => (e instanceof ReadError ? e.code : `other: ${e.message}`));

describe('reading the downloaded file', () => {
  it('reads ChatGPT\'s ZIP: the branch the person last saw, newest first, in two files', async () => {
    const file = await zipOf({
      'chat.html': '<html></html>',
      'conversations-000.json': JSON.stringify([chatGpt('Old one', noon - 40 * DAY)]),
      'conversations-001.json': JSON.stringify([chatGpt('Roof quotes', noon)]),
    });
    const { app, conversations } = await readExport(file);
    expect(app).toBe('ChatGPT');
    expect(conversations.map((c: Conversation) => c.title)).toEqual(['Roof quotes', 'Old one']);
    expect(conversations[0]).toEqual({
      title: 'Roof quotes', last: '2026-12-01T12:00:00.000Z', turns: 2,
      asked: 'Compare these three roof quotes', said: 'I will ask Bob for it', answered: 'Good, then we compare all three',
    });
    expect(JSON.stringify(conversations)).not.toContain('system words');
    expect(JSON.stringify(conversations)).not.toContain('asked again');
  });

  it('reads Claude\'s file, and leaves out a conversation with no words of the person', async () => {
    const empty = { ...claude('Empty', '2026-12-02T08:00:00Z'), chat_messages: [] };
    const { app, conversations } = await readExport(new File([JSON.stringify([claude('Letter', '2026-12-01T08:00:00Z'), empty])], 'conversations.json'));
    expect(app).toBe('Claude');
    expect(conversations).toEqual([{
      title: 'Letter', last: '2026-12-01T08:00:00.000Z', turns: 1,
      asked: 'Draft the letter to the housing company', said: '', answered: 'Here is a draft',
    }]);
  });

  it('reads Copilot\'s table, whatever the order of its rows', async () => {
    const csv = '\uFEFF"Conversation","Time","Author","Message"\r\n'
      + '"Trip","2026-11-02T10:05:00","AI","Fly on Friday, or\nSaturday"\r\n'
      + '"Trip","2026-11-02T10:00:00","Human","Plan a trip, say ""cheap"""\r\n';
    const { app, conversations } = await readExport(new File([csv], 'copilot.csv'));
    expect(app).toBe('Copilot');
    expect(conversations).toHaveLength(1);
    expect(conversations[0]).toMatchObject({ title: 'Trip', turns: 1, asked: 'Plan a trip, say "cheap"', answered: 'Fly on Friday, or Saturday' });
    expect(csvRows('a,"b,c"\n')).toEqual([['a', 'b,c']]);
  });

  it('cuts a long message, and names an unnamed conversation by its first words', () => {
    const long = claude('', '2026-12-01T08:00:00Z');
    long.chat_messages[1].text = 'x'.repeat(CLIP * 3);
    const { conversations } = parseConversations(JSON.stringify([long]));
    expect(conversations[0].title).toBe('Draft the letter to the housing company');
    expect(conversations[0].answered).toHaveLength(CLIP);
  });

  it('says why a file gave nothing', async () => {
    expect(await code(new File(['not json {'], 'x.json'))).toBe('no-conversations');
    expect(await code(new File(['{ broken'], 'x.json'))).toBe('not-readable');
    expect(await code(new File(['[]'], 'x.json'))).toBe('no-conversations');
    expect(await code(await zipOf({ 'photo.txt': 'nothing here' }))).toBe('no-conversations');
    expect(await code(await zipOf({ 'conversations.json': '[]' }, true))).toBe('locked');
    const whole = await zipOf({ 'conversations.json': JSON.stringify([chatGpt('A', noon)]) });
    expect(await code(new File([whole.slice(0, whole.size - 40)], 'half.zip'))).toBe('not-zip');
  });
});

describe('what is kept for the AI', () => {
  const many = (n: number, size: number): Conversation[] => Array.from({ length: n }, (_, i) => ({
    title: `t${i}`, last: new Date((noon - i * DAY) * 1000).toISOString(), turns: 1, asked: 'ä'.repeat(size), said: '', answered: '',
  }));

  it('keeps the conversations of the chosen time', () => {
    const list = many(100, 1);
    expect(since(list, 30, noon * 1000)).toHaveLength(31);
    expect(since(list, 0, noon * 1000)).toHaveLength(100);
  });

  it('writes parts an AI reads in one call, at most twelve, and says how many were left out', () => {
    const list = many(2000, 500);
    const { parts, kept, leftOut } = materialParts({ app: 'ChatGPT', conversations: list, at: '2026-12-01T12:00:00Z' });
    expect(parts).toHaveLength(12);
    expect(parts[0].key).toBe(`${MATERIAL_PREFIX}01`);
    for (const p of parts) expect(new TextEncoder().encode(JSON.stringify(p.value)).length).toBeLessThan(42_000);
    expect(kept + leftOut).toBe(2000);
    expect(parts.reduce((n: number, p: { value: { conversations: unknown[] } }) => n + p.value.conversations.length, 0)).toBe(kept);
    expect(parts[11].value).toMatchObject({ total: kept, newest: list[0].last, oldest: list[kept - 1].last, parts: 12 });
  });

  it('writes nothing for no conversations', () => {
    expect(materialParts({ app: 'Claude', conversations: [], at: 'x' })).toEqual({ parts: [], kept: 0, leftOut: 0 });
  });
});

describe('the answer pasted back', () => {
  it('becomes open items, with where each was left and what comes next', () => {
    const answer = 'Here it is:\n```json\n' + JSON.stringify({
      open: [{ title: 'Roof quotes', left: 'Two of three compared', next: 'Ask Bob for his' }, { title: '' }],
      repeats: [{ title: 'Monday report', how_often: 'every week', next: 'Make it ready on Sundays' }],
    }) + '\n```\nAnything else?';
    expect(parseFindings(answer)).toEqual([
      { title: 'Roof quotes', detail: 'Two of three compared → Ask Bob for his', kind: null },
      { title: 'Monday report', detail: 'every week → Make it ready on Sundays', kind: 'workflow' },
    ]);
  });

  it('is null when there is no list in it, and never longer than the item takes', () => {
    for (const bad of ['', 'no list here', '{ broken', '{"open":"x"}']) expect(parseFindings(bad)).toBeNull();
    const [item] = parseFindings(JSON.stringify({ open: [{ title: 'x'.repeat(900), left: 'y'.repeat(900), next: 'z'.repeat(900) }] }))!;
    expect(item.title.length).toBeLessThanOrEqual(200);
    expect(item.detail.length).toBeLessThanOrEqual(600);
  });
});
