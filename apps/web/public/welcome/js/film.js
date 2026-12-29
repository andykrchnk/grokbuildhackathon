// "How it works": a track of gravel, stones and potholes is drawn, a rover is drawn and becomes solid, tips over, gets new numbers for its suspension, and passes.
// Both runs were simulated: rigid bodies and joints in Rapier, springs, dampers and tyres from their formulas. See data.js and ground.js.
(function () {
  const { BufferAttribute, BufferGeometry, Color, DirectionalLight, GreaterDepth, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, Plane, Scene, SpotLight, Vector3 } = THREE;
  const { clamp, mix, span, ease, buffer, solid, lines, edges, segments, flight, fit, corners } = StageKit;

  /** When things happen, as points on the line of time of the scene. The page uses the same table for its text. */
  const FILM = {
    course: [-0.07, 0.115], distance: [0.05, 0.08], rise: [0.09, 0.115], platform: [0.1, 0.125],
    fly: [0.175, 0.24], draw: [0.225, 0.335], sweep: [0.34, 0.405],
    run1: [0.45, 0.565], rewind: [0.605, 0.64], rebuild: [0.64, 0.745], run2: [0.77, 0.935],
    seconds: 4, finish: 6,
  };

  const R = 0.13, X = 0.16, Z = 0.175, AXLE = -0.075, SIDES = [[1, 1], [-1, 1], [1, -1], [-1, -1]], NARROW = 0.75; // wheels: right front, right rear, left front, left rear
  const STRUT = { z: 0.107, top: 0.158, low: -0.052, perch: -0.004, seat: 0.142 }, COIL = STRUT.seat - STRUT.perch, WIRE = [3.2, 2.0], AIR = [0, 0.0035];

  /* ---------- Shapes that are not in data.js ---------- */

  function shape(v, n, t) { const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(v), 3)); if (n) g.setAttribute('normal', new BufferAttribute(new Float32Array(n), 3)); if (t) g.setIndex(new BufferAttribute(new (v.length / 3 > 65535 ? Uint32Array : Uint16Array)(t), 1)); if (!n) g.computeVertexNormals(); return g; }
  /** A round part along y: pairs of [height, radius] from its bottom to its top. */
  function turned(profile, sides = 20) {
    const v = [], n = [], t = [];
    for (let i = 0; i < profile.length - 1; i++) { const [y0, r0] = profile[i], [y1, r1] = profile[i + 1], l = Math.hypot(y1 - y0, r1 - r0) || 1, a = (y1 - y0) / l, b = (r0 - r1) / l, k = v.length / 3; for (let j = 0; j <= sides; j++) { const w = j / sides * Math.PI * 2, c = Math.cos(w), s = Math.sin(w); v.push(r0 * c, y0, r0 * s, r1 * c, y1, r1 * s); n.push(a * c, b, a * s, a * c, b, a * s); if (j < sides) { const q = k + j * 2; t.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); } } }
    return shape(v, n, t);
  }
  /** A beam with a rectangular section from a to b, `wide` along x and `high` across. */
  function beam(a, b, wide, high) {
    const d = b.map((q, i) => q - a[i]), l = Math.hypot(...d), u = d.map((q) => q / l), x = [1, 0, 0], y = [0, u[2], -u[1]], at = (p, i, j) => p.map((q, k) => q + x[k] * wide / 2 * i + y[k] * high / 2 * j), v = [], quad = (...q) => { const [a, b, c, d] = q; v.push(...a, ...b, ...c, ...a, ...c, ...d); }, ring = (p) => [at(p, -1, -1), at(p, 1, -1), at(p, 1, 1), at(p, -1, 1)], A = ring(a), B = ring(b);
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; quad(A[i], A[j], B[j], B[i]); } quad(A[3], A[2], A[1], A[0]); quad(B[0], B[1], B[2], B[3]);
    const g = shape(v), p = g.attributes.position, m = [0, 0, 0]; for (let i = 0; i < p.count; i++) { m[0] += p.getX(i) / p.count; m[1] += p.getY(i) / p.count; m[2] += p.getZ(i) / p.count; }
    const q = g.attributes.normal; if ((p.getX(0) + p.getX(1) + p.getX(2)) / 3 * q.getX(0) + ((p.getY(0) + p.getY(1) + p.getY(2)) / 3 - m[1]) * q.getY(0) + ((p.getZ(0) + p.getZ(1) + p.getZ(2)) / 3 - m[2]) * q.getZ(0) - m[0] * q.getX(0) < 0) { const w = Array.from(p.array); for (let i = 0; i < w.length; i += 9) for (let k = 0; k < 3; k++) [w[i + 3 + k], w[i + 6 + k]] = [w[i + 6 + k], w[i + 3 + k]]; return shape(w); }
    return g;
  }
  /** The coil spring: seven turns, 30 mm wide, one unit long. Its wire can change. */
  function createCoil(turns = 8.5, steps = 190, sides = 8) {
    const v = new Float32Array((steps + 1) * sides * 3), n = new Float32Array(v.length), t = [], g = new BufferGeometry(); let now = -1;
    for (let i = 0; i < steps; i++) for (let j = 0; j < sides; j++) { const a = i * sides + j, b = i * sides + (j + 1) % sides; t.push(a, b, a + sides, b, b + sides, a + sides); }
    g.setAttribute('position', new BufferAttribute(v, 3)); g.setAttribute('normal', new BufferAttribute(n, 3)); g.setIndex(new BufferAttribute(new Uint16Array(t), 1));
    g.wire = (mm) => {
      if (Math.abs(mm - now) < 1e-3) return; now = mm; const r = mm / 2000 * 1.5, D = 0.0155; // drawn half as thick again as it is, so that it can be seen
      for (let i = 0; i <= steps; i++) { const s = i / steps, w = s * turns * Math.PI * 2, c = Math.cos(w), q = Math.sin(w), flat = clamp((s - 0.09) / 0.82) * 0.94 + 0.03; for (let j = 0; j < sides; j++) { const e = j / sides * Math.PI * 2, o = Math.cos(e), h = Math.sin(e), k = (i * sides + j) * 3; v[k] = c * (D + r * o); v[k + 1] = flat + r * h / COIL; v[k + 2] = q * (D + r * o); n[k] = c * o; n[k + 1] = h; n[k + 2] = q * o; } }
      g.attributes.position.needsUpdate = g.attributes.normal.needsUpdate = true;
    };
    g.wire(WIRE[0]); return g;
  }
  /** The ground as a mesh and all its stones in another one. */
  function earth(track, from = -1.6, to = 10.6) {
    const near = [], far = 0.02; for (let z = -track.half; z < track.half + 1e-6; z += far) near.push(z);
    const nx = Math.round((to - from) / far), nz = near.length, v = [], t = [];
    for (let i = 0; i <= nx; i++) for (const z of near) { const x = from + i * far; v.push(x, track.base(x, z), z); }
    for (let i = 0; i < nx; i++) for (let k = 0; k < nz - 1; k++) { const a = i * nz + k; t.push(a, a + 1, a + nz, a + 1, a + nz + 1, a + nz); }
    const side = []; for (const [z, s] of [[track.half, 1], [-track.half, -1]]) for (let i = 0; i < nx; i++) { const x0 = from + i * far, x1 = x0 + far, p = [x0, track.base(x0, z), z], q = [x1, track.base(x1, z), z], a = [x0, -0.2, z], b = [x1, -0.2, z]; side.push(...(s > 0 ? [...a, ...b, ...q, ...a, ...q, ...p] : [...b, ...a, ...p, ...b, ...p, ...q])); }
    // A stone is a rounded cube with a few flat faces, each one a little different.
    const ball = []; { const f = (1 + Math.sqrt(5)) / 2, P = [[-1, f, 0], [1, f, 0], [-1, -f, 0], [1, -f, 0], [0, -1, f], [0, 1, f], [0, -1, -f], [0, 1, -f], [f, 0, -1], [f, 0, 1], [-f, 0, -1], [-f, 0, 1]].map((p) => p.map((q) => q / Math.hypot(1, f))), F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]]; const half = (a, b) => { const m = a.map((q, i) => q + b[i]), l = Math.hypot(...m); return m.map((q) => q / l); }; ball[0] = F.map((f) => f.map((i) => P[i])); ball[1] = ball[0].flatMap(([a, b, c]) => { const d = half(a, b), e = half(b, c), f = half(c, a); return [[a, d, f], [d, b, e], [f, e, c], [d, e, f]]; }); }
    const rock = []; for (const o of track.stones) { const c = Math.cos(o.turn), s = Math.sin(o.turn), bump = ([x, y, z]) => 1 + 0.09 * Math.sin(x * 5 + o.id * 40) * Math.cos(z * 4 + o.id * 90) + 0.05 * Math.sin(y * 7 + o.id * 60); for (const f of ball[o.c > 0.016 ? 1 : 0]) for (const p of [f[0], f[1], f[2]]) { const k = bump(p), u = p[0] * o.a * k, w = p[2] * o.b * k; rock.push(o.x + u * c - w * s, o.y + p[1] * o.c * k, o.z + u * s + w * c); } }
    return { ground: shape(v, null, t), side: shape(side), rock: shape(rock) };
  }

  /** One of the two recorded runs, 120 rows a second: place, turn, then travel, angle and load of every wheel. `top` is the largest tilt until then, `grip` the share of time the wheels had contact. */
  function recorded({ n, w, m, f, grip, top }) {
    const rows = Float32Array.from(new Int16Array(buffer(f)), (x, i) => x / 32767 * m[i % w]);
    const at = (t) => { const x = clamp(t / FILM.seconds) * (n - 1), i = Math.min(n - 2, Math.floor(x)); return Array.from({ length: w }, (_, k) => mix(rows[i * w + k], rows[(i + 1) * w + k], x - i)); };
    const row = (t) => Math.round(clamp(t / FILM.seconds) * (n - 1)); at.top = (t) => top[row(t)] / 10; at.grip = (t) => grip[row(t)] / 10; at.path = Array.from({ length: n }, (_, i) => [rows[i * w], rows[i * w + 1], rows[i * w + 2]]); return at;
  }
  const HEAT = [0x1a74ff, 0x12c4f5, 0x2fe07a, 0xffe52b, 0xff8412, 0xf2180f].map((c) => new Color(c)), heat = (out, t) => { const x = clamp(t) * 5, i = Math.min(4, Math.floor(x)); return out.copy(HEAT[i]).lerp(HEAT[i + 1], x - i); };

  function createFilm(data, environment, { shadow = 1536 } = {}) {
    const scene = new Scene(), camera = new PerspectiveCamera(24, 1, 0.05, 60), mesh = data.mesh, track = createGround(data.track), H = track.half; track.big = track.stones.filter((o) => o.c > 0.016);

    /* The track: first as lines along it, then as ground. */
    const bed = earth(track), soil = new MeshStandardMaterial({ color: 0x3a3b3f, roughness: 0.95, metalness: 0 }), stone = new MeshStandardMaterial({ color: 0x77797f, roughness: 0.85, metalness: 0, flatShading: true }), wall = new MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.9, metalness: 0 });
    const land = [new Mesh(bed.ground, soil), new Mesh(bed.rock, stone), new Mesh(bed.side, wall)]; for (const m of land) { m.receiveShadow = true; m.castShadow = m !== land[2]; scene.add(m); }
    const black = (plane) => new MeshBasicMaterial({ color: 0x000000, clippingPlanes: plane ? [plane] : null, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 4 });
    const cover = new Mesh(bed.ground, black(null)); scene.add(cover);
    const top = (x, z) => { let y = track.base(x, z); for (const o of track.big) { const dx = x - o.x, dz = z - o.z, c = Math.cos(o.turn), s = Math.sin(o.turn), u = (dx * c + dz * s) / o.a, w = (-dx * s + dz * c) / o.b, q = 1 - u * u - w * w; if (q > 0) y = Math.max(y, o.y + o.c * Math.sqrt(q)); } return y; };
    const scan = [], sizes = [], fade = [-1.6, -0.6, 7, 10.4]; for (let i = 0; i <= 20; i++) { const z = -H + i / 20 * 2 * H, row = []; for (let x = -1.6; x < 10.4; x += 0.025) row.push([[x, top(x, z) + 0.001, z], [x + 0.025, top(x + 0.025, z) + 0.001, z]]); scan.push(...row); sizes.push(row.length * 2); }
    const contour = lines(segments(scan), sizes, { width: 1, opacity: 0.62, overlap: 0.62, fade }); scene.add(contour);
    const across = (x) => Array.from({ length: 40 }, (_, i) => { const a = -H + i / 40 * 2 * H, b = a + 2 * H / 40; return [[x, top(x, a) + 0.004, a], [x, top(x, b) + 0.004, b]]; });
    const finish = lines(segments(across(FILM.finish)), [80], { width: 2.4, opacity: 1, overlap: 1 }); scene.add(finish);
    const hole = track.holes[0], deep = lines(segments([[[hole.x, track.base(hole.x, hole.z), hole.z], [hole.x, 0.4, hole.z]]]), [2], { width: 1, opacity: 0.9, overlap: 1 }); scene.add(deep);
    const low = -0.3, measure = lines(segments([[[0, 0, H], [0, low - 0.06, H]], [[FILM.finish, -0.02, H], [FILM.finish, low - 0.06, H]], [[0, low, H], [FILM.finish, low, H]]]), [2, 2, 2], { width: 1, opacity: 0.75, overlap: 0.6 }); scene.add(measure);

    /* Materials. A plane moves through the drawing and turns it into a solid. */
    const cut = new Plane(new Vector3(-1, 0, 0), 0), rest = new Plane(new Vector3(1, 0, 0), 0);
    const paintJob = (color, roughness, extra) => new MeshStandardMaterial({ color, roughness, metalness: 0, envMap: environment, envMapIntensity: 0.8, clippingPlanes: [cut], clipShadows: true, ...extra });
    const paint = { white: paintJob(0xe9eaec, 0.4), grey: paintJob(0x9da0a6, 0.42), dark: paintJob(0x34363b, 0.36), rubber: paintJob(0x1d1e21, 0.6, { envMapIntensity: 1.5 }), steel: paintJob(0xa9adb4, 0.35), arm: paintJob(0x6d7178, 0.42) };
    const solids = Object.fromEntries(['s_hull', 's_cover', 's_railR', 's_railL', 's_sensor', 's_battery', 's_tyre', 's_rim'].map((name) => [name, solid(mesh[name])]));
    const tube = turned([[0.06, 0], [0.06, 0.0085], [0.152, 0.0085], [0.152, 0]]), rod = turned([[0, 0], [0, 0.0042], [0.15, 0.0042], [0.15, 0]], 12), perch = turned([[-0.0045, 0], [-0.0045, 0.021], [0.0005, 0.021], [0.0005, 0]]), eye = turned([[-0.012, 0], [-0.012, 0.0105], [0.012, 0.0105], [0.012, 0]]), coil = createCoil();
    const tower = beam([0, 0.03, 0.074], [0, 0.168, 0.1], 0.05, 0.008), yoke = beam([0, 0, 0], [0, 0, 1], 0.05, 0.014), hubPlate = beam([0, -0.034, 0], [0, 0.03, 0], 0.036, 0.012);

    /* The rover: a hull with four towers, and at every tower a spring, a damper, an arm and a wheel. */
    const rover = new Group(), hull = new Group(), all = [], drafts = []; hull.scale.z = NARROW; rover.add(hull); scene.add(rover);
    const put = (geometry, material, parent, list = all) => { const m = new Mesh(geometry, material); m.castShadow = m.receiveShadow = true; parent.add(m); list.push(m); return m; };
    for (const [name, m, parent] of [['s_hull', paint.white, hull], ['s_cover', paint.white, hull], ['s_railR', paint.grey, hull], ['s_railL', paint.grey, hull], ['s_sensor', paint.dark, rover]]) put(solids[name], m, parent);
    const battery = put(solids.s_battery, paint.dark, hull); battery.position.y = 0.077;
    const units = SIDES.map(([sx, sz]) => {
      const g = new Group(), moving = new Group(), wheel = new Group(), color = paintJob(0x1a74ff, 0.34, { emissive: new Color(0x1a74ff), emissiveIntensity: 0.32 }); g.position.x = sx * X; g.scale.z = sz; rover.add(g); g.add(moving);
      put(tower, paint.arm, g); const upper = new Group(); upper.position.set(0, 0, STRUT.z); g.add(upper); put(tube, paint.steel, upper); const cap = put(perch, paint.dark, upper); cap.position.y = STRUT.seat + 0.004;
      const spring = put(coil, color, upper), stem = new Group(); stem.position.z = STRUT.z; moving.add(stem); put(rod, paint.steel, stem).position.y = STRUT.low - AXLE; put(perch, paint.dark, stem).position.y = STRUT.perch - AXLE; put(turned([[STRUT.low - AXLE, 0], [STRUT.low - AXLE, 0.0105], [STRUT.perch - AXLE - 0.004, 0.0105], [STRUT.perch - AXLE - 0.004, 0]]), paint.dark, stem);
      put(hubPlate, paint.arm, moving).position.z = STRUT.z + 0.012; const link = put(yoke, paint.arm, g); const link2 = put(yoke, paint.arm, g);
      put(solids.s_tyre, paint.rubber, wheel); put(solids.s_rim, paint.steel, wheel); rover.add(wheel);
      return { g, moving, wheel, spring, color, links: [link, link2], sx, sz };
    });

    /* Drawings of the parts. A black body hides the edges behind it, they stay as faint lines. */
    const hidden = black(rest);
    function draft(name, parent, line, scaled) {
      const front = edges(mesh[name], { width: 1.3, opacity: 1, overlap: 0.4 }), back = edges(mesh[name], { width: 1, opacity: 0.13, overlap: 0.4 }), body = new Mesh(solids[name], hidden);
      back.material.depthFunc = GreaterDepth; back.material.uniforms.uBias.value = -0.0002; const box = new Group(); box.add(body, front, back); if (scaled) box.position.y = 0.077; parent.add(box); drafts.push({ front, back, hull: body, parent, line });
    }
    for (const [name, line] of [['s_hull', 0], ['s_cover', 1], ['s_railR', 1], ['s_railL', 1]]) draft(name, hull, line); draft('s_sensor', rover, 2); draft('s_battery', hull, 3, true); for (const u of units) { draft('s_tyre', u.wheel, 4); draft('s_rim', u.wheel, 4); }
    // The spring as a line around its middle.
    for (const u of units) { const list = [], n = 170, at = (i) => { const s = i / n, w = s * 8.5 * Math.PI * 2; return [Math.cos(w) * 0.0155, STRUT.perch + (0.03 + 0.94 * s) * COIL, STRUT.z + Math.sin(w) * 0.0155]; }; for (let i = 0; i < n; i++) list.push([at(i), at(i + 1)]); const line = lines(segments(list), [n * 2], { width: 1.3, opacity: 1, overlap: 1 }); u.g.add(line); u.sketch = line; }
    /** Shows a drawing up to t, and only the part that the plane has not passed yet. */
    function sketch({ front, back, hull: body }, t, edge) { body.visible = t > 0.35 && edge < 1e3; for (const e of [front, back]) { e.draw(ease(t)); e.fade(edge < 1e3 ? 1 : 0); e.material.uniforms.uFade.value.set(edge, edge + 0.004, 1e4, 1e4 + 1); } }

    /* The first run stays in the picture as a drawing while the second one drives. */
    const ghost = new Group(), ghostHull = new Group(), ghostWheels = [], ghostLines = [], shell = black(null); ghostHull.scale.z = NARROW; ghost.add(ghostHull); scene.add(ghost);
    const outlineOf = (name, parent) => { const e = edges(mesh[name], { width: 1.15, opacity: 0.85 }); parent.add(new Mesh(solids[name], shell), e); ghostLines.push(e); };
    for (const name of ['s_hull', 's_cover', 's_railR', 's_railL']) outlineOf(name, ghostHull); outlineOf('s_sensor', ghost); const round = (z, r, n = 48) => Array.from({ length: n }, (_, i) => [i, i + 1].map((k) => [Math.cos(k / n * 2 * Math.PI) * r, Math.sin(k / n * 2 * Math.PI) * r, z]));
    for (let i = 0; i < 4; i++) { const g = new Group(), e = lines(segments([...round(0.04, R), ...round(-0.04, R), ...round(0.041, 0.09), ...round(-0.041, 0.09)]), [96, 96, 96, 96], { width: 1.15, opacity: 0.85 }); ghostLines.push(e); g.add(new Mesh(solids.s_tyre, shell), new Mesh(solids.s_rim, shell), e); ghost.add(g); ghostWheels.push(g); }

    const lamp = new SpotLight(0xffffff, 7.5, 0, 0.42, 1, 0); lamp.castShadow = true; lamp.shadow.mapSize.set(shadow, shadow); lamp.shadow.camera.near = 1.5; lamp.shadow.camera.far = 7; lamp.shadow.bias = -0.0002; lamp.shadow.normalBias = 0.004; lamp.shadow.radius = 5; lamp.shadow.blurSamples = 12;
    const fill = new DirectionalLight(0xf3f6ff, 0), sun = new DirectionalLight(0xffffff, 0); scene.add(lamp, lamp.target, fill, fill.target, sun, sun.target);

    /* ---------- Poses ---------- */

    const runs = data.runs.map(recorded), start = runs[0](0), load = data.runs.map((r) => r.load);
    function body(g, f) { g.position.set(f[0], f[1], f[2]); g.quaternion.set(f[3], f[4], f[5], f[6]).normalize(); }
    /** Travel of a wheel, how far it is taken off, and the force in its spring from 0 to 1. */
    function corner(u, x, turn, out, force, wire) {
      const y = AXLE + x, reach = 0.05 + out; u.moving.position.set(0, y, out * 0.42); u.wheel.position.set(u.sx * X, y, u.sz * (Z + out)); u.wheel.rotation.z = turn;
      const from = STRUT.perch + x, long = STRUT.seat - from; u.spring.position.y = from; u.spring.scale.y = long; coil.wire(wire); heat(u.color.color, force); u.color.emissive.copy(u.color.color);
      u.links.forEach((l, i) => { const a = i ? 0.012 : -0.036, b = y + (i ? 0.022 : -0.026), z0 = 0.066, z1 = STRUT.z + 0.012 + out * 0.42; l.position.set(0, a, z0); l.rotation.x = -Math.atan2(b - a, z1 - z0); l.scale.z = Math.hypot(b - a, z1 - z0); });
    }
    const force = (kind, x) => clamp(Math.max(0, data.runs[kind].k * (12 * 9.81 / 4 / data.runs[kind].k + x)) / 150);
    function pose(kind, f, out = 0, wire = WIRE[kind]) { body(rover, f); units.forEach((u, i) => corner(u, f[7 + i], f[11 + i], out, force(kind, f[7 + i]), wire)); }

    /* ---------- Camera ---------- */

    const fly = flight(data.camera || CAMERA);

    /* Points that have to stay visible when the screen is narrow: the track, then the rover. */
    const flight1 = [[0, 0, H], [0, low, H], [FILM.finish, 0, H], [FILM.finish, 0, -H], [FILM.finish, low, H], [0, 0, -H], [hole.x, 0.52, hole.z]].map((q) => new Vector3(...q));
    const bounds = all.map((m) => ({ m, points: corners(m.geometry) })), box = bounds.flatMap(({ points }) => points.map(() => new Vector3())), whole = [];
    function measureRover() { rover.updateMatrixWorld(); let n = 0; for (const { m, points } of bounds) for (const c of points) box[n++].copy(c).applyMatrix4(m.matrixWorld); return n; }
    pose(0, runs[0](FILM.seconds)); const fallen = box.slice(0, measureRover()).map((c) => c.clone()); pose(0, start); for (let i = 0, n = measureRover(); i < n; i++) whole.push(box[i].clone());

    const part = (p, [a, b]) => span(p, a, b), along = (keys, x) => { let i = 0; while (i < keys.length - 2 && x > keys[i + 1][0]) i++; return mix(keys[i][1], keys[i + 1][1], span(x, keys[i][0], keys[i + 1][0])); };
    // The first run slows down while it tips over, the second one runs evenly.
    const tip = data.runs[0].over, CLOCK = [[[0, 0], [0.42, tip - 0.45], [0.86, tip + 0.35], [1, FILM.seconds]], [[0, 0], [1, FILM.seconds]]];
    const state = { attempt: 0, time: 0, x: 0, top: 0, grip: 100 };

    function update(p, aspect, room) {
      const t1 = part(p, FILM.run1), t2 = part(p, FILM.run2), later = part(p, FILM.fly), shade = part(p, FILM.sweep), back = part(p, FILM.rewind), q = part(p, FILM.rebuild), two = p >= FILM.rebuild[0];
      let time = along(CLOCK[0], t1), f;
      if (!two) { if (back > 0) time = mix(FILM.seconds, 0, ease(back)); f = runs[0](time); pose(0, f); } // it goes back the way it came
      else if (t2 <= 0) {
        // The wheels come off, the springs get their new wire, and everything goes back.
        time = 0; const out = ease(span(q, 0, 0.26)) * (1 - ease(span(q, 0.74, 1))) * 0.16, k = ease(span(q, 0.34, 0.66)), a = runs[0](0), b = runs[1](0); f = a.map((v, i) => mix(v, b[i], k)); f[1] += out * 0.35; f[4] = 0;
        body(rover, f); units.forEach((u, i) => corner(u, f[7 + i] - out * 0.05, 0, out, mix(force(0, 0), force(1, 0), k) + Math.sin(Math.PI * k) * 0.55, mix(WIRE[0], WIRE[1], k)));
      } else { time = along(CLOCK[1], t2); f = runs[1](time); pose(1, f); }

      /* Drawing of the track. */
      const course = part(p, FILM.course), lit = ease(span(p, FILM.sweep[0] - 0.03, FILM.sweep[1] + 0.02));
      contour.draw(ease(course)); contour.fade(mix(mix(1, 0.4, later), 0, lit)); finish.draw(ease(span(course, 0.6, 0.85)));
      measure.draw(ease(part(p, FILM.distance))); measure.fade(1 - later); deep.draw(ease(part(p, FILM.rise))); deep.fade(1 - later); land.forEach((m) => { m.visible = lit > 0; }); cover.visible = course > 0.2 && lit <= 0;

      /* Drawing of the rover, then the plane that makes it solid. */
      const draw = part(p, FILM.draw), edge = mix(-0.34, 0.34, ease(shade)), step = (i) => span(draw, i * 0.16, i * 0.16 + 0.28);
      cut.constant = shade >= 1 ? 1e3 : shade <= 0 ? -1e3 : edge; rest.constant = -cut.constant;
      for (const d of drafts) sketch(d, step(d.line), shade >= 1 ? 1e3 : shade <= 0 ? -1e4 : edge - (d.parent === rover || d.parent === hull ? 0 : d.parent.position.x));
      for (const u of units) { u.sketch.draw(ease(step(3.6))); u.sketch.fade(shade >= 1 ? 0 : 1 - span(edge, u.sx * X - 0.03, u.sx * X + 0.03)); }
      for (const m of all) m.visible = shade > 0;

      /* The outline of the first run. It appears when the second one has passed it. */
      const seen = t2 > 0 ? span(time, tip - 0.35, tip) : 0; ghost.visible = seen > 0;
      if (ghost.visible) { const g = runs[0](time); body(ghost, g); ghostWheels.forEach((w, i) => { const [sx, sz] = SIDES[i]; w.position.set(sx * X, AXLE + g[7 + i], sz * Z); w.rotation.z = g[11 + i]; }); ghostLines.forEach((e) => e.fade(seen * 0.8)); }

      lamp.intensity = mix(0, 7.5, lit); fill.intensity = 0.7 * lit; sun.intensity = 2 * lit;
      const flat = mix(f[1], start[1], 0.5); fill.position.set(f[0] + 1.6, flat + 1.1, 3); fill.target.position.set(f[0], flat, 0); sun.position.set(f[0] - 3, 2.4, -2.2); sun.target.position.set(f[0], 0, 0);
      lamp.position.set(f[0] - 0.9, flat + 3.5, -1.5); lamp.target.position.set(f[0] + 0.12, flat - 0.1, 0);
      fly(camera, p, aspect, f[0], 0);
      if (room) {
        let n = 0; if (t2 > 0) whole.forEach((c) => { box[n].copy(c); box[n++].x += f[0]; }); else n = measureRover();
        const both = ease(span(p, 0.9, 0.95)), alone = ease(span(p, FILM.rewind[0], FILM.rebuild[0])), now = box.slice(0, n);
        fit(camera, [[flight1, room.top, room.bottom, 1 - ease(later), 1], [now, room.top, room.bottom, ease(later) * (1 - both), alone], [[...now, ...fallen], room.top, room.bottom, both, 1]]);
      }

      state.attempt = p < FILM.run1[0] ? 0 : two ? 2 : 1; state.time = time; state.x = f[0]; const run = runs[two ? 1 : 0], at = back > 0 && !two ? FILM.seconds : time; state.top = run.top(at); state.grip = run.grip(at);
      return state;
    }

    const anchors = { distance: new Vector3(3, low, H), near: new Vector3(1.3, low, H), far: new Vector3(4.2, low, H), rise: new Vector3(hole.x, 0.4, hole.z), finish: new Vector3(FILM.finish, 0, H) };
    return { scene, camera, update, anchors, state };
  }

  const CAMERA = [
    { at: 0, from: [2.2, 5.0, 10.4], to: [3.1, 0.0, 0], fov: 24, shift: [0, -0.18], tall: { from: [-3.4, 3.4, 5.6], to: [2.6, 0.0, 0], fov: 38, shift: [0, -0.18] } },
    { at: 0.17, from: [3.0, 5.5, 9.1], to: [3.2, 0.0, 0], fov: 24, shift: [0, -0.18], tall: { from: [-3.0, 3.3, 5.2], to: [2.6, 0.0, 0], fov: 38, shift: [0, -0.18] } },
    { at: 0.24, from: [1.42, 0.98, 1.75], to: [0.0, 0.2, 0], fov: 24, shift: [0.36, -0.06], mid: { fov: 27.8, shift: [0.47, -0.06] }, tall: { from: [1.75, 1.2, 2.2], fov: 30, shift: [0, -0.24] } },
    { at: 0.41, from: [1.85, 0.72, 1.3], to: [0.0, 0.2, 0], fov: 24, shift: [0.36, -0.06], mid: { fov: 27.8, shift: [0.47, -0.06] }, tall: { from: [2.35, 1.0, 1.65], fov: 30, shift: [0, -0.24] } },
    { at: 0.465, from: [1.75, 0.78, 2.3], to: [0.12, 0.16, 0], fov: 25, shift: [0.27, -0.12], follow: 1, tall: { from: [2.1, 1.15, 2.7], to: [0.1, 0.12, 0], fov: 36, shift: [0, -0.2] } },
    { at: 0.565, from: [1.5, 0.86, 2.6], to: [0.05, 0.12, 0], fov: 25, shift: [0.27, -0.12], follow: 1, tall: { from: [2.0, 1.2, 2.9], to: [0.05, 0.1, 0], fov: 36, shift: [0, -0.2] } },
    { at: 0.605, from: [1.45, 0.86, 2.6], to: [0.05, 0.12, 0], fov: 25, shift: [0.27, -0.12], follow: 1, tall: { from: [2.0, 1.2, 2.9], to: [0.05, 0.1, 0], fov: 36, shift: [0, -0.2] } },
    { at: 0.64, from: [1.3, 0.66, 1.5], to: [0.0, 0.2, 0], fov: 30, shift: [0.38, -0.06], follow: 1, mid: { fov: 34, shift: [0.45, -0.06] }, tall: { from: [1.8, 0.95, 2.0], to: [0, 0.22, 0], fov: 32, shift: [0, -0.2] } },
    { at: 0.72, from: [1.12, 0.6, 1.66], to: [0.02, 0.2, 0], fov: 29, shift: [0.38, -0.06], follow: 1, mid: { fov: 33, shift: [0.45, -0.06] }, tall: { from: [1.5, 0.85, 2.1], to: [0, 0.22, 0], fov: 32, shift: [0, -0.2] } },
    { at: 0.755, from: [1.5, 0.66, 1.9], to: [0.06, 0.2, 0], fov: 24, shift: [0.34, -0.09], follow: 1, mid: { fov: 27, shift: [0.42, -0.09] }, tall: { from: [2.0, 1.0, 2.3], to: [0.05, 0.18, 0], fov: 34, shift: [0, -0.2] } },
    { at: 0.83, from: [1.75, 0.74, 2.3], to: [0.1, 0.14, 0], fov: 25, shift: [0.27, -0.12], follow: 1, tall: { from: [2.2, 1.1, 2.7], to: [0.1, 0.1, 0], fov: 36, shift: [0, -0.2] } },
    { at: 0.94, from: [2.15, 1.02, 3.0], to: [-1.2, 0.1, 0], fov: 27, shift: [0.02, -0.25], follow: 1, mid: { fov: 31 }, tall: { from: [2.7, 2.5, 2.5], to: [-1.5, -0.2, 0], fov: 38, shift: [0, -0.16] } },
    { at: 1, from: [2.3, 0.98, 2.85], to: [-1.2, 0.1, 0], fov: 27, shift: [0.02, -0.25], follow: 1, mid: { fov: 31 }, tall: { from: [2.7, 2.5, 2.4], to: [-1.5, -0.2, 0], fov: 38, shift: [0, -0.16] } },
  ];

  window.FILM = FILM; window.createFilm = createFilm;
})();
