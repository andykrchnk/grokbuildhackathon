// The rover that four agents build, taken apart along its axles and its mast, down to the solids its code puts together.
// The solids and their sizes come from the scripted demo of the repository.
(function () {
  const { Color, DirectionalLight, Group, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, SpotLight, Vector3 } = THREE;
  const { clamp, mix, span, solid, lines, segments, fit, corners } = StageKit;

  /** Seconds: when it comes apart, when the centre lines are drawn, when the first name comes in and how long until the next one. */
  const TEAM = { apart: [0.35, 2.3], axes: [1.7, 2.7], names: [2.2, 0.22], end: 3.4 };
  const M = 0.001, soft = (t) => 1 - Math.pow(1 - t, 3.2);

  function createTeam(data, environment) {
    const scene = new Scene(), camera = new PerspectiveCamera(20, 1, 0.8, 5), mesh = data.mesh, root = new Group(); scene.add(root);
    const paint = (color, roughness, env = 0.85) => new MeshStandardMaterial({ color: new Color(color), roughness, metalness: 0, envMap: environment, envMapIntensity: env });
    const white = paint(0xe6e6e7, 0.4), steel = paint(0xa8a8aa, 0.28, 1.2), dark = paint(0x3e3e40, 0.36, 1), rubber = paint(0x2c2c2d, 0.46, 2), black = paint(0x4c4c4e, 0.3, 1.4);

    const pieces = {};
    /** A solid, where it belongs, how far it moves away, and when it starts to. All in millimetres and shares of the movement. */
    function piece(name, geometry, material, at, away, late = 0, turn = 0) {
      const body = new Mesh(geometry, material); body.castShadow = body.receiveShadow = true; body.rotation.y = turn; root.add(body);
      const p = { body, at: new Vector3(...at).multiplyScalar(M), away: new Vector3(...away).multiplyScalar(M), late, shape: null }; pieces[name] = p; return p;
    }
    const shape = (name) => solid(mesh[name]), axle = shape('c_axle'), wheel = shape('b_wheel'), eye = shape('c_eye');
    piece('shell', shape('c_shell'), white, [0, 0, 0], [0, 0, 0]);
    piece('deck', shape('b_deck'), dark, [0, 0, 0], [0, 66, 0], 0.34);
    piece('flange', shape('c_flange'), steel, [40, 53, 0], [0, 118, 0], 0.26);
    piece('tube', shape('c_tube'), steel, [40, 55, 0], [0, 150, 0], 0.18);
    piece('pin', shape('c_pin'), steel, [40, 93, 0], [0, 184, 0], 0.1);
    piece('head', shape('c_head'), white, [40, 103, 0], [0, 234, 0], 0);
    for (const z of [-11, 11]) piece('eye' + z, eye, black, [53, 103, z], [46, 234, 0], 0);
    [[70, 1], [70, -1], [-70, 1], [-70, -1]].forEach(([x, s], i) => {
      piece('axle' + i, axle, steel, [x, 32, s * 43], [0, 0, s * 44], 0.12, s > 0 ? 0 : Math.PI);
      piece('wheel' + i, wheel, rubber, [x, 32, s * 60], [0, 0, s * 138], 0, s > 0 ? 0 : Math.PI);
    });
    for (const p of Object.values(pieces)) { const box = corners(p.body.geometry); p.body.updateMatrix(); p.shape = box.map((q) => q.applyAxisAngle(new Vector3(0, 1, 0), p.body.rotation.y)); }

    /* Centre lines, as in an engineering drawing: a long dash, then a short one. */
    const dashes = [], along = (a, b) => {
      const from = new Vector3(...a), way = new Vector3(...b).sub(from), long = way.length(), at = (d) => from.clone().addScaledVector(way, d / long).multiplyScalar(M).toArray(); const list = [];
      for (let d = 0, k = 0; d < long; k++) { const size = k % 2 ? 2.6 : 11; list.push([at(d), at(Math.min(long, d + size))]); d += size + 3.6; } dashes.push(list);
    };
    for (const x of [70, -70]) { along([x, 32, 44], [x, 32, 232]); along([x, 32, -44], [x, 32, -232]); }
    along([40, 26, 0], [40, 372, 0]); for (const z of [-11, 11]) along([54, 337, z], [116, 337, z]);
    const axes = lines(segments(dashes.flat()), dashes.map((list) => list.length * 2), { width: 1, opacity: 0.55, overlap: 0.96 }); root.add(axes);

    const key = new SpotLight(0xffffff, 5.4, 0, 0.34, 0.8, 0), side = new DirectionalLight(0xffffff, 0.5), back = new DirectionalLight(0xffffff, 1.6);
    key.position.set(-0.75, 1.55, 0.7); key.target.position.set(0, 0.12, 0); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.camera.near = 0.9; key.shadow.camera.far = 2.6; key.shadow.bias = -0.0003; key.shadow.normalBias = 0.0012; key.shadow.radius = 5; key.shadow.blurSamples = 12;
    side.position.set(1.2, 0.3, 0.9); back.position.set(-0.4, 0.5, -1.4); scene.add(key, key.target, side, back);

    const eyeAt = new Vector3(), centre = new Vector3(), around = []; let count = 0; for (const p of Object.values(pieces)) count += p.shape.length; for (let i = 0; i < count; i++) around.push(new Vector3());
    /** The scene at the time t. `box` is the part of the picture it fills, `look` turns it a little with the pointer. */
    function update(t, aspect, box, look = { x: 0, y: 0 }) {
      const s = span(t, ...TEAM.apart); let i = 0;
      for (const p of Object.values(pieces)) { const go = soft(span(s, p.late * 0.55, 0.55 + p.late * 0.55 + 0.2)); p.body.position.copy(p.at).addScaledVector(p.away, go); for (const q of p.shape) around[i++].copy(q).add(p.body.position); }
      axes.draw(span(t, ...TEAM.axes));
      const turn = 0.93 + look.x * 0.22, lift = 0.36 + look.y * 0.1, far = 2.5;
      centre.set(0.005, mix(0.06, 0.18, soft(s)), 0); eyeAt.set(Math.sin(turn) * Math.cos(lift), Math.sin(lift), Math.cos(turn) * Math.cos(lift)).multiplyScalar(far).add(centre);
      camera.position.copy(eyeAt); camera.up.set(0, 1, 0); camera.lookAt(centre); camera.aspect = aspect; camera.fov = 20; camera.updateProjectionMatrix(); camera.updateMatrixWorld();
      fit(camera, [[around, box.top, box.bottom, 1]], { wide: box.wide, grow: 9, middle: box.middle });
    }

    /** Points on the solids that the names hang on. */
    const spots = { lead: ['deck', [-96, 52, 42]], wheels: ['wheel2', [-31, 2, 9]], mast: ['tube', [6, 24, -8]], review: ['wheel0', [31, 6, -4]], above: ['wheel2', [0, 34, 4]] }, tmp = new Vector3();
    function spot(name) { const [id, at] = spots[name]; return tmp.fromArray(at).multiplyScalar(M).add(pieces[id].body.position); }
    return { scene, camera, update, spot };
  }

  window.TEAM = TEAM; window.createTeam = createTeam;
})();
