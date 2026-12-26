/**
 * @file test/unit/game-frame.test.ts
 * @description What a publish says about a game whose play field is not the page
 *   (services/app/internal/game-frame.ts): a page built on the Phaser base that does not use the kit's stage
 *   frame is told so; the game shell as it ships, a fork of a Design Book genre and a page that is
 *   no Phaser game are told nothing.
 * @version-history
 *   v1.1.0 - 2026-12-08 - A page on the bare Phaser engine without the base is told that the base
 *     exists, and its frame is read too (wish-julkaisu-varoittaa-phaser-pelist-ilman-aimeat-phaseria).
 *   v1.0.0 - 2026-11-28 - Initial (wish-atelier-peliss-pelin-kym-on-koko-sivu-ei-verkkosivu-jonka-si).
 */
import { describe, expect, it } from 'vitest';
import { gameFrameFindings } from '../../src/services/app/internal/game-frame.js';
import { SHELL_PHASER_GAME } from '../../src/data/app-templates/game-shell.js';
import { getAppdevPitfalls } from '../../src/data/appdev-pitfalls.js';

const page = (register: string, app: string, libs = '<script src="/v1/libs/aimeat-phaser.js"></script>') => [
  '<!DOCTYPE html><html><head>',
  '<meta name="aimeat-track" content="atelier">',
  `<meta name="aimeat-register" content="${register}">`,
  '</head><body>',
  '<script src="/v1/libs/aimeat-atelier.js"></script>',
  libs,
  `<script>var a = AIMEAT.atelier.app(${app});</script>`,
  '</body></html>',
].join('\n');

describe('gameFrameFindings', () => {
  it('tells a Phaser game in the default page frame that its play field is not the page', () => {
    const out = gameFrameFindings(page('custom:moonbell', '{ title: "Miau", footer: "Arrows to move" }'));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ pitfall: 'game-in-a-page', severity: 'warn', url: '/v1/appdev/pitfalls/game-in-a-page' });
    expect(out[0]!.message).toContain("frame: 'stage'");
  });

  it('says nothing to a game on the stage frame, in either quote style', () => {
    expect(gameFrameFindings(page('custom:game', "{ title: 'Ridge', frame: 'stage' }"))).toEqual([]);
    expect(gameFrameFindings(page('custom:game', '{ title: "Ridge", frame: "stage" }'))).toEqual([]);
  });

  it('says nothing to the game shell as it ships', () => {
    expect(gameFrameFindings(SHELL_PHASER_GAME)).toEqual([]);
  });

  it('says nothing to a fork of a Design Book genre, which is a designed page of its own', () => {
    expect(gameFrameFindings(page('genre-runner', '{ title: "Lantern catch" }'))).toEqual([]);
  });

  it('says nothing to a page that loads no Phaser at all', () => {
    expect(gameFrameFindings(page('custom:game', '{ title: "Arena" }', '<script src="/lib/three-world@1.min.js"></script>'))).toEqual([]);
    expect(gameFrameFindings(page('custom:notes', '{ title: "Notes" }', ''))).toEqual([]);
  });

  describe('the bare engine without the base', () => {
    const engine = '<script src="/lib/phaser@4.min.js"></script>';

    it('tells a game on the stage frame that the base exists, and names what it does', () => {
      const out = gameFrameFindings(page('custom:game', "{ title: 'Stars', frame: 'stage' }", engine));
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ pitfall: 'game-without-phaser-base', severity: 'warn', url: '/v1/appdev/pitfalls/game-without-phaser-base' });
      expect(out[0]!.message).toContain('/v1/libs/aimeat-phaser.js');
      expect(out[0]!.message).toContain('saves()');
    });

    it('also reads its frame: a bare-engine game in the page column gets both warnings', () => {
      const out = gameFrameFindings(page('custom:game', '{ title: "Stars" }', engine));
      expect(out.map(f => f.pitfall)).toEqual(['game-without-phaser-base', 'game-in-a-page']);
    });

    it('reads the deprecated Phaser 3 file and an absolute address the same way', () => {
      expect(gameFrameFindings(page('custom:game', "{ frame: 'stage' }", '<script src="/lib/phaser@3.min.js"></script>'))).toHaveLength(1);
      expect(gameFrameFindings(page('custom:game', "{ frame: 'stage' }", '<script src="https://node.example/lib/phaser@4.min.js"></script>'))).toHaveLength(1);
    });

    it('says nothing about the engine when the base is loaded too', () => {
      expect(gameFrameFindings(page('custom:game', "{ frame: 'stage' }", engine + '\n<script src="/v1/libs/aimeat-phaser.js"></script>'))).toEqual([]);
    });

    it('says nothing to a fork of a Design Book genre', () => {
      expect(gameFrameFindings(page('genre-runner', '{ title: "Lantern catch" }', engine))).toEqual([]);
    });

    it('links to a pitfall the registry serves', () => {
      expect(getAppdevPitfalls().some(p => p.id === 'game-without-phaser-base' && p.enforcedBy === 'game-frame:gameFrameFindings')).toBe(true);
    });
  });
});
