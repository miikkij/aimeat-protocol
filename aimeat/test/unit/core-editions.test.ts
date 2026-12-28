/**
 * @file test/unit/core-editions.test.ts
 * @description A published edition of AIMEAT Core keeps its requirements (Core §0.2 rule 1). Until
 *   2026-12-28 requirements were added to 2026-12 after it was published and no check saw it.
 * @usage pnpm exec vitest run test/unit/core-editions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { coreEditionProblems, coreFingerprint } from '../../scripts/lib/core-editions.mjs';

const PATH = 'docs/AIMEAT-Core-2030-01.md';
const TEXT = '# Core\n\nA note.\n\n- **FED-01** A node MUST answer.\n- **FED-02** A node MUST sign.\n';
type Ledger = Parameters<typeof coreEditionProblems>[0]['ledger'];
const ledger: Ledger = { editions: { [PATH]: { published: '2030-01-05', ...coreFingerprint(TEXT) } } };
const problems = (text: string, kept = ledger) => coreEditionProblems({ files: [PATH, 'docs/AIMEAT-Core-2030-01-evidence.md'], read: () => text, ledger: kept });

describe('a published Core edition', () => {
    it('passes as published, with a changed note and with a requirement moved', () => {
        expect(problems(TEXT)).toEqual([]);
        expect(problems(TEXT.replace('A note.', 'Another note.'))).toEqual([]);
        expect(problems('- **FED-02** A node MUST sign.\n\n## 2\n\n- **FED-01** A node MUST answer.\n')).toEqual([]);
    });

    it('is refused when a requirement is added, changed or removed', () => {
        for (const text of [`${TEXT}- **FED-03** A node MUST log.\n`, TEXT.replace('MUST sign', 'SHOULD sign'), TEXT.replace(/- \*\*FED-02.*\n/, '')]) {
            expect(problems(text)).toHaveLength(1);
            expect(problems(text)[0]).toContain('not edited in place');
        }
    });

    it('is refused when it has no row, and when a row has no edition', () => {
        expect(problems(TEXT, { editions: {} })[0]).toContain(coreFingerprint(TEXT).sha256);
        expect(coreEditionProblems({ files: [], read: () => '', ledger })[0]).toContain('does not exist');
    });
});
