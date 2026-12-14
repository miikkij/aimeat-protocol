/**
 * @file test/unit/agent-avatar-visibility.test.ts
 * @description The set_avatar example names its visibility, and the agent-avatar skill says what each
 *   value means. On 14.12 a chat could not tell whether the avatar was public, chose public, and that
 *   filed a needless approval request on the owner's home (third walk, 14.12).
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-avatar-visibility.test.ts
 * @version-history
 *   2026-12-14 — Initial (third walk, 14.12).
 */
import { describe, it, expect } from 'vitest';
import { getStepHowTo } from '../../src/models/agent-onboarding-schemas.js';
import { AGENT_AVATAR_SKILL_ENTRY } from '../../src/data/builtin-skills.agent-avatar.js';

describe('the avatar example names its visibility', () => {
    it('the set_avatar how-to writes the record private', () => {
        const howTo = getStepHowTo('set_avatar');
        expect(howTo?.args).toMatchObject({ key: 'agent.avatar', visibility: 'private' });
    });

    it('every write example in the skill sends visibility "private"', () => {
        const writes = AGENT_AVATAR_SKILL_ENTRY.skillMd.split('\n').filter(l => l.startsWith('aimeat_memory_write { key: "agent.avatar"'));
        expect(writes.length).toBeGreaterThan(0);
        for (const line of writes) expect(line).toContain('visibility: "private"');
    });

    it('the skill says what private and public mean for this record', () => {
        const md = AGENT_AVATAR_SKILL_ENTRY.skillMd;
        expect(md).toMatch(/`private`: you and your owner/);
        expect(md).toMatch(/`public`: anyone\. It adds nothing to the picture/);
    });
});
