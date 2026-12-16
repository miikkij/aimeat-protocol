/**
 * @file test/unit/phaser-sharp.test.ts
 * @description The sharp drawing mode of the aimeat-phaser library (src/static/sdk-libs/phaser/
 *   sharp.js), against a small fake of the four engine parts it drives: the Scale Manager, the
 *   canvas, a camera with its three matrices, and the camera manager's render pass.
 *
 *   What is held here is the arithmetic and the order, which is where this mode went wrong while
 *   it was being built: the buffer is the device pixels the design size covers, the game size
 *   stays the design size, a pointer stays in design units, a camera is in buffer pixels ONLY
 *   during its own render pass and has its design rectangle back afterwards, Phaser's own
 *   refresh() cannot hand a camera the buffer size, and a game that did not ask is untouched.
 *   Whether the picture is sharp is a browser's to say (the browser-verifier ran it).
 * @usage cd aimeat && pnpm vitest run test/unit/phaser-sharp.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-11-28 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

/** The browser globals the stub DOM (installGlobals) puts in place; the test program has no DOM lib. */
declare const window: any;

const LIB = '../../src/static/sdk-libs/phaser/';

let restore: () => void;
let sharp: any;
let before: Record<string, unknown>;

/** A 2D affine matrix the way Phaser's TransformMatrix holds one: [a, b, c, d, e, f]. */
function matrix() {
  return {
    matrix: new Float32Array([1, 0, 0, 1, 0, 0]),
    multiply(rhs: any, out: any) {
      const m = this.matrix;
      const r = rhs.matrix;
      const o = [
        m[0] * r[0] + m[2] * r[1], m[1] * r[0] + m[3] * r[1],
        m[0] * r[2] + m[2] * r[3], m[1] * r[2] + m[3] * r[3],
        m[0] * r[4] + m[2] * r[5] + m[4], m[1] * r[4] + m[3] * r[5] + m[5],
      ];
      out.matrix.set(o);
      return out;
    },
  };
}

/** The engine parts sharp.js wraps, reduced to what it reads. */
function fakePhaser() {
  function Camera(this: any, x: number, y: number, w: number, h: number) {
    this._x = x; this._y = y; this._width = w; this._height = h;
    this.scrollX = 0;
    this.matrix = matrix(); this.matrixExternal = matrix(); this.matrixCombined = matrix();
  }
  Camera.prototype.preRender = function () {
    this.matrix.matrix.set([1, 0, 0, 1, -this.scrollX, 0]);
    this.matrixExternal.matrix.set([1, 0, 0, 1, this._x, this._y]);
    this.matrixExternal.multiply(this.matrix, this.matrixCombined);
  };
  Camera.prototype.setSize = function (w: number, h: number) { this._width = w; this._height = h; return this; };
  Camera.prototype.getWorldPoint = function (x: number, y: number, out: any) {
    const m = this.matrixCombined.matrix;
    const o = out || {};
    o.x = (x - m[4]) / m[0];
    o.y = (y - m[5]) / m[3];
    return o;
  };
  function CameraManager(this: any, scene: any) { this.scene = scene; this.cameras = []; }
  CameraManager.prototype.render = function (renderer: any) {
    for (const c of this.cameras) {
      c.preRender();
      // What the renderer would scissor by and draw through, at the moment it draws.
      renderer.seen.push({ rect: [c._x, c._y, c._width, c._height], combined: Array.from(c.matrixCombined.matrix) });
    }
  };
  return {
    VERSION: '4.2.1',
    Cameras: { Scene2D: { Camera, CameraManager } },
    Textures: { FilterMode: { LINEAR: 0, NEAREST: 1 } },
  };
}

function size(w: number, h: number) {
  return { width: w, height: h, setSize(nw: number, nh: number) { this.width = nw; this.height = nh; } };
}

/** A game whose Scale Manager behaves as Phaser's does in Scale.NONE: refresh() measures the
 *  canvas and puts pointers in BUFFER pixels, which is the behaviour the mode has to undo. */
