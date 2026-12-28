'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
global.window = {};
require('../src/voxel-blocks.js');
require('../src/voxel-raycast.js');
require('../src/voxel-history.js');
const { History, LIMIT, shortcut } = window.VoxelHistory;
const { overlaps, raycast, canPlaceAt } = window.VoxelRaycast;
const { STONE, WATER, AIR, TALL_GRASS } = window.VoxelBlocks.ID;

function setup() {
  const data = new Map();
  const world = {
    chunk: { reading: false },
    peek() { return this.chunk; },
    getBlock: (x, y, z) => data.get([x, y, z].join()) ?? AIR,
    setBlock(x, y, z, id) {
      if (this.fail) return false;
      data.set([x, y, z].join(), id);
      return true;
    },
  };
  const actor = { pos: { x: -4, y: 10, z: 10 }, WIDTH: 0.3, HEIGHT: 1.8 };
  const editor = new History(world, (x, y, z) => overlaps(actor, x, y, z));
  return { world, actor, editor };
}

test('placing in water, mining and branching history preserve earlier materials', () => {
  const { world, editor } = setup();
  const p = [-16, 40, -1];
  world.setBlock(...p, WATER);
  assert.ok(editor.change(...p, STONE));
  assert.ok(editor.change(...p, AIR));
  assert.match(editor.replay(false), /已撤销挖掘/);
  assert.equal(world.getBlock(...p), STONE);
  editor.replay(false);
  assert.equal(world.getBlock(...p), WATER);
  editor.replay(true);
  assert.equal(world.getBlock(...p), STONE);
  assert.ok(!editor.change(...p, STONE));
  assert.equal(editor.future.length, 1);
  assert.ok(editor.change(...p, TALL_GRASS));
  assert.equal(editor.future.length, 0);
  editor.clear();
  assert.equal(editor.past.length, 0);
  assert.match(editor.replay(false), /没有/);
});

test('blocked replays never discard history or overwrite other changes', () => {
  const { editor, actor, world } = setup();
  const p = [3, 10, -3];
  world.setBlock(...p, STONE);
  assert.ok(editor.change(...p, AIR));
  world.chunk = null;
  assert.match(editor.replay(false), /加载/);
  world.chunk = { reading: true };
  assert.equal(editor.change(...p, WATER), false);
  assert.match(editor.replay(false), /加载/);
  world.chunk.reading = false;
  world.setBlock(...p, WATER);
  assert.match(editor.replay(false), /未覆盖/);
  assert.equal(world.getBlock(...p), WATER);
  world.setBlock(...p, AIR);
  actor.pos = { x: 3.5, y: 10, z: -2.8 };
  assert.match(editor.replay(false), /移开/);
  assert.equal(editor.change(...p, STONE), false);
  actor.pos.y = 11;
  world.fail = true;
  assert.match(editor.replay(false), /失败/);
  world.fail = false;
  assert.equal(editor.past.length, 1);
  assert.match(editor.replay(false), /已撤销/);
  assert.equal(world.getBlock(...p), STONE);
});

test('only the most recent edits are retained', () => {
  const { editor, world } = setup();
  for (let i = 0; i < LIMIT + 10; ++i) assert.ok(editor.change(i, 70, -3, STONE));
  assert.equal(editor.past.length, LIMIT);
  for (let i = 0; i < LIMIT; ++i) editor.replay(false);
  assert.equal(editor.future.length, LIMIT);
  assert.equal(world.getBlock(9, 70, -3), STONE);
  assert.equal(world.getBlock(10, 70, -3), AIR);
});

test('keyboard conventions include both redo gestures and leave text input alone', () => {
  assert.equal(shortcut({ code: 'KeyZ', ctrlKey: true }), 'undo');
  assert.equal(shortcut({ code: 'KeyY', ctrlKey: true }), 'redo');
  assert.equal(shortcut({ code: 'KeyZ', metaKey: true, shiftKey: true }), 'redo');
  assert.equal(shortcut({ code: 'KeyZ', ctrlKey: true, isComposing: true }), null);
  assert.equal(shortcut({ code: 'KeyZ' }), null);
  assert.equal(shortcut({ code: 'KeyZ', ctrlKey: true, altKey: true }), null);
});

test('plants are pickable when building, ignored for sight lines and need support', () => {
  const { world, actor } = setup();
  const eye = { x: -1.5, y: 2.5, z: 1.7 };
  const dir = { x: 0, y: 0, z: -1 };
  assert.equal(canPlaceAt(TALL_GRASS, -2, 2, -1, world, actor), false);
  world.setBlock(-2, 1, -1, STONE);
  assert.equal(canPlaceAt(TALL_GRASS, -2, 2, -1, world, actor), true);
  world.setBlock(-2, 2, -1, TALL_GRASS);
  world.setBlock(-2, 2, -2, STONE);
  assert.equal(raycast(eye, dir, 4, world, false, true).block, TALL_GRASS);
  assert.equal(raycast(eye, dir, 4, world, false).block, STONE);
  assert.equal(raycast(eye, dir, 1.69, world, false, true), null);
  assert.equal(raycast(eye, dir, 1.7, world, false, true).nz, 1);
  assert.equal(overlaps({ width: .9, height: .9, pos: eye }, -2, 2, 1), true);
  assert.equal(overlaps({ width: .9, height: .9, pos: eye }, -2, 1, 1), false);
});
