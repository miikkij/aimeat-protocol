/**
 * @file test/unit/phaser-stub.d.mts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The declaration tsc reads for phaser-stub.mjs, so a test that imports the stub
 *   harness type-checks without an error per import (TS7016). The stub is a loose fake of a
 *   browser and of Phaser, and its tests reach into it freely, so every export stays `any`: the
 *   same type the import had before, now declared rather than implied.
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (check:test-types back to its baseline).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Stub = (...args: any[]) => any;

export const makeScene: Stub;
export const makeClock: Stub;
export const makeCamera: Stub;
export const makeScale: Stub;
export const makeGame: Stub;
export const emitter: Stub;
export const gameObject: Stub;
export const record: Stub;
export const graphics: Stub;
export const text: Stub;
export const container: Stub;
export const sprite: Stub;
export const tileSprite: Stub;
export const shape: Stub;
export const particles: Stub;
export const group: Stub;
export const tilemap: Stub;
export const textMetrics: Stub;
export const TINT_FILL: any;
export const TINT_MULTIPLY: any;
export const texturesManager: Stub;
export const animsManager: Stub;
export const canvasContext: Stub;
export const makeInput: Stub;
export const makeGamepad: Stub;
export const makeSound: Stub;
export const KEY_CODES: any;
export const makePhysics: Stub;
export const FakeNode: any;
export const makeDom: Stub;
export const makeAudioContext: Stub;
export const makeStore: Stub;
export const makePhaserNamespace: Stub;
export const installGlobals: Stub;
