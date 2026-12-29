// The stress test: the sensor mast of the second rover is loaded until the plastic would give way.
// The parts and the stress come from the scripted demo of the repository.
(function () {
  const { BufferAttribute, Color, ConeGeometry, DirectionalLight, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Scene, SpotLight, Vector3 } = THREE;
  const { mix, span, ease, buffer, solid, lines, edges, segments, flight, fit, corners } = StageKit;

  /** The line of time: the rest of the rover goes dark, then the load grows. */
  const BENCH = { start: 0.78, isolate: [0.88, 1.06], load: [1.2, 1.84], end: 2 };
  const LIMIT = 142; // newtons at which the peak stress reaches 50 MPa: 50 N times the safety factor 2.841
  const EXAGGERATE = 8;

  const ZONES = /* glsl */ `
    vec3 tendonStop(int i) {
      if (i <= 0) return vec3(33., 76., 242.) / 255.; if (i == 1) return vec3(26., 116., 255.) / 255.; if (i == 2) return vec3(18., 196., 245.) / 255.;
      if (i == 3) return vec3(47., 224., 122.) / 255.; if (i == 4) return vec3(255., 229., 43.) / 255.; if (i == 5) return vec3(255., 132., 18.) / 255.; return vec3(242., 24., 15.) / 255.;
    }
    vec3 tendonZone(float s) { float x = clamp(s, 0., .99999) * 6.; int i = int(x); float f = clamp((x - float(i) - .2) / .6, 0., 1.); return mix(tendonStop(i), tendonStop(i + 1), f * f * (3. - 2. * f)); }`;

  function createBench(data, environment, { shadow = 1536 } = {}) {
    const scene = new Scene(), camera = new PerspectiveCamera(24, 1, 0.02, 20), mesh = data.mesh;
    const root = new Group(); scene.add(root);

    const paint = (color, roughness, extra) => { const m = new MeshStandardMaterial({ color, roughness, metalness: 0, envMap: environment, envMapIntensity: 0.8, ...extra }); m.userData = { color: new Color(color), env: m.envMapIntensity }; return m; };
    const white = paint(0xe9eaec, 0.4), dark = paint(0x35373c, 0.4), head = paint(0xdfe1e4, 0.36);
    const rubber = paint(0x232427, 0.55, { envMapIntensity: 1.5 }), others = [white, dark, head, rubber], black = new Color(0x08090a);

    const parts = {}, wires = [];
    /** A part and its edges. */
    function part(id, geometry, material, at, wire) {
      const group = new Group(), body = new Mesh(geometry, material); body.castShadow = body.receiveShadow = true; group.add(body);
      if (wire) { const e = edges(wire, { width: 1.1, opacity: 0.5 }); group.add(e); wires.push(e); }
      group.position.fromArray(at); root.add(group); return (parts[id] = { group, body, y: at[1], around: corners(geometry, at) });
    }
    const M = 0.001;
    part('chassis', solid(mesh.b_chassis), white, [0, 0, 0], mesh.b_chassis);
    part('deck', solid(mesh.b_deck), dark, [0, 0, 0], mesh.b_deck);
    part('head', solid(mesh.b_head), head, [40 * M, 103 * M, 0], mesh.b_head);
    const wheel = solid(mesh.b_wheel);
    [[70, 60], [70, -60], [-70, 60], [-70, -60]].forEach(([x, z], i) => { part('wheel' + i, wheel, rubber, [x * M, 32 * M, z * M], mesh.b_wheel0).body.rotation.z = -2.4; });

    /* The mast carries its stress and its bending in every vertex. */
    const m = data.mast, mastGeometry = solid(m);
    mastGeometry.setAttribute('stress', new BufferAttribute(new Uint16Array(buffer(m.s)), 1, true));
    mastGeometry.setAttribute('move', new BufferAttribute(Float32Array.from(new Int16Array(buffer(m.m)), (x) => x / 32767 * m.mk * M / m.loadN), 3));
    const load = { value: 0 };
    const mastPaint = new MeshStandardMaterial({ color: 0xe9eaec, roughness: 0.42, metalness: 0, envMap: environment, envMapIntensity: 0.8 });
    mastPaint.onBeforeCompile = (shader) => {
      shader.uniforms.uLoad = load;
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute float stress; attribute vec3 move; uniform float uLoad; varying float vStress;')
        .replace('#include <begin_vertex>', `vec3 transformed = position + move * uLoad * ${EXAGGERATE.toFixed(1)}; vStress = stress;`);
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\nuniform float uLoad; varying float vStress;${ZONES}`)
        .replace('#include <color_fragment>', `float share = vStress * uLoad / ${LIMIT.toFixed(1)}; vec3 zone = pow(tendonZone(max(share, .12)), vec3(2.2)); float amount = smoothstep(.01, .12, share); diffuseColor.rgb = mix(diffuseColor.rgb, zone, amount);`)
        .replace('#include <opaque_fragment>', 'outgoingLight = mix(outgoingLight, diffuseColor.rgb * (.72 + .5 * dot(normal, normalize(vec3(.3, .6, .7)))), amount * .55);\n#include <opaque_fragment>');
    };
    part('mast', mastGeometry, mastPaint, [0, 0, 0], null);

    /* The force: a line with a head that pushes the pin of the mast. */
    const arrow = new Group(), shaft = lines(segments([[[0, 0, -0.05], [0, 0, -0.008]]]), [2], { width: 2, opacity: 1 }), tip = new Mesh(new ConeGeometry(0.0026, 0.008, 24), new MeshBasicMaterial({ color: 0xffffff, transparent: true, toneMapped: false }));
    tip.rotation.x = Math.PI / 2; tip.position.z = -0.004; arrow.add(shaft, tip); root.add(arrow);

    const floor = new Mesh(new PlaneGeometry(6, 6), new MeshStandardMaterial({ color: 0x26272b, roughness: 0.6, metalness: 0 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
    const lamp = new SpotLight(0xffffff, 0, 0, 0.26, 1, 0); lamp.castShadow = true; lamp.shadow.mapSize.set(shadow, shadow); lamp.shadow.camera.near = 0.5; lamp.shadow.camera.far = 2.4; lamp.shadow.bias = -0.0002; lamp.shadow.normalBias = 0.0012; lamp.shadow.radius = 8; lamp.shadow.blurSamples = 12;
    lamp.position.set(-0.32, 1.35, -0.42); lamp.target.position.set(0.02, 0.03, 0.02);
    const fill = new DirectionalLight(0xf3f6ff, 0); fill.position.set(0.6, 0.45, 1); scene.add(lamp, lamp.target, fill);

    const fly = flight([
      { at: 0.63, from: [0.3, 0.25, 0.86], to: [0.0, 0.056, 0], fov: 22, shift: [0.31, -0.04], mid: { fov: 25, shift: [0.42, -0.04] }, tall: { from: [0.45, 0.36, 1.16], fov: 27, shift: [0, -0.42] } },
      { at: 1.14, from: [0.31, 0.15, 0.31], to: [0.04, 0.081, 0.004], fov: 17, shift: [0.27, -0.04], tall: { from: [0.38, 0.18, 0.39], fov: 24, shift: [0, -0.1] } },
      { at: 2, from: [0.36, 0.118, 0.2], to: [0.04, 0.081, 0.006], fov: 17, shift: [0.27, -0.04], tall: { from: [0.45, 0.145, 0.25], fov: 24, shift: [0, -0.1] } },
    ]);

    function update(p, aspect, room) {
      const alone = ease(span(p, ...BENCH.isolate)), newtons = LIMIT * span(p, ...BENCH.load);
      // The head leaves before the test. On a narrow screen the text is above the mast, so there the test begins without it.
      parts.head.group.position.y = parts.head.y + alone * 0.16; parts.head.group.visible = alone < 0.98 && !room;

      load.value = newtons;
      const sway = (m.deflectionMm * M / m.loadN) * newtons * EXAGGERATE;
      const push = ease(span(p, BENCH.isolate[1] - 0.05, BENCH.load[0])); arrow.visible = push > 0.01; arrow.position.set(40 * M, 105 * M, -4.6 * M + sway * 0.82 - (1 - push) * 0.02);
      shaft.fade(push); tip.material.opacity = push;

      for (const o of others) { o.color.copy(o.userData.color).lerp(black, alone * 0.97); o.envMapIntensity = o.userData.env * mix(1, 0.1, alone); }
      wires.forEach((e) => e.fade(alone * 0.55));
      lamp.intensity = 7.2 * mix(1, 0.7, alone); fill.intensity = mix(0.55, 1.1, alone); lamp.shadow.radius = mix(8, 3, alone);
      fly(camera, p, aspect);
      if (room) {
        const last = ease(span(p, 0.8, 1.12));
        fit(camera, [[Object.values(parts).flatMap((q) => q.around), room.top, room.bottom, 1 - last], [parts.mast.around, room.top, room.bottom, last]], room);
      }
    }
    return { scene, camera, update };
  }

  window.BENCH = BENCH; window.createBench = createBench;
})();
