'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
global.window = {};
require('../src/voxel-controls.js');
require('../src/voxel-touch.js');
const { stick } = window.VoxelTouch;

test('the virtual stick has a dead zone, eight directions and an outer sprint ring', () => {
  for (const delta of [0, 3, -2]) {
    const p = stick(delta, delta, 40);
    assert.ok(!(p.left || p.right || p.forward || p.back || p.sprint));
  }
  for (const radius of [25, 40, 100]) {
    for (const x of [-1, 0, 1]) {
      for (const y of [-1, 0, 1]) {
        const p = stick(x * radius, y * radius, 40);
        assert.equal(p.left, x < 0);
        assert.equal(p.right, x > 0);
        assert.equal(p.forward, y < 0);
        assert.equal(p.back, y > 0);
        assert.equal(p.sprint, Math.hypot(x, y) * radius >= 36);
        assert.ok(Math.hypot(p.x, p.y) < 40.0001);
      }
    }
  }
});

test('touch and keyboard holds are independent and clear together on pause', () => {
  const m = window.VoxelControls.create();
  m.set('touch-forward', true);
  m.set('touch-jump', true);
  m.set('KeyW', true);
  m.set('touch-forward', false);
  assert.equal(m.input.forward, 1);
  assert.equal(m.input.jump, 1);
  m.set('KeyW', false);
  assert.equal(m.input.forward, 0);
  m.clear();
  assert.ok(Object.values(m.input).every(v => v === 0));
});
