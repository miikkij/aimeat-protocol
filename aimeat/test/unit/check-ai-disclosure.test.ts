/**
 * @file test/unit/check-ai-disclosure.test.ts
 * @description Proof that `pnpm check:ai-disclosure` fails when something is dropped (TARGET-058
 *   Phase 8). A gate whose failing case has never been seen is a gate that checks nothing, so each
 *   assertion here is exercised by BREAKING the thing it protects (in an overlay the gate reads, never
 *   in the tree) and running the real script — including the one false positive we know the naive version has: the comment in
 *   ai-provenance-marks.ts that names the forbidden vocabulary in order to forbid it.
 * @usage pnpm test -- check-ai-disclosure
 * @version-history
 *   v1.4.0 — 2026-12-02 — Nothing is written into the tree any more. A broken file is handed to the
 *     gate as replacement text in a temporary overlay file (CHECK_AI_DISCLOSURE_OVERLAY), and the
 *     catalog case replaces the catalog module with vi.doMock instead of editing it and starting a
 *     child process. Writing the real files made check:locales, run beside this test, fail on the
 *     [TODO:fi] placeholder the test had put into locales/fi.json for a moment.
 *   v1.3.1 — 2026-10-08 — The derived-visibility case removes every clause reading the apps table: the
 *     legal-page clause (aiprov D3) also reads it, so removing one left the table covered and the
 *     case green against a gate that had not been tripped. Its setup no longer matched the source.
 *   v1.3.0 — 2026-10-05 — The required-tool case drops the field from the catalog entry (both MCP surfaces
 *     register the catalog's schema) and runs the gate in a child process; the connector-read case
 *     breaks the fold inside withProvenanceCarrying(), which most connector reads run through now
 *     (secaudit 2026-10, M3).
 *   v1.3.0 — 2026-09-30 — [connector-provenance]: the connector's aimeat_memory_read_public going
 *     back to the plain unwrap fails the gate (TARGET-082 review).
 *   v1.2.0 — 2026-09-05 — The gate runs in-process: the module is re-imported fresh per test with
 *     console and process.exit captured, instead of a `node --import tsx` child per test. The
 *     child cost 28.9 s for 12 tests (61 % of the unit suite's slowest fifteen was two files of this
 *     shape); the same assertions now take about a second. What is asserted is unchanged.
 *   v1.1.0 — 2026-08-15 — Timeout raised to match what the file does. Each test spawns the real
 *     script through tsx, which takes ~7s under the full suite's load against vitest's 5s default,
 *     so this file passed alone and failed in `pnpm test` — blocking unrelated commits at the
 *     pre-commit hook. Nothing about what is asserted changed.
 *   v1.0.0 — 2026-08-01 — TARGET-058 Phase 8.
 */
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { stripComments } from '../../scripts/check-ai-disclosure.js';

// The gate is a script that runs at import: it reads the tree, prints, and calls process.exit(1)
// on a violation. Until 2026-09-05 every test here started `node --import tsx` on it, two seconds
// each alone and seven under the full suite's load, which first needed a 120 s timeout to stop
// failing in `pnpm test` and then cost 29 s of every commit. Now the module is imported FRESH per
// test (vi.resetModules drops it from the registry) with console captured and process.exit turned
// into a throw, so a run is the same script doing the same reads at about a tenth of a second.
// The static import above ran it once already, against the unbroken tree, which is fine: that is
// the case the first test asserts.
vi.setConfig({ testTimeout: 30_000 });

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

class Exit extends Error {
  constructor(public readonly code: number) { super(`process.exit(${code})`); }
}

/**
 * The files a test has broken, as the gate is to read them. Never written into the tree: a check or
 * a test running beside this file reads the tree, and on 2026-12-02 check:locales failed on the
 * placeholder this file had put into locales/fi.json for a moment.
 */
const overlay = new Map<string, string>();
const overlayDir = mkdtempSync(join(tmpdir(), 'ai-disclosure-overlay-'));
afterAll(() => rmSync(overlayDir, { recursive: true, force: true }));

async function runGate(): Promise<{ code: number; out: string }> {
  const overlayFile = join(overlayDir, 'overlay.json');
  writeFileSync(overlayFile, JSON.stringify(Object.fromEntries(overlay)), 'utf8');
  process.env.CHECK_AI_DISCLOSURE_OVERLAY = overlayFile;
  const lines: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
  const err = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
  const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Exit(code ?? 0); }) as never);
  let code = 0;
  try {
    vi.resetModules();
    await import('../../scripts/check-ai-disclosure.js');
  } catch (e) {
    if (e instanceof Exit) code = e.code; else throw e;
  } finally {
    log.mockRestore();
    err.mockRestore();
    exit.mockRestore();
    delete process.env.CHECK_AI_DISCLOSURE_OVERLAY;
  }
  return { code, out: lines.join('\n') };
}

