/**
 * @file test/unit/game-frame.test.ts
 * @description What a publish says about a game whose play field is not the page
 *   (services/app/game-frame.ts): a page built on the Phaser base that does not use the kit's stage
 *   frame is told so; the game shell as it ships, a fork of a Design Book genre and a page that is
 *   no Phaser game are told nothing.
 * @version-history
 *   v1.0.0 - 2026-11-28 - Initial (wish-atelier-peliss-pelin-kym-on-koko-sivu-ei-verkkosivu-jonka-si).
 */
import { describe, expect, it } from 'vitest';
import { gameFrameFindings } from '../../src/services/app/game-frame.js';
import { SHELL_PHASER_GAME } from '../../src/data/app-templates/game-shell.js';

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

  it('says nothing to a page that does not load the Phaser base', () => {
    expect(gameFrameFindings(page('custom:game', '{ title: "Arena" }', '<script src="/lib/three-world@1.min.js"></script>'))).toEqual([]);
    expect(gameFrameFindings(page('custom:notes', '{ title: "Notes" }', ''))).toEqual([]);
  });
});
