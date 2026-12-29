// The test track: gravel, stones and potholes. The page draws the same track that the simulation drives on.
(function (root) {
  function createGround({ seed = 7, length = 11, half = 0.62, deep = 0.09, rock = 0.055 } = {}) {
    let s = seed >>> 0; const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const FROM = 0.75, waves = Array.from({ length: 9 }, () => { const a = rnd() * Math.PI, f = 3 + rnd() * 13; return [Math.cos(a) * f, Math.sin(a) * f, rnd() * 6.283, 0.022 / f]; });
    /** Potholes: middle, half length, half width, depth. They come on the left and on the right in turns. */
    const holes = []; for (let x = 1.45, k = rnd() < 0.5 ? 1 : -1; x < length - 1.5; x += 0.62 + rnd() * 0.3, k = -k) holes.push({ x, z: k * (0.17 + rnd() * 0.05), a: 0.19 + rnd() * 0.06, b: 0.14 + rnd() * 0.04, d: deep * (0.75 + rnd() * 0.5) });
    const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
    /** Height of the ground without its stones, in metres. */
    function base(x, z) {
      let y = 0; for (const [u, v, w, h] of waves) y += Math.sin(u * x + v * z + w) * h; y *= smooth((x - FROM + 0.4) / 0.8);
      for (const o of holes) { const r = Math.hypot((x - o.x) / o.a, (z - o.z) / o.b); if (r < 1.5) y += -o.d * (1 - smooth((r - 0.35) / 0.65)) + 0.012 * Math.exp(-(((r - 1.12) / 0.16) ** 2)); }
      return y;
    }
    /** Stones: middle, half sizes and turn. The large ones lie in the way of the wheels, the rest is gravel. */
    const stones = [], put = (x, z, r, flat = 0.62) => { const a = r * (0.85 + rnd() * 0.4), b = r * (0.75 + rnd() * 0.35), c = r * flat * (0.85 + rnd() * 0.3); stones.push({ x, z, y: base(x, z) + c * (0.1 + rnd() * 0.25), a, b, c, turn: rnd() * 6.283, id: rnd() }); };
    for (let x = 1.1; x < length - 0.8; x += 0.3 + rnd() * 0.34) put(x, (rnd() < 0.5 ? -1 : 1) * (0.1 + rnd() * 0.16), rock * (0.65 + rnd() * 0.6), 0.85);
    for (let i = 0; i < 1500; i++) put(FROM + rnd() * (length - FROM), (rnd() * 2 - 1) * (half - 0.02), 0.006 + rnd() ** 2.2 * 0.016);
    return { base, stones, holes, half, length, from: FROM };
  }
  root.createGround = createGround;
})(typeof window === 'undefined' ? globalThis : window);
