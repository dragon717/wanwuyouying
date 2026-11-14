import assert from 'node:assert/strict';
import test from 'node:test';
import { InkScene } from '../src/scene.js';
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

test('pluck moves each ink dot with the visible string at its own position', () => {
  const view = Object.assign(Object.create(InkScene.prototype), {
    width: 1440, height: 900, grade: 0, target: 0, plucked: 100, climbing: false,
    path: inkPath(1440, 900, 0), line: {}, inkSample: {}, climber: {}, steps: [],
    actors: new Map(),
    screen: ([x, y]) => [1440 * x, 900 * y],
    sprite: () => ({ material: {} }),
    place(sprite, _name, _frame, x, y, _width, opacity, rotation) {
      Object.assign(sprite, { visible: opacity > .012, position: { x, y: this.height - y }, material: { rotation } });
    },
  });
  view.drawInkLine(158, 16, 0, false);
  const { position, material } = view.line;
  const center = view.height - position.y;
  assert.notEqual(center, view.lineY(position.x));
  for (const x of [120, 720, 1320]) {
    const actor = { entered: 0, dot: {}, sprite: {} };
    view.actors.set('ink', actor);
    view.drawMark({ id: 'ink', motif: 'ink', x: x / view.width, y: .6 }, 0, 158, 158, 0, 0, false);
    const y = view.height - actor.dot.position.y;
    assert.ok(Math.abs(y - (center - (x - position.x) * Math.tan(material.rotation))) < 1e-6);
  }
  view.drawInkLine(174, 16, 0, true);
  assert.ok(Math.abs(view.movingLineY(720) - view.lineY(720)) < 1e-6);
  view.drawInkLine(610, 16, 0, false);
  assert.ok(Math.abs(view.movingLineY(720) - view.lineY(720)) < 1e-6);
  view.climbing = true;
  view.walk = { along: 100, goal: 100, facing: 1 };
  view.plucked = 611;
  view.drawInkLine(671, 490, 0, false);
  assert.equal(view.movingLineY(720), view.lineY(720));
});
