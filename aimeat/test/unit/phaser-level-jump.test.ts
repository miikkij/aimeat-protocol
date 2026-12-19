/**
 * @file test/unit/phaser-level-jump.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The platformer level (src/static/sdk-libs/phaser/level.js) reports a jump: 'jump'
 *   fires once per launch, not once per frame the key is held, with true for a double jump, and
 *   a level that was given an actor passes the actor's own jump on. Until 2026-12-19 the level
 *   reported 'land' only, and a game that counted jumps watched the physics body instead.
 * @usage pnpm exec vitest run test/unit/phaser-level-jump.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-19 - Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { installGlobals, makeScene } from './phaser-stub.mjs';

// The library is plain JavaScript with no declaration files, so its modules are loaded by a path
// the compiler does not resolve (as phaser-stub.test.ts does).
const LIB = '../../src/static/sdk-libs/phaser/';

let restore: () => void;
let platformer: any;
let actor: any;
let spriteSheet: any;

beforeAll(async () => {
  restore = installGlobals();
  ({ platformer } = await import(LIB + 'level.js'));
  ({ actor } = await import(LIB + 'sprites-actor.js'));
  ({ spriteSheet } = await import(LIB + 'sprites.js'));
});
afterAll(() => restore());

const MAP = ['....', 'P...', '####'];

describe('the platformer level reports a jump', () => {
  it('once per launch for the drawn player, however long the key is held', () => {
    const scene = makeScene();
    const controls = { left: false, right: false, jump: false };
    const level = platformer(scene, { map: MAP, controls });
    const jumps: boolean[] = [];
    level.on('jump', (double: boolean) => jumps.push(double));
    const body = level.player.body;

    body.blocked.down = true;
    level.update();
    expect(jumps).toEqual([]);

    controls.jump = true;
    level.update();                       // the press: one launch
    expect(body.velocity.y).toBe(-420);
    body.blocked.down = false;
    level.update();                       // still held, in the air
    level.update();
    expect(jumps).toEqual([false]);

    controls.jump = false;
    level.update();
    controls.jump = true;
    level.update();                       // a press in the air with no double jump: no launch
    expect(jumps).toEqual([false]);
  });

  it('with true for the second launch of a double jump', () => {
    const scene = makeScene();
    const controls = { left: false, right: false, jump: false };
    const level = platformer(scene, { map: MAP, controls, player: { doubleJump: true } });
    const jumps: boolean[] = [];
    level.on('jump', (double: boolean) => jumps.push(double));
    const body = level.player.body;

    body.blocked.down = true;
    controls.jump = true;
    level.update();
    body.blocked.down = false;
    controls.jump = false;
    level.update();
    controls.jump = true;
    level.update();
    expect(jumps).toEqual([false, true]);
  });

  it('for an actor the level was given, passed on from the actor', () => {
    const scene = makeScene();
    spriteSheet(scene, { kind: 'hero' });
    const hero = actor(scene, { key: 'hero', x: 0, y: 0 });
    const controls = { left: false, right: false, jump: false };
    const level = platformer(scene, { map: MAP, controls, player: hero });
    const jumps: boolean[] = [];
    level.on('jump', (double: boolean) => jumps.push(double));

    hero.sprite.body.blocked.down = true;
    controls.jump = true;
    level.update();
    level.update();
    expect(jumps).toEqual([false]);
  });
});
