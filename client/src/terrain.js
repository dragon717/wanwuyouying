import terrain from '../public/valley.json' with { type: 'json' };

export { terrain };
export const LINE_Y = .53;
export const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
export const mix = (a, b, t) => a + (b - a) * t;
export const ease = (t) => t * t * (3 - 2 * t);
export const distance = ([x, y], [u, v]) => Math.hypot((x - u) * 1.5, y - v);

export function inkPath(width, height, climb) {
  const base = height * LINE_Y;
  const rise = Math.min(height * .032, width * .037, 34) * climb;
  const points = [[-width * .02, base + rise]];
  for (let step = 1; step <= 6; step++) {
    const x = width * (.17 + (step - 1) * .134);
    points.push([x, base + (2 - step) * rise], [x, base + (1 - step) * rise]);
  }
  points.push([width * 1.02, base - 5 * rise]);
  return points;
}

export function inkHeightAt(path, x) {
  let y = path[0][1];
  for (const [edge, level] of path) {
    if (edge > x) break;
    y = level;
  }
  return y;
}

export function pointOnInk(path, distanceAlong) {
  for (let i = 1; i < path.length; i++) {
    const [x, y] = path[i - 1];
    const [endX, endY] = path[i];
    const length = Math.hypot(endX - x, endY - y);
    if (length > 0 && distanceAlong <= length) {
      return [mix(x, endX, distanceAlong / length), mix(y, endY, distanceAlong / length)];
    }
    distanceAlong -= length;
  }
  return path.at(-1);
}

export function projectOnInk(path, x, y) {
  let nearest = { gap: Infinity, along: 0, x: path[0][0], y: path[0][1] };
  let along = 0;
  for (let i = 1; i < path.length; i++) {
    const [sx, sy] = path[i - 1];
    const [ex, ey] = path[i];
    const dx = ex - sx;
    const dy = ey - sy;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    const fraction = clamp(((x - sx) * dx + (y - sy) * dy) / (length * length));
    const atX = sx + dx * fraction;
    const atY = sy + dy * fraction;
    const gap = Math.hypot(x - atX, y - atY);
    if (gap < nearest.gap) nearest = { gap, along: along + length * fraction, x: atX, y: atY };
    along += length;
  }
  return nearest;
}

export function coverFor(width, height) {
  const w = Math.max(width, height * 1.5);
  const h = w / 1.5;
  const min = Math.min(0, width - w);
  const rest = clamp(width * .54 - w * .748, min, 0);
  const top = (height - h) * .57;
  return { width: w, height: h, left: rest, top, min };
}

export function riverPoint(y) {
  const points = terrain.river;
  const v = clamp(y, points[0][0], points.at(-1)[0]);
  const i = points.findIndex(([at], index) => index > 0 && v <= at);
  const [a, b] = [points[i - 1], points[i]];
  const t = (v - a[0]) / (b[0] - a[0]);
  return [mix(a[1], b[1], t), mix(a[2], b[2], t)];
}

export function inWater([x, y], rocks = []) {
  if (y < terrain.river[0][0]) return false;
  const [center, half] = riverPoint(y);
  return Math.abs(x - center) < half
    && !onStone([x, y])
    && !rocks.some(({ at, in_water }) => in_water && distance(at, [x, y]) < .035);
}

export function gustPoint({ at, to }, t) {
  return [mix(at[0], to[0], t) + (at[0] === to[0] ? .06 * t : 0),
    mix(at[1], to[1], t) - Math.sin(t * Math.PI) * .042];
}

export function inkCurrent(at, valley, now) {
  let x = 0, y = 0;
  if (inWater(at, valley?.rocks)) {
    const dy = at[1];
    x = clamp((riverPoint(dy + .016)[0] - riverPoint(dy - .016)[0]) * 25, -.85, .85);
    y = .72;
  }
  for (const gust of valley?.gusts ?? []) {
    const t = (now - gust.starts) / (gust.until - gust.starts);
    if (!(t > 0 && t < 1)) continue;
    const near = 1 - ease(clamp(distance(at, gustPoint(gust, t)) / .18));
    const force = near * ease(clamp(t / .055)) * (1 - ease(clamp((t - .68) / .32)));
    const dx = (gust.to[0] - gust.at[0] || .06) * 1.5;
    const dy = gust.to[1] - gust.at[1];
    const speed = force * 1.5 / Math.max(.035, Math.hypot(dx, dy));
    x += dx * speed;
    y += dy * speed;
  }
  return [clamp(x, -1.5, 1.5), clamp(y, -1.5, 1.5)];
}

function onStone([x, y]) {
  return terrain.stones.some(([u, v, w, h]) => ((x - u) / w) ** 2 + ((y - v) / h) ** 2 < 1);
}

export function ground(point) {
  // Match the bank placement used by the valley rules.
  const bank = ([x, y]) => y >= .57 && x >= .20 && !inWater([x, y]) && !onStone([x, y]);
  if (bank(point)) return point;
  const [x, y] = point;
  if (y >= .57) {
    const [center, width] = riverPoint(y);
    const edge = Math.min(.973, center + width + .016);
    if (bank([edge, y]) && Math.abs(x - edge) < .19) return [edge, y];
  }
  return terrain.meadow.reduce((closest, at) => distance(at, point) < distance(closest, point) ? at : closest);
}

export function leafPoint(leaf, now) {
  const amount = leaf.lands === leaf.moves ? 1 : ease(clamp((now - leaf.moves) / (leaf.lands - leaf.moves)));
  return [
    mix(leaf.source[0], leaf.target[0], amount),
    mix(leaf.source[1], leaf.target[1], amount) - Math.sin(amount * Math.PI) * .037,
  ];
}

export function fishPoint(y, lane, rocks) {
  const [center, width] = riverPoint(y);
  for (const t of [lane, -.66, .66, -.35, .35, 0]) {
    const at = [center + t * width, y];
    if (inWater(at, rocks)) return at;
  }
  return null;
}
