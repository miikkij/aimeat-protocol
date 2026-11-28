/**
 * @file phaser/sharp.js
 * @description Sharp drawing for a game booted with `sharp: true`: the game keeps its design size
 *   as its unit (960 by 540, say) and is DRAWN at the size the screen really shows it, in device
 *   pixels. Nothing is stretched afterwards, so text, shapes and sprites have the edges they were
 *   drawn with.
 *
 *   THE FAULT THIS REMOVES. Under plain 'fit' the canvas holds design-size pixels and the browser
 *   stretches that picture to the window (and again by the device pixel ratio). Every edge is
 *   resampled: text goes soft, and pixel art gets columns of uneven width.
 *
 *   THE GAME'S CODE DOES NOT CHANGE. `this.scale.width`, a camera's width, its scroll, its bounds,
 *   its follow, a pointer's x and y and every position a scene writes stay in design units. Only
 *   three things know the drawing buffer is larger:
 *     the canvas       its width and height are the device pixels it covers, and its CSS size is
 *                      exactly that many device pixels, placed on a whole device pixel;
 *     each camera      its matrix is multiplied by the scale after Phaser built it, and for the
 *                      length of the render pass its rectangle is the buffer's, because the
 *                      renderer scissors and composites by that rectangle;
 *     each Text        its resolution follows the scale, so glyphs are rasterised at final size.
 *
 *   PHASER 4 HAS NO SETTING FOR THIS (the `resolution` of 3.15 is gone), and its renderer reads
 *   the buffer size in five places (the projection per batch, the camera scissor, the camera
 *   framebuffers, the pointer transform, the camera resize), so a second projection cannot be
 *   set from outside. The scale is therefore applied at the one transform every drawn object
 *   passes through: the camera matrix. The engine methods wrapped here are CameraManager.render,
 *   Camera.preRender, Camera.getWorldPoint (on the prototypes, and without effect for a game that
 *   did not ask) and the game's own ScaleManager.refresh. Read against Phaser 4.2.1; any other
 *   major version boots plain 'fit' instead (supported() below).
 *
 *   GENERATED ART IS DRAWN AT THE SAME DENSITY. A texture drawn with Graphics at 32 by 32 is a
 *   32 pixel bitmap whatever the screen is. bake() draws it at `density` times the size, marks
 *   the texture's resolution and gives its frames their design size, so a sprite made from it is
 *   still 32 wide to the game and to physics and is sampled about one texel to one pixel.
 *
 *   NOTHING HERE LOOPS. One pass over the display list per rendered frame sets a Text's
 *   resolution when it differs, which is what makes a text added later, or a window resized,
 *   need no call from the game.
 * @structure supported · prepare(game, spec) · install(game, frame, spec) → { apply, scale,
 *   destroy } · boxOf(frame) · density(scene) ·
 *   viewScale(scene) · bake(scene, key, w, h, draw) · cut(scene, texture, name, x, y, w, h) ·
 *   the engine wraps
 * @usage
 *   const h = await AIMEAT.phaser.game({ parent, width: 960, height: 540, sharp: true, scenes });
 *   // in a scene: lay out from this.scale.width / this.scale.height, as always
 * @version-history
 *   v1.1.0 — 2026-11-28 — prepare() registers the game before its first scene exists; `follow`
 *     for scale 'resize' (the frame's box in CSS pixels is the game size); the canvas is sized
 *     to the frame's content box, inside its border.
 *   v1.0.0 — 2026-11-28 — Initial: device-pixel canvas, the camera scale, Text resolution and
 *     dense generated textures.
 */

/** One state per sharp game. A game that is not in here is untouched by every wrap below. */
const STATE = new WeakMap();

/** The most device pixels the buffer may hold: a 4K screen's worth. Past it the buffer stops
 *  growing and the browser scales the last step, which costs less than a slow frame. */
const MAX_PIXELS = 3840 * 2160;

/** The highest Text resolution and texture density asked for. Text memory grows with the square. */
const MAX_DENSITY = 4;

/** The lowest Text resolution set: under it a glyph has too few pixels to be drawn at all. */
const MIN_TEXT = 0.5;