/** Break a file for the next gate run, in the overlay only. A mutation that changes nothing fails. */
function breakFile(relPath: string, mutate: (src: string) => string): void {
  const original = overlay.get(relPath) ?? readFileSync(join(ROOT, relPath), 'utf8');
  const broken = mutate(original);
  expect(broken, `the mutation of ${relPath} no longer matches its source`).not.toBe(original);
  overlay.set(relPath, broken);
}

/** The board-post catalog entry, which a case replaces as a module: the gate imports the catalog. */
const BOARDS_CATALOG = '../../src/tool-catalog/definitions/discovery-work-boards.js';
afterEach(() => {
  overlay.clear();
  vi.doUnmock(BOARDS_CATALOG);
});

describe('the gate passes on the tree as it stands', () => {
  it('exits 0 and reports its known exceptions rather than hiding them', async () => {
    const { code, out } = await runGate();
    expect(code).toBe(0);
    expect(out).toContain('AI disclosure gates pass');
  });

  it('does NOT fire on the comment in ai-provenance-marks.ts that names the forbidden vocabulary', async () => {
    // The exact false positive the phase warned about. The comment says "if you find yourself typing
    // `machine-generated` or `trainedAlgorithmicMedia` in this file..." — a naive grep fails on the
    // documentation of the rule it is enforcing.
    const marks = readFileSync(join(ROOT, 'src/services/ai/provenance-marks.ts'), 'utf8');
    expect(marks).toContain('trainedAlgorithmicMedia');       // the comment really is there
    expect(stripComments(marks)).not.toContain('trainedAlgorithmicMedia');
    expect((await runGate()).code).toBe(0);
  });

  it('stripComments keeps a URL inside a string and drops a real comment', async () => {
    expect(stripComments('const u = "http://x/y"; // trainedAlgorithmicMedia'))
      .toBe('const u = "http://x/y"; ');
    expect(stripComments('/* trainedAlgorithmicMedia */ const a = 1;')).toBe(' const a = 1;');
  });
});

