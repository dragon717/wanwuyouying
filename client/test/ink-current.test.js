import assert from 'node:assert/strict';
import test from 'node:test';
import { inkCurrent, riverPoint } from '../src/terrain.js';

test('wet ink drifts downstream and a stone stops that current at its surface', () => {
  const at = [riverPoint(.79)[0], .79];
  const [x, y] = inkCurrent(at, {}, 0);
  assert.ok(x > 0 && y > 0);
  assert.deepEqual(inkCurrent(at, { rocks: [{ at, in_water: true }] }, 0), [0, 0]);
});

test('only an active, nearby gust carries wet ink in the direction it blows', () => {
  const at = [.65, .32];
  const gust = { at, to: [.86, .32], starts: 1000, until: 4400 };
  const valley = { gusts: [gust] };
  assert.ok(inkCurrent(at, valley, 1300)[0] > 0);
  assert.ok(inkCurrent(at, { gusts: [{ ...gust, to: [.44, .32] }] }, 1300)[0] < 0);
  assert.deepEqual(inkCurrent([.16, .32], valley, 1300), [0, 0]);
  assert.deepEqual(inkCurrent(at, valley, 1000), [0, 0]);
  assert.deepEqual(inkCurrent(at, valley, 4400), [0, 0]);
});
