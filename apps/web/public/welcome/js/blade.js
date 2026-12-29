// The blade of the hero. At load 0 it is a plain white blade, at load 1 it is exactly the TendonAI mark:
// same surface, same stress field and same colours as the generator of the logo.
(function () {
  const { BufferAttribute, BufferGeometry, ClampToEdgeWrapping, DataTexture, DataUtils, DynamicDrawUsage, FrontSide, HalfFloatType, LinearFilter, Mesh, RedFormat, ShaderMaterial, Vector2 } = THREE;

  const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

  const VERTEX = /* glsl */ `
    attribute float side;
    uniform vec2 uView, uAt, uMid;
    uniform float uSize, uDepth;
    varying vec2 vUv; varying vec3 vN; varying vec3 vP; varying float vSide;
    void main() {
      vUv = uv; vN = normal; vSide = side; vP = vec3(position.xy - uMid, position.z);
      float w = 1.0 - uDepth * position.z;
      vec2 px = uAt + (position.xy - uMid) * uSize / w;
      gl_Position = vec4((px / uView * 2.0 - 1.0) * w, -position.z * 0.4 * w, w);
    }`;

  const FRAGMENT = /* glsl */ `
    precision highp float;
    uniform sampler2D tField;
    uniform float uLoad, uFlat, uOpacity;
    uniform vec2 uLight;
    varying vec2 vUv; varying vec3 vN; varying vec3 vP; varying float vSide;

    vec3 stop7(int i) {
      if (i <= 0) return vec3(33., 76., 242.) / 255.;
      if (i == 1) return vec3(26., 116., 255.) / 255.;
      if (i == 2) return vec3(18., 196., 245.) / 255.;
      if (i == 3) return vec3(47., 224., 122.) / 255.;
      if (i == 4) return vec3(255., 229., 43.) / 255.;
      if (i == 5) return vec3(255., 132., 18.) / 255.;
      return vec3(242., 24., 15.) / 255.;
    }
    // Zones that hold their colour and change quickly, as in the mark.
    vec3 zone(float s) {
      float x = clamp(s, 0., .99999) * 6.; int i = int(x); float f = clamp((x - float(i) - .31) / .38, 0., 1.);
      return mix(stop7(i), stop7(i + 1), f * f * (3. - 2. * f));
    }
    vec3 lin(vec3 c) { return pow(c, vec3(2.2)); }

    // A rectangular softbox seen in the direction r.
    float box(vec3 r, vec3 d, vec3 up, vec2 size, float blur) {
      vec3 z = normalize(d), x = normalize(cross(up, z)), y = cross(z, x);
      float k = dot(r, z); if (k <= 0.02) return 0.;
      vec2 p = abs(vec2(dot(r, x), dot(r, y)) / k) - size;
      return (1. - smoothstep(-blur, blur, p.x)) * (1. - smoothstep(-blur, blur, p.y));
    }
    float wrap(vec3 n, vec3 d, float w) { return max(0., (dot(n, normalize(d)) + w) / (1. + w)); }

    void main() {
      vec3 n = normalize(vN); if (n.z < 0.) n = -n;
      float field = texture2D(tField, vUv).r;
      float s = field * uLoad;
      vec3 flat7 = zone(max(s, .155));
      float tint = smoothstep(.012, .15, s);

      vec3 L = vec3(uLight, 0.);
      vec3 r = reflect(normalize(vec3(vP.xy * .35, -1.)), n);
      // One large lamp close to the tip, a weak one from the left, and strip lights for the edges.
      vec3 toKey = vec3(.62, .95, 1.05) + L - vP; float near = 1.55 / dot(toKey, toKey);
      float key = wrap(n, toKey, .38) * mix(near, 1., .35);
      float fill = wrap(n, vec3(-.9, .1, .6) + L, .3);
      float low = wrap(n, vec3(.1, -1., .4), .2);
      vec3 light = vec3(1., 1.004, 1.012) * key * 1.2 + vec3(.95, .97, 1.) * fill * .34 + low * .05 + .03;
      float spec = box(r, vec3(.9, .8, .75) + L, vec3(0., 1., 0.), vec2(.45, 1.2), .55) * .5
                 + box(r, vec3(1., .1, .22) + L, vec3(0., 1., 0.), vec2(.14, 2.4), .2) * .9
                 + box(r, vec3(-1., .1, .10), vec3(0., 1., 0.), vec2(.12, 2.4), .16) * .7;
      float fres = .05 + .95 * pow(1. - clamp(n.z, 0., 1.), 5.);

      vec3 albedo = mix(vec3(.93), lin(flat7), tint);
      vec3 lit = albedo * light + spec * mix(.30, 1., fres) * mix(1., .55, tint);
      lit = mix(lit, albedo * (vSide > 0. ? 1.02 : .62) + spec * .25, tint * smoothstep(.1, .6, uLoad) * .75);
      lit = lit / (1. + max(0., max(lit.r, max(lit.g, lit.b)) - .8) * .62);
      vec3 shade = pow(clamp(lit, 0., 1.), vec3(1. / 2.2));
      vec3 mark = mix(vec3(1.), flat7, tint) * (vSide > 0. ? 1. : .8);
      gl_FragColor = vec4(mix(shade, mark, uFlat), 1.) * uOpacity;
    }`;

  function createBlade(data) {
    const { nu, nv, le, te, HR } = data;
    const raw = new Uint16Array(bytes(data.n)), half = new Uint16Array(raw.length);
    for (let i = 0; i < raw.length; i++) half[i] = DataUtils.toHalfFloat(raw[i] / 65535);
    const field = new DataTexture(half, nu, nv, RedFormat, HalfFloatType);
    field.minFilter = field.magFilter = LinearFilter; field.wrapS = field.wrapT = ClampToEdgeWrapping; field.needsUpdate = true;

    // One closed loop per section: along the front of the blade and back along its rear side.
    const K = 44, ROWS = 200, LOOP = 2 * K, count = (LOOP + 1) * ROWS;
    const U = new Float32Array(LOOP + 1), S = new Float32Array(LOOP + 1);
    for (let k = 0; k <= LOOP; k++) { const h = k <= K ? k / K : (LOOP - k) / K; U[k] = 0.5 - 0.5 * Math.cos(Math.PI * h); S[k] = k <= K ? 1 : -1; }
    const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), uv = new Float32Array(count * 2), side = new Float32Array(count);
    const mid = new Float32Array((K + 1) * ROWS * 3), midN = new Float32Array((K + 1) * ROWS * 3);
    const index = [];
    const texel = (x, n) => (x * (n - 1) + 0.5) / n;
    for (let i = 0; i < ROWS; i++) for (let k = 0; k <= LOOP; k++) {
      const q = i * (LOOP + 1) + k; uv[q * 2] = texel(U[k], nu); uv[q * 2 + 1] = texel(i / (ROWS - 1), nv); side[q] = S[k];
      if (i < ROWS - 1 && k < LOOP) { const a = q, b = q + 1, c = q + LOOP + 1, d = c + 1; index.push(a, b, c, b, d, c); }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(pos, 3).setUsage(DynamicDrawUsage));
    geometry.setAttribute('normal', new BufferAttribute(nor, 3).setUsage(DynamicDrawUsage));
    geometry.setAttribute('uv', new BufferAttribute(uv, 2));
    geometry.setAttribute('side', new BufferAttribute(side, 1));
    geometry.setIndex(index);
    const uniforms = { tField: { value: field }, uView: { value: new Vector2(1, 1) }, uAt: { value: new Vector2() }, uMid: { value: new Vector2() }, uLight: { value: new Vector2() }, uSize: { value: 1 }, uDepth: { value: 0 }, uLoad: { value: 0 }, uFlat: { value: 0 }, uOpacity: { value: 1 } };
    const mesh = new Mesh(geometry, new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms, side: FrontSide, toneMapped: false }));
    mesh.frustumCulled = false;

    const at = (list, v) => { const x = v * (list.length - 1), i = Math.min(list.length - 2, Math.floor(x)); return mix(list[i], list[i + 1], x - i); };
    const shape = Array.from({ length: ROWS }, (_, i) => { const v = i / (ROWS - 1), a = at(le, v), b = at(te, v); return { v, w: a - b, m: (a + b) / 2, c: 0.32 + 0.34 * v }; });
    const RAD = Math.PI / 180, TILT = 18 * RAD, TWIST = 42 * RAD;
    const [x0, y0, x1, y1] = data.bounds;
    const goal = { x: (x0 + x1) / 2, y: -(y0 + y1) / 2, h: y1 - y0 };
    let last = -1;

    // Shapes the blade for a load between 0 and 1. The root turns in its clamp while the tip leans over.
    function form(load) {
      if (load === last) return; last = load;
      const L = clamp(load), done = smooth(0, 1, L);
      let px = 0, py = 0;
      for (let i = 0; i < ROWS; i++) {
        const { v, w, m, c } = shape[i];
        const free = mix(62, 50, v) * RAD, end = Math.acos(clamp(w / c, -1, 1)) + TWIST * Math.pow(1 - v, 1.6);
        const turn = mix(free, end, smooth(0, 1, clamp(L * 1.25 - 0.25 * v)));
        const lean = TILT * smooth(0, 1, clamp(L * 1.5 - 0.5 * (1 - v))) + 0.20 * Math.sin(Math.PI * L) * v * v;
        const cs = Math.cos(lean), sn = Math.sin(lean);
        if (i) { px += sn / (ROWS - 1); py += cs / (ROWS - 1); }
        const off = m * mix(0.35, 1, done), camber = 0.10 * c * (1 - 0.5 * v), cb = Math.cos(turn), sb = Math.sin(turn), R = HR + v;
        for (let k = 0; k <= K; k++) {
          const s = U[k] - 0.5, h = camber * (1 - 4 * s * s);
          const x = off + c * s * cb - h * sb * 0.55, z = c * s * sb + h * cb + 0.05 * v * v, drop = Math.sqrt(Math.max(R * R - x * x, 0)) - R;
          const q = (i * (K + 1) + k) * 3;
          mid[q] = px + x * cs + drop * sn; mid[q + 1] = py - x * sn + drop * cs; mid[q + 2] = z;
        }
      }
      normals(mid, K + 1, midN, 1);
      const thick = 1 - smooth(0.7, 1, L);
      for (let i = 0; i < ROWS; i++) {
        const v = i / (ROWS - 1), t = (0.058 - 0.036 * v) * thick;
        for (let k = 0; k <= LOOP; k++) {
          const u = U[k], a = (i * (K + 1) + (k <= K ? k : LOOP - k)) * 3, q = (i * (LOOP + 1) + k) * 3;
          const body = t * 0.5 * S[k] * 1.9 * Math.sqrt(Math.max(u * (1 - u), 0)) * (1.12 - 0.35 * u);
          for (let j = 0; j < 3; j++) pos[q + j] = mid[a + j] + midN[a + j] * body;
        }
      }
      normals(pos, LOOP + 1, nor, 1);
      geometry.attributes.position.needsUpdate = geometry.attributes.normal.needsUpdate = true;
      // Middle of the outline: from its own at rest to the one of the mark.
      let ax = 1e9, bx = -1e9, ay = 1e9, by = -1e9;
      for (let q = 0; q < pos.length; q += 3) { ax = Math.min(ax, pos[q]); bx = Math.max(bx, pos[q]); ay = Math.min(ay, pos[q + 1]); by = Math.max(by, pos[q + 1]); }
      const settle = smooth(0.8, 1, L);
      uniforms.uMid.value.set(mix((ax + bx) / 2, goal.x, settle), mix((ay + by) / 2, goal.y, settle));
      blade.height = mix(by - ay, goal.h, settle);
      uniforms.uLoad.value = L;
      uniforms.uFlat.value = smooth(0.62, 0.985, L);
      uniforms.uDepth.value = 0.42 * (1 - smooth(0.35, 0.95, L));
    }

    function normals(p, n, out, sign) {
      const rows = p.length / 3 / n;
      for (let i = 0; i < rows; i++) for (let k = 0; k < n; k++) {
        const loop = n === LOOP + 1, a = i * n, l = (a + (k ? k - 1 : loop ? n - 2 : 0)) * 3, r = (a + (k < n - 1 ? k + 1 : loop ? 1 : n - 1)) * 3;
        const d = (Math.max(i - 1, 0) * n + k) * 3, u = (Math.min(i + 1, rows - 1) * n + k) * 3, q = (a + k) * 3;
        const ex = p[r] - p[l], ey = p[r + 1] - p[l + 1], ez = p[r + 2] - p[l + 2], fx = p[u] - p[d], fy = p[u + 1] - p[d + 1], fz = p[u + 2] - p[d + 2];
        let x = ey * fz - ez * fy, y = ez * fx - ex * fz, z = ex * fy - ey * fx; const len = sign / (Math.hypot(x, y, z) || 1);
        out[q] = x * len; out[q + 1] = y * len; out[q + 2] = z * len;
      }
    }

    const blade = {
      mesh, form, height: goal.h, light: uniforms.uLight.value,
      /** Puts the middle of the blade at x, y (from the bottom left) and makes it `height` px tall in a view of w by h px. */
      place(x, y, height, w, h) { uniforms.uView.value.set(w, h); uniforms.uAt.value.set(x, y); uniforms.uSize.value = height / blade.height; },
      set opacity(value) { uniforms.uOpacity.value = value; mesh.visible = value > 0.001; },
    };
    return blade;
  }

  window.createBlade = createBlade;
})();
