import { advance, launch, projectFlight } from './flight.mjs';
import { studio } from './studio.mjs';
import { machineParts } from './parts.mjs';

// Seconds. A slow build can orbit indefinitely. The verified ZIP is revealed on the final frame.
const motion = { lift: 0, scatter: 0.68, orbit: 2.65, land: 1.74, boot: 0.58 };
const tau = Math.PI * 2;
const unit = (x) => Math.max(0, Math.min(1, x));
const ease = (x) => unit(x) ** 2 * (3 - 2 * unit(x));
const mix = (a, b, t) => a + (b - a) * t;
const rgb = hex => hex.slice(1).match(/../g).map(channel => parseInt(channel, 16));
const trailStart = ['#ffc34b', '#64d1cf'].map(rgb);

const oledLetters = {
  D: [0x7f, 0x41, 0x41, 0x22, 0x1c],
  I: [0x00, 0x41, 0x7f, 0x41, 0x00],
  G: [0x3e, 0x41, 0x49, 0x49, 0x3a],
  U: [0x3f, 0x40, 0x40, 0x40, 0x3f],
  O: [0x3e, 0x41, 0x41, 0x41, 0x3e],
};

// Project the three rotated local axes. Each part has a textured cap, a
// shaded back and a stack of cross-sections along its local depth axis.
function solid(ctx, p, blend) {
  const { w, h, tilt, roll, yaw, size, shape, face } = p;
  const a = Math.cos(roll),
    b = Math.sin(roll);
  const c = Math.cos(tilt),
    s = Math.sin(tilt);
  const e = Math.cos(yaw),
    f = Math.sin(yaw);
  const xx = a * e,
    xy = b * e,
    yx = a * f * s - b * c,
    yy = b * f * s + a * c;
  const zx = a * f * c + b * s,
    zy = b * f * c - a * s;
  const front = c * e > 0;
  ctx.save();

  ctx.translate(p.cx, p.cy);
  ctx.scale(size, size);
  const depth = p.depth * (front ? -1 : 1);
  const slices = Math.min(8, Math.ceil(Math.hypot(zx, zy) * p.depth * size));
  for (let i = slices; i > 0; i--) {
    ctx.save();
    ctx.translate((zx * depth * i) / slices, (zy * depth * i) / slices);
    ctx.transform(xx, xy, yx, yy, 0, 0);
    ctx.fillStyle = i === slices ? '#07070a' : i === 1 ? '#87888b' : zy > 0 ? '#393a3e' : '#1b1c20';
    ctx.fill(shape);
    ctx.restore();
  }
  ctx.transform(xx, xy, yx, yy, 0, 0);
  ctx.fillStyle = '#17181c';
  ctx.fill(shape);
  ctx.clip(shape);
  if (p.kind === 'screw') {
    ctx.fillStyle = '#aaa8a3';
    ctx.fill(shape);
    ctx.fillStyle = '#272627';
    ctx.fillRect(-w * 0.3, -1, w * 0.6, 2);
  } else if (front) {
    const slice = [p.x - w / 2, p.y - h / 2, w, h, -w / 2, -h / 2, w, h];
    if (blend < 1) ctx.drawImage(face, ...slice);
    if (blend > 0) {
      ctx.globalAlpha = blend;
      ctx.drawImage(p.greenFace, ...slice);
      ctx.globalAlpha = 1;
    }
    if (p.dock > 0) {
      ctx.globalAlpha = p.dock;
      ctx.drawImage(p.dockFace, p.x - w / 2, p.y - h / 2, w, h, -w / 2, -h / 2, w, h);
      ctx.globalAlpha = 1;
    }
    if (zy > 0.1) {
      ctx.fillStyle = 'rgba(235,243,255,' + zy * 0.21 + ')';
      ctx.fill(shape);
    }
  } else {
    ctx.strokeStyle = '#4b4b50';
    ctx.lineWidth = 4;
    ctx.stroke(shape);
    ctx.fillStyle = '#8a8067';
    ctx.fillRect(-w * 0.18, -h * 0.1, w * 0.36, h * 0.2);
  }
  ctx.restore();
}

function oledWordmark() {
  // Seven 5 × 7 glyphs on the OLED grid, independent of installed fonts.
  let pixels = '';
  [...'DIGIDUO'].forEach((letter, i) =>
    oledLetters[letter].forEach((bits, x) => {
      for (let y = 0; y < 7; y++) {
        if (bits & (1 << y)) pixels += `M${i * 30 + x * 5} ${y * 5}h5v5h-5z`;
      }
    }),
  );
  return pixels;
}

