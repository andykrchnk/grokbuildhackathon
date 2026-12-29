// Everything three-dimensional on the page is drawn on one canvas behind the text.
// The parts, both runs of the rover and the result of the stress test are in data.js.
(function () {
  const {
    BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, DirectionalLight, DoubleSide, Group, InstancedBufferAttribute, InstancedBufferGeometry, Mesh,
    MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, NeutralToneMapping, OrthographicCamera, PerspectiveCamera, Plane, PlaneGeometry,
    PMREMGenerator, Scene, ShaderMaterial, SpotLight, SRGBColorSpace, Vector2, Vector3, VSMShadowMap, WebGLRenderer,
  } = THREE;

  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const mix = (a, b, t) => a + (b - a) * t;
  const span = (p, a, b) => clamp((p - a) / (b - a));
  const ease = (t) => t * t * (3 - 2 * t);
  const buffer = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;

  /* ---------- Parts ---------- */

  /** A part from data.js, in metres. */
  function solid(part) {
    const scale = part.k / 32767 / 1000, geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(Float32Array.from(new Int16Array(buffer(part.v)), (x) => x * scale), 3));
    geometry.setAttribute('normal', new BufferAttribute(new Int8Array(buffer(part.n)), 3, true));
    geometry.setIndex(new BufferAttribute(new Uint16Array(buffer(part.t)), 1));
    return geometry;
  }

  const LINE_VERTEX = /* glsl */ `
    attribute vec3 a, b; attribute vec2 when;
    uniform vec2 uView; uniform float uDraw, uWidth, uBias; uniform vec4 uFade;
    varying float vAcross; varying float vFade;
    void main() {
      float head = clamp((uDraw - when.x) / max(when.y - when.x, 1e-5), 0., 1.);
      vec3 to = mix(a, b, head), at = mix(a, to, position.x);
      vec4 A = modelViewMatrix * vec4(a, 1.), B = modelViewMatrix * vec4(to, 1.);
      const float NEAR = -.03;
      if (A.z > NEAR && B.z < NEAR) A = mix(A, B, (NEAR - A.z) / (B.z - A.z)); else if (B.z > NEAR && A.z < NEAR) B = mix(B, A, (NEAR - B.z) / (A.z - B.z));
      vec4 P = projectionMatrix * A, Q = projectionMatrix * B, C = mix(P, Q, position.x);
      vec2 d = (Q.xy / Q.w - P.xy / P.w) * uView; float len = length(d); d = len > 1e-4 ? d / len : vec2(1., 0.);
      float w = uWidth * .5 + 1.;
      C.xy += (vec2(-d.y, d.x) * position.y * w + d * (position.x - .5) * uWidth * .5) / uView * C.w;
      C.z -= uBias * C.w;
      vAcross = position.y * w;
      vFade = smoothstep(uFade.x, uFade.y, at.x) * (1. - smoothstep(uFade.z, uFade.w, at.x));
      gl_Position = head <= 0. || (A.z > NEAR && B.z > NEAR) ? vec4(2., 2., 2., 1.) : C;
    }`;
  const LINE_FRAGMENT = /* glsl */ `
    uniform vec3 uColor; uniform float uOpacity, uWidth;
    varying float vAcross; varying float vFade;
    void main() {
      float edge = 1. - smoothstep(uWidth * .5 - .5, uWidth * .5 + .5, abs(vAcross));
      gl_FragColor = vec4(uColor, edge * uOpacity * vFade);
      if (gl_FragColor.a < .004) discard;
    }`;

  const lineMaterials = [];
  /** Lines of constant width in pixels that can draw themselves. `points` holds pairs, `groups` how many points belong to one edge. */
  function lines(points, groups, { color = 0xffffff, width = 1.25, opacity = 1, overlap = 0.35, order = (i, n) => i / n, fade = [-1e4, -1e4 + 1, 1e4, 1e4 + 1] } = {}) {
    const n = points.length / 6, a = new Float32Array(n * 3), b = new Float32Array(n * 3), when = new Float32Array(n * 2);
    const total = groups.length; let s = 0;
    groups.forEach((size, g) => {
      const parts = size / 2, start = order(g, total) * (1 - overlap); let sum = 0; const lengths = [];
      for (let i = 0; i < parts; i++) { const q = (s + i) * 6; const l = Math.hypot(points[q + 3] - points[q], points[q + 4] - points[q + 1], points[q + 5] - points[q + 2]); lengths.push(l); sum += l; }
      let run = 0;
      for (let i = 0; i < parts; i++) {
        const q = (s + i) * 6, k = s + i;
        a.set(points.subarray(q, q + 3), k * 3); b.set(points.subarray(q + 3, q + 6), k * 3);
        when[k * 2] = start + overlap * (run / (sum || 1)); run += lengths[i]; when[k * 2 + 1] = start + overlap * (run / (sum || 1));
      }
      s += parts;
    });
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.setAttribute('a', new InstancedBufferAttribute(a, 3)); geometry.setAttribute('b', new InstancedBufferAttribute(b, 3)); geometry.setAttribute('when', new InstancedBufferAttribute(when, 2));
    geometry.instanceCount = n;
    const material = new ShaderMaterial({
      vertexShader: LINE_VERTEX, fragmentShader: LINE_FRAGMENT, transparent: true, depthWrite: false, side: DoubleSide, toneMapped: false,
      uniforms: { uView: { value: new Vector2(1, 1) }, uDraw: { value: 1 }, uWidth: { value: width }, uBias: { value: 0.00012 }, uColor: { value: new Color(color) }, uOpacity: { value: opacity }, uFade: { value: new THREE.Vector4(...fade) } },
    });
    material.userData.width = width; lineMaterials.push(material);
    const mesh = new Mesh(geometry, material); mesh.frustumCulled = false; mesh.renderOrder = 2;
    mesh.draw = (t) => { material.uniforms.uDraw.value = t; mesh.visible = t > 0 && material.uniforms.uOpacity.value > 0.003; };
    mesh.fade = (t) => { material.uniforms.uOpacity.value = t * opacity; mesh.visible = t > 0.003 && material.uniforms.uDraw.value > 0; };
    return mesh;
  }
  const edgePoints = (part) => Float32Array.from(new Int16Array(buffer(part.e)), (x) => x * part.k / 32767 / 1000);
  function edges(part, options) {
    const points = edgePoints(part), groups = Array.from(new Uint16Array(buffer(part.g)));
    // Edges appear from the back of the machine to its front.
    let s = 0; const centre = groups.map((size) => { let x = 0; for (let i = 0; i < size; i++) x += points[(s + i) * 3]; s += size; return x / size; });
    const rank = centre.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]).reduce((r, [, i], k) => { r[i] = k; return r; }, []);
    return lines(points, groups, { order: (i, n) => rank[i] / n, ...options });
  }
  const segments = (list) => new Float32Array(list.flat(2));

  /* ---------- Light ---------- */

  /** A photo studio for reflections: a wide softbox above, strips at the sides, darkness everywhere else. */
  function studio(renderer) {
    const scene = new Scene(), panel = (w, h, x, y, z, light, tint = 0xffffff) => {
      const mesh = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(tint).multiplyScalar(light), side: DoubleSide }));
      mesh.position.set(x, y, z); mesh.lookAt(0, 0, 0); scene.add(mesh);
    };
    scene.background = new Color(0x050506);
    panel(9, 4, -1, 6, -2.5, 7); panel(3, 7, -8, 2.5, 1, 3.4, 0xf0f5ff); panel(1.4, 8, 7.5, 2.5, -4.5, 9); panel(9, 3.4, 2.5, 2.6, 8.5, 1.9); panel(20, 20, 0, -7, 0, 0.07);
    const pmrem = new PMREMGenerator(renderer), texture = pmrem.fromScene(scene, 0.035).texture; pmrem.dispose();
    return texture;
  }

  /* ---------- Camera ---------- */

  /** Keys are [progress, position, target, vertical angle, shift of the picture]. */
  function flight(keys) {
    const position = new Vector3(), target = new Vector3();
    return (camera, p, aspect, base = 0, height = 0) => {
      let i = 0; while (i < keys.length - 2 && p > keys[i + 1].at) i++;
      const a = keys[i], b = keys[i + 1] || a, t = ease(span(p, a.at, b.at)), tall = clamp((1.15 - aspect) / 0.55), mid = clamp((1.6 - aspect) / 0.27);
      const toward = (x, y, share) => !y || !share ? x : x.map ? x.map((v, k) => mix(v, y[k], share)) : mix(x, y, share);
      const pick = (key, name) => toward(toward(key[name], key.mid && key.mid[name], mid), key.tall && key.tall[name], tall);
      const blend = (name) => { const x = pick(a, name), y = pick(b, name); return x.map ? x.map((v, k) => mix(v, y[k], t)) : mix(x, y, t); };
      const follow = mix(a.follow || 0, b.follow || 0, t);
      position.fromArray(blend('from')); target.fromArray(blend('to'));
      position.x += base * follow; target.x += base * follow; position.y += height * follow; target.y += height * follow;
      camera.position.copy(position); camera.up.set(0, 1, 0); camera.lookAt(target);
      camera.fov = blend('fov'); camera.aspect = aspect; camera.updateProjectionMatrix();
      const shift = blend('shift'); camera.projectionMatrix.elements[8] -= shift[0]; camera.projectionMatrix.elements[9] -= shift[1];
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert(); camera.updateMatrixWorld();
    };
  }

  /**
   * On a narrow screen the text is above the scene. This moves the finished picture into the space that is left and makes
   * it smaller if it has to. Every entry is [points of the scene, top, bottom, weight], heights are shares of the screen.
   * With `wide` the picture has a box of its own: it fills this share of the width, up to `grow` times larger, around `middle` (-1 is left, 1 is right).
   * A fifth number in an entry does the same for its points only, as far as the number says (0 to 1).
   */
  const probe = new Vector3();
  function fit(camera, entries, { wide = 0, grow = 1, middle: aside = 0 } = {}) {
    let k = 1, d = 0, e = 0;
    for (const [points, top, bottom, weight, alone = 0] of entries) {
      if (weight <= 0) continue;
      let low = Infinity, high = -Infinity, left = Infinity, right = -Infinity;
      for (const q of points) { probe.copy(q).project(camera); low = Math.min(low, probe.y); high = Math.max(high, probe.y); left = Math.min(left, probe.x); right = Math.max(right, probe.x); }
      const a = 1 - 2 * bottom, b = 1 - 2 * top, most = wide ? Math.min(grow, (2 * wide) / (right - left)) : mix(1, Math.min(1, 1.9 / (right - left)), alone);
      const size = clamp((b - a) / (high - low), 0.3, most), half = ((high - low) * size) / 2, middle = (high + low) / 2;
      k += weight * (size - 1); d += weight * (half * 2 > b - a || wide ? (a + b) / 2 - size * middle : clamp(middle, a + half, b - half) - size * middle);
      if (wide || alone) e += weight * (wide ? 1 : alone) * (aside - size * (left + right) / 2);
    }
    const m = camera.projectionMatrix.elements; m[0] *= k; m[8] = k * m[8] - e; m[5] *= k; m[9] = k * m[9] - d;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }
  /** The eight corners around a shape. */
  function corners(geometry, at = [0, 0, 0]) {
    if (!geometry.boundingBox) geometry.computeBoundingBox(); const { min, max } = geometry.boundingBox;
    return [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new Vector3((i & 1 ? max : min).x + at[0], (i & 2 ? max : min).y + at[1], (i & 4 ? max : min).z + at[2]));
  }

  /** The canvas. Only one scene is drawn at a time. */
  function createStage(canvas) {
    const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setClearColor(0x000000, 1); renderer.outputColorSpace = SRGBColorSpace; renderer.localClippingEnabled = true;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = VSMShadowMap; renderer.toneMapping = NeutralToneMapping; renderer.toneMappingExposure = 1;
    const flat = new Scene(), front = new OrthographicCamera(-1, 1, 1, -1, -1, 1), size = { w: 1, h: 1, d: 1 };
    return {
      renderer, environment: studio(renderer), size,
      resize(w, h, d) {
        if (size.w !== w || size.h !== h || size.d !== d) { Object.assign(size, { w, h, d }); renderer.setPixelRatio(d); renderer.setSize(w, h, false); }
        for (const m of lineMaterials) { m.uniforms.uView.value.set(w * d / 2, h * d / 2); m.uniforms.uWidth.value = m.userData.width * d; }
      },
      drawFlat(mesh) { if (mesh.parent !== flat) flat.add(mesh); renderer.render(flat, front); },
      draw(scene, camera) { renderer.render(scene, camera); },
      clear() { renderer.clear(); },
      /** Where a point of the scene is on the screen, in CSS pixels. */
      at(point, camera, out = new Vector3()) { out.copy(point).project(camera); return { x: (out.x + 1) / 2 * size.w, y: (1 - out.y) / 2 * size.h, on: out.z < 1 }; },
    };
  }

  window.createStage = createStage;
  window.StageKit = { clamp, mix, span, ease, buffer, solid, lines, edges, segments, studio, flight, fit, corners, lineMaterials };
})();