describe('drop a label on purpose and the build fails', () => {
  it('[locales] removing a Finnish aiLabel key', async () => {
    breakFile('locales/fi.json', (src) => {
      const j = JSON.parse(src);
      delete j.aiLabel.short;
      return JSON.stringify(j, null, 2);
    });
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('aiLabel.short exists in en.json but not in fi.json');
  });

  it('[locales] a [TODO:fi] placeholder shipped as a disclosure', async () => {
    breakFile('locales/fi.json', (src) => {
      const j = JSON.parse(src);
      j.aiLabel.short = '[TODO:fi] AI-generated';
      return JSON.stringify(j, null, 2);
    });
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('[TODO:fi] placeholder');
  });

  it('[build-prompt] removing the disclose() instruction from the app-builder prompt', async () => {
    breakFile('src/services/builder/app-prompt.ts',(src) => src.replaceAll('AIMEAT.ai.disclose(', 'AIMEAT.ai.SOMETHINGELSE('));
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('no longer contains "AIMEAT.ai.disclose("');
  });

  it('[mcp-provenance] dropping ai_provenance from a required write tool', async () => {
    // Both MCP surfaces register the catalog's schema (zodShapeFor) since 2026-10-05, so the field
    // leaves the tool by leaving its catalog entry. The gate imports the catalog, so the entry is
    // replaced as a module; the re-import in runGate() then builds the surfaces from it.
    type Entry = { name: string; input?: Record<string, unknown> };
    let dropped = false;
    vi.doMock(BOARDS_CATALOG, async (importOriginal) => {
      const real = await importOriginal<{ discoveryWorkBoardsTools: Entry[] }>();
      return {
        ...real,
        discoveryWorkBoardsTools: real.discoveryWorkBoardsTools.map((t) => {
          if (t.name !== 'aimeat_board_post' || !t.input?.ai_provenance) return t;
          dropped = true;
          const input = { ...t.input };
          delete input.ai_provenance;
          return { ...t, input };
        }),
      };
    });
    const { code, out } = await runGate();
    expect(dropped, 'aimeat_board_post no longer carries ai_provenance in its catalog entry').toBe(true);
    expect(code).toBe(1);
    expect(out).toContain('no longer declares the ai_provenance input');
  });

  it('[connector-provenance] the connector reads back to the plain unwrap', async () => {
    // The connector's aimeat_memory_read_public handed on the provenance id and dropped the
    // statement until 2026-09-30. It runs its CLI dispatch definition since 2026-10-05, like most
    // connector reads, so the fold that matters is the one inside withProvenanceCarrying().
    breakFile('src/tool-dispatch/ai-provenance-carry.ts', (src) =>
      src.replace('if (!declared && !declaredId) return { ...resp, data: readPayloadWithProvenance(resp) };', 'if (!declared && !declaredId) return resp;'));
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('no longer folds meta.provenance onto read payloads');
  });

  it('[derived-visibility] a provider predicate that stops covering apps', async () => {
    // Every clause that reads the apps table goes: the published app's and, since 2026-10-08, its
    // legal pages' (aiprov D3), which would otherwise keep the table covered.
    breakFile('src/storage/providers/sqlite/methods/ai-provenance.ts', (src) =>
      src.replace(/FROM apps a\b/g, 'FROM apps_gone a'));
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('does not cover the "apps" container');
  });

  it('[vocabulary] an external vocabulary value typed outside the adapter — in CODE, not a comment', async () => {
    breakFile('src/services/ai/provenance-marks.ts', (src) =>
      src.replace("const VISIBLE_LABEL_ID = 'aimeat-ai-label';",
        "const VISIBLE_LABEL_ID = 'aimeat-ai-label';\nconst LEAK = 'trainedAlgorithmicMedia';"));
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('spells the external vocabulary value "trainedAlgorithmicMedia"');
  });

  it('[llm-transport] a raw model call added outside the one transport module', async () => {
    breakFile('src/routes/ai.ts', (src) =>
      `${src}\n// a completion nothing meters and nothing stamps\nexport async function sneak(): Promise<Response> {\n  return fetch('https://api.example.com/v1/chat/completions', { method: 'POST' });\n}\n`);
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('calls a model provider endpoint directly');
  });

  it('[llm-transport] a new importer of the raw transport that is not on the list', async () => {
    breakFile('src/routes/ai.ts', (src) =>
      `import { complete } from '../services/ai/openrouter.js';\n${src}\nexport const sneak = complete;\n`);
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('calls the raw provider transport instead of the chokepoint');
  });

  it('[llm-transport] an image or transcription transport imported outside the gateway adapters', async () => {
    // Until 2026-09-28 only complete, chatCompletionRaw and speechRaw were on the list, so a new door
    // could make pictures and transcripts on the owner's key with nothing metering either.
    breakFile('src/routes/ai.ts', (src) =>
      `import { generateImage } from '../services/ai/openrouter.js';\n${src}\nexport const sneak = generateImage;\n`);
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('calls the raw provider transport instead of the chokepoint');
  });

  it('[llm-transport] the AI SDK imported outside the gateway', async () => {
    breakFile('src/routes/ai.ts', (src) =>
      `import { generateText } from 'ai';\n${src}\nexport const sneak = generateText;\n`);
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('imports the AI SDK outside the gateway');
  });

  it('[llm-transport] a provider package imported outside the adapters', async () => {
    breakFile('src/services/ai/gateway.ts', (src) =>
      `import { createOpenRouter } from '@openrouter/ai-sdk-provider';\n${src}\nexport const sneak = createOpenRouter;\n`);
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('imports a provider package outside src/services/ai/internal/adapters/');
  });

  it('[llm-transport] Vercel\'s gateway package imported anywhere, adapters included', async () => {
    breakFile('src/services/ai/internal/adapters/sdk.ts', (src) =>
      `import { gateway } from '@ai-sdk/gateway';\n${src}\nexport const sneak = gateway;\n`);
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('@ai-sdk/gateway');
  });

  it('[llm-transport] a string model id handed to an AI SDK call', async () => {
    // A string model id is resolved by the AI SDK's default provider, which is Vercel's hosted
    // gateway: the owner's prompt and key would leave for a third party this node never chose.
    breakFile('src/services/ai/gateway.ts', (src) =>
      `${src}\nexport async function sneak(): Promise<unknown> {\n  return generateText({ model: 'openai/gpt-6', prompt: 'x' });\n}\n`);
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('passes a string model id');
  });

  it('[one-publish-path] a sixth door writing an app version of its own', async () => {
    breakFile('src/routes/apps/read.ts', (src) =>
      `${src}\n// a new door somebody added without reading this file\nexport async function sneak(storage: import('../../storage/interface.js').Storage): Promise<void> {\n  await storage.createApp({} as never);\n}\n`);
    const { code, out } = await runGate();
    expect(code).toBe(1);
    expect(out).toContain('writes an app version without going through');
  });
});