// Continue along the incoming tangent when a piece is captured.
// The destination has zero velocity, with a small rebound after seating.
function seat(from, velocity, to, amount) {
  return mix(from, to, ease(amount)) + velocity * amount * (1 - amount) ** 2;
}

function moveParts(ctx, model, w, h, target, t, phase, blend, collide) {
  const { scatter, land } = motion;
  const span = Math.min(w, h);
  const energy = ease(t / (scatter * 0.42)) * (1 - ease(phase / land));
  const trailColours = trailStart.map(source => '#' + source.map((channel, i) =>
    Math.round(mix(channel, model.trailEnd[i], blend)).toString(16).padStart(2, '0')).join(''));
  const backlight = ctx.createRadialGradient(0, 0, 0, 0, 0, span * 0.64);
  backlight.addColorStop(0, model.lights[0]);
  backlight.addColorStop(1, 'transparent');
  ctx.save();
  ctx.globalAlpha = energy * 0.13;
  ctx.fillStyle = backlight;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.restore();
  const bounds = [w / (2 * span), h / (2 * span)];
  bounds.collide = collide;
  let contacts = 0;
  for (const p of model.parts) {
    const plate = p.kind === 'case',
      screw = p.kind === 'screw',
      glass = p.kind === 'screen';
    const trig = p.step >= 0;
    const delay = !p.keep
      ? 0.08 + p.seed * 0.19
      : plate
        ? 0.07 + Math.abs(p.y - 315) / 2700
        : glass
          ? 0.28
          : trig
            ? 0.39 + p.step * 0.015 + (p.step === 15 ? 0.13 : 0)
            : 0.26 + p.seed * 0.21;
    const duration = plate ? 0.83 : trig ? 0.68 : 0.78;
    const captureTime = phase >= 0 ? t - phase + delay : Infinity;
    // Use the simulation until this piece is caught. On slow builds the
    // field continues to run fluidly for as long as the worker takes.
    const flightTime = Math.min(t, captureTime);
    advance(p.flight, flightTime, bounds);
    const pose = projectFlight(p.flight, span, flightTime, bounds);
    contacts += p.flight.contacts;
    const elapsed = phase - delay;
    const amount = unit(elapsed / duration);
    const seated = ease(amount);
    // A fast final drop compresses the key into its socket, then it rebounds.
    const contact = unit((elapsed - duration + 0.045) / 0.125);
    const damp = 1 - contact;
    const impact = p.keep && !plate ? Math.sin(contact * Math.PI * 2) * damp ** 2 : 0;
    const recoil = impact * (p.step === 15 ? 17 : trig ? 10 : 4);
    const scale = target.width / 808;
    const px = target.x + (p.keep ? (p.x - 404) * scale : 0);
    const py = target.y + (p.keep ? (p.y - 330) * scale : 0);
    const [vx, vy] = p.flight.v;
    p.cx = seat(pose.x, vx * span * duration, px, amount);
    p.cy = seat(pose.y, vy * span * duration, py, amount) + recoil;
    p.size = mix(pose.size * (screw ? pose.release : 1), p.keep ? scale : 0, seated);
    const depth = (plate ? -95 : 18) + pose.depth * 265;
    p.z = mix(depth, plate ? -95 : 18, seated) - recoil;
    p.dock = p.keep ? ease((amount - 0.68) / 0.32) : 0;
    p.edge = plate ? 1 - seated : 1;
    const aim = (angle, axis) =>
      seat(angle, p.flight.spin[axis] * duration, Math.round(angle / tau) * tau, amount);
    p.tilt = aim(pose.tilt[0], 0);
    p.yaw = aim(pose.tilt[1], 1);
    p.roll = aim(pose.tilt[2], 2);
    const wallFlash = Math.max(0, 1 - (t - p.flight.hit) / 0.14);
    p.flash = glass ? 0 : energy * (1 - seated) * (0.5 + 0.3 * wallFlash);
    if ((trig && p.step % 2 === 0) || (plate && p.seed > 0.68) || (p.kind === 'knob' && p.seed > 0.36)) {
      trail(ctx, p, trailColours[p.side], energy * (1 - seated) * (0.76 + 0.24 * wallFlash), t, unit(0.5 + pose.depth));
    }
  }
  return contacts;
}