function fakeGame() {
  const canvas = { width: 960, height: 540, style: {} as Record<string, string> };
  const scale = {
    gameSize: size(960, 540),
    baseSize: size(960, 540),
    canvasBounds: { width: 0, height: 0 },
    displayScale: { x: 1, y: 1, set(x: number, y: number) { this.x = x; this.y = y; } },
    refreshArgs: [] as unknown[][],
    refresh(previousWidth?: number, previousHeight?: number) {
      this.refreshArgs.push([previousWidth, previousHeight]);
      this.canvasBounds.width = parseFloat(canvas.style.width);
      this.canvasBounds.height = parseFloat(canvas.style.height);
      this.displayScale.set(this.baseSize.width / this.canvasBounds.width, this.baseSize.height / this.canvasBounds.height);
    },
  };
  return { scale, canvas, scene: { scenes: [] as any[] } };
}

const frame = (left: number, top: number, width: number, height: number) => ({
  getBoundingClientRect: () => ({ left, top, width, height }),
});

beforeAll(async () => {
  restore = installGlobals();
  const w = window as any;
  before = { dpr: w.devicePixelRatio, screen: w.screen, matchMedia: w.matchMedia };
  w.devicePixelRatio = 2;
  w.screen = { width: 1920, height: 1080 };
  w.matchMedia = undefined;
  sharp = await import(LIB + 'sharp.js');
});

afterAll(() => {
  const w = window as any;
  w.devicePixelRatio = before.dpr; w.screen = before.screen; w.matchMedia = before.matchMedia;
  restore();
});

describe('sharp.js: the canvas', () => {
  it('holds the device pixels the design size covers, and the game keeps its design size', () => {
    const Phaser = fakePhaser();
    const g = fakeGame();
    // 1340 by 760 CSS pixels at two device pixels each: the width decides (1340 / 960).
    const view = sharp.install(Phaser, g, frame(0, 60, 1340, 760), { width: 960, height: 540, smooth: true });
    expect([g.canvas.width, g.canvas.height]).toEqual([2680, 1507]);
    expect([g.scale.baseSize.width, g.scale.baseSize.height]).toEqual([2680, 1507]);
    expect([g.scale.gameSize.width, g.scale.gameSize.height]).toEqual([960, 540]);
    // The CSS box is exactly those device pixels, centred on a whole device pixel.
    expect(g.canvas.style.width).toBe('1340px');
    expect(g.canvas.style.height).toBe('753.5px');
    expect(g.canvas.style.marginLeft).toBe('0px');
    expect(g.canvas.style.marginTop).toBe('3.5px');
    expect(view.scale()).toBeCloseTo(2680 / 960, 6);
    view.destroy();
  });

  it('keeps pointers in design units and never lets refresh() resize a camera', () => {
    const Phaser = fakePhaser();
    const g = fakeGame();
    const view = sharp.install(Phaser, g, frame(0, 60, 1340, 760), { width: 960, height: 540, smooth: true });
    // Phaser's own refresh left pointers at buffer / bounds (2.0); the mode puts design / bounds back.
    expect(g.scale.displayScale.x).toBeCloseTo(960 / 1340, 6);
    expect(g.scale.displayScale.y).toBeCloseTo(540 / 753.5, 6);
    // Every refresh, Phaser's own included, names a previous size no camera has.
    g.scale.refresh();
    expect(g.scale.refreshArgs.every((a) => a[0] === -1 && a[1] === -1)).toBe(true);
    expect(g.scale.displayScale.x).toBeCloseTo(960 / 1340, 6);
    view.destroy();
  });

  it("under 'resize' the box in CSS pixels is the game size, and the buffer is that times the density", () => {
    const Phaser = fakePhaser() as any;
    const g = fakeGame();
    // A camera that covers the game, as every scene's main camera does.
    const cam = new Phaser.Cameras.Scene2D.Camera(0, 0, 960, 540);
    g.scene.scenes.push({ cameras: { cameras: [cam] } });
    let box = frame(0, 60, 1340.6, 760);
    const host = { getBoundingClientRect: () => box.getBoundingClientRect() };
    const view = sharp.install(Phaser, g, host, { width: 960, height: 540, smooth: true, follow: true });
    expect([g.scale.gameSize.width, g.scale.gameSize.height]).toEqual([1340, 760]);
    expect([g.canvas.width, g.canvas.height]).toEqual([2680, 1520]);
    expect([cam._width, cam._height]).toEqual([1340, 760]);
    expect(g.scale.displayScale.x).toBeCloseTo(1, 6);
    expect(view.scale()).toBeCloseTo(2, 6);
    // The box changes: the game size follows, and so does the camera that covered it.
    box = frame(0, 60, 800, 600);
    view.apply();
    expect([g.scale.gameSize.width, g.scale.gameSize.height]).toEqual([800, 600]);
    expect([g.canvas.width, g.canvas.height]).toEqual([1600, 1200]);
    expect([cam._width, cam._height]).toEqual([800, 600]);
    view.destroy();
  });

  it('boots plain fit on an engine it was not read against', () => {
    expect(sharp.supported(fakePhaser())).toBe(true);
    expect(sharp.supported({ ...fakePhaser(), VERSION: '3.90.0' })).toBe(false);
    expect(sharp.supported(undefined)).toBe(false);
  });
});

