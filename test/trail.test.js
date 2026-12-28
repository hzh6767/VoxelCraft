'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
global.window = {};
require('../src/voxel-trail.js');
const { Book, guide, mapScale, LIMIT } = window.VoxelTrail;
const player = { pos: { x: -8.5, y: 73.5, z: 0.5 }, yaw: 0 };
const point = (x, z, y = 0) => ({ pos: [x - 8.5, y + 73.5, z + 0.5] });

test('guide follows the camera in all eight directions, including multi-turn yaw', () => {
  const directions = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  for (let i = -40; i < 40; i++) {
    const angle = i * Math.PI / 4;
    const view = { ...player, yaw: -angle };
    const forward = point(3 * Math.sin(angle), -3 * Math.cos(angle), 4);
    const right = point(2 * Math.cos(angle), 2 * Math.sin(angle));
    const g = guide(view, forward);
    assert.ok(Math.abs(g.turn) < 1e-12);
    assert.ok(Math.abs(guide(view, right).turn - Math.PI / 2) < 1e-12);
    assert.equal(g.direction, directions[(i + 40) % 8]);
    assert.ok(Math.abs(g.distance - 5) < 1e-12);
    assert.equal(g.dy, 4);
  }
});

test('vertical travel and arrival are distinguishable, rings fit distant points', () => {
  for (const dy of [-100, -1, 1, 100]) {
    const g = guide(player, point(0, 0, dy));
    assert.equal(g.direction, '');
    assert.equal(g.arrived, false);
    assert.equal(g.dy, dy);
  }
  assert.ok(guide(player, point(0.1, 0.2, 0.2)).arrived);
  assert.ok(mapScale(player, []) > 0);
  for (let i = 0; i <= 9; i++) {
    for (const m of [1, 1.333, 2, 3, 3.0000001, 5, 6, 9.99999]) {
      const target = point(m * 10 ** i, -m * 10 ** i);
      const r = mapScale(player, [point(0, 0), target]);
      assert.ok(Number.isFinite(r) && r >= guide(player, target).horizontal);
    }
  }
});

test('renames preserve location and removing an earlier entry preserves the tracked point', () => {
  const b = new Book();
  assert.equal(b.snapshot(), undefined);
  b.add('营地', [0, 73, 1]);
  const pos = [-0.125, 3, 0.625];
  b.track(b.add('  矿井  ', pos));
  pos.fill(0);
  b.remove(0);
  assert.equal(b.target, 0);
  assert.deepEqual(b.points[0], { name: '矿井', pos: [-0.125, 3, 0.625] });
  b.rename(0, '⛰ 东坡');
  assert.equal(b.points[0].name, '⛰ 东坡');
  b.remove(0);
  assert.equal(b.target, -1);
  assert.throws(() => b.remove(-1));
  assert.throws(() => b.track(0));
  assert.throws(() => b.add(' ', pos));
  for (let i = 0; i < LIMIT; ++i) b.add(String(i), [i, 1, -i]);
  assert.throws(() => b.add('满', pos));
  b.load();
  assert.equal(b.snapshot(), undefined);
});

test('the map keeps separate selectable labels for stacked and tightly clustered locations', () => {
  for (let run = 0; run < 30; ++run) {
    const points = Array.from({ length: LIMIT }, (_, i) => run === 0 ? point(0, 0, i) :
      point(Math.sin(i * run) * 100, Math.cos(4 * i * run) * 100));
    const { radius, markers } = window.VoxelTrail.layout(player, points);
    assert.equal(markers.length, LIMIT);
    for (const m of markers) {
      const d = Math.hypot(m.x, m.y);
      assert.ok(d >= 23 && d <= radius + 3);
      if (!run) assert.equal(Math.hypot(m.px, m.py), 0);
      for (const n of markers) {
        if (m !== n) assert.ok(Math.hypot(m.x - n.x, m.y - n.y) >= 23);
      }
    }
  }
});
