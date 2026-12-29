// The state of the page. The opening and the blade at the end follow the scroll. The test of the rover and the stress test
// play by themselves, step by step, and the page holds still until a step is over. Everything else is an ordinary page.
(function () {
  const { clamp, mix, span, ease } = StageKit;
  const $ = (selector, from = document) => from.querySelector(selector), $$ = (selector, from = document) => [...from.querySelectorAll(selector)];
  const still = matchMedia('(prefers-reduced-motion: reduce)'), stacked = matchMedia('(max-width: 860px) and (max-aspect-ratio: 3/2), (max-aspect-ratio: 9/10)');
  const root = document.documentElement, canvas = $('#stage'), data = window.TENDON;
  const between = (a, b, t) => a * Math.pow(b / a, t); // sizes change evenly to the eye
  /** The value at x on a line through the given points. */
  const along = (keys, x) => { let i = 0; while (i < keys.length - 2 && x > keys[i + 1][0]) i++; return mix(keys[i][1], keys[i + 1][1], span(x, keys[i][0], keys[i + 1][0])); };

  const cache = new WeakMap();
  /** Sets a style or a text only when it changes. */
  function put(el, name, value) {
    let seen = cache.get(el); if (!seen) cache.set(el, (seen = {})); if (seen[name] === value) return; seen[name] = value;
    if (name === 'text') el.textContent = value; else if (name.startsWith('--')) el.style.setProperty(name, value); else el.style[name] = value;
  }
  const show = (el, t) => { put(el, 'opacity', clamp(t).toFixed(3)); put(el, 'visibility', t > 0.004 ? 'visible' : 'hidden'); };
  const turn = (el, state, name = 'on') => { if (el.classList.contains(name) !== state) el.classList.toggle(name, state); };

  /* ---------- Ordinary content comes in once ---------- */

  // A part comes in when it is a little inside the screen, or when the page comes to rest and any of it can be seen.
  let coming = $$('[data-in]'), rest = 0;
  function arrive(line) { if (coming.length) coming = coming.filter((el) => { const { top, bottom } = el.getBoundingClientRect(), here = top < innerHeight * line && bottom > 0; if (here) el.classList.add('seen'); return !here; }); }
  addEventListener('scroll', () => { arrive(0.85); clearTimeout(rest); rest = setTimeout(arrive, 180, 0.99); }, { passive: true });
  root.classList.add('ready'); arrive(0.99);

  /* ---------- The scenes ---------- */

  // Each scene has a frame in the page. The canvas is put into the one that is on screen, so it scrolls together with it.
  // `wait` is the share of the screen the frame has to fill before its picture fades in, `fade` how long that takes.
  const scene = (name, frame, section, more) => [name, { name, frame: $(frame), section: section && $(section), top: 0, h: 0, run: 0, wait: 0, fade: 0.4, ...more }];
  const scenes = Object.fromEntries([
    scene('hero', '.hero .pin', '.hero', { fade: 0 }), scene('film', '.film .pin', '.track'), scene('team', '.team .frame', null, { wait: 0.3, fade: 0.8 }),
    scene('stress', '.stress .pin', '.stress', { wait: 0.3, fade: 0.7 }), scene('win', '.win .frame', null, { wait: 0.28, fade: 0 }), scene('close', '.close .inner', '.close', { wait: 0.2, fade: 0.6 }),
  ]);

  const film = { ring: $('.ring'), pin: scenes.film.frame, steps: $$('.step'), reel: $('.reel'), bars: $$('.reel i'), code: $$('.code li'), swap: $$('.swap li'), fail: $('[data-verdict="fail"]'), pass: $('[data-verdict="pass"]'), panel: $('.checks', scenes.film.frame) };
  film.checks = Object.fromEntries($$('[data-check]', film.pin).map((el) => [el.dataset.check, { el, value: $('.got span', el) }]));
  film.tags = Object.fromEntries($$('[data-tag]', film.pin).map((el) => [el.dataset.tag, el]));
  const names = $$('.tag', scenes.team.frame), agents = $$('[data-agent]');
  const stress = { load: $('.load'), newtons: $('.newtons span'), scale: $('.scale'), outcome: $('.outcome') };
  const prize = { text: $('.win .text'), label: $('.prize'), sign: [0, 0, 0], quiet: [0, 0], view: null };
  // The menu comes in after the opening. Only the way into the app is there from the start.
  const cue = $('.cue'), bar = $('#bar'), menu = $$('nav a:not(.enter)', bar), brand = $('.brand', bar), mark = $('#brand-mark'), letters = $$('#brand-word path'), band = $('.models');

  // The header over the light band is a second header, cut exactly where the band begins and ends.
  const pale = bar.cloneNode(true); pale.removeAttribute('id'); pale.classList.add('light'); pale.setAttribute('aria-hidden', 'true'); $$('[id]', pale).forEach((el) => el.removeAttribute('id')); $$('a', pale).forEach((a) => (a.tabIndex = -1)); pale.style.clipPath = 'inset(0 0 100% 0)'; bar.after(pale);

  let stage = null, blade = null, rover = null, crew = null, bench = null, vienna = null;
  try { stage = createStage(canvas); blade = createBlade(data.blade); } catch (error) {
    console.warn('No 3D on this device:', error.message); stage = null; root.classList.add('flat');
    for (const el of $$('[data-still]')) {
      const picture = document.createElement('picture'), image = new Image(); image.className = 'still'; image.decoding = 'async'; image.alt = el.dataset.alt; el.append(picture);
      if (el.dataset.tall) { const tall = document.createElement('source'); tall.media = stacked.media; tall.srcset = el.dataset.tall; picture.append(tall); } picture.append(image); image.src = el.dataset.still;
    }
  }
  const small = matchMedia('(pointer: coarse)').matches, options = { shadow: small ? 1024 : 1536 };
  /** The scenes are heavy to prepare, so they are made one after the other while the opening is on screen. */
  const queue = [() => (rover = createFilm(data, stage.environment, options)), () => (crew = createTeam(data, stage.environment)), () => (bench = createBench(data, stage.environment, options)), () => { vienna = createVienna(stage.renderer); const { d, cell } = letter(); vienna.resize(scenes.win.w, scenes.win.h, d, cell); vienna.ready.then(wake); }];
  const later = window.requestIdleCallback ? (f) => requestIdleCallback(f, { timeout: 900 }) : (f) => setTimeout(f, 250);
  function prepare() { if (!stage || !queue.length) return; queue.shift()(); if (owner) seat(owner); wake(); later(prepare); }

  /* ---------- Measures ---------- */

  // The picture is as sharp as the screen, up to twice. If frames come too slowly while it moves, it gets a little less sharp.
  let sharp = Math.min(devicePixelRatio || 1, 2), pace = 0.016, seen = 0;
  function watch(dt) { pace += (dt - pace) * 0.08; if (++seen < 30 || pace < (small ? 0.042 : 0.028) || sharp <= 1.1 || !stage || owner === scenes.win) return; sharp = Math.max(1, sharp - 0.4); seen = 0; pace = 0.016; seat(owner); }

  const view = { w: 0, h: 0, s: 0, max: 0, bar: 0, band: [0, 0], brand: null, room: null };
  function measure() {
    view.w = document.body.clientWidth; view.h = scenes.hero.frame.offsetHeight || innerHeight; view.s = Math.min(innerHeight, view.h); view.max = root.scrollHeight - innerHeight;
    turn(root, stacked.matches && view.s < 670, 'short'); turn(root, stacked.matches && view.s < 600, 'tiny'); turn(root, !!stage && !stacked.matches, 'wide');
    for (const s of Object.values(scenes)) { const box = (s.section || s.frame).getBoundingClientRect(); s.top = box.top + scrollY; s.h = s.frame.offsetHeight; s.w = s.frame.offsetWidth; s.run = s.section ? Math.max(0, box.height - s.h) : 0; }
    for (const g of plays) g.gap = g.steps.length > 1 ? g.scene.run * 0.205 : g.scene.run;
    const light = band.getBoundingClientRect(); view.band = [light.top + scrollY, light.bottom + scrollY - 2]; // the next section covers its last line
    brand.style.transform = 'none'; const b = brand.getBoundingClientRect(); view.brand = { x: b.left, y: b.top, w: b.width, h: b.height }; view.bar = bar.getBoundingClientRect().height;
    // On a narrow screen the text is above the scenes. They get the space between the text and what is at the bottom.
    view.room = null;
    if (stage && stacked.matches) {
      const top = (el, pin) => { let y = 0; for (let e = el; e && e !== pin; e = e.offsetParent) y += e.offsetTop; return y; }, under = (el, pin) => (top(el, pin) + el.offsetHeight) / view.h + 0.025;
      const at = film.steps.map((el) => under(el, film.pin)), checks = top(film.panel, film.pin) / view.h;
      view.room = {
        film: { top: [[0.15, at[0]], [0.21, at[1]], [0.415, at[1]], [0.45, at[2]], [0.6, at[2]], [0.66, at[3]], [0.75, at[3]], [0.79, at[4]]], bottom: [[0.17, checks - 0.035], [0.22, checks]] },
        stress: { top: under($('.stress .text'), scenes.stress.frame), bottom: top(stress.load, scenes.stress.frame) / view.h + 0.01 },
      };
    }
    const repo = $('.repo'), above = repo.offsetTop + repo.offsetHeight, under = $('.folk').offsetTop; view.gap = { y: (above + under) / 2, h: under - above };
    if (stage) word();
    if (held) go((held.y = stop(held.play, held.step)));
    if (stage && owner) seat(owner);
    dirty = true;
  }
  const progress = (s, y) => (y - s.top) / Math.max(1, s.run);
  /** Where the top of a frame is on the screen when the page is at y, and how much of the screen the frame fills. */
  const place = (s, y) => s.top + clamp(y - s.top, 0, s.run) - y;
  const filled = (s, y) => { const a = place(s, y); return Math.max(0, Math.min(innerHeight, a + s.h) - Math.max(0, a)) / Math.min(innerHeight, s.h); };

  /* ---------- Scenes that play in steps ---------- */

  // A step is a list of [seconds, point on the line of time of the scene]. After the last point the reader can go on.
  const player = (scene, ready, still, steps) => ({ scene, ready, still, steps, step: 0, t: 0, p: steps[0][0][1], done: 0, gap: 0 });
  const plays = [
    player(scenes.film, () => rover, [0.15, 0.41, 0.6, 0.755, 1], [
      [[0, -0.07], [2.6, 0.15], [4.6, 0.15]], // the test is written and drawn
      [[0, 0.15], [3.2, 0.42], [4.3, 0.42]], // the first rover is drawn and becomes solid
      [[0, 0.42], [0.4, 0.45], [4.1, 0.565], [6.2, 0.6]], // it fails, and that stays on screen
      [[0, 0.6], [0.9, 0.64], [4.1, 0.745], [4.4, 0.755], [5.8, 0.755]], // it goes back to the start and is rebuilt
      [[0, 0.755], [0.3, 0.77], [5.7, 0.935], [6.4, 1], [7.6, 1]], // the second one passes, at about twice the speed
    ]),
    player(scenes.stress, () => bench, [1.95], [[[0, 0.78], [1.7, 1.2], [4.4, 1.84], [6.2, 2]]]),
  ];
  const [reel, pull] = plays, length = (g, i = g.step) => g.steps[i][g.steps[i].length - 1][0];
  const stop = (g, i) => Math.ceil(g.scene.top + i * g.gap), over = (g) => g.done >= g.steps.length;
  /** Moves a scene on. The place of the page says which step is asked for, but none can be left out the first time. Returns true while something moves. */
  function play(g, dt) {
    if (!g.ready() || owner !== g.scene || level <= 0) return false;
    const asked = clamp(Math.floor((target - g.scene.top + 1) / Math.max(1, g.gap)), 0, g.steps.length - 1);
    if (still.matches) { g.step = asked; g.p = g.still[asked]; return false; }
    if (g.step === 0 && g.t === 0 && filled(g.scene, target) < 0.55) return false;
    const i = Math.min(asked, g.done); if (i !== g.step) { g.t = i > g.step ? 0 : length(g, i); g.step = i; }
    const goal = along(g.steps[i], g.t), far = goal - g.p;
    if (Math.abs(far) > 1e-4) { g.p += Math.sign(far) * Math.min(Math.abs(far), dt * 0.9); return true; } // back to an earlier step
    if (g.t >= length(g)) return false;
    g.t = Math.min(length(g), g.t + dt); g.p = along(g.steps[i], g.t);
    if (g.t >= length(g)) g.done = Math.max(g.done, i + 1);
    return true;
  }

  /* ---------- The page holds still while a step plays ---------- */

  // It does so only when someone scrolls into the step by hand. Links, the scroll bar, find in page and Tab always get through, and Esc or Skip ends it.
  let held = null, hand = -1e9, quiet = 0, last = scrollY, up = 0;
  const go = (y) => { scrollTo({ top: y, behavior: 'instant' }); last = target = scrollY; };
  function hold(g) { held = { play: g, step: g.done, y: stop(g, g.done), time: 0 }; up = 0; turn(root, innerWidth > root.clientWidth, 'gutter'); turn(root, true, 'held'); go(held.y); }
  /** Lets the page go. After a finished step it stands in the middle between two stops, or at the end of the scene, which looks the same because the frame is pinned. */
  function free(finished) {
    if (!held) return; const { play: g } = held; held = null; turn(root, false, 'held');
    if (finished) go(over(g) ? Math.floor(g.scene.top + g.scene.run) : stop(g, g.step) + g.gap / 2);
  }
  function skip(g) { free(); g.done = g.steps.length; quiet = performance.now() + 1200; wake(); }
  function scrolled() {
    const now = performance.now(), by = scrollY - last;
    if (held) { if (Math.abs(scrollY - held.y) > 2) { if (now - hand < 3000) go(held.y); else free(); } if (held) return wake(); }
    last = target = scrollY;
    if (by > 0 && now - hand < 1500 && now > quiet && stage && !still.matches) {
      const g = plays.find((g) => !over(g) && g.ready() && scrollY >= stop(g, g.done) && scrollY - by < g.scene.top + g.scene.run && filled(g.scene, scrollY) > 0.4);
      if (g) hold(g);
    }
    wake();
  }
  addEventListener('scroll', scrolled, { passive: true });
  addEventListener('wheel', (e) => { hand = performance.now(); if (!held) return; up = e.deltaY < 0 ? up - e.deltaY : 0; if (up > 90) free(); }, { passive: true });
  let finger = 0; addEventListener('touchstart', (e) => { finger = e.touches[0].clientY; }, { passive: true });
  addEventListener('touchmove', (e) => { hand = performance.now(); if (held && e.touches[0].clientY - finger > 90) free(); blow(e.touches[0], e.timeStamp); }, { passive: true });
  for (const { scene } of plays) scene.frame.addEventListener('touchmove', (e) => { if (held && e.cancelable) e.preventDefault(); }, { passive: false });
  addEventListener('keydown', (e) => {
    if ([' ', 'PageDown', 'ArrowDown', 'PageUp', 'ArrowUp'].includes(e.key)) { hand = performance.now(); if (held && /Up$/.test(e.key)) free(); }
    else if (e.key === 'Escape') { if (held) { const g = held.play; free(true); skip(g); } }
    else if (['Home', 'End', 'Tab'].includes(e.key)) { quiet = performance.now() + 1200; if (e.key !== 'Tab') free(); }
  });
  addEventListener('focusin', (e) => { if (held && !held.play.scene.frame.contains(e.target)) free(); });
  addEventListener('click', (e) => { const link = e.target.closest && e.target.closest('a[href^="#"]'); if (!link) return; if (link.closest('.reel')) skip(reel); quiet = performance.now() + 1200; free(); }, true);

  /* ---------- Opening: a blade becomes the logo ---------- */

  const HERO = { load: [0.02, 0.53], swap: [0.985, 1], gather: [0.57, 0.68], write: [0.665, 0.785], dock: [0.845, 1.03] };
  function hero(y) {
    const at = progress(scenes.hero, y), h = still.matches ? [0, 0.55, 0.82, 1.08].reduce((r, k) => (at >= k - 0.12 ? k : r), 0) : at;
    const raw = span(h, ...HERO.load), load = mix(raw, ease(raw), 0.55), gather = ease(span(h, ...HERO.gather)), dock = ease(span(h, ...HERO.dock));
    const cx = view.w / 2, cy = view.s * 0.485, tall = Math.min(0.73 * view.s, (0.84 * view.w) / 0.685);
    // Text size of the logo in the middle of the screen and in the corner.
    const corner = view.brand.w / 5.553, centre = clamp(view.w * (view.w < 700 ? 0.152 : 0.108), 44, view.s * 0.2), size = between(centre, corner, dock);
    const left = mix(cx - 2.7765 * centre, view.brand.x, dock), mid = mix(cy, view.brand.y + view.brand.h / 2, dock), unit = size / 100;
    brand.style.transform = dock >= 1 ? 'none' : `translate(${(left - view.brand.x).toFixed(2)}px, ${(mid - view.brand.h / 2 * (size / corner) - view.brand.y).toFixed(2)}px) scale(${(size / corner).toFixed(4)})`;
    const sx = mix(cx, left + 0.5825 * size, gather), high = between(tall, 1.7 * size, gather), swap = span(load, ...HERO.swap);
    mark.setAttribute('transform', `translate(${((sx - left) / unit).toFixed(3)} 0) scale(${(high / size).toFixed(4)})`);
    mark.style.opacity = stage ? swap : span(load, 0.3, 0.7); if (!stage) $('.first').style.opacity = 1 - span(load, 0.3, 0.7);
    const pen = span(h, ...HERO.write) * (letters.length + 2.2);
    letters.forEach((letter, i) => { const t = clamp((pen - i) / 2.2); letter.style.opacity = t; letter.setAttribute('transform', `translate(${((1 - ease(t)) * -14).toFixed(2)} 0)`); });
    for (const link of menu) show(link, span(h, 1, 1.07)); put(bar, '--solid', span(h, 1.03, 1.07).toFixed(2)); put(bar, 'pointerEvents', h > 0.95 ? 'auto' : 'none');
    show(cue, 1 - span(h, 0.004, 0.035));
    return () => { if (h > 0.75 || swap >= 1) return stage.clear(); blade.form(load); blade.opacity = 1; blade.place(cx, view.h - cy, tall, view.w, view.h); stage.drawFlat(blade.mesh); };
  }

  /* ---------- How it works ---------- */

  function filmText(p, s) {
    const g = reel, share = still.matches ? 1 : g.t / length(g);
    film.steps.forEach((el, i) => { turn(el, i === g.step); turn(el, i < g.step, 'past'); });
    film.bars.forEach((el, i) => put(el, '--fill', (i < g.step ? 1 : i > g.step ? 0 : share).toFixed(3)));
    // The label at the end of the bars says when the page goes on.
    turn(film.reel, !held && share >= 1 && g.step < g.steps.length - 1, 'next'); turn(film.reel, over(g) || still.matches, 'over');
    film.code.forEach((li, i) => turn(li, p > mix(...FILM.draw, i * 0.16))); film.swap.forEach((li, i) => turn(li, p > mix(...FILM.rebuild, 0.24 + i * 0.17))); turn(film.ring, p > mix(...FILM.rebuild, 0.74));
    turn(film.fail, p > FILM.run1[1] + 0.001); turn(film.pass, p > FILM.run2[1] + 0.004); turn(film.panel, p > FILM.distance[0]); turn(film.panel, p > FILM.run1[0] - 0.01, 'live');

    const { time, distance, grip, tilt } = film.checks;
    put(time.value, 'text', s.time.toFixed(2)); put(distance.value, 'text', s.x.toFixed(2)); put(tilt.value, 'text', s.top.toFixed(1)); put(grip.value, 'text', s.grip.toFixed(1));
    // A check is decided when the four seconds are over. It can only be reached, not yet passed, before that. Only a rover that tips over has failed at once.
    const over1 = p > FILM.run1[1] && p < FILM.rewind[0], over2 = p > FILM.run2[1];
    for (const check of [distance, grip, tilt]) { turn(check.el, over1 || (check === tilt && s.top > 30), 'failed'); turn(check.el, over2, 'pass'); }
    if (rover) { tag(film.tags.distance, rover.anchors[view.room ? 'near' : view.s < 460 ? 'far' : 'distance'], rover.camera, 0, view.room ? 14 : -15, true); tag(film.tags.rise, rover.anchors.rise, rover.camera, 0, -13, true); }
    turn(film.tags.distance, p > FILM.distance[1] && p < FILM.fly[0]); turn(film.tags.rise, p > FILM.rise[1] && p < FILM.fly[0]);
  }
  /** Keeps a label at a point of the scene. */
  function tag(el, point, camera, dx = 0, dy = 0, middle = false) { const at = stage.at(point, camera); put(el, 'transform', `translate(${(at.x + dx).toFixed(1)}px, ${(at.y + dy).toFixed(1)}px) translate(${middle ? '-50%' : '0'}, -50%)`); }

  /* ---------- One picture ---------- */

  let target = scrollY, y = scrollY, dirty = true, running = false, live = false, before = 0, owner = null, level = 0;
  const light = { x: 0, y: 0, tx: 0, ty: 0 }, look = { x: 0, y: 0 }, clock = { team: 0, win: 0, shown: -1 };

  /** Puts the canvas into the frame of a scene. */
  function seat(s) {
    if (canvas.parentNode !== s.frame) s.frame.prepend(canvas);
    owner = s; const { d, cell } = letter(), win = s === scenes.win; stage.resize(s.w, s.h, win ? d : sharp);
    if (win && vienna) { vienna.resize(s.w, s.h, d, cell); clock.shown = -1; }
    dirty = true;
  }
  /** The letters of the picture of the prize, in pixels of the screen: as small as they can still be read. On a narrow screen ten or twenty rows make the height of the mark. */
  function letter() {
    const { w } = scenes.win, d = Math.min(devicePixelRatio || 1, 3), mark = (w - 40) * d / window.createVienna.mark.wide, rows = stacked.matches ? clamp(Math.floor(mark / (mark > 99 ? 20 : 10)), 6, 9) : 0;
    const wide = rows ? (rows > 6 ? 5 : 4) : Math.max(d < 1.4 ? 4 : 5, Math.round(w * d / 720)); return { d, cell: [wide, rows || Math.round(wide * 1.6)] };
  }
  /** The place of SPACEXSI in the sky: left, baseline and height of its letters. The label stands under it, the library below. */
  function word() {
    const { w, h } = scenes.win, { text, label } = prize, tall = stacked.matches, css = getComputedStyle(text), pad = parseFloat(css.paddingLeft), { mark, view: lens } = window.createVienna, { d, cell } = letter(), row = cell[1] / d, column = cell[0] / d;
    const from = tall ? pad : Math.max(text.offsetWidth + w * 0.035, w * 0.45), most = Math.min((w - pad - from) / mark.wide, 110);
    // The bars of the letters are as high as the gaps between them, a fifth of the letter. When a fifth is a whole number of rows, every bar is sharp.
    const fifth = row * 5, even = Math.max(1, Math.round(most / fifth)) * fifth, size = Math.abs(even / most - 1) < 0.075 ? even : most;
    const under = text.offsetTop + text.offsetHeight, top = tall ? under + 20 : Math.max(parseFloat(css.paddingTop) + parseFloat(getComputedStyle(text.firstElementChild).fontSize) * 0.14 - size * (mark.high - 1), view.bar + 6);
    const left = Math.round((tall ? pad : w - pad - size * mark.wide) / column) * column, below = Math.max(14, size * 0.3); let base = Math.round((top + size * mark.high) / row) * row;
    const sight = () => tall ? lens('tall', [w * 0.02, w * 1.05, base + below + label.offsetHeight + 12], h - w * 0.135) : lens('wide', [Math.max(w * 0.38, text.offsetWidth + w * 0.012), w * 0.988, base + Math.max(40, size * 0.62)], h * 0.885);
    // On a tall screen there is room left above the library. The mark takes its share of it.
    if (tall) base += Math.max(0, Math.round((sight().top - base - below - label.offsetHeight - 12) * 0.4 / row) * row);
    prize.view = sight(); prize.sign = [left, base, size]; prize.quiet = [tall ? w : text.offsetWidth, under]; label.style.transform = `translate(${left.toFixed(1)}px, ${(base + below).toFixed(1)}px)`;
  }

  const draws = {
    film() { stage.draw(rover.scene, rover.camera); },
    team() {
      const box = scenes.team, t = still.matches ? TEAM.end : clock.team;
      crew.update(t, box.w / box.h, view.room ? { top: 0.05, bottom: 0.95, wide: 0.92, middle: 0 } : { top: 0.1, bottom: 0.94, wide: 0.57, middle: 0.37 }, look); stage.draw(crew.scene, crew.camera);
      (view.room ? names : agents).forEach((el, i) => {
        const name = el.dataset.tag || el.dataset.agent, above = !!view.room && name === 'wheels', at = stage.at(crew.spot(above ? 'above' : name), crew.camera);
        put(el, 'transform', `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(${above ? '-50%, -100%' : `${i < 2 ? '-100%' : '0'}, -.78em`})`); turn(el, t >= TEAM.names[0] + i * TEAM.names[1]);
      });
    },
    stress() { bench.update(pull.p, view.w / view.h, view.room && view.room.stress); stage.draw(bench.scene, bench.camera); },
    win() {
      // The eye walks around the library a little: in from the left when the picture begins, then with the scroll and the pointer, and always a bit by itself. So its depth can be seen.
      const s = scenes.win, tall = stacked.matches, t = clock.win, pass = clamp((y + (view.s - s.h) / 2 - s.top) / view.s, -1, 1), come = 1 - ease(clamp(t / 4)), drift = Math.sin(t * 0.17);
      const move = still.matches ? { t: 30, done: true } : { t, turn: (tall ? pass * 10 + drift * 2 : pass * 4 + drift * 1.4 - look.x * 5.5) - come * 11, rise: tall ? 0 : look.y * 0.9 };
      vienna.picture({ view: prize.view, sign: prize.sign, quiet: prize.quiet, ...move });
    },
    close(c) {
      // At the end the load is taken off and the blade is plain and white again.
      const box = scenes.close, wide = !stacked.matches, x = wide ? view.w * 0.79 : view.w / 2, high = wide ? view.s * 0.68 : view.gap.h * 0.86, middle = wide ? Math.max(view.s * 0.46, view.brand.y * 2 + view.brand.h + high / 2 + 14) : view.gap.y;
      blade.form(1 - ease(c)); blade.opacity = 1; blade.place(x, box.h - middle, Math.max(high, 1), view.w, box.h); if (high > 110) stage.drawFlat(blade.mesh); else stage.clear();
    },
  };

  function paint() {
    const opening = hero(y), mine = stage && level > 0 && filled(owner, target) > 0;
    if (stage && filled(scenes.film, target) > 0) { const p = reel.p; filmText(p, rover ? rover.update(p, view.w / view.h, view.room && { top: along(view.room.film.top, p), bottom: along(view.room.film.bottom, p) }) : { time: 0, x: 0, top: 0, grip: 100 }); }
    if (stage && filled(scenes.stress, target) > 0) { const load = span(pull.p, ...BENCH.load); put(stress.newtons, 'text', String(Math.round(142 * load))); put(stress.scale, '--share', load.toFixed(4)); turn(stress.load, pull.p > 1.12); turn(stress.outcome, load >= 1); }
    if (mine) {
      if (owner === scenes.hero) opening(); else if (owner === scenes.film && rover) draws.film(); else if (owner === scenes.team && crew) draws.team(); else if (owner === scenes.stress && bench) draws.stress(); else if (owner === scenes.win && vienna) draws.win();
      else if (owner === scenes.close) draws.close(still.matches ? 1 : span(y, scenes.close.top + view.h * 0.12, view.max - view.h * 0.1));
    }
    const high = view.bar, top = clamp(view.band[0] - target, 0, high), low = clamp(view.band[1] - target, 0, high);
    put(pale, 'clipPath', low > top ? `inset(${top.toFixed(1)}px 0 ${(high - low).toFixed(1)}px 0)` : 'inset(0 0 100% 0)');
  }

  /** Decides which scene has the canvas and fades its picture in. Returns true while something is still changing. */
  function direct(dt) {
    let best = owner, most = owner ? filled(owner, target) + 0.06 : 0;
    for (const s of Object.values(scenes)) { const part = filled(s, target); if (part > most) { most = part; best = s; } }
    if (best !== owner) {
      if (owner && level > 0 && filled(owner, target) > 0.02 && !still.matches) { level = Math.max(0, level - dt / 0.2); put(canvas, 'opacity', ease(level).toFixed(3)); return true; }
      seat(best); level = 0;
    }
    if (level < 1 && filled(owner, target) > owner.wait) { level = owner.fade && !still.matches ? Math.min(1, level + dt / owner.fade) : 1; dirty = true; put(canvas, 'opacity', ease(level).toFixed(3)); return level < 1; }
    if (level === 0) put(canvas, 'opacity', '0.000');
    return false;
  }

  function advance(now) {
    const passed = clamp((now - before) / 1000, 0.001, 0.25), dt = Math.min(passed, 0.05); before = now;
    const far = Math.abs(target - y); y = still.matches || far < 0.3 ? target : y + (target - y) * (1 - Math.exp(-dt * 14));
    let moving = far >= 0.3, busy = moving;
    if (stage) {
      if (direct(dt)) moving = true;
      for (const g of plays) if (play(g, passed)) moving = busy = dirty = true;
      if (held) {
        // The first step may have begun on the way in, so the page is held for a moment at least. And it is never held much longer than the step takes.
        const { play: g, step } = held; held.time += passed; moving = dirty = true;
        if (g.done > step ? held.time >= 1.1 : held.time > length(g, step) + 4) free(g.done > step);
      }
      const there = level > 0 && !still.matches && filled(owner, target) > 0;
      if (there && owner === scenes.hero && y < view.h * 0.5) {
        // The lamp follows the pointer a little and drifts on its own, so that the white blade is not a flat shape.
        const drift = Math.sin(now / 2300) * 0.16; light.x += (light.tx + drift - light.x) * 0.05; light.y += (light.ty - light.y) * 0.05; blade.light.set(light.x, light.y); moving = dirty = true;
      }
      // Two scenes have a clock of their own. It starts when half of the picture is on the screen.
      const started = (time) => there && (time > 0 || filled(owner, target) > 0.5);
      if (there && !small && (owner === scenes.team || owner === scenes.win)) {
        const dx = light.tx / 0.35 - look.x, dy = light.ty / 0.2 - look.y; look.x += dx * 0.06; look.y += dy * 0.06; if (Math.abs(dx) + Math.abs(dy) > 0.004) moving = dirty = true;
      }
      if (owner === scenes.team && crew && clock.team < TEAM.end && started(clock.team)) { clock.team += passed; moving = busy = dirty = true; }
      if (owner === scenes.win && vienna && started(clock.win)) {
        // Without wind the letters change thirty times a second, that is calm to look at and light for the device.
        clock.win += passed; moving = true; const tick = Math.floor(clock.win * (clock.win < 4 ? 60 : 30)); if (vienna.wind(passed) || tick !== clock.shown) { clock.shown = tick; dirty = true; }
      }
    }
    if (far >= 0.3) dirty = true; if (busy) watch(dt);
    if (dirty) { dirty = false; paint(); }
    if (stage && !live) { live = true; root.classList.add('live'); }
    return moving;
  }
  function frame(now) {
    let moving = false;
    try { moving = advance(now); } catch (error) { running = false; free(); throw error; } // the page is never left standing still
    if ((moving || dirty) && !document.hidden) requestAnimationFrame(frame); else running = false;
  }
  function wake() { dirty = true; if (running) return; running = true; before = performance.now(); requestAnimationFrame(frame); }

  /** The pointer, or a finger, leaves smoke in the picture of the prize. */
  function blow(at, time) { if (owner === scenes.win && vienna && !still.matches) vienna.point(at.clientX, at.clientY - place(owner, target), time); }
  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return; light.tx = (e.clientX / view.w - 0.5) * 0.7; light.ty = (0.5 - e.clientY / view.s) * 0.4;
    for (const at of e.getCoalescedEvents ? e.getCoalescedEvents() : [e]) blow(at, at.timeStamp);
    if (owner === scenes.team && !running && !still.matches) wake();
  }, { passive: true });
  // On a phone the address bar changes the height all the time, only a new width counts there.
  let width = innerWidth, height = innerHeight;
  addEventListener('resize', () => { if (small && innerWidth === width && Math.abs(innerHeight - height) < 140) return; width = innerWidth; height = innerHeight; measure(); last = target = y = scrollY; wake(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  still.addEventListener('change', () => { free(); wake(); });
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); }); canvas.addEventListener('webglcontextrestored', () => { dirty = true; wake(); });

  measure(); last = target = y = scrollY; wake();
  if (document.fonts) document.fonts.ready.then(() => { measure(); wake(); });
  addEventListener('load', () => { measure(); wake(); });
  if (stage) { const font = document.fonts ? document.fonts.load('600 20px "Plus Jakarta Sans"') : Promise.resolve(); font.then(() => later(prepare), () => later(prepare)); }

  /* ---------- Copy the commands ---------- */

  const copy = $('#copy');
  if (navigator.clipboard) {
    copy.hidden = false;
    copy.addEventListener('click', () => { navigator.clipboard.writeText($$('.shell li').map((li) => li.textContent.trim()).join('\n')).then(() => 'Copied', () => 'Select and copy').then((text) => { copy.textContent = text; setTimeout(() => (copy.textContent = 'Copy the commands'), 1800); }); });
  }
})();
