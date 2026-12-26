(() => {
  const canvas = document.getElementById('stage');
  const button = document.getElementById('logo');
  const ctx = canvas.getContext('2d');
  if (!ctx || !window.GLYPHS) return; // the plain text heading stays visible

  // All lengths are in units where the word is 1000 wide.
  const CAMERA = 2300;
  const TILT = { rx: 0.5, ry: 0.45 };
  const SPIN_MS = 800;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  // A style is a list of shapes, a shape is a list of closed contours [x0, y0, x1, y1, ...].
  const read = (contour, dx = 0, dy = 0) =>
    Float32Array.from(contour, (v, i) => (v + (i % 2 ? dy : dx)) / 10);
  const outlines = GLYPHS.outlines.map(s => s.map(l => l.map(c => read(c))));
  const ascii = GLYPHS.ascii.place.map(([x, y, c]) => GLYPHS.ascii.chars[c].map(r => read(r, x, y)));
  const [slanted, ...others] = [
    ...outlines.map(shapes => ({ shapes, depth: 48 })),
    { shapes: ascii, depth: 16, ascii: true },
  ];
  // The slanted logo always comes first; the rest follow in a new order on every page load.
  for (let i = others.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [others[i], others[j]] = [others[j], others[i]];
  }
  const STYLES = [slanted, ...others];

  const GREYS = Array.from({ length: 33 }, (_, i) => {
    const v = Math.round(34 + i * 1.9);
    return `rgb(${v},${v},${v})`;
  });

  let current = 0;
  let spin = null;       // { from, to, start }
  let queued = false;
  let pointer = null;    // client coordinates while over the word
  let last = 0;
  let frame = 0;

  const spring = (value, k, c) => ({ value, target: value, speed: 0, k, c });
  const rx = spring(0, 130, 15);
  const ry = spring(0, 130, 15);
  const relief = spring(0, 200, 28); // 0 is flat, 1 is full thickness
  const springs = [rx, ry, relief];

  function step(s, dt) {
    s.speed += ((s.target - s.value) * s.k - s.speed * s.c) * dt;
    s.value += s.speed * dt;
  }
  const moving = s => Math.abs(s.target - s.value) > 1e-3 || Math.abs(s.speed) > 1e-3;

  const smooth = t => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
  const blend = (a, b, t) => a.map((shape, i) => shape.map((contour, j) => {
    const other = b[i][j], out = new Float32Array(contour.length);
    for (let k = 0; k < out.length; k++) out[k] = contour[k] + (other[k] - contour[k]) * t;
    return out;
  }));

  // What to draw at this moment: shapes, thickness and the extra turn of a running spin.
  function pose(now) {
    if (!spin) return { ...STYLES[current], turn: 0 };
    const a = STYLES[spin.from], b = STYLES[spin.to];
    const t = Math.max(0, Math.min(1, (now - spin.start) / SPIN_MS));
    const eased = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
    const turn = eased * Math.PI * 2;
    const m = smooth((eased - 0.1) / 0.8);
    const depth = a.depth + (b.depth - a.depth) * m;
    // ASCII art has no matching outlines, so it is exchanged while the word is edge-on.
    const shapes = a.ascii || b.ascii
      ? (ry.value + turn < Math.PI / 2 ? a : b).shapes
      : blend(a.shapes, b.shapes, m);
    return { shapes, depth, turn };
  }

  function draw(now) {
    const { shapes, depth: full, turn } = pose(now);
    const depth = full * Math.max(0, relief.value);
    const box = button.getBoundingClientRect();
    const scale = box.width / 1000;
    const ox = box.left + box.width / 2, oy = box.top + box.height / 2;
    const sy = Math.sin(ry.value + turn), cy = Math.cos(ry.value + turn);
    const sx = Math.sin(rx.value), cx = Math.cos(rx.value);

    // Undo the rotation: from view space to the word's own space.
    const toLocal = (x, y, z) => {
      const y1 = y * cx + z * sx, z1 = -y * sx + z * cx;
      return [x * cy - z1 * sy, y1, x * sy + z1 * cy];
    };
    const cam = toLocal(0, 0, CAMERA);

    const project = (x, y, z, out, i) => {
      const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
      const y1 = y * cx - z1 * sx, z2 = y * sx + z1 * cx;
      const f = CAMERA / (CAMERA - z2) * scale;
      out[i] = ox + x1 * f;
      out[i + 1] = oy - y1 * f;
    };

    const front = cam[2] > 0;
    const sides = [], faces = [];
    for (const shape of shapes) {
      const face = [];
      for (const c of shape) {
        const n = c.length, near = new Float32Array(n), far = new Float32Array(n);
        for (let i = 0; i < n; i += 2) {
          const x = c[i], y = c[i + 1];
          project(x, y, (front ? depth : -depth) / 2, near, i);
          project(x, y, (front ? -depth : depth) / 2, far, i);
        }
        face.push(near);
        if (depth < 0.05) continue; // flat: there are no sides to draw
        for (let i = 0; i < n; i += 2) {
          const j = (i + 2) % n;
          const nx = c[j + 1] - c[i + 1], ny = c[i] - c[j]; // points out of the letter
          const dx = cam[0] - c[i], dy = cam[1] - c[i + 1];
          if (nx * dx + ny * dy <= 0) continue;
          const len = Math.hypot(nx, ny) || 1;
          const vx = nx / len * cy, vy = (ny * cx + nx * sy * sx) / len;
          const light = 0.5 + 0.5 * (vx * -0.5 + vy * 0.86);
          sides.push({
            far: dx * dx + dy * dy, near, back: far, i, j,
            grey: Math.max(0, Math.min(32, Math.round(light * 32))),
          });
        }
      }
      faces.push(face);
    }

    ctx.clearRect(0, 0, innerWidth, innerHeight);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 0.6;
    sides.sort((a, b) => b.far - a.far);
    const trace = ({ near, back, i, j }) => {
      ctx.moveTo(near[i], near[i + 1]);
      ctx.lineTo(near[j], near[j + 1]);
      ctx.lineTo(back[j], back[j + 1]);
      ctx.lineTo(back[i], back[i + 1]);
      ctx.closePath();
    };
    // One dark shape below all sides, so the page does not shine through where they meet.
    ctx.fillStyle = GREYS[20];
    ctx.beginPath();
    sides.forEach(trace);
    ctx.fill();
    for (const side of sides) {
      ctx.fillStyle = ctx.strokeStyle = GREYS[side.grey];
      ctx.beginPath();
      trace(side);
      ctx.fill();
      ctx.stroke();
    }
    // Every face lies on the near plane, so none of the sides can cover it.
    ctx.fillStyle = '#000';
    for (const face of faces) {
      ctx.beginPath();
      for (const p of face) {
        ctx.moveTo(p[0], p[1]);
        for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
        ctx.closePath();
      }
      ctx.fill('evenodd');
    }
  }

  function aim() {
    const active = pointer && !reduced.matches;
    if (active) {
      const box = button.getBoundingClientRect();
      const clamp = v => Math.max(-1, Math.min(1, v));
      const nx = clamp((pointer.x - box.left) / box.width * 2 - 1);
      const ny = clamp(1 - (pointer.y - box.top) / box.height * 2);
      ry.target = nx * TILT.ry; // the side under the pointer moves away
      rx.target = -ny * TILT.rx;
    } else {
      rx.target = 0;
      ry.target = 0;
    }
    relief.target = active || spin ? 1 : 0;
  }

  function tick(now) {
    frame = 0;
    let dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (spin && now - spin.start >= SPIN_MS) {
      current = spin.to;
      spin = null;
      if (queued) { queued = false; next(now); }
    }
    aim();
    for (; dt > 0; dt -= 0.008) for (const s of springs) step(s, Math.min(dt, 0.008));
    for (const s of springs) if (!moving(s)) { s.value = s.target; s.speed = 0; }
    draw(now);
    if (spin || springs.some(moving)) wake();
  }

  function wake() {
    if (frame) return;
    // After a pause, do not count the idle time as one long step.
    if (performance.now() - last > 100) last = performance.now();
    frame = requestAnimationFrame(tick);
  }

  function next(now) {
    const to = (current + 1) % STYLES.length;
    if (reduced.matches) current = to;
    else spin = { from: current, to, start: now };
  }

  button.addEventListener('click', () => {
    if (spin) queued = true;
    else next(performance.now());
    wake();
  });
  const track = e => { pointer = { x: e.clientX, y: e.clientY }; wake(); };
  const release = () => { pointer = null; wake(); };
  button.addEventListener('pointerenter', track);
  button.addEventListener('pointerdown', track);
  button.addEventListener('pointermove', track);
  button.addEventListener('pointerleave', release);
  button.addEventListener('pointercancel', release);

  function resize() {
    const ratio = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(innerWidth * ratio);
    canvas.height = Math.round(innerHeight * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    wake();
  }
  addEventListener('resize', resize);
  addEventListener('scroll', wake, { passive: true });
  reduced.addEventListener('change', wake);
  document.documentElement.classList.add('drawn');
  resize();
})();