/**
 * Can this engine be driven the way this file drives it? Checked on the parts actually touched,
 * so a build that moved one of them boots plain 'fit' rather than a broken picture.
 * @param {any} Phaser
 * @returns {boolean}
 */
export function supported(Phaser) {
  if (!Phaser || !/^4\./.test(String(Phaser.VERSION || ''))) return false;
  const cams = Phaser.Cameras && Phaser.Cameras.Scene2D;
  if (!cams || !cams.Camera || !cams.CameraManager) return false;
  const cam = cams.Camera.prototype;
  const manager = cams.CameraManager.prototype;
  return !!cam && !!manager && typeof cam.preRender === 'function'
    && typeof cam.getWorldPoint === 'function' && typeof manager.render === 'function';
}

/**
 * The scale a camera's matrix is multiplied by and its rectangle is grown by, for one render pass.
 * @param {any} cam
 * @param {{ kx: number, ky: number }} st
 */
function toBuffer(cam, st) {
  const kx = st.kx;
  const ky = st.ky;
  const m = cam.matrix.matrix;
  // S(k) · M: a design-space point is scaled last, so scroll, zoom and rotation keep their meaning.
  m[0] *= kx; m[1] *= ky; m[2] *= kx; m[3] *= ky; m[4] *= kx; m[5] *= ky;
  // The viewport's place (and a shake's offset with it) is a translation in design units.
  const e = cam.matrixExternal.matrix;
  e[4] *= kx; e[5] *= ky;
  cam.matrixExternal.multiply(cam.matrix, cam.matrixCombined);
  // The renderer scissors, sizes framebuffers and composites by the camera rectangle.
  cam.__akRect = [cam._x, cam._y, cam._width, cam._height];
  cam._x = Math.round(cam._x * kx);
  cam._y = Math.round(cam._y * ky);
  cam._width = Math.round(cam._width * kx);
  cam._height = Math.round(cam._height * ky);
}

/**
 * Give a camera its design rectangle back once the pass is over.
 * @param {any} cam
 */
function toDesign(cam) {
  const r = cam.__akRect;
  if (!r) return;
  cam._x = r[0]; cam._y = r[1]; cam._width = r[2]; cam._height = r[3];
  cam.__akRect = null;
}

/**
 * Set every Text in a display list to the resolution the screen asks for. A Text whose
 * resolution the game set itself (neither 1 nor a value this file wrote) is left alone.
 * @param {any[]} list
 * @param {number} want
 */
function sharpenText(list, want) {
  for (let i = 0; i < list.length; i += 1) {
    const o = list[i];
    if (!o) continue;
    if (o.type === 'Text' && o.style) {
      const now = o.style.resolution;
      if (now !== want && (now === 1 || now === o.__akRes)) {
        o.__akRes = want;
        o.setResolution(want);
      }
    } else if (o.list && o.type === 'Container') {
      sharpenText(o.list, want);
    }
  }
}

/** Wrap the three engine methods once per page. Each one looks the game up in STATE first and
 *  calls straight through when it is not there. */
function wrapEngine(Phaser) {
  if (Phaser.__akSharpWrapped) return;
  Phaser.__akSharpWrapped = true;
  const cams = Phaser.Cameras.Scene2D;
  const manager = cams.CameraManager.prototype;
  const camera = cams.Camera.prototype;

  const baseRender = manager.render;
  manager.render = function (renderer, displayList) {
    const game = this.scene && this.scene.sys && this.scene.sys.game;
    const st = game ? STATE.get(game) : null;
    if (!st) return baseRender.call(this, renderer, displayList);
    const list = this.cameras;
    for (let i = 0; i < list.length; i += 1) list[i].__akSharp = st;
    if (displayList && typeof displayList.getChildren === 'function') {
      sharpenText(displayList.getChildren(), st.text);
    }
    st.pass += 1;
    try {
      return baseRender.call(this, renderer, displayList);
    } finally {
      st.pass -= 1;
      for (let i = 0; i < list.length; i += 1) toDesign(list[i]);
    }
  };

  const basePreRender = camera.preRender;
  camera.preRender = function () {
    basePreRender.call(this);
    const st = this.__akSharp;
    // Only inside a scene's own render pass: a camera a render texture owns is never scaled.
    if (st && st.pass > 0 && !this.__akRect) toBuffer(this, st);
  };

  const baseWorldPoint = camera.getWorldPoint;
  camera.getWorldPoint = function (x, y, output) {
    const st = this.__akSharp;
    // A pointer is in design units and the matrix ends in buffer pixels.
    if (st) return baseWorldPoint.call(this, x * st.kx, y * st.ky, output);
    return baseWorldPoint.call(this, x, y, output);
  };
}

