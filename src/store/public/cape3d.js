// 3D capes you can turn with the mouse, on their own or on a player's skin.
// One hidden WebGL canvas draws every view and each view copies its picture out, because browsers only allow a few WebGL canvases per page.
// All sizes are in Minecraft pixels: a cape is a 10 x 16 x 1 box, a player is 32 tall.
(function () {
  const C = window.Capeify;
  const STILL = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FOV = 0.52;
  const MAX_PITCH = Math.PI / 2;
  const DRAG_STARTS_PX = 4;
  const BUSY_MS = 10000;

  // ---------- 4x4 matrices, column by column like WebGL wants them ----------
  const times = (a, b) => {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return o;
  };
  const move = (x, y, z) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  const turnX = (a) => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]); };
  const turnY = (a) => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]); };
  const lens = (aspect) => {
    const f = 1 / Math.tan(FOV / 2), near = 1, far = 400;
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
  };

  // ---------- WebGL ----------
  const VERTEX = 'attribute vec3 p; attribute vec3 n; attribute vec2 t; attribute vec4 e; uniform mat4 see; uniform mat4 turn; varying vec2 uv; varying vec4 edge; varying vec3 face;'
    + 'void main() { uv = t; edge = e; face = mat3(turn) * n; gl_Position = see * turn * vec4(p, 1.0); }';
  const PIXEL = 'precision mediump float; uniform sampler2D skin; uniform float solid; uniform vec2 size; varying vec2 uv; varying vec4 edge; varying vec3 face;'
    + 'void main() { vec4 c = texture2D(skin, clamp(uv, edge.xy, edge.zw) / size); if (solid < 0.5 && c.a < 0.5) discard; vec3 f = normalize(face);'
    + 'float light = 0.62 + 0.34 * max(dot(f, normalize(vec3(0.35, 0.5, 1.0))), 0.0) + 0.16 * max(dot(f, normalize(vec3(-0.9, 0.4, 0.3))), 0.0);'
    + 'gl_FragColor = vec4(c.rgb * light, 1.0); }';
  let gl = null;
  let at = null;
  let boxes = new Map();
  let pictures = new Map();
  const sheet = document.createElement('canvas');

  function setUp() {
    gl = sheet.getContext('webgl', { alpha: true, antialias: true });
    if (!gl) return;
    const part = (kind, text) => { const s = gl.createShader(kind); gl.shaderSource(s, text); gl.compileShader(s); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, part(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(prog, part(gl.FRAGMENT_SHADER, PIXEL));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { gl = null; return; }
    gl.useProgram(prog);
    at = {};
    for (const a of ['p', 'n', 't', 'e']) { at[a] = gl.getAttribLocation(prog, a); gl.enableVertexAttribArray(at[a]); }
    for (const u of ['see', 'turn', 'size', 'solid']) at[u] = gl.getUniformLocation(prog, u);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
    boxes = new Map();
    pictures = new Map();
  }
  sheet.addEventListener('webglcontextlost', (e) => { e.preventDefault(); gl = null; });
  sheet.addEventListener('webglcontextrestored', () => { setUp(); views.forEach((v) => { v.dirty = true; }); wake(); });

  /** A box whose faces are cut from the texture at (u, v) the way Minecraft unfolds one: edge, front, edge, back, with top and bottom above. */
  function box(u, v, w, h, d, grow, mirror) {
    const key = [u, v, w, h, d, grow, mirror].join();
    if (boxes.has(key)) return boxes.get(key);
    const x = w / 2 + grow, y = h / 2 + grow, z = d / 2 + grow;
    // Each face: its normal, its corners seen from outside (top left, top right, bottom left, bottom right) and its part of the texture.
    const faces = [
      [[0, 0, 1], [[-x, y, z], [x, y, z], [-x, -y, z], [x, -y, z]], [u + d, v + d, w, h]],
      [[0, 0, -1], [[x, y, -z], [-x, y, -z], [x, -y, -z], [-x, -y, -z]], [u + 2 * d + w, v + d, w, h]],
      [[-1, 0, 0], [[-x, y, -z], [-x, y, z], [-x, -y, -z], [-x, -y, z]], [mirror ? u + d + w : u, v + d, d, h]],
      [[1, 0, 0], [[x, y, z], [x, y, -z], [x, -y, z], [x, -y, -z]], [mirror ? u : u + d + w, v + d, d, h]],
      [[0, 1, 0], [[-x, y, -z], [x, y, -z], [-x, y, z], [x, y, z]], [u + d, v, w, d]],
      [[0, -1, 0], [[-x, -y, z], [x, -y, z], [-x, -y, -z], [x, -y, -z]], [u + d + w, v, w, d]],
    ];
    const data = [];
    for (const [n, c, [tu, tv, tw, th]] of faces) {
      const l = mirror ? tu + tw : tu, r = mirror ? tu : tu + tw;
      const uv = [[l, tv], [r, tv], [l, tv + th], [r, tv + th]];
      // Smoothed edges can sample a hair outside the face, so the shader keeps every pixel inside its own part of the texture.
      const edge = [tu + 0.05, tv + 0.05, tu + tw - 0.05, tv + th - 0.05];
      for (const i of [0, 2, 1, 1, 2, 3]) data.push(...c[i], ...n, ...uv[i], ...edge);
    }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    boxes.set(key, buf);
    return buf;
  }

  /** A picture as a WebGL texture, sent to the graphics card once. */
  function use(pic) {
    if (!pictures.has(pic)) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pic);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      pictures.set(pic, tex);
    }
    gl.bindTexture(gl.TEXTURE_2D, pictures.get(pic));
  }
  function forget(pic) {
    if (gl && pictures.has(pic)) gl.deleteTexture(pictures.get(pic));
    pictures.delete(pic);
  }

  function draw(pic, b, turn, solid) {
    use(pic);
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.vertexAttribPointer(at.p, 3, gl.FLOAT, false, 48, 0);
    gl.vertexAttribPointer(at.n, 3, gl.FLOAT, false, 48, 12);
    gl.vertexAttribPointer(at.t, 2, gl.FLOAT, false, 48, 24);
    gl.vertexAttribPointer(at.e, 4, gl.FLOAT, false, 48, 32);
    gl.uniform2f(at.size, pic.width, pic.height);
    gl.uniform1f(at.solid, solid ? 1 : 0);
    gl.uniformMatrix4fv(at.turn, false, turn);
    gl.drawArrays(gl.TRIANGLES, 0, 36);
  }

  // ---------- textures ----------
  const paper = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('picture')); i.src = src; });
  /** A cape we only have the front of: the edges carry on the outside pixels and the inside is the front, darker. */
  function fromFront(rows) {
    const front = C.cape(rows);
    const c = paper(64, 32), x = c.getContext('2d');
    x.imageSmoothingEnabled = false;
    x.drawImage(front, 1, 1);
    x.drawImage(front, 0, 0, 1, 16, 0, 1, 1, 16);
    x.drawImage(front, 9, 0, 1, 16, 11, 1, 1, 16);
    x.drawImage(front, 0, 0, 10, 1, 1, 0, 10, 1);
    x.drawImage(front, 0, 15, 10, 1, 11, 0, 10, 1);
    x.drawImage(front, 12, 1);
    x.fillStyle = 'rgba(0, 0, 0, 0.45)';
    x.fillRect(12, 1, 10, 16);
    return c;
  }
  const capes = new Map();
  /** The cape's texture. The same picture is shared by every view that shows it. */
  function capeTexture(p) {
    if (!capes.has(p.key)) capes.set(p.key, p.full ? load(p.full).catch(() => fromFront(p.texture)) : Promise.resolve(fromFront(p.texture)));
    return capes.get(p.key);
  }
  /** Skins from before 2014 are half as tall and have no left arm, left leg or outer layer below the head. */
  async function skinTexture(player) {
    const img = await load(player.skin);
    const c = paper(img.width, img.height), x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    const old = img.height < img.width;
    const s = img.width / 64;
    const hat = x.getImageData(32 * s, 0, 32 * s, 16 * s).data;
    let seeThrough = !old; // on an old skin, a hat with no see-through pixel is just a filled in background
    for (let i = 3; i < hat.length && !seeThrough; i += 4) seeThrough = hat[i] < 128;
    // Drawn at the usual size, so every box can use the same places on it.
    const small = paper(64, old ? 32 : 64), y = small.getContext('2d');
    y.imageSmoothingEnabled = false;
    y.drawImage(c, 0, 0, small.width, small.height);
    return { pic: small, old, hat: seeThrough, slim: Boolean(player.slim) };
  }

  // ---------- what gets drawn ----------
  function drawCape(v, base) {
    if (v.cape) draw(v.cape, box(0, 0, 10, 16, 1, 0), base, true);
  }
  function drawPlayer(v, base, time) {
    const { pic, old, hat, slim } = v.player;
    const swing = STILL ? 0 : Math.sin(time * 1.6) * 0.16;
    const arm = slim ? 3 : 4;
    const limb = (x, y, angle, inside, outside, w, mirror) => {
      const m = times(times(times(base, move(x, y, 0)), turnX(angle)), move(0, -6, 0));
      draw(pic, box(inside[0], inside[1], w, 12, 4, 0, mirror), m, true);
      if (!old) draw(pic, box(outside[0], outside[1], w, 12, 4, 0.25), m, false);
    };
    const head = times(base, move(0, 12, 0));
    draw(pic, box(0, 0, 8, 8, 8, 0), head, true);
    if (hat) draw(pic, box(32, 0, 8, 8, 8, 0.5), head, false);
    const body = times(base, move(0, 2, 0));
    draw(pic, box(16, 16, 8, 12, 4, 0), body, true);
    if (!old) draw(pic, box(16, 32, 8, 12, 4, 0.25), body, false);
    limb(-(4 + arm / 2), 8, swing, [40, 16], [40, 32], arm);
    limb(4 + arm / 2, 8, -swing, old ? [40, 16] : [32, 48], [48, 48], arm, old);
    limb(-2, -4, -swing, [0, 16], [0, 32], 4);
    limb(2, -4, swing, old ? [0, 16] : [16, 48], [0, 48], 4, old);
    if (!v.cape) return;
    // Hangs from the shoulders on the player's back, tilted out so it clears the legs.
    const lift = 0.14 + (STILL ? 0 : Math.sin(time * 0.9) * 0.05);
    draw(v.cape, box(0, 0, 10, 16, 1, 0), times(times(times(times(base, move(0, 8, -2.3)), turnX(lift)), move(0, -8, -0.5)), turnY(Math.PI)), true);
  }

  function paint(v, time) {
    const w = Math.round(v.canvas.clientWidth * v.dpr), h = Math.round(v.canvas.clientHeight * v.dpr);
    if (!w || !h) return;
    if (v.canvas.width !== w || v.canvas.height !== h) { v.canvas.width = w; v.canvas.height = h; }
    if (sheet.width < w || sheet.height < h) { sheet.width = Math.max(sheet.width, w); sheet.height = Math.max(sheet.height, h); }
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // Far enough back that the whole thing fits at any angle, in a wide box or a narrow one.
    const [tall, wide] = v.player ? [36, 22] : [18.6, 12.6];
    const aspect = w / h;
    const away = Math.max(tall, wide / aspect) / 2 / Math.tan(FOV / 2) / v.zoom + (v.player ? 4 : 1.5);
    const bob = v.idle && !STILL ? Math.sin(time * 1.1) * 0.25 : 0;
    gl.uniformMatrix4fv(at.see, false, times(lens(aspect), move(0, bob, -away)));
    const base = times(turnX(v.pitch), turnY(v.yaw));
    if (v.player) drawPlayer(v, base, time); else drawCape(v, base);
    const x = v.canvas.getContext('2d');
    x.clearRect(0, 0, w, h);
    x.drawImage(sheet, 0, sheet.height - h, w, h, 0, 0, w, h);
  }

  // ---------- one loop for every view, stopped while nothing moves ----------
  const views = new Set();
  let frame = 0;
  let before = 0;
  const FULL = Math.PI * 2;

  /** Moves a view on by dt seconds. True while it still has somewhere to go. */
  function step(v, dt, time) {
    if (v.dragging) return true;
    if (Math.abs(v.spin) > 0.02) {
      v.yaw += v.spin * dt;
      v.spin *= Math.exp(-3 * dt);
      return true;
    }
    if (STILL) return false;
    if (v.idle) {
      if (!v.held) {
        const goal = v.rest[0] + Math.sin(time * 0.7) * 0.42, k = Math.min(1, dt * 4);
        v.yaw += (goal - v.yaw) * k;
        v.pitch += (v.rest[1] - v.pitch) * k;
      }
      return true; // it always floats a little
    }
    if (v.over) { v.yaw += dt * 1.5; v.held = false; return true; }
    if (v.held) return false;
    const off = ((((v.rest[0] - v.yaw) % FULL) + FULL * 1.5) % FULL) - Math.PI;
    if (Math.abs(off) + Math.abs(v.rest[1] - v.pitch) < 0.005) return false;
    v.yaw += off * Math.min(1, dt * 7);
    v.pitch += (v.rest[1] - v.pitch) * Math.min(1, dt * 7);
    return true;
  }
  function loop(now) {
    frame = 0;
    const dt = Math.min(0.05, (now - before) / 1000 || 0);
    before = now;
    let more = false;
    for (const v of views) {
      if (!v.visible) continue;
      const moving = step(v, dt, now / 1000);
      if ((moving || v.dirty) && gl) { v.dirty = false; paint(v, now / 1000); }
      more = more || moving;
    }
    if (more) wake();
  }
  function wake() { if (!frame) frame = requestAnimationFrame(loop); }
  window.addEventListener('resize', () => { views.forEach((v) => { v.dirty = true; }); wake(); });

  /**
   * Puts a 3D cape into `parent`, or returns null if this browser can't draw 3D (the page then keeps its flat picture).
   * idle: it sways on its own. Without it the cape rests at an angle and spins while the mouse is over `hover`.
   */
  C.view3d = function (parent, { idle = false, rest = [-0.5, 0.12], zoom = 1, hover = null, label = '' } = {}) {
    if (!gl) return null;
    const canvas = C.el('canvas', 'view3d');
    const v = { canvas, idle, rest, zoom, yaw: rest[0], pitch: rest[1], spin: 0, dpr: Math.min(2, window.devicePixelRatio || 1), cape: null, player: null, visible: true, dirty: true, dragging: false, held: false, over: false, touchedAt: 0, ask: 0 };
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', label);
    parent.appendChild(canvas);
    views.add(v);
    const seen = window.IntersectionObserver && new IntersectionObserver((list) => {
      v.visible = list[list.length - 1].isIntersecting;
      v.dirty = true;
      wake();
    });
    if (seen) seen.observe(canvas);

    let from = null;
    let dragged = false;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      from = { x: e.clientX, y: e.clientY, at: e.timeStamp };
      dragged = false;
    });
    canvas.addEventListener('pointermove', (e) => {
      if (from && !e.buttons) return drop(e); // let go outside, where this canvas couldn't see it
      if (!from) return;
      const dx = e.clientX - from.x, dy = e.clientY - from.y;
      if (!v.dragging) {
        if (Math.hypot(dx, dy) < DRAG_STARTS_PX) return;
        v.dragging = v.held = dragged = true;
        canvas.setPointerCapture(e.pointerId);
        canvas.classList.add('grabbed');
      }
      v.yaw += dx * 0.011;
      v.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, v.pitch + dy * 0.011));
      v.spin = (dx * 0.011) / Math.max(0.008, (e.timeStamp - from.at) / 1000);
      from = { x: e.clientX, y: e.clientY, at: e.timeStamp };
      v.touchedAt = Date.now();
      v.dirty = true;
      wake();
    });
    const drop = (e) => {
      if (v.dragging && (STILL || e.timeStamp - from.at > 80)) v.spin = 0; // held still before letting go
      v.spin = Math.max(-9, Math.min(9, v.spin));
      from = null;
      v.dragging = false;
      canvas.classList.remove('grabbed');
      wake();
    };
    for (const k of ['pointerup', 'pointercancel']) canvas.addEventListener(k, (e) => from && drop(e));
    // The cape can sit inside a link: turning it must not follow the link.
    canvas.addEventListener('click', (e) => { if (dragged) { e.preventDefault(); e.stopPropagation(); dragged = false; } });
    if (hover) {
      hover.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { v.over = true; wake(); } });
      hover.addEventListener('pointerleave', () => { v.over = false; wake(); });
    }
    if (idle) {
      canvas.tabIndex = 0;
      canvas.addEventListener('keydown', (e) => {
        const go = { ArrowLeft: [-0.25, 0], ArrowRight: [0.25, 0], ArrowUp: [0, -0.2], ArrowDown: [0, 0.2] }[e.key];
        if (!go) return;
        e.preventDefault();
        v.held = true;
        v.touchedAt = Date.now();
        v.yaw += go[0];
        v.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, v.pitch + go[1]));
        v.dirty = true;
        wake();
      });
    }

    const changed = () => { v.dirty = true; wake(); };
    /** Back to its resting angle: it glides there, or jumps if this person asked for less motion. */
    const rested = () => {
      v.held = false;
      v.spin = 0;
      if (STILL) [v.yaw, v.pitch] = v.rest;
      changed();
    };
    return {
      canvas,
      /** p: a cape from the catalog. */
      async cape(p) {
        const mine = ++v.ask;
        canvas.setAttribute('aria-label', p.name);
        const pic = await capeTexture(p);
        if (mine === v.ask) { v.cape = pic; changed(); }
      },
      /** { skin, slim } from /api/skin puts the cape on that player, null takes it off again. Rejects if the skin can't be drawn. */
      async player(who) {
        const next = who ? await skinTexture(who) : null;
        if (v.player) forget(v.player.pic);
        v.player = next;
        v.rest = next ? [Math.PI - 0.5, 0.1] : rest;
        rested();
      },
      /** Someone is turning it, or just did. */
      busy: () => v.dragging || Date.now() - v.touchedAt < BUSY_MS,
      reset: rested,
      remove() { if (seen) seen.disconnect(); views.delete(v); canvas.remove(); },
    };
  };
  setUp();
})();
