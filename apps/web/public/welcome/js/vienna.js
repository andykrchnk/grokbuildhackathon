// The prize: the library of WU Vienna, where the hackathon was held, and the SPACEXSI mark in its sky, drawn with letters.
// The library is a model of our own, measured in photographs (campus.js). It is rendered in grey first. Then every cell looks at eight
// tones inside itself and takes the letter whose ink lies most like them, so the letters draw edges and not only light and shade.
// The pointer leaves smoke behind: a small simulation of moving air carries it. It bends the picture and changes its letters.
(function () {
  const {
    AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, DataTexture, DoubleSide, LinearFilter, Mesh, NearestFilter, NoToneMapping,
    OrthographicCamera, PerspectiveCamera, PlaneGeometry, RGBAFormat, Scene, ShaderMaterial, Vector2, Vector3, Vector4, WebGLRenderTarget,
  } = THREE;
  const { clamp, mix } = StageKit, CAMPUS = window.CAMPUS;

  /* ---------- Letters ---------- */

  // Every letter, digit and sign of ASCII. They are sorted by their ink later, the lightest first.
  const LETTERS = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), FONT = '700 {px}px "Plus Jakarta Sans", ui-monospace, monospace';

  /** Draws all letters for cells of cw x ch pixels: the picture of each, and how much ink lies in each of its eight parts (2 wide, 4 high). */
  function typeset(cw, ch) {
    const fine = 8, W = cw * fine, H = ch * fine, n = LETTERS.length, c = document.createElement('canvas'); c.width = W * n; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true }), px = H * 1.02; g.font = FONT.replace('{px}', px.toFixed(1)); g.fillStyle = '#fff'; g.textBaseline = 'alphabetic';
    const bar = []; LETTERS.forEach((l, i) => {
      const box = g.measureText(l), wide = Math.max(1, box.actualBoundingBoxRight + box.actualBoundingBoxLeft), k = Math.min(1.1, (W * 0.94) / wide), tall = (box.actualBoundingBoxAscent + box.actualBoundingBoxDescent) / H;
      // Letters like l and | draw stripes when many stand side by side. A flat wall uses them last.
      bar.push(tall < 0.4 ? 0 : 1 - clamp(((wide * k) / W - 0.3) / 0.25));
      g.save(); g.beginPath(); g.rect(i * W, 0, W, H); g.clip(); g.translate(i * W + W / 2, H * 0.79); g.scale(k, 1); g.fillText(l, (box.actualBoundingBoxLeft - box.actualBoundingBoxRight) / 2, 0); g.restore();
    });
    const data = g.getImageData(0, 0, c.width, H).data, dots = LETTERS.map(() => new Float32Array(cw * ch)), ink = LETTERS.map(() => new Float32Array(8));
    for (let i = 0; i < n; i++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const a = data[(y * c.width + i * W + x) * 4 + 3] / 255; if (!a) continue;
      dots[i][Math.floor(y / fine) * cw + Math.floor(x / fine)] += a / (fine * fine); ink[i][Math.floor(y / H * 4) * 2 + (x * 2 >= W ? 1 : 0)] += a / (W * H / 8);
    }
    // The fullest letter stands for white. Each part is measured by the most ink that any letter has there.
    const most = Array.from({ length: 8 }, (_, k) => ink.map((v) => v[k]).sort((a, b) => b - a)[4]), mean = ink.map((v, i) => { for (let k = 0; k < 8; k++) v[k] = Math.min(1, v[k] / most[k]); return v.reduce((a, b) => a + b) / 8; });
    const order = LETTERS.map((_, i) => i).sort((a, b) => mean[a] - mean[b]), print = new Uint8Array(cw * n * ch * 4), parts = new Uint8Array(n * 3 * 4);
    order.forEach((i, at) => {
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) print[(y * cw * n + at * cw + x) * 4] = Math.round(255 * Math.min(1, dots[i][y * cw + x] * 1.4));
      for (let k = 0; k < 8; k++) parts[((k >> 2) * n + at) * 4 + (k & 3)] = Math.round(255 * ink[i][k]);
      // The third row leads from the ink that is wanted to the first letter that has as much.
      const want = at / (n - 1), first = order.findIndex((j) => mean[j] >= want); parts[(2 * n + at) * 4] = first < 0 ? n - 1 : first; parts[(2 * n + at) * 4 + 1] = Math.round(255 * bar[i]);
    });
    const texture = (pixels, w, h) => { const t = new DataTexture(pixels, w, h, RGBAFormat); t.minFilter = t.magFilter = NearestFilter; t.needsUpdate = true; return t; };
    return { print: texture(print, cw * n, ch), parts: texture(parts, n, 3) };
  }

  /* ---------- The campus ---------- */

  const unpack = (text, Type) => { const s = atob(text), b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return new Type(b.buffer); };
  const WHITE = 0, STRIP = 1, HALL = 2, DOORS = 3, DARK = 4, SCREEN = 5, UNDER = 6, FLANK = 7, GROUND = 8, TETRIS = 9, PLAIN = 10, LINE = 11, RAIL = 12, LINK = 13, SIDEWIN = 14, SLABS = 15, RUST = 16;

  /** The faces of the model as triangles. `ground` chooses the square, otherwise everything that stands on it. */
  function faces(ground) {
    const F = unpack(CAMPUS.faces, Float32Array), P = unpack(CAMPUS.points, Int16Array), T = unpack(CAMPUS.tris, Uint16Array), [W, H] = CAMPUS.size, wide = CAMPUS.width;
    const pos = [], metre = [], glow = [], room = [], nor = []; let t = 0;
    for (let i = 0; i < F.length; i += wide) {
      const f = F.subarray(i, i + wide), end = t + f[21] * 3; if ((f[0] === GROUND) !== ground) { t = end; continue; }
      for (; t < end; t++) {
        const u = P[T[t] * 2] / 100, v = P[T[t] * 2 + 1] / 100; for (let k = 0; k < 3; k++) pos.push(f[1 + k] + f[4 + k] * u + f[7 + k] * v);
        metre.push(u, v); glow.push((f[13] + (u - f[15]) / f[17] + 0.5) / W, (f[14] + (v - f[16]) / f[18] + 0.5) / H); room.push(f[0], f[19], f[20]); nor.push(f[10], f[11], f[12]);
      }
    }
    return solid({ position: [pos, 3], metre: [metre, 2], glow: [glow, 2], room: [room, 3], normal: [nor, 3] });
  }
  function solid(list) { const g = new BufferGeometry(); for (const [name, [values, n]] of Object.entries(list)) g.setAttribute(name, new BufferAttribute(new Float32Array(values), n)); return g; }

  /** The edges of the library, where two faces meet: thin bright ribbons that always turn their flat side to the eye. */
  function edges() {
    const pos = [], other = [], edge = []; for (const [a, b, c, d, e, f, power] of CAMPUS.edges) for (const [end, side] of [[0, 1], [0, -1], [1, 1], [0, -1], [1, -1], [1, 1]]) { pos.push(...(end ? [d, e, f] : [a, b, c])); other.push(...(end ? [a, b, c] : [d, e, f])); edge.push(end ? -side : side, power); }
    return solid({ position: [pos, 3], other: [other, 3], edge: [edge, 2] });
  }

  // People who cross the square: where their way begins, its direction and length, how fast they walk, and when they started.
  const PEOPLE = [
    [6, 34, -1, -0.12, 34, 1.25, 0.2, 1], [8, 35, -1, -0.1, 34, 1.22, 0.215, 0.8], [-34, 22, 1, 0.1, 40, 1.35, 0.55, 0.9], [-6, 17, -1, 0.05, 26, 1.1, 0.7, 0.7], [18, 12, -0.7, 0.7, 30, 1.3, 0.1, 1],
    [22, 40, -1, 0.02, 30, 1.4, 0.45, 0.85], [-44, 34, 1, -0.05, 38, 1.2, 0.35, 0.95], [10, 5, 0.05, -1, 30, 1.2, 0.62, 0.75], [-20, 10, 1, 0.06, 24, 1.15, 0.9, 0.8], [-58, 26, 1, 0.1, 40, 1.3, 0.05, 0.7], [13, 26, -1, 0.2, 26, 1.1, 0.83, 0.9],
  ];
  function crowd() {
    const pos = [], corner = [], way = [], walk = [];
    for (const [x, z, dx, dz, long, speed, start, tone] of PEOPLE) for (const [i, j] of [[-1, 0], [1, 0], [1, 1], [-1, 0], [1, 1], [-1, 1]]) { pos.push(x, 0, z); corner.push(i * 0.75, j * 1.95); way.push(dx, dz, long, tone); walk.push(speed, start); }
    return solid({ position: [pos, 3], corner: [corner, 2], way: [way, 4], walk: [walk, 2] });
  }
  // Birds that circle over the roof: the middle of their round, its size, their span, their phase.
  const BIRDS = [[2, 35, -14, 8, 1.7, 0], [5, 34, -16, 8, 1.6, 0.35], [-1, 36.5, -15, 8.5, 1.6, 0.6], [7, 37, -12, 7, 1.5, 0.9], [-4, 34.5, -18, 7.5, 1.6, 1.3]];
  function flock() {
    const pos = [], wing = [], round = []; for (const [x, y, z, r, span, phase] of BIRDS) for (const [i, j, tip] of [[0, 0.1, 0], [0, -0.1, 0], [1, 0.04, 1], [0, -0.1, 0], [0, 0.1, 0], [-1, 0.04, 1]]) { pos.push(x, y, z); wing.push(i * span / 2, j * span, tip); round.push(r, phase); }
    return solid({ position: [pos, 3], wing: [wing, 3], round: [round, 2] });
  }

  /* ---------- SPACEXSI ---------- */

  // The mark as one path, traced from the supplied picture. The letters are 146.7 units high and stand on the line 256.5.
  const MARK = {
    path: 'M43.1 109.8L185.8 109.8C211.8 109.8 223.2 128.1 223.2 139.3L48.3 139.3C44.9 139.3 42.2 142 42.2 145.4L42.2 159.1C42.2 162.4 44.9 165.1 48.3 165.1L180.8 165.1C214.5 165.1 223.4 179.8 223.4 201.6L223.4 220.1C223.4 241.8 214.5 256.5 180.8 256.5L37.4 256.5C11.4 256.5 0 237.1 0 225.2L175.2 225.2C178.6 225.2 181.3 222.5 181.3 219.1L181.3 202.4C181.3 199 178.6 196.3 175.2 196.3L43.1 196.3C9.3 196.3 0.3 181.6 0.3 159.8L0.3 146.3C0.3 124.5 9.3 109.8 43.1 109.8ZM271.8 109.8L444.8 109.8C478.5 109.8 487.5 124.5 487.5 146.3L487.5 161.7C487.5 183.5 478.5 198.2 444.8 198.2L313 198.2L313 256.6L271.8 256.6ZM313 139.5L313 167.3L439.6 167.3C443 167.3 445.7 164.6 445.7 161.2L445.7 145.6C445.7 142.2 443 139.5 439.6 139.5ZM602.5 107.6L714.4 256.5L664.5 256.5L639.9 223.4L501.9 223.4L525.7 194.2L618.5 194.2L577.4 139.7ZM788.8 109.7L917.8 109.7C943.7 109.7 955.1 128.1 955.1 139.3L797.8 139.4C794.2 139.4 791.3 142.2 791.3 145.7L791.3 218.9C791.3 222.4 794.2 225.2 797.8 225.2L954.8 225.2C954.8 237.1 943.5 256.6 917.8 256.6L788.8 256.6C755 256.6 746 241.9 746 220.1L746 146.3C746 124.4 755 109.7 788.8 109.7ZM992.9 109.8L1193.1 109.8L1193.1 139.3L992.9 139.3ZM992.9 160.9L1135.2 160.9L1135.2 190.2L1034.8 190.2L1034.7 225.2L1192.5 225.2L1169.7 256.6L992.9 256.6ZM1227.8 109.8L1296.8 109.8L1332.4 139.5L1323.3 145.1L1309.1 155.1L1297 164.1L1295.3 165.3ZM1378.8 178.8L1473.1 256.6L1403.3 256.6L1344.1 206.4L1351.2 200.1L1363.8 190.1L1375.1 181.1ZM1204.2 256.5C1371.9 87.8 1583.9 6.7 1874.8 0C1655.2 9.1 1444.6 81 1277.2 256.5ZM1565.1 109.8L1707.8 109.8C1733.8 109.8 1745.2 128.1 1745.2 139.3L1570.3 139.3C1566.9 139.3 1564.2 142 1564.2 145.4L1564.2 159.1C1564.2 162.4 1566.9 165.1 1570.3 165.1L1702.8 165.1C1736.5 165.1 1745.4 179.8 1745.4 201.6L1745.4 220.1C1745.4 241.8 1736.5 256.5 1702.8 256.5L1559.4 256.5C1533.4 256.5 1522 237.1 1522 225.2L1697.2 225.2C1700.6 225.2 1703.3 222.5 1703.3 219.1L1703.3 202.4C1703.3 199 1700.6 196.3 1697.2 196.3L1565.1 196.3C1531.3 196.3 1522.3 181.6 1522.3 159.8L1522.3 146.3C1522.3 124.5 1531.3 109.8 1565.1 109.8ZM1789.8 109.9L1831.2 109.9L1831.2 256.5L1789.8 256.5Z', wide: 1874.8, high: 256.6, letter: 146.7,
  };
  /** How wide the mark is, and how far its stroke rises above its letters, when the letters are 1 high. */
  const markWide = MARK.wide / MARK.letter, markHigh = MARK.high / MARK.letter;
  function paintMark(c, letter) {
    const k = letter / MARK.letter, pad = 2; c.width = Math.ceil(MARK.wide * k) + pad * 2; c.height = Math.ceil(MARK.high * k) + pad * 2; const g = c.getContext('2d');
    g.setTransform(k, 0, 0, k, pad, pad); g.fillStyle = '#fff'; g.fill(new Path2D(MARK.path), 'evenodd'); return pad;
  }

  /* ---------- Smoke ---------- */

  /** Moving air on a coarse grid. Something that moves pushes it and leaves smoke, the air carries both on and swirls. */
  function createSmoke() {
    let n = 0, m = 0, unit = 9, u, v, d, p, w, a, b, c, texture = null, alive = false, last = 0;
    function size(width, height, cell) {
      const N = Math.ceil(width / cell) + 2, M = Math.ceil(height / cell) + 2; unit = cell; if (N === n && M === m) return; n = N; m = M;
      [u, v, d, p, w, a, b, c] = Array.from({ length: 8 }, () => new Float32Array(n * m)); if (texture) texture.dispose();
      texture = new DataTexture(new Uint8Array(n * m * 4), n, m, RGBAFormat); texture.minFilter = texture.magFilter = LinearFilter; texture.needsUpdate = true; alive = false;
    }
    /** Something passes at x, y (pixels) with the speed vx, vy (pixels a second). */
    function blow(x, y, vx, vy, amount, radius) {
      if (!n) return; const cx = x / unit + 1, cy = y / unit + 1, R = radius / unit, reach = Math.ceil(R * 2);
      for (let j = Math.max(1, Math.floor(cy) - reach); j <= Math.min(m - 2, Math.ceil(cy) + reach); j++) for (let i = Math.max(1, Math.floor(cx) - reach); i <= Math.min(n - 2, Math.ceil(cx) + reach); i++) {
        const k = Math.exp(-((i - cx) ** 2 + (j - cy) ** 2) / (R * R)), e = j * n + i; if (k < 0.02) continue; u[e] += (vx - u[e]) * k * 0.7; v[e] += (vy - v[e]) * k * 0.7; d[e] = Math.min(1.25, d[e] + amount * k);
      }
      alive = true;
    }
    /** Every field moves with the air: each point takes over what was upwind of it. */
    function carry(from, to, dt, keep) {
      const f = dt / unit; let most = 0;
      for (let j = 1; j < m - 1; j++) for (let i = 1; i < n - 1; i++) {
        const e = j * n + i, x = clamp(i - u[e] * f, 0.5, n - 1.5), y = clamp(j - v[e] * f, 0.5, m - 1.5), i0 = x | 0, j0 = y | 0, s = x - i0, t = y - j0, q = j0 * n + i0;
        const z = ((from[q] * (1 - s) + from[q + 1] * s) * (1 - t) + (from[q + n] * (1 - s) + from[q + n + 1] * s) * t) * keep; to[e] = z; if (z > most) most = z;
      }
      return most;
    }
    function step(dt) {
      if (!alive) return false; const slow = Math.exp(-0.9 * dt), thin = Math.exp(-0.9 * dt);
      // Where the air turns, a small force keeps it turning. That makes the curls.
      for (let j = 1; j < m - 1; j++) for (let i = 1; i < n - 1; i++) { const e = j * n + i; w[e] = (v[e + 1] - v[e - 1] - u[e + n] + u[e - n]) / 2; }
      for (let j = 2; j < m - 2; j++) for (let i = 2; i < n - 2; i++) {
        const e = j * n + i; if (Math.abs(w[e]) < 0.5) continue; const x = Math.abs(w[e + 1]) - Math.abs(w[e - 1]), y = Math.abs(w[e + n]) - Math.abs(w[e - n]), l = Math.hypot(x, y) + 1e-3; u[e] += (y / l) * w[e] * dt * 11; v[e] -= (x / l) * w[e] * dt * 11;
      }
      // Air cannot be squeezed: the pressure that would build up pushes it aside.
      for (let j = 1; j < m - 1; j++) for (let i = 1; i < n - 1; i++) { const e = j * n + i; c[e] = (u[e + 1] - u[e - 1] + v[e + n] - v[e - n]) / 2; }
      for (let k = 0; k < 12; k++) for (let j = 1; j < m - 1; j++) for (let e = j * n + 1, end = e + n - 2; e < end; e++) p[e] = (p[e - 1] + p[e + 1] + p[e - n] + p[e + n] - c[e]) * 0.25;
      for (let j = 1; j < m - 1; j++) for (let i = 1; i < n - 1; i++) { const e = j * n + i; u[e] -= (p[e + 1] - p[e - 1]) / 2; v[e] -= (p[e + n] - p[e - n]) / 2; }
      carry(u, a, dt, slow); carry(v, b, dt, slow); const most = carry(d, c, dt, thin); [u, a] = [a, u]; [v, b] = [b, v]; [d, c] = [c, d];
      const out = texture.image.data; for (let e = 0, i = 0; e < d.length; e++, i += 4) { out[i] = Math.min(255, d[e] * 200); out[i + 1] = clamp(128 + u[e] * 0.4, 0, 255); out[i + 2] = clamp(128 + v[e] * 0.4, 0, 255); }
      texture.needsUpdate = true; last = most; if (most < 0.03) { alive = false; [u, v, d, p].forEach((f) => f.fill(0)); for (let i = 0; i < out.length; i += 4) out[i] = 0; } return true;
    }
    return { size, blow, step, get texture() { return texture; }, get alive() { return alive; }, get last() { return last; }, get grid() { return [n, m, unit]; } };
  }

  /* ---------- Shaders: the scene in grey ---------- */

  const HASH = /* glsl */ `float hash(vec2 p) { p = fract(p * vec2(.1031, .1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 43.7); }`;
  const FAR = /* glsl */ `float haze(float d) { return .22 + .78 * exp(-max(d - 34., 0.) / 62.); }`;
  // What a wet stone shows of the thing at p: little from above, much at a flat angle.
  const WET = /* glsl */ `float wet(vec3 p) { vec3 r = normalize(p - uEye); return .06 + .6 * pow(1. - abs(r.y), 5.); }`;

  const MODEL_VERTEX = /* glsl */ `
    attribute vec2 metre, glow; attribute vec3 room; varying vec2 vM, vL; varying vec3 vRoom, vP, vN; varying float vFar;
    void main() { vM = metre; vL = glow; vRoom = room; vN = normal; vP = position; vec4 p = modelViewMatrix * vec4(position, 1.); vFar = -p.z; gl_Position = projectionMatrix * p; }`;
  const MODEL_FRAGMENT = /* glsl */ `
    precision highp int;
    uniform sampler2D tLight; uniform vec2 uSlits[20]; uniform vec3 uEye; uniform float uTime, uMirror;
    varying vec2 vM, vL; varying vec3 vRoom, vP, vN; varying float vFar; ${HASH} ${FAR} ${WET}
    /** Lines of the width w, one every so many metres. They stay as wide as the picture can show, and fade where they would touch. */
    float seam(float x, float every, float w) { float d = max(fwidth(x), 1e-4), f = abs(fract(x / every + .5) - .5) * every; return clamp((max(w, d) * .5 + d * .5 - f) / d, 0., 1.) * smoothstep(1.6, 4., every / d); }
    float band(float x, float a, float b) { float d = max(fwidth(x), 1e-4); return clamp((x - a) / d + .5, 0., 1.) * clamp((b - x) / d + .5, 0., 1.); }
    vec3 light() { vec3 l = vec3(texture2D(tLight, vec2(vL.x, vL.y / 3.)).r, texture2D(tLight, vec2(vL.x, (vL.y + 1.) / 3.)).r, texture2D(tLight, vec2(vL.x, (vL.y + 2.) / 3.)).r); return l * l * 1.05; }

    /** What stands behind a pane: the look goes on to the ceiling with its lamps, to the floor or to the wall at the back. */
    float room(float deep, vec2 lamp, float size, float full) {
      vec3 r = normalize(vP - uEye), n = normalize(vN); vec2 go = -normalize(n.xz), side = vec2(go.y, -go.x); float into = max(dot(r.xz, go), .03);
      float back = deep / into, up = r.y > 0. ? (vRoom.z - vP.y) / max(r.y, 1e-4) : (vRoom.y - vP.y) / min(r.y, -1e-4), t = min(back, up); vec3 q = vP + r * t; float a = dot(q.xz, side), d = t * into, v;
      if (up < back && r.y > 0.) { float on = band(abs(fract(a / lamp.x) - .5) * lamp.x, -1., size) * band(abs(fract(d / lamp.y) - .5) * lamp.y, -1., lamp.y * full); v = (.17 + .83 * on) * exp(-d * .045); }
      else if (up < back) v = .13;
      else { vec2 shelf = vec2(a / .62, q.y / .42); float in_ = smoothstep(.9, .35, max(fwidth(shelf.x), fwidth(shelf.y))); v = .15 + .16 * mix(.5, hash(floor(shelf)), in_) + .12 * step(.6, hash(vec2(floor(a / 3.1), 3.))); }
      return v;
    }
    /** Some rooms are lit, and now and then a light goes on or off. */
    float lit(float bay, float share) { float r = hash(vec2(bay, floor(vRoom.y * 3.) + 7.)); return mix(.3, 1., step(1. - share, fract(r + floor(uTime * .07 + r * 9.) * .37))); }

    void main() {
      int kind = int(vRoom.x + .5); vec2 m = vM; vec3 l = light(); float day = dot(l, vec3(.46 + .5 * max(dot(normalize(vN), vec3(.1, .1, .99)), 0.), .74, .85)), v = 0.;
      if (kind == ${WHITE}) v = 1.04 * day * (1. - .45 * seam(m.x, 2.7, .05));
      else if (kind == ${STRIP}) {
        float bay = floor(m.x / 8.1), on = lit(bay, .62); v = room(7.5, vec2(2.7, 2.6), .11, .36) * on;
        v = mix(v, .5, .55 * seam(m.x - m.y * .3, 8.1, .42)); v = mix(v, .42, seam(m.x, 1.35, .07));
      } else if (kind == ${HALL}) {
        v = .16 + room(13., vec2(2.4, 2.4), .3, .13) * 1.5; v = mix(v, .1, .85 * seam(m.x + m.y * .2, 7.6, .55)); v = mix(v, .78, seam(m.x, 1.9, .07));
      } else if (kind == ${DOORS}) v = mix(.05 + .1 * hash(vec2(floor(m.x / 1.1), 1.)), .3, seam(m.x, 1.1, .06));
      else if (kind == ${DARK}) v = .17 * day * (1. - .6 * max(seam(m.x, 3., .06), .7 * seam(m.y, 2.4, .05)));
      else if (kind == ${SCREEN}) {
        // The large window. Behind it long lamps run away from the front along a ceiling that falls to the back.
        vec3 r = normalize(vP - uEye); vec2 go = vec2(-.3671, -.9305); float into = max(dot(r.xz, go), .03), d0 = (7.55 - m.y) * .64, t = max((8.7 - .5 * d0 - m.y) / max(r.y + .5 * into, .02), 0.); vec3 q = vP + r * t;
        float d = d0 + t * into, u = dot(q.xz - vec2(-18.71, 24.57), vec2(.9305, -.3671)), lamps = band(abs(fract(u / 2.05) - .5) * 2.05, -1., .17) * (band(d, 1.2, 5.6) + band(d, 6.8, 11.) + band(d, 12.2, 16.5));
        v = mix(.27 + .2 * exp(-d * .12) - .13 * seam(u, 1.025, .06), 1., lamps); v = mix(v, .16, .8 * smoothstep(16., 19., d));
        float lean = (m.x + 1.66 - (7.55 - m.y) * .344) / 2.045; v = mix(v, .035, max(seam(lean, 1., .055), max(seam(m.y - 4.95, 60., .13), seam(m.y - 2.55, 60., .13))));
      } else if (kind == ${UNDER}) {
        v = .17 * day * (1. - .5 * max(seam(m.x - m.y * .11, 1.35, .05), .8 * seam(m.y, 4.1, .06)));
        for (int i = 0; i < 20; i++) { vec2 q = m - uSlits[i]; q.x -= q.y * .107; v = max(v, band(q.x, 0., .3) * band(q.y, 0., 2.8)); }
      } else if (kind == ${FLANK}) {
        v = .25 * day * (1. - .55 * max(seam(m.x + .98, 3.08, .06), .75 * seam(m.y, 1.94, .05)));
        // Louvers run along the side and turn up at its end.
        float c = 4.33 - .037 * m.x; vec2 q = vec2(max(m.x - 33., 0.) * .37, max(c - m.y, 0.)); float r = m.y > c ? q.x : length(q), blade = clamp((.13 + fwidth(r) * .5 - abs(fract((r - 1.1) / .5 + .5) - .5) * .5) / max(fwidth(r), 1e-4), 0., 1.);
        float in_ = band(r, .85, 3.85); v = mix(v, mix(.03, .3 + .62 * day, blade), in_);
      } else if (kind == ${TETRIS}) {
        vec2 g = vec2(1.75, 1.95), id = floor(m / g); float up = mod(id.x + 2. * floor(id.y / 2.) + floor(hash(vec2(floor(id.x / 3.), floor(id.y / 2.)) + vRoom.z) * 3.), 4.), pane = step(up, 1.5) * step(.4, m.y);
        v = mix(.85 * day * (1. - .4 * max(seam(m.x, 1.75, .05), seam(m.y, 1.95, .05))), .05 + .3 * step(.8, hash(id + 3.)), pane);
      } else if (kind == ${PLAIN}) v = .34 * day;
      else if (kind == ${LINE}) v = .02;
      else if (kind == ${RAIL}) v = .8;
      else if (kind == ${LINK}) { v = room(9., vec2(3.4, 3.), .12, .3) * .8; v = mix(v, .3, .8 * seam(m.x, 1.7, .06)); }
      else if (kind == ${SIDEWIN}) v = .3 * day * (1. - .5 * seam(m.x, 3., .06));
      else if (kind == ${SLABS}) v = mix(.05, .55 * day, step(.62, fract(m.y / 3.2)));
      else if (kind == ${RUST}) { vec2 g = vec2(2.4, 3.6), id = floor(m / g), f = fract(m / g); float pane = step(.24, f.x) * step(f.x, .76) * step(.2, f.y) * step(f.y, .8); v = mix(.24 * day, .06 + .5 * step(.72, hash(id + 5.)), pane); }
      v = pow(max(v, 0.), .8) * 1.08 * haze(vFar); if (uMirror > .5) v *= wet(vP);
      gl_FragColor = vec4(vec3(min(v, .94)), 1.);
    }`;

  // The square. Its stones are wet: the mirrored houses lie under them, the stones are added on top.
  const GROUND_FRAGMENT = /* glsl */ `
    uniform sampler2D tLight; uniform vec3 uEye; varying vec2 vM, vL; varying vec3 vRoom, vP, vN; varying float vFar; ${HASH} ${FAR}
    float seam(float x, float every, float w) { float d = max(fwidth(x), 1e-4), f = abs(fract(x / every + .5) - .5) * every; return clamp((max(w, d) * .5 + d * .5 - f) / d, 0., 1.) * smoothstep(1.6, 5., every / d); }
    void main() {
      vec3 l = vec3(texture2D(tLight, vec2(vL.x, vL.y / 3.)).r, texture2D(tLight, vec2(vL.x, (vL.y + 1.) / 3.)).r, texture2D(tLight, vec2(vL.x, (vL.y + 2.) / 3.)).r); l *= l * 1.05;
      float day = dot(l, vec3(.3, .42, 1.5)), a = dot(vP.xz, vec2(.94, .34)), b = dot(vP.xz, vec2(-.34, .94));
      float v = .16 * day * (.8 + .4 * hash(floor(vec2(a / 1.2, b / 2.4)))); v += max(seam(a, 7.2, .14), .5 * seam(b, 9.6, .1)) * (.1 + .5 * day);
      gl_FragColor = vec4(vec3(v * haze(vFar)), 1.);
    }`;

  // An edge lies a little in front of its faces, so that it is never half hidden.
  const EDGE_VERTEX = /* glsl */ `
    attribute vec3 other; attribute vec2 edge; uniform vec2 uGrid; varying float vPower, vFar; varying vec3 vP;
    void main() {
      mat4 m = projectionMatrix * modelViewMatrix; vec4 p = m * vec4(position, 1.), q = m * vec4(other, 1.); vec2 d = normalize((q.xy / q.w - p.xy / p.w) * uGrid);
      vPower = edge.y; vP = position; vFar = p.w; p.xy += vec2(-d.y, d.x) * edge.x * mix(1.5, .8, smoothstep(40., 100., p.w)) / uGrid * p.w; p.z -= .0006 * p.w; gl_Position = p;
    }`;
  const EDGE_FRAGMENT = /* glsl */ `
    uniform float uMirror; uniform vec3 uEye; varying float vPower, vFar; varying vec3 vP; ${FAR} ${WET}
    void main() { float v = vPower * .92 * haze(vFar); if (uMirror > .5) v *= wet(vP); gl_FragColor = vec4(vec3(v), 1.); }`;

  // Someone who walks: a head, a body, two arms and two legs, seen from the side.
  const CROWD_VERTEX = /* glsl */ `
    attribute vec2 corner, walk; attribute vec4 way; uniform float uTime; varying vec2 vAt; varying float vStep, vFar, vTone; varying vec3 vP;
    void main() {
      float s = uTime * walk.x / way.z + walk.y, back = step(1., mod(s, 2.)), on = fract(s), far = mix(on, 1. - on, back) * way.z; vec3 dir = vec3(way.x, 0., way.y), right = normalize(vec3(viewMatrix[0][0], 0., viewMatrix[2][0]));
      vec3 q = position + dir * far; float facing = (dot(dir, right) < 0. ? -1. : 1.) * (back > .5 ? -1. : 1.); vAt = vec2(corner.x * facing, corner.y); vStep = on * way.z / .74 * 3.14159; vTone = way.w;
      q += right * corner.x + vec3(0., corner.y, 0.); vP = q; vec4 p = modelViewMatrix * vec4(q, 1.); vFar = -p.z; gl_Position = projectionMatrix * p;
    }`;
  const CROWD_FRAGMENT = /* glsl */ `
    uniform float uMirror; uniform vec3 uEye; varying vec2 vAt; varying float vStep, vFar, vTone; varying vec3 vP; ${FAR} ${WET}
    float limb(vec2 p, vec2 a, vec2 b, float r, float s) { vec2 q = p - a, d = b - a; float h = clamp(dot(q, d) / dot(d, d), 0., 1.); return length(q - d * h) - mix(r, s, h); }
    float leg(vec2 p, float s) { float swing = sin(s), lift = max(cos(s), 0.); vec2 hip = vec2(0., .93), knee = hip + vec2(.2 * swing + .1 * lift, -.44), foot = vec2(.34 * swing - .1 * lift, .07 + .14 * lift); return min(limb(p, hip, knee, .1, .075), min(limb(p, knee, foot, .075, .05), limb(p, foot, foot + vec2(.14, -.02), .05, .035))); }
    float arm(vec2 p, float s) { float swing = sin(s); vec2 top = vec2(.01, 1.42), bend = top + vec2(.13 * swing - .03, -.28), hand = bend + vec2(.13 * swing + .09, -.22); return min(limb(p, top, bend, .06, .05), limb(p, bend, hand, .05, .04)); }
    void main() {
      vec2 p = vAt; p.y -= .02 * abs(cos(vStep)); float front = min(limb(p, vec2(0., .98), vec2(.02, 1.4), .14, .17), length((p - vec2(.05, 1.69)) * vec2(1.12, 1.)) - .125), legs = min(leg(p, vStep), leg(p, vStep + 3.14159)), arms = min(arm(p, vStep + 3.14159), arm(p, vStep));
      float d = min(min(front, limb(p, vec2(.03, 1.5), vec2(.04, 1.6), .06, .06)), min(legs, arms)), w = max(fwidth(vAt.y), 1e-4), k = clamp(.5 - d / w, 0., 1.); if (k < .02) discard;
      float v = vTone * mix(.62, 1., smoothstep(.75, 1.1, p.y)) * haze(vFar); if (uMirror > .5) v *= wet(vP); gl_FragColor = vec4(vec3(v), k);
    }`;
  const FLOCK_VERTEX = /* glsl */ `
    attribute vec3 wing; attribute vec2 round; uniform float uTime, uRoof;
    void main() {
      float t = uTime * .24 + round.y, beat = smoothstep(-.4, .4, sin(t * 5. + round.y * 9.)); vec3 q = position + vec3(cos(t) * round.x, sin(t * 1.7) * 1.4, sin(t) * round.x), right = normalize(vec3(viewMatrix[0][0], 0., viewMatrix[2][0]));
      // No bird flies up to the mark, it gets lost in the dark before.
      vec4 middle = projectionMatrix * modelViewMatrix * vec4(q, 1.); vec3 w = wing * vec3(vec2(smoothstep(0., .08, uRoof - middle.y / middle.w)), 1.);
      q += right * w.x; q.y += w.y + w.z * (.18 + .5 * beat * sin(uTime * 9. + round.y * 20.)) * abs(w.x); gl_Position = projectionMatrix * modelViewMatrix * vec4(q, 1.);
    }`;

  // The mark stands far behind the houses. It is as bright as nothing else in the picture.
  const SIGN_VERTEX = /* glsl */ `uniform vec4 uPlace; uniform vec2 uView; varying vec2 vAt; void main() { vAt = position.xy * .5 + .5; vec2 p = uPlace.xy + vAt * uPlace.zw; gl_Position = vec4(p / uView * 2. - 1., .9999, 1.); }`;
  const SIGN_FRAGMENT = /* glsl */ `uniform sampler2D tSign; varying vec2 vAt; void main() { float ink = texture2D(tSign, vAt).a; if (ink < .02) discard; gl_FragColor = vec4(vec3(ink), 1.); }`;

  /* ---------- Shaders: letters ---------- */

  // One pixel for every cell: which letter, how bright, and the letter that it would be without smoke.
  const PICK_FRAGMENT = /* glsl */ `
    precision highp int;
    uniform sampler2D tScene, tSmoke, tParts, tBefore; uniform float uTime, uAge, uFresh; uniform vec2 uCells, uSize, uQuiet; uniform vec4 uSmoke, uMark; ${HASH}
    const int N = 95;
    float part(ivec2 c, int x, int y) { return texelFetch(tScene, ivec2(c.x * 2 + x, c.y * 4 + 3 - y), 0).r; }
    float miss(int i, vec4 hi, vec4 lo, float free, vec2 cell) { vec4 a = hi - texelFetch(tParts, ivec2(i, 0), 0), b = lo - texelFetch(tParts, ivec2(i, 1), 0); float all = dot(a + b, vec4(.125)); return dot(a, a) + dot(b, b) + 14. * all * all + free * (hash(cell * 1.7 + float(i) * 3.1) + 1.2 * texelFetch(tParts, ivec2(i, 2), 0).g); }
    void main() {
      ivec2 c = ivec2(gl_FragCoord.xy); vec2 cell = floor(gl_FragCoord.xy), at = gl_FragCoord.xy / uCells; float own = hash(cell);
      // Smoke bends what lies behind it and adds its own light. There is none behind the text in the corner, and only a little on the mark, so that it can always be read.
      vec4 smoke = texture2D(tSmoke, (vec2(at.x, 1. - at.y) * uSmoke.xy + 1.) / uSmoke.zw); vec2 p = vec2(at.x, 1. - at.y) * uSize, away = p - uQuiet, off = abs(p - uMark.xy) - uMark.zw, wind = (smoke.gb - .502) * vec2(1., -.62);
      float open = smoothstep(-2., 30., max(off.x, off.y)), dense = pow(smoke.r * 1.275, .8) * smoothstep(-4., 46., max(away.x, away.y)) * mix(.22, 1., open); ivec2 from_ = clamp(c - ivec2(round(wind * smoothstep(.02, .3, dense) * open * 44.)), ivec2(0), ivec2(uCells) - 1);
      vec4 hi = vec4(part(from_, 0, 0), part(from_, 1, 0), part(from_, 0, 1), part(from_, 1, 1)), lo = vec4(part(from_, 0, 2), part(from_, 1, 2), part(from_, 0, 3), part(from_, 1, 3));
      float most = max(max(max(hi.x, hi.y), max(hi.z, hi.w)), max(max(lo.x, lo.y), max(lo.z, lo.w))), word = step(.97, most), beat = floor(uTime * 9. + own * 9.);
      if (dense > .02) { vec4 veil = vec4(1. - clamp(dense * .72 * (.45 + 1.1 * hash(cell * .73 + beat)), 0., .9) * (1. - word)); hi = 1. - (1. - hi) * veil; lo = 1. - (1. - lo) * veil; most = 1. - (1. - most) * veil.x; }
      int g = 0; float light = 0.;
      if (most > .008) {
        // The eye adds up light, not pixel values. So the ink that a part needs is its light, divided by the light of the letter.
        // Dark parts get dim letters with more ink, light parts bright ones. The brightness follows the brightest part, that keeps edges sharp.
        hi = pow(hi, vec4(.82)); lo = pow(lo, vec4(.82)); light = mix(.15 + .85 * pow(most, .64), 1., word); vec4 a = pow(min(hi / light, 1.), vec4(2.2)), b = pow(min(lo / light, 1.), vec4(2.2)); float want = (dot(a, vec4(1.)) + dot(b, vec4(1.))) / 8.;
        int from = int(texelFetch(tParts, ivec2(int(want * float(N - 1) + .5), 2), 0).r * 255. + .5); float best = 1e9;
        // On an edge the letter with the right shape wins. On a flat wall many letters fit, there chance decides, so that no row repeats one letter.
        vec4 u = a - want, w = b - want; float free = mix(.62, .06, smoothstep(.015, .3, dot(u, u) + dot(w, w)));
        for (int k = -14; k <= 14; k++) { int i = clamp(from + k, 1, N - 1); float e = miss(i, a, b, free, cell); if (e < best) { best = e; g = i; } }
        // A letter stays as long as it is not much worse than the best one. So the picture is calm while the view moves.
        int was = int(texelFetch(tBefore, c, 0).b * 255. + .5); if (uFresh < .5 && was > 0 && miss(was, a, b, free, cell) < best + .08) g = was;
        float ink = dot(texelFetch(tParts, ivec2(g, 0), 0) + texelFetch(tParts, ivec2(g, 1), 0), vec4(.125)); light = min(light * mix(clamp(pow(want / max(ink, .01), .4545), .7, 1.4), 1., word), 1.);
      }
      float calm = float(g);
      if (g > 0) {
        // Now and then a letter changes into its neighbour for a moment, in smoke all the time. A slow wave of shade goes over the picture.
        float slot = uTime * 1.4 + own * 7.; if (hash(cell + floor(slot) * 3.7) < .006 || (word < .5 && hash(cell * 1.3 + beat) < dense * .5)) g = clamp(g + int(hash(cell + beat) * 9.) - 4, 1, N - 1);
        light *= 1. - mix(.24, .1, word) * smoothstep(.1, 1., sin((at.x * 1.5 - at.y * .8) * 5.2 - uTime * .55)) * (1. - dense);
      }
      // The picture comes in from the left, every letter at a moment of its own.
      light *= clamp((uAge - (.1 + at.x * .8 + (1. - at.y) * .25 + own * .35)) / .3, 0., 1.);
      gl_FragColor = vec4(float(g) / 255., clamp(light, 0., 1.), calm / 255., 1.);
    }`;
  const DRAW_FRAGMENT = /* glsl */ `
    precision highp int;
    uniform sampler2D tCells, tLetters; uniform ivec2 uCell; uniform float uHeight;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy); p.y = int(uHeight) - 1 - p.y; ivec2 cell = p / uCell, at = p - cell * uCell; int rows = textureSize(tCells, 0).y;
      vec4 c = texelFetch(tCells, ivec2(cell.x, rows - 1 - cell.y), 0); int g = int(c.r * 255. + .5);
      float ink = g == 0 ? 0. : texelFetch(tLetters, ivec2(g * uCell.x + at.x, at.y), 0).r;
      gl_FragColor = vec4(vec3(.93, .934, .943) * ink * c.g, 1.);
    }`;
  const FULL_VERTEX = 'void main() { gl_Position = vec4(position.xy, 0., 1.); }';

  /* ---------- The picture ---------- */

  // Two places to look from: across the square for a wide picture, and close by for a tall one. Position, direction, and the point the view turns about.
  const VIEWS = { wide: { at: [30, 1.7, 60], yaw: -45 }, tall: { at: [19, 1.7, 33], yaw: -52 }, about: [-6, 0, 4] };
  // The points of the library that have to be in the picture.
  const REACH = [[-19.57, 25.35, 31.47], [1.66, 25.4, 23.25], [-18.71, 15.73, 24.57], [1.39, 15.74, 16.64], [0.46, 25.4, -24.8], [1.4, 0, -55], [0.4, 19.6, -55], [-50.2, 19.4, 12.4], [-51.4, 0, 1.6], [0, 0, 1], [1, 12.9, 8.8]];
  const RAD = Math.PI / 180;

  function createVienna(renderer) {
    const scene = new Scene(), camera = new PerspectiveCamera(50, 1, 1, 900), flat = new OrthographicCamera(-1, 1, 1, -1, 0, 1), plate = new PlaneGeometry(2, 2);
    const time = { value: 0 }, eye = { value: new Vector3() }, under = { value: new Vector3() }, glow = new CanvasTexture(document.createElement('canvas')), slits = []; for (let i = 0; i < CAMPUS.slits.length; i += 2) slits.push(new Vector2(CAMPUS.slits[i], CAMPUS.slits[i + 1]));
    glow.flipY = false; glow.generateMipmaps = false; glow.minFilter = glow.magFilter = LinearFilter; const map = new Image(), ready = new Promise((done) => { map.onload = map.onerror = done; }).then(() => { if (!map.width) return; glow.dispose(); glow.image = map; glow.needsUpdate = true; }); map.src = CAMPUS.light;

    /** The same thing twice: as it stands, and upside down in the wet stones. */
    const grid = { value: new Vector2(1, 1) }, twice = (geometry, options) => [0, 1].map((mirror) => {
      const m = new Mesh(geometry, new ShaderMaterial({ side: DoubleSide, ...options, uniforms: { uTime: time, uEye: mirror ? under : eye, uMirror: { value: mirror }, tLight: { value: glow }, uSlits: { value: slits }, uGrid: grid } }));
      m.frustumCulled = false; if (mirror) m.scale.y = -1; scene.add(m); return m;
    });
    twice(faces(false), { vertexShader: MODEL_VERTEX, fragmentShader: MODEL_FRAGMENT }); twice(edges(), { vertexShader: EDGE_VERTEX, fragmentShader: EDGE_FRAGMENT });
    twice(crowd(), { vertexShader: CROWD_VERTEX, fragmentShader: CROWD_FRAGMENT, alphaToCoverage: true }).forEach((m) => { m.renderOrder = 1; });
    const birds = new Mesh(flock(), new ShaderMaterial({ side: DoubleSide, vertexShader: FLOCK_VERTEX, fragmentShader: 'void main() { gl_FragColor = vec4(vec3(.85), 1.); }', uniforms: { uTime: time, uRoof: { value: 1 } } })); birds.frustumCulled = false; scene.add(birds);
    const stones = new Mesh(faces(true), new ShaderMaterial({ vertexShader: MODEL_VERTEX, fragmentShader: GROUND_FRAGMENT, transparent: true, blending: AdditiveBlending, depthWrite: false, side: DoubleSide, uniforms: { uEye: eye, tLight: { value: glow } } })); stones.frustumCulled = false; stones.renderOrder = 2; scene.add(stones);
    const mark = document.createElement('canvas'), markMap = new CanvasTexture(mark); markMap.generateMipmaps = false; markMap.minFilter = LinearFilter; let markSize = 0, markPad = 0;
    const sign = new Mesh(plate, new ShaderMaterial({ vertexShader: SIGN_VERTEX, fragmentShader: SIGN_FRAGMENT, depthWrite: false, uniforms: { tSign: { value: markMap }, uView: { value: new Vector2(1, 1) }, uPlace: { value: new Vector4() } } })); sign.frustumCulled = false; sign.renderOrder = -1; scene.add(sign);

    const target = (samples) => new WebGLRenderTarget(1, 1, { minFilter: NearestFilter, magFilter: NearestFilter, samples, depthBuffer: samples > 0, generateMipmaps: false });
    const grey = target(4), cells = [target(0), target(0)], smoke = createSmoke(); let turn = 0, fresh = true;
    const layer = (fragmentShader, uniforms) => { const s = new Scene(), m = new Mesh(plate, new ShaderMaterial({ vertexShader: FULL_VERTEX, fragmentShader, depthTest: false, toneMapped: false, uniforms })); m.frustumCulled = false; s.add(m); return { s, u: m.material.uniforms }; };
    const pick = layer(PICK_FRAGMENT, { tScene: { value: grey.texture }, tSmoke: { value: null }, tParts: { value: null }, tBefore: { value: null }, uTime: time, uAge: { value: 0 }, uFresh: { value: 1 }, uCells: { value: new Vector2() }, uSmoke: { value: new Vector4() }, uSize: { value: new Vector2(1, 1) }, uQuiet: { value: new Vector2(0, 0) }, uMark: { value: new Vector4() } });
    const print = layer(DRAW_FRAGMENT, { tCells: { value: null }, tLetters: { value: null }, uCell: { value: new Vector2(1, 1) }, uHeight: { value: 1 } });
    const state = { cols: 0, rows: 0, cw: 0, ch: 0, w: 1, h: 1 };

    /** `cell` is the size of one letter in pixels of the screen. */
    function resize(w, h, d, [cw, ch] = [5, 8]) {
      const W = Math.round(w * d), H = Math.round(h * d), cols = Math.ceil(W / cw), rows = Math.ceil(H / ch);
      grey.setSize(cols * 2, rows * 4); grid.value.set(cols * 2, rows * 4); cells.forEach((t) => t.setSize(cols, rows)); pick.u.uCells.value.set(cols, rows); print.u.uHeight.value = H; fresh = true;
      if (cw !== state.cw || ch !== state.ch) {
        const old = [print.u.tLetters.value, pick.u.tParts.value], set = typeset(cw, ch); old.forEach((t) => t && t.dispose());
        print.u.tLetters.value = set.print; print.u.uCell.value.set(cw, ch); pick.u.tParts.value = set.parts;
      }
      Object.assign(state, { cols, rows, cw, ch, w: (cols * cw) / d, h: (rows * ch) / d });
      smoke.size(state.w, state.h, Math.max(4, Math.sqrt((state.w * state.h) / 30000))); const [n, m, unit] = smoke.grid; pick.u.tSmoke.value = smoke.texture; pick.u.uSmoke.value.set(state.w / unit, state.h / unit, n, m);
    }
    /**
     * The whole picture at the time t. `view` comes from createVienna.view: where the eye stands and its lens. The lens is shifted, so upright walls stay upright.
     * `turn` walks the eye around the library (degrees), `rise` lifts it (metres), the library stays where it is in the picture.
     * `sign` is the place of the mark: left, baseline and height of its letters in pixels. `quiet` is how far the text reaches from the upper left corner. No smoke is drawn there.
     */
    function picture({ t = 0, done = false, view, turn: walk = 0, rise = 0, sign: [left, base, tall] = [0, 0, 0], quiet = [0, 0] }) {
      const { w, h } = state, { at, yaw, long, x, y } = view, [px, , pz] = VIEWS.about, s = Math.sin(walk * RAD), c = Math.cos(walk * RAD), dx = at[0] - px, dz = at[2] - pz;
      camera.position.set(px + dx * c - dz * s, at[1] + rise, pz + dx * s + dz * c); camera.rotation.set(0, -(yaw + walk) * RAD, 0); camera.aspect = w / h; camera.fov = 2 * Math.atan(h / 2 / long) / RAD; camera.updateProjectionMatrix();
      const e = camera.projectionMatrix.elements; e[8] = 1 - 2 * x / w; e[9] = 2 * y / h - 1; camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert(); eye.value.copy(camera.position); under.value.copy(camera.position); under.value.y *= -1;
      // The mark is painted twice as large as its samples, so that its curves are clean.
      const size = Math.max(24, Math.round(tall * (state.cols / w) * 4)); if (size !== markSize) { markSize = size; markPad = paintMark(mark, size); markMap.dispose(); markMap.needsUpdate = true; }
      const k = tall / size; sign.visible = tall > 0; sign.material.uniforms.uView.value.set(w, h); sign.material.uniforms.uPlace.value.set(left - markPad * k, h - base - markPad * k, mark.width * k, mark.height * k);
      birds.material.uniforms.uRoof.value = 1 - 2 * (base + tall * 0.45) / h; pick.u.uMark.value.set(left + tall * markWide / 2, base - tall * markHigh / 2, tall * markWide / 2, tall * markHigh / 2); time.value = t; pick.u.uAge.value = done ? 99 : t; pick.u.uFresh.value = fresh ? 1 : 0; pick.u.uSize.value.set(w, h); pick.u.uQuiet.value.set(...quiet); turn = 1 - turn; pick.u.tBefore.value = cells[1 - turn].texture; print.u.tCells.value = cells[turn].texture; fresh = false;
      const tone = renderer.toneMapping; renderer.toneMapping = NoToneMapping;
      renderer.setRenderTarget(grey); renderer.render(scene, camera); renderer.setRenderTarget(cells[turn]); renderer.render(pick.s, flat); renderer.setRenderTarget(null); renderer.render(print.s, flat); renderer.toneMapping = tone;
    }

    /* The wind. The pointer blows smoke. When it rests, a gust passes over the square now and then, as thin as mist. */
    const hand = { x: 0, y: 0, at: -1e9, rest: 9, way: 0 }, gust = { wait: 1.6, left: 0, x: 0, y: 0, way: 1, age: 0, rise: 0 };
    /** The pointer is at x, y (pixels in the picture) at the time `now` (milliseconds). */
    function point(x, y, now) {
      const time = (now - hand.at) / 1000, dx = x - hand.x, dy = y - hand.y, far = Math.hypot(dx, dy); Object.assign(hand, { x, y, at: now }); if (time > 0.2 || far < 0.5) return;
      const speed = Math.min(2600, far / Math.max(time, 0.004)), push = speed * 0.4 / far, strong = clamp(speed / 900), thick = clamp(state.w / 900, 0.6, 1), radius = mix(13, 25, strong) * thick, steps = Math.min(48, Math.ceil(far / 9 / thick)); hand.rest = 0; gust.left = 0;
      // The hand trembles a little: every puff leans to one side, so the smoke curls.
      for (let i = 1; i <= steps; i++) { const lean = Math.sin((hand.way += far / steps) / 26) * 0.55, puff = 0.55 + 0.45 * Math.sin(hand.way / 41); smoke.blow(x - dx * (1 - i / steps), y - dy * (1 - i / steps), (dx - dy * lean) * push, (dy + dx * lean) * push, mix(0.3, 0.85, strong) * puff, radius); }
    }
    /** Lets the air move for a moment. Returns true while there is smoke in the picture. */
    function wind(dt) {
      hand.rest += dt;
      if (hand.rest > 2.5) {
        if (gust.left > 0) {
          gust.left -= dt; gust.age += dt; const v = 520 * gust.way, u = Math.sin(gust.age * 5 + gust.rise) * 170; gust.x += v * dt; gust.y += u * dt;
          for (let i = 0; i < 2; i++) smoke.blow(gust.x - v * dt * i / 2, gust.y - u * dt * i / 2, v * 0.8, u * 0.9, 0.03, clamp(state.w / 42, 11, 32));
        } else if ((gust.wait -= dt) < 0) {
          gust.way = Math.random() < 0.5 ? -1 : 1; gust.left = Math.min(1.8, 0.7 + Math.random() * 1.1); gust.age = 0; gust.rise = Math.random() * 6; gust.wait = 3.4 + Math.random() * 2.6;
          gust.x = state.w * (gust.way > 0 ? Math.random() * 0.6 : 1 - Math.random() * 0.6); gust.y = state.h * (0.5 + Math.random() * 0.36);
        }
      }
      return smoke.step(Math.min(dt, 0.04));
    }
    // The shaders are made ready now, while the opening is on the screen. Otherwise the page would stand still for a moment when the picture first comes up.
    const tone = renderer.toneMapping; renderer.toneMapping = NoToneMapping;
    for (const [to, what, from] of [[grey, scene, camera], [cells[0], pick.s, flat], [null, print.s, flat]]) { renderer.setRenderTarget(to); renderer.compile(what, from); }
    renderer.setRenderTarget(null); renderer.toneMapping = tone;
    return { resize, picture, point, wind, ready, state, smoke };
  }

  /** Where to look from, and the lens that puts the library into the box: left, right and top in pixels, with the horizon at the height `y`. */
  createVienna.view = (kind, [left, right, top], y) => {
    const { at, yaw } = VIEWS[kind], s = Math.sin(yaw * RAD), c = Math.cos(yaw * RAD); let low = 1e9, high = -1e9, up = 0;
    for (const p of REACH) { const x = p[0] - at[0], z = p[2] - at[2], far = x * s - z * c, a = (x * c + z * s) / far; low = Math.min(low, a); high = Math.max(high, a); up = Math.max(up, (p[1] - at[1]) / far); }
    const long = Math.min((right - left) / (high - low), (y - top) / up); return { at, yaw, long, x: right - high * long, y, left: right - (high - low) * long, top: y - up * long };
  };
  createVienna.mark = { wide: markWide, high: markHigh }; window.createVienna = createVienna;
})();