describe('sharp.js: a camera during and after its render pass', () => {
  it('draws through the scaled matrix and the buffer rectangle, then has its design rectangle back', () => {
    const Phaser = fakePhaser() as any;
    const g = fakeGame();
    const view = sharp.install(Phaser, g, frame(0, 60, 1340, 760), { width: 960, height: 540, smooth: true });
    const kx = 2680 / 960;
    const ky = 1507 / 540;
    const scene = { sys: { game: g } };
    const manager = new Phaser.Cameras.Scene2D.CameraManager(scene);
    const cam = new Phaser.Cameras.Scene2D.Camera(0, 0, 960, 540);
    cam.scrollX = 100;
    manager.cameras.push(cam);
    const own = { type: 'Text', style: { resolution: 3 }, setResolution(v: number) { this.style.resolution = v; } };
    const plain = { type: 'Text', style: { resolution: 1 }, setResolution(v: number) { this.style.resolution = v; } };
    const nested = { type: 'Text', style: { resolution: 1 }, setResolution(v: number) { this.style.resolution = v; } };
    const list = [plain, { type: 'Container', list: [nested] }, own];
    const renderer = { seen: [] as any[] };

    manager.render(renderer, { getChildren: () => list });

    // During the pass: the buffer rectangle, and a design point scaled last (scroll first).
    expect(renderer.seen[0].rect).toEqual([0, 0, 2680, 1507]);
    expect(renderer.seen[0].combined[0]).toBeCloseTo(kx, 5);
    expect(renderer.seen[0].combined[3]).toBeCloseTo(ky, 5);
    expect(renderer.seen[0].combined[4]).toBeCloseTo(-100 * kx, 3);
    // After it: design units again, which is what a scene's own code reads.
    expect([cam._x, cam._y, cam._width, cam._height]).toEqual([0, 0, 960, 540]);
    // A pointer at the middle of the design view is the world point under it.
    const p = cam.getWorldPoint(480, 270);
    expect(p.x).toBeCloseTo(580, 3);
    expect(p.y).toBeCloseTo(270, 3);
    // Text follows the screen's scale; a Text the game gave its own resolution is left alone.
    expect(plain.style.resolution).toBeCloseTo(2.8, 6);
    expect(nested.style.resolution).toBeCloseTo(2.8, 6);
    expect(own.style.resolution).toBe(3);
    view.destroy();
  });

  it('leaves a game that did not ask exactly as the engine drew it', () => {
    const Phaser = fakePhaser() as any;
    const asked = fakeGame();
    const view = sharp.install(Phaser, asked, frame(0, 0, 1920, 1080), { width: 960, height: 540, smooth: true });
    const other = fakeGame();
    const manager = new Phaser.Cameras.Scene2D.CameraManager({ sys: { game: other } });
    const cam = new Phaser.Cameras.Scene2D.Camera(0, 0, 960, 540);
    manager.cameras.push(cam);
    const text = { type: 'Text', style: { resolution: 1 }, setResolution(v: number) { this.style.resolution = v; } };
    const renderer = { seen: [] as any[] };
    manager.render(renderer, { getChildren: () => [text] });
    expect(renderer.seen[0].rect).toEqual([0, 0, 960, 540]);
    expect(renderer.seen[0].combined).toEqual([1, 0, 0, 1, 0, 0]);
    expect(text.style.resolution).toBe(1);
    expect(cam.getWorldPoint(480, 270).x).toBe(480);
    view.destroy();
  });
});

