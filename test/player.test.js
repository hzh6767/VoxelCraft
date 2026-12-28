'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
global.window = {};
require('../src/voxel-blocks.js');
require('../src/voxel-controls.js');
require('../src/voxel-player.js');

const { Player } = window.VoxelPlayer;
const { AIR, STONE, WATER } = window.VoxelBlocks.ID;
const rates = [10, 15, 20, 24, 30, 60, 90, 120, 144, 180, 240, 360];
const lake = { getBlock: () => WATER };
const flat = { getBlock: (x, y) => y <= 0 ? STONE : AIR };
function player(y = 1) {
  const p = new Player();
  Object.assign(p.pos, { x: 0.5, z: 0.5, y });
  return p;
}
function run(p, hz, seconds, keys, world = flat) {
  for (let i = 0; i < hz * seconds; i++) p.update(1 / hz, keys, world);
  return p;
}
function close(actual, expected, tolerance = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' should be near ' + expected);
}

test('underwater travel in two seconds is independent of display rate', () => {
  const duration = 2;
  for (const [keys, target] of [[{ jump: 1 }, 2.6], [{}, -2], [{ sneak: 1 }, -4.5]]) {
    const expected = 50 + target * (duration + Math.expm1(-6 * duration) / 6);
    for (const hz of rates) close(run(player(50), hz, duration, keys, lake).pos.y, expected);
    const p = player(50);
    for (let i = 0; i < 100; i++) {
      p.update(0.004, keys, lake);
      p.update(0.016, keys, lake);
    }
    close(p.pos.y, expected);
  }
});

test('the player can swim up from a lake bed and stay near the surface', () => {
  const pond = { getBlock: (x, y) => y <= 0 ? STONE : (y <= 6 ? WATER : AIR) };
  for (const hz of rates) {
    const p = run(player(), hz, 6, { jump: 1 }, pond);
    assert.ok(p.pos.y > 6.4 && p.pos.y < 7.5);
    assert.equal(p.health, 20);
    run(p, hz, 4, { sneak: 1 }, pond);
    close(p.pos.y, 1);
    assert.ok(p.onGround);
  }
});

test('walking, running and diagonal movement cover the same distance on every display', () => {
  for (const hz of rates) {
    const p = run(player(), hz, 2, { forward: 1, right: 1 });
    close(Math.hypot(p.pos.x - 0.5, p.pos.z - 0.5), 8.6);
    close(run(player(), hz, 2, { forward: 1, sprint: 1 }).pos.z, 0.5 - 11.2);
    close(run(player(), hz, 2, { forward: 1, sneak: 1 }).pos.z, 0.5 - 2.6);
    const still = run(player(), hz, 1, { forward: 1, back: 1 });
    close(still.pos.z, 0.5);
    assert.ok(still.onGround);
  }
});

test('jump height is stable, the landing meets the surface and repeated steps do no damage', () => {
  for (const hz of rates) {
    const p = run(player(), hz, 1, {});
    assert.ok(p.onGround);
    let high = 0;
    for (let i = 0; i < hz; i++) {
      p.update(1 / hz, { jump: i === 0 }, flat);
      high = Math.max(high, p.pos.y);
    }
    close(high, 1 + 8.6 * 8.6 / 64, 0.02);
    close(p.pos.y, 1);
    assert.ok(p.onGround);
    assert.equal(p.health, 20);
    const drop = run(player(11), hz, 3, { forward: 1 });
    assert.equal(drop.health, 13);
    close(drop.pos.y, 1);
    assert.equal(run(player(51), hz, 3, {}).health, 0);
  }
});

test('one-block steps work, two-block walls and low ceilings block movement', () => {
  for (const hz of [10, 60, 240]) {
    const keys = { right: 1 };
    const stair = (height, ceiling) => ({
      getBlock: (x, y) => y <= 0 || (x >= 2 && y <= height) || (ceiling && y === 3) ? STONE : AIR,
    });
    const climbed = run(player(), hz, 1, keys, stair(1, false));
    close(climbed.pos.y, 2);
    close(climbed.pos.x, 4.8);
    for (const map of [stair(2, false), stair(1, true)]) {
      const p = run(player(), hz, 2, keys, map);
      close(p.pos.x, 1.7);
      close(p.pos.y, 1);
      assert.ok(!p.collides(map));
    }
  }
});

test('sneaking retains footing at a cliff, releasing allows movement off the edge', () => {
  const cliff = { getBlock: (x, y) => y <= 0 && x < 1 ? STONE : AIR };
  for (const hz of [10, 60, 240]) {
    const p = run(player(), hz, 2, { right: 1, sneak: 1 }, cliff);
    assert.ok(p.pos.x > 1.25 && p.pos.x <= 1.3 && p.supported(cliff));
    close(p.pos.y, 1);
    for (let i = 0; i < hz / 3; i++) p.update(1 / hz, { right: 1 }, cliff);
    assert.ok(p.pos.x > 1.3 && p.pos.y < 1);
  }
});

test('both aliases hold movement independently, release on pause clears all input', () => {
  const keys = window.VoxelControls.create();
  for (const [a, b, action] of [
    ['KeyW', 'ArrowUp', 'forward'], ['KeyA', 'ArrowLeft', 'left'],
    ['KeyS', 'ArrowDown', 'back'], ['KeyD', 'ArrowRight', 'right'],
    ['ShiftLeft', 'ShiftRight', 'sneak'],
  ]) {
    assert.ok(keys.set(a, true) && keys.set(b, true));
    keys.set(a, false);
    assert.equal(keys.input[action], 1);
    keys.set(b, false);
    assert.equal(keys.input[action], 0);
  }
  assert.ok(!keys.set('KeyE', true));
  keys.set('KeyR', true);
  keys.set('KeyW', true);
  keys.set('ShiftLeft', true);
  keys.clear();
  assert.ok(Object.values(keys.input).every(v => !v));
});

test('flight boost is independent of height and cannot pass through walls', () => {
  const keys = window.VoxelControls.create();
  keys.set('KeyR', true);
  keys.set('KeyD', true);
  const p = player(20);
  p.flying = true;
  run(p, 10, 1, keys.input);
  close(p.pos.x, 21.5);
  close(p.pos.y, 20);
  keys.set('ShiftRight', true);
  const wall = { getBlock: (x) => x === 23 ? STONE : AIR };
  run(p, 10, 1, keys.input, wall);
  close(p.pos.x, 22.7);
  close(p.pos.y, 13);
  keys.clear();
  run(p, 10, 1, keys.input);
  close(p.pos.y, 13);
});
