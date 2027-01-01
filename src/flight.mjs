// Coordinates use the shorter side of the viewport as a unit of length.
const step = 1 / 120;
const launchTime = 0.105;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const smooth = (n) => n * n * (3 - 2 * n);

export function launch(part, origin, span) {
  const x = (origin.x + (part.x - 404) * origin.scale) / span;
  const y = (origin.y + (part.y - 330) * origin.scale) / span;
  const mass = { case: 2.6, screen: 2.1, knob: 1.3, screw: 0.37 }[part.kind] ?? 0.83;
  const seed = part.seed;
  // Pressure travels from each panel's own centre. Vary the tangent,
  // depth and energy independently, keeping every initial impulse outward.
  const dx = part.x - 404, dy = part.y - 330;
  const distance = Math.hypot(dx, dy) / 522;
  const azimuth = Math.atan2(dy, dx) + 0.39 * Math.sin(seed * 193 + part.spin);
  const z = Math.sin(seed * 83 + part.spin * 2) * (0.37 + 0.6 * (1 - distance));
  const direction = [Math.cos(azimuth), Math.sin(azimuth), z];
  const speed = (1.24 + distance * 1.4 + 1.58 * seed) / mass ** 0.28;
  const gain = speed / Math.hypot(...direction);
  const worldSize = 1 / (part.kind === 'case' ? 1880 : 1350);
  return {
    p: [x, y, 0],
    v: [0, 0, 0],
    impulse: direction.map((component) => component * gain),
    spin: [0.83 * Math.sin(azimuth), 0.96 * Math.cos(azimuth), part.spin].map(
      (component) => (component * 5.2) / Math.sqrt(mass),
    ),
    angle: [0, 0, 0],
    wait: distance * 0.034 + 0.007 * (1 + part.spin),
    mass,
    worldSize,
    startSize: origin.scale / span,
    radius: Math.hypot(part.w, part.h, part.depth) / 2,
    hit: -Infinity,
    contacts: 0,
    t: 0,
  };
}

function releaseAt(body, time) {
  return smooth(clamp((time - body.wait) / launchTime, 0, 1));
}
function sizeAt(body, time, z) {
  const release = releaseAt(body, time);
  return (body.startSize + (body.worldSize - body.startSize) * release) / (1 - 0.27 * z);
}
function limits(body, bounds, time) {
  const radius = sizeAt(body, time, body.p[2]) * body.radius;
  return [Math.max(0.04, bounds[0] - radius), Math.max(0.04, bounds[1] - radius), 0.8];
}

export function advance(body, time, bounds) {
  const { p, v, impulse, angle, spin, wait, mass } = body;
  while (body.t + step <= time) {
    const now = body.t + step / 2;
    const kick = clamp((now - wait) / launchTime, 0, 1);
    const pulse = (6 * kick * (1 - kick)) / launchTime;
    const radius = Math.hypot(...p);
    const pull = smooth(clamp((now - 0.46) / 0.42, 0, 1));
    // The softened core bends the paths after the blast. Radial drag
    // absorbs excess inward/outward speed while retaining orbital motion.
    const gravity = pull * (5.1 + 10.2 / (1 + 4 * radius ** 2) ** 1.5);
    const radial = (p[0] * v[0] + p[1] * v[1] + p[2] * v[2]) / Math.max(0.01, radius ** 2);
    const radialDrag = 4.65 * pull * radial;
    const airDrag = (0.19 - 0.13 * pull) / mass ** 0.3;
    for (let axis = 0; axis < 3; axis++) {
      v[axis] += (impulse[axis] * pulse - p[axis] * (gravity + radialDrag) - v[axis] * airDrag) * step;
      p[axis] += v[axis] * step;
      angle[axis] += spin[axis] * smooth(kick) * step;
      spin[axis] *= 1 - 0.42 * pull * step;
    }
    const wallLimits = limits(body, bounds, now);
    for (let axis = 0; axis < 3; axis++) {
      if (now <= wait || Math.abs(p[axis]) <= wallLimits[axis]) continue;
      const sign = Math.sign(p[axis]);
      const impact = v[axis] * sign;
      const restitution = axis === 2 ? 0.49 : 0.66;
      const excess = Math.abs(p[axis]) - wallLimits[axis];
      // Reflect the remaining travel within this step as well as velocity.
      p[axis] =
        sign * (wallLimits[axis] - (impact > 0 ? Math.min(wallLimits[axis], excess * restitution) : 0));
      if (impact <= 0) continue;
      v[axis] *= -restitution;
      spin[(axis + 1) % 3] += (sign * impact * 0.96) / Math.sqrt(mass);
      if (axis < 2 && impact > 0.35) {
        body.hit = now;
        body.contacts++;
      }
    }
    bounds.collide?.(body, now);
    body.t += step;
  }
}

export function projectFlight(body, span, time, bounds) {
  const fraction = clamp(time - body.t, 0, step);
  const wallLimits = limits(body, bounds, time);
  const [x, y, z] = body.p.map((value, axis) => {
    const position = value + body.v[axis] * fraction;
    return time > body.wait ? clamp(position, -wallLimits[axis], wallLimits[axis]) : position;
  });
  const release = releaseAt(body, time);
  const tilt = body.angle.map((value, axis) => value + body.spin[axis] * release * fraction);
  return { x: x * span, y: y * span, depth: z, size: sizeAt(body, time, z) * span, release, tilt };
}
