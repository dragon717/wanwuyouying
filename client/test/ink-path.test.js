import assert from 'node:assert/strict';
import test from 'node:test';
import { LINE_Y, inkHeightAt, inkPath, pointOnInk, projectOnInk } from '../src/terrain.js';

test('the flat ink line keeps its resting height and snaps plucks onto the line', () => {
  const path = inkPath(1440, 900, 0);
  const y = 900 * LINE_Y;
  assert.ok(path.every(([, height]) => height === y));
  const hit = projectOnInk(path, 500, y + 18);
  assert.equal(hit.gap, 18);
  const [snapX, snapY] = pointOnInk(path, hit.along);
  assert.ok(Math.abs(snapX - 500) < 1e-6);
  assert.equal(snapY, y);
});

test('the walking route joins both treads with a traversable riser', () => {
  const path = inkPath(390, 740, 1);
  const [x, lower] = path[1];
  const [, upper] = path[2];
  assert.ok(upper < lower);
  assert.equal(inkHeightAt(path, x - 1), lower);
  assert.equal(inkHeightAt(path, x), upper);
  const y = (lower + upper) / 2;
  const foot = projectOnInk(path, x, y);
  assert.equal(foot.gap, 0);
  const [footX, footY] = pointOnInk(path, foot.along);
  assert.equal(footX, x);
  assert.ok(Math.abs(footY - y) < 1e-6);
});