describe('sharp.js: generated textures', () => {
  /** A scene with only what bake() and cut() call. */
  function sceneOf(game: any) {
    const made: any[] = [];
    const textures = new Map<string, any>();
    const scene = {
      game,
      made,
      textures: { exists: (k: string) => textures.has(k), get: (k: string) => textures.get(k) },
      make: {
        graphics() {
          const g: any = { calls: [] as any[] };
          g.scaleCanvas = (x: number, y: number) => { g.calls.push(['scaleCanvas', x, y]); return g; };
          g.fillRect = (...a: number[]) => { g.calls.push(['fillRect', ...a]); return g; };
          g.destroy = () => { g.calls.push(['destroy']); };
          g.generateTexture = (key: string, w: number, h: number) => {
            g.calls.push(['generateTexture', key, w, h]);
            const frameOf = (cw: number, ch: number) => ({ cutWidth: cw, cutHeight: ch, width: cw, height: ch, data: { sourceSize: { w: cw, h: ch } } });
            const tex: any = { source: [{ resolution: 1 }], frames: { __BASE: frameOf(w, h) }, filter: null, added: [] as any[] };
            tex.setFilter = (f: number) => { tex.filter = f; };
            tex.add = (name: any, _i: number, x: number, y: number, fw: number, fh: number) => {
              tex.added.push([name, x, y, fw, fh]);
              tex.frames[name] = frameOf(fw, fh);
              return tex.frames[name];
            };
            textures.set(key, tex);
          };
          made.push(g);
          return g;
        },
      },
    };
    return scene;
  }

  it('are drawn at the density of the screen and still measure their design size', () => {
    const Phaser = fakePhaser();
    (window as any).Phaser = Phaser;
    const g = fakeGame();
    const view = sharp.install(Phaser, g, frame(0, 0, 1340, 760), { width: 960, height: 540, smooth: true });
    const scene = sceneOf(g);
    // A 1920 by 1080 screen at two device pixels each shows 960 by 540 at four pixels a unit.
    expect(sharp.density(scene)).toBe(4);
    const tex = sharp.bake(scene, 'tile', 32, 32, (pen: any) => pen.fillRect(0, 0, 32, 32));
    expect(scene.made[0].calls[0]).toEqual(['scaleCanvas', 4, 4]);
    expect(scene.made[0].calls).toContainEqual(['generateTexture', 'tile', 128, 128]);
    expect(tex.source[0].resolution).toBe(4);
    expect(tex.filter).toBe(0);
    expect([tex.frames.__BASE.width, tex.frames.__BASE.height]).toEqual([32, 32]);
    expect(tex.frames.__BASE.data.sourceSize).toEqual({ w: 32, h: 32 });
    const f = sharp.cut(scene, tex, 1, 32, 0, 32, 40);
    expect(tex.added[0]).toEqual([1, 128, 0, 128, 160]);
    expect([f.width, f.height, f.cutWidth, f.cutHeight]).toEqual([32, 40, 128, 160]);
    view.destroy();
    delete (window as any).Phaser;
  });

  it('are drawn exactly as before in a game that is not sharp, and in a pixel-art one', () => {
    const Phaser = fakePhaser();
    const plain = sceneOf(fakeGame());
    expect(sharp.density(plain)).toBe(1);
    const tex = sharp.bake(plain, 'tile', 32, 32, (pen: any) => pen.fillRect(0, 0, 32, 32));
    expect(plain.made[0].calls.map((c: any[]) => c[0])).toEqual(['fillRect', 'generateTexture', 'destroy']);
    expect(plain.made[0].calls[1]).toEqual(['generateTexture', 'tile', 32, 32]);
    expect(tex.source[0].resolution).toBe(1);
    sharp.cut(plain, tex, 1, 32, 0, 32, 40);
    expect(tex.added[0]).toEqual([1, 32, 0, 32, 40]);

    const g = fakeGame();
    const view = sharp.install(Phaser, g, frame(0, 0, 1340, 760), { width: 960, height: 540, smooth: false });
    expect(sharp.density(sceneOf(g))).toBe(1);
    view.destroy();
  });
});