// Short paths follow the actual projected positions, even on slower devices.
function trail(ctx, p, light, energy, t, depth) {
  const history = (p.trail ??= []);
  history.push({ x: p.cx, y: p.cy, t });
  while (history.length > 1 && t - history[0].t > 0.105) history.shift();
  if (history.length < 2 || energy < 0.1) return;
  const head = history[0];
  const paint = ctx.createLinearGradient(head.x, head.y, p.cx, p.cy);
  paint.addColorStop(0, light + '00');
  paint.addColorStop(0.68, light);
  ctx.save();
  ctx.globalAlpha = energy * (0.54 + 0.16 * depth);
  ctx.shadowColor = light;
  ctx.shadowBlur = 4;
  ctx.strokeStyle = paint;
  ctx.lineWidth = 1.76 + depth * 0.6;
  ctx.beginPath();
  ctx.moveTo(head.x, head.y);
  for (const q of history) ctx.lineTo(q.x, q.y);
  ctx.stroke();
  ctx.restore();
}

function greenPanel(image, accent, highlight, forest, assembled = false) {
  if (!image?.src.startsWith('data:image/svg+xml;base64,')) return;
  // Use green control markings on the moving parts and the final panel.
  let svg = atob(image.src.split(',')[1])
    .replace(/#ffc34b|#ffb324|#64d1cf|#58cacc|#d59d79/g, accent)
    .replace(/#ffcf55|#9aecdf|#ffe3a1/g, highlight)
    .replace(/#de870d|#3aa0ad|#a6684a/g, forest);
  if (assembled) {
    svg = svg.replaceAll('#fafafa', accent).replace('</svg>',
      `<rect x="143" y="109" width="229" height="125" fill="#0b0f12"/><path transform="translate(155.5 147.5)" fill="${accent}" d="${oledWordmark()}"/></svg>`);
  }
  const panel = new Image();
  if (assembled) {
    panel.alt = 'DigiDuo front panel';
    panel.className = 'assembled-device';
    panel.hidden = true;
  }
  panel.src = 'data:image/svg+xml;base64,' + btoa(svg);
  return panel;
}

export function mergeScene(host, onProgress) {
  const theme = getComputedStyle(host);
  const colour = name => theme.getPropertyValue(name).trim();
  const accent = colour('--accent'), highlight = colour('--accent-light'), forest = colour('--forest');
  const images = [...host.querySelectorAll('img')];
  const greenImages = images.map(image => greenPanel(image, accent, highlight, forest) ?? image);
  const panel = greenPanel(images[0], accent, highlight, forest, true);
  let obstacle, canvas, ctx, model, gpu, budget, slow, elapsed, frame, observer, last;
  // The extra second belongs to the build display only, never USB or previews.
  const buffer = onProgress ? 1 : 0;
  let capture, onComplete, prepared;
  let generation = 0;
  function prepare() {
    return prepared ??= (async () => {
      await Promise.allSettled([...images, ...greenImages, panel].filter(Boolean).map(img => img.decode()));
      try {
        const model = machineParts(images, greenImages.map((image, i) => image.naturalWidth ? image : images[i]),
          panel?.naturalWidth ? panel : undefined);
        model.lights = [accent, highlight];
        model.trailEnd = rgb(accent);
        const canvas = document.createElement('canvas');
        canvas.setAttribute('aria-hidden', 'true');
        const ctx = canvas.getContext('2d');
        const gpu = reduce.matches ? null : studio(model);
        return { model, canvas, ctx, gpu };
      } catch {
        return null;
      }
    })();
  }
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  function reset() {
    generation++;
    onComplete = null;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    gpu?.release();
    gpu = null;
    canvas?.remove();
    panel?.remove();
    if (panel) panel.hidden = true;
    canvas = ctx = model = null;
    host.classList.remove('animating');
  }
  function render(now) {
    try {
      const { width: w, height: h } = canvas.getBoundingClientRect();
      // Reduce the backing resolution only after sustained frame pressure.
      slow = now - last > 23 ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 7) {
        budget = Math.max(1, budget - 0.5);
        slow = 0;
      }
      const ratio = Math.min(budget, devicePixelRatio, Math.max(1, Math.sqrt(1_700_000 / (w * h))));
      if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
      }
      ctx.setTransform(ratio, 0, 0, ratio, (w * ratio) / 2, (h * ratio) / 2);
      ctx.clearRect(-w / 2, -h / 2, w, h);
      // Avoid catching up on skipped frames after a backgrounded tab resumes.
      const delta = Math.max(0, Math.min(1 / 30, (now - last) / 1000));
      elapsed += delta;
      last = now;
      const { lift, scatter, orbit, land, boot } = motion;
      const ready = lift + scatter + orbit;
      // Worker milestones are uneven. Keep the simulation clock continuous
      // through capture and seating, even if the worker finishes in one frame.
      const t = elapsed;
      const phase = reduce.matches && (capture != null || obstacle)
        ? land + boot
        : t - (obstacle ? ready : capture ?? Infinity);
      const stageRect = host.getBoundingClientRect();
      const panelWidth = Math.min(stageRect.width * 0.88, (stageRect.height - 56) * 1.04, h * 0.84, 385);
      const centreY = stageRect.top + (stageRect.height - 56) / 2 - h / 2;
      const limitY = Math.max(0, (h - (panelWidth * 660) / 808) / 2 - 12);
      const target = {
        width: panelWidth,
        x: stageRect.left + (stageRect.width - w) / 2,
        y: Math.max(-limitY, Math.min(limitY, centreY)),
      };
      if (phase < land) {
        const blend = ease((t - scatter * 0.4) / orbit);
        const contacts = moveParts(ctx, model, w, h, target, t, phase, blend, obstacle?.(w, h, canvas));
        if (canvas.dataset.contacts !== String(contacts)) canvas.dataset.contacts = contacts;
        if (!gpu?.draw(ctx, w, h, ratio, 1 - ease((t - lift) / scatter) + ease(phase / land), blend)) {
          canvas.dataset.renderer = 'canvas';
          for (const part of model.parts.sort((a, b) => a.z - b.z)) if (part.size > 0.012) solid(ctx, part, blend);
        }
      }
      if (phase >= land) {
        if (panel?.naturalWidth) {
          panel.style.width = target.width + 'px';
          panel.style.left = w / 2 + target.x + 'px';
          panel.style.top = h / 2 + target.y + 'px';
          panel.hidden = false;
        } else {
          const height = target.width * 660 / 808;
          ctx.drawImage(model.dockFace, target.x - target.width / 2, target.y - height / 2, target.width, height);
        }
      }
      const stage =
        phase >= land + boot ? 'complete' : phase >= 0 ? 'assembly' : t >= lift + scatter ? 'orbit' : 'lift';
      if (onProgress && !reduce.matches) {
        // Hold the assembled panel briefly after the verified build reads 100%.
        const fill = land + boot - 0.32;
        const duration = ready + buffer + fill;
        // A slow worker holds the orbit. Use the remaining range for assembly.
        const start = capture ?? ready + buffer;
        const atCapture = Math.min(95, 100 * start / duration);
        const value = phase < 0 ? Math.min(95, 100 * t / duration)
          : atCapture + (100 - atCapture) * phase / fill;
        onProgress(phase >= fill ? 100 : Math.min(99, Math.floor(value)));
      }
      if (canvas.dataset.stage !== stage) canvas.dataset.stage = stage;
      if (stage === 'complete' && gpu) {
        gpu.release();
        gpu = null;
      }
      if (stage === 'complete' && onComplete) {
        const publish = onComplete;
        onComplete = null;
        publish();
      } else if (stage !== 'complete' && (!reduce.matches || onComplete)) {
        frame = requestAnimationFrame(render);
      }
    } catch {
      const publish = onComplete;
      reset();
      publish?.();
    } // Display failures must never affect the worker or its verified download.
  }
  return {
    prepare,
    async start(collider) {
      reset();
      const run = generation;
      obstacle = collider;
      try {
        const ready = prepare();
        const resources = await ready;
        if (generation !== run || prepared !== ready) return;
        prepared = null;
        if (!resources) return;
        ({ model, canvas, ctx, gpu } = resources);
        host.append(canvas);
        if (panel?.naturalWidth) host.append(panel);
        host.classList.add('animating');
        const { width: w, height: h } = canvas.getBoundingClientRect();
        const origins = [...host.querySelectorAll('.device')].map((node) => {
          const rect = node.getBoundingClientRect();
          return {
            x: rect.left + (rect.width - w) / 2,
            y: rect.top + (rect.height - h) / 2,
            scale: rect.width / 808,
          };
        });
        for (const part of model.parts) part.flight = launch(part, origins[part.side], Math.min(w, h));
        budget = 2;
        slow = 0;
        canvas.dataset.renderer = gpu ? 'webgl' : 'canvas';
        last = performance.now();
        elapsed = 0;
        capture = undefined;

        observer = new ResizeObserver(() => {
          if (canvas && (reduce.matches || canvas.dataset.stage === 'complete')) render(performance.now());
        });
        observer.observe(host);
        observer.observe(document.documentElement);
        render(last);
        return !!canvas && !reduce.matches;
      } catch {
        reset();
      }
    },
    finish(publish) {
      if (!canvas) return publish();
      onComplete = publish;
      capture = Math.max(elapsed, motion.scatter + motion.orbit + buffer);
      cancelAnimationFrame(frame);
      render(performance.now());
    },
    reset,
  };
}