/**
 * The texture density worth drawing generated art at on this screen: the scale the design size
 * reaches when the game takes the whole screen, rounded up, so art baked at boot is still at
 * least one texel per pixel in full screen.
 * @param {number} designW
 * @param {number} designH
 * @returns {number}
 */
function screenDensity(designW, designH) {
  const dpr = window.devicePixelRatio || 1;
  const sw = (window.screen && window.screen.width) || window.innerWidth || designW;
  const sh = (window.screen && window.screen.height) || window.innerHeight || designH;
  // A phone turned on its side has the two swapped; take the screen the long way round.
  const long = Math.max(sw, sh);
  const short = Math.min(sw, sh);
  const k = Math.min(long / designW, short / designH) * dpr;
  return Math.max(1, Math.min(MAX_DENSITY, Math.ceil(k - 0.05)));
}

/**
 * The frame's content box in viewport coordinates: the border box less the border. Off a stage
 * the frame has a border, and a canvas sized to the border box ran past the content box by the
 * border's width on each side and was cut there.
 * @param {HTMLElement} frame
 * @returns {{ left: number, top: number, width: number, height: number }}
 */
export function boxOf(frame) {
  return innerBox(frame);
}

/**
 * @param {HTMLElement} frame
 * @returns {{ left: number, top: number, width: number, height: number }}
 */
