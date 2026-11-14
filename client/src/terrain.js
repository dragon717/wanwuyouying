import terrain from '../public/valley.json';

export { terrain };
export const LINE_Y = .53;
export const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
export const mix = (a, b, t) => a + (b - a) * t;
export const ease = (t) => t * t * (3 - 2 * t);
export const distance = ([x, y], [u, v]) => Math.hypot((x - u) * 1.5, y - v);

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