function innerBox(frame) {
  const r = frame.getBoundingClientRect();
  if (frame.nodeType !== 1 || typeof window.getComputedStyle !== 'function') {
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  const cs = window.getComputedStyle(frame);
  const l = parseFloat(cs.borderLeftWidth) || 0;
  const t = parseFloat(cs.borderTopWidth) || 0;
  const rt = parseFloat(cs.borderRightWidth) || 0;
  const b = parseFloat(cs.borderBottomWidth) || 0;
  return { left: r.left + l, top: r.top + t, width: r.width - l - rt, height: r.height - t - b };
}

/**
 * Register a game as sharp BEFORE its first scene is created (boot.js calls this from Phaser's
 * preBoot callback). The first scene's create() runs inside Phaser's own READY event, ahead of
 * anything a caller can attach to it, and art it bakes there has to find the density already:
 * registered only at install(), a game's first scene drew its sprites at one texel a unit.
 * The scale stays 1 until install() has sized the canvas, so nothing is scaled early.
 *
 * @param {any} g  the Phaser.Game
 * @param {{ width: number, height: number, smooth: boolean, follow?: boolean }} spec
 * @returns {{ kx: number, ky: number, text: number, pass: number, density: number, smooth: boolean }}
 */
export function prepare(g, spec) {
  const st = {
    kx: 1, ky: 1, text: 1, pass: 0,
    // Under 'resize' a design unit is a CSS pixel, so the density is the device pixel ratio.
    density: !spec.smooth ? 1 : (spec.follow
      ? Math.max(1, Math.min(MAX_DENSITY, Math.ceil((window.devicePixelRatio || 1) - 0.05)))
      : screenDensity(spec.width, spec.height)),
    smooth: !!spec.smooth,
  };
  STATE.set(g, st);
  return st;
}

/**
 * Take over the sizing of a booted game. The game must have been configured with Scale.NONE and
 * no auto-centre (boot.js does that when `sharp` is asked and supported() said yes).
 *
 * @param {any} Phaser
 * @param {any} g      the Phaser.Game
 * @param {HTMLElement} frame  the .ak-phaser element the canvas sits in
 * @param {{ width: number, height: number, smooth: boolean, follow?: boolean }} spec  the design
 *   size, whether generated art is drawn dense and smooth (false for a pixel-art game), and
 *   `follow` for scale 'resize': the design size is then the frame's box in CSS pixels
 * @returns {{ apply: () => void, scale: () => number, resize: (w: number, h: number) => void,
 *   destroy: () => void }}
 */
export function install(Phaser, g, frame, spec) {
  wrapEngine(Phaser);
  const sm = g.scale;
  const canvas = g.canvas;
  let designW = spec.width;
  let designH = spec.height;
  const st = STATE.get(g) || prepare(g, spec);

  // Phaser calls refresh() on its own (a window resize, full screen, an orientation change) and
  // would then do two things this mode undoes: hand every full-size camera the buffer size, and
  // put pointers in buffer pixels. Naming a previous size no camera has skips the first; the
  // second is set back to design units straight after.
  const baseRefresh = sm.refresh;
  sm.refresh = function () {
    const out = baseRefresh.call(this, -1, -1);
    const b = this.canvasBounds;
    if (b && b.width > 0 && b.height > 0) this.displayScale.set(designW / b.width, designH / b.height);
    return out;
  };

  /** @type {any} */
  let media = null;
  const onDensity = function () { apply(); };

  /** Watch for the device pixel ratio changing: browser zoom, or a move to another screen. */
  function watchDensity() {
    if (typeof window.matchMedia !== 'function') return;
    if (media) media.removeEventListener('change', onDensity);
    media = window.matchMedia('(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)');
    media.addEventListener('change', onDensity);
  }

  /**
   * Give the game a new design size: the game size, and every camera that covered the old one.
   * Phaser's own resize handler is not used for the cameras, because it would hand them the
   * buffer size.
   * @param {number} w
   * @param {number} h
   */
  function redesign(w, h) {
    const oldW = designW;
    const oldH = designH;
    designW = w;
    designH = h;
    sm.gameSize.setSize(w, h);
    for (const scene of g.scene.scenes) {
      const list = scene.cameras && scene.cameras.cameras ? scene.cameras.cameras : [];
      for (const cam of list) {
        if (cam._x === 0 && cam._y === 0 && cam._width === oldW && cam._height === oldH) cam.setSize(w, h);
      }
    }
  }

  /** Size the buffer to the device pixels the design size covers inside the frame. */
  function apply() {
    const box = innerBox(frame);
    // A collapsed box is a hidden panel, not a resize.
    if (box.width < 1 || box.height < 1) return;
    // Under 'resize' the design size IS the box, in CSS pixels, as Phaser's Scale.RESIZE has it.
    // The refresh() below then tells every scene, with the game size as always.
    if (spec.follow) {
      const w = Math.max(1, Math.floor(box.width));
      const h = Math.max(1, Math.floor(box.height));
      if (w !== designW || h !== designH) redesign(w, h);
    }
    const dpr = window.devicePixelRatio || 1;
    const fit = Math.min(box.width / designW, box.height / designH);
    // Rounded down, so the canvas is never a fraction of a pixel wider than the box it sits in.
    let bw = Math.max(1, Math.floor(designW * fit * dpr + 0.001));
    let bh = Math.max(1, Math.floor(designH * fit * dpr + 0.001));
    // What the canvas covers, in device pixels. The buffer equals it unless the cap applies.
    const coverW = bw;
    const coverH = bh;
    if (bw * bh > MAX_PIXELS) {
      const shrink = Math.sqrt(MAX_PIXELS / (bw * bh));
      bw = Math.max(1, Math.round(bw * shrink));
      bh = Math.max(1, Math.round(bh * shrink));
    }

    st.kx = bw / designW;
    st.ky = bh / designH;
    // Two decimals up: a Text canvas a fraction larger than needed is sharp, one smaller is not.
    // Below one too (a small window on a plain display): glyphs drawn at their final size are
    // clearer than larger ones the filter shrinks.
    st.text = Math.min(MAX_DENSITY, Math.max(MIN_TEXT, Math.ceil(Math.max(st.kx, st.ky) * 100) / 100));

    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    sm.baseSize.setSize(bw, bh);

    // The CSS box is exactly the device pixels covered, and it starts on a whole device pixel:
    // a canvas that starts at 78.75 is resampled by the compositor however exact its size is.
    const left = Math.round(box.left * dpr + (box.width * dpr - coverW) / 2) / dpr - box.left;
    const top = Math.round(box.top * dpr + (box.height * dpr - coverH) / 2) / dpr - box.top;
    const css = canvas.style;
    css.width = (coverW / dpr) + 'px';
    css.height = (coverH / dpr) + 'px';
    css.marginLeft = left + 'px';
    css.marginTop = top + 'px';

    sm.refresh();
    watchDensity();
  }

  apply();

  return {
    apply: apply,
    scale: function () { return st.kx; },
    resize: function (w, h) {
      if (!w || !h || spec.follow) return;
      redesign(w, h);
      apply();
    },
    destroy: function () {
      if (media) media.removeEventListener('change', onDensity);
      media = null;
      STATE.delete(g);
    },
  };
}

/**
 * How many texels per design unit generated art is drawn at in this game: 1 unless the game is
 * sharp and smooth.
 * @param {any} scene
 * @returns {number}
 */
export function density(scene) {
  const game = scene && (scene.game || (scene.sys && scene.sys.game));
  const st = game ? STATE.get(game) : null;
  return st ? st.density : 1;
}

/**
 * How many device pixels one design unit covers in this game right now: 1 unless the game is
 * sharp. A module that paints its own canvas texture (a backdrop) sizes the canvas by it.
 * @param {any} scene
 * @returns {number}
 */
export function viewScale(scene) {
  const game = scene && (scene.game || (scene.sys && scene.sys.game));
  const st = game ? STATE.get(game) : null;
  return st ? Math.max(st.kx, st.ky) : 1;
}

/**
 * Give a frame its design size while its cut stays in texels. A sprite reads its width, its
 * origin and its physics body from these, and the renderer divides the cut by the resolution.
 * @param {any} frame
 * @param {number} d
 */
function designSize(frame, d) {
  const w = frame.cutWidth / d;
  const h = frame.cutHeight / d;
  frame.width = w;
  frame.height = h;
  frame.halfWidth = w / 2;
  frame.halfHeight = h / 2;
  frame.centerX = Math.floor(w / 2);
  frame.centerY = Math.floor(h / 2);
  if (frame.data && frame.data.sourceSize) {
    frame.data.sourceSize.w = w;
    frame.data.sourceSize.h = h;
  }
}

/**
 * Draw a texture with Graphics, at the game's density. `draw` gets a Graphics whose units are
 * design units, exactly as if it were drawing a `w` by `h` texture, and the texture it becomes
 * is `w` by `h` to everything that uses it.
 *
 * An existing key is left alone, as generateTexture would draw over the old canvas.
 *
 * @param {any} scene
 * @param {string} key
 * @param {number} w  design units
 * @param {number} h
 * @param {(g: any) => void} draw
 * @returns {any} the texture
 */
export function bake(scene, key, w, h, draw) {
  if (scene.textures.exists(key)) return scene.textures.get(key);
  const d = density(scene);
  const g = scene.make.graphics({ add: false });
  if (d !== 1) g.scaleCanvas(d, d);
  draw(g);
  g.generateTexture(key, Math.ceil(w * d), Math.ceil(h * d));
  g.destroy();
  const texture = scene.textures.get(key);
  if (d !== 1) {
    const Phaser = /** @type {any} */ (window).Phaser;
    texture.setFilter(Phaser.Textures.FilterMode.LINEAR);
    for (const source of texture.source) source.resolution = d;
    for (const name in texture.frames) designSize(texture.frames[name], d);
    texture.customData = Object.assign(texture.customData || {}, { akDensity: d });
  }
  return texture;
}

/**
 * Add a frame to a baked texture, named in design units.
 * @param {any} scene
 * @param {any} texture
 * @param {string|number} name
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @returns {any} the frame
 */
export function cut(scene, texture, name, x, y, w, h) {
  const d = density(scene);
  if (d === 1) return texture.add(name, 0, x, y, w, h);
  const frame = texture.add(name, 0, Math.round(x * d), Math.round(y * d), Math.round(w * d), Math.round(h * d));
  if (frame) designSize(frame, d);
  return frame;
}
