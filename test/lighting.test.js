'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
global.window = {};
for (const name of ['blocks', 'chunk', 'light']) require('../src/voxel-' + name + '.js');
const { Chunk } = window.VoxelChunk;
const { AIR, GLOWSTONE, GLASS, STONE, WATER } = window.VoxelBlocks.ID;
const light = window.VoxelLight;

function setup() {
  const chunks = new Map();
  const world = {
    peek: (x, z) => chunks.get([x, z].join()),
    isLoaded: (x, z) => chunks.has([x, z].join()),
    markDirty(x, z) {
      const other = this.peek(x, z);
      if (other) other.dirty = true;
    },
    add(x, z, c = new Chunk(x, z)) {
      chunks.set([x, z].join(), c);
      light.computeChunkLight(c, this);
      return c;
    },
    remove(x, z) {
      const c = this.peek(x, z);
      chunks.delete([x, z].join());
      light.onChunkRemoved(c, this);
      return c;
    },
    edit(x, y, z, id) {
      const c = this.peek(x >> 4, z >> 4);
      const old = c.get(x & 15, y, z & 15);
      c.set(x & 15, y, z & 15, id);
      light.onBlockChanged(x, y, z, old, id, this);
    },
  };
  light._setWorld(world);
  return world;
}

test('block light crosses two seams, stops at the correct radius and follows chunk lifetime', () => {
  const world = setup();
  const a = world.add(-1, -1);
  world.edit(-1, 72, -1, GLOWSTONE);
  assert.equal(light.getBlockLight(0, 72, 0), 0);
  world.add(0, 0);
  assert.equal(light.getBlockLight(0, 72, 0), 0, 'no diagonal shortcuts');
  world.add(0, -1);
  assert.equal(light.getBlockLight(0, 72, -1), 14);
  assert.equal(light.getBlockLight(0, 72, 0), 13);
  assert.equal(light.getBlockLight(0, 84, 0), 1);
  assert.equal(light.getBlockLight(0, 85, 0), 0);
  world.remove(0, -1);
  assert.equal(light.getBlockLight(0, 72, 0), 0);
  world.add(-1, 0);
  assert.equal(light.getBlockLight(0, 72, 0), 13);
  world.remove(-1, -1);
  assert.equal(light.getBlockLight(0, 72, 0), 0);
  world.add(-1, -1, a);
  assert.equal(light.getBlockLight(0, 72, 0), 13);
  a.set(15, 72, 15, AIR);
  light.computeChunkLight(a, world);
  assert.equal(light.getBlockLight(0, 72, 0), 0);
});

test('an opaque partition blocks light and reopening the gap restores both sources', () => {
  const world = setup();
  const c = world.add(0, 0);
  c.blocks.fill(STONE);
  for (let x = 1; x < 14; x++) c.set(x, 70, 4, AIR);
  c.set(6, 70, 4, STONE);
  light.computeChunkLight(c, world);
  world.edit(5, 70, 4, GLOWSTONE);
  assert.equal(light.getBlockLight(7, 70, 4), 0);
  world.edit(6, 70, 4, GLASS);
  assert.equal(light.getBlockLight(7, 70, 4), 13);
  world.edit(12, 70, 4, GLOWSTONE);
  world.edit(6, 70, 4, STONE);
  assert.equal(light.getBlockLight(7, 70, 4), 10);
  world.edit(6, 70, 4, AIR);
  assert.equal(light.getBlockLight(7, 70, 4), 13);
  world.edit(5, 70, 4, AIR);
  assert.equal(light.getBlockLight(5, 70, 4), 8);
  world.edit(12, 70, 4, AIR);
  assert.ok(c.blockLight.every(v => !v));
});

test('vertical sky updates reuse buffers and invalidate cached surface height', () => {
  const world = setup();
  const c = world.add(-1, 2);
  const { skyLight, blockLight } = c;
  assert.equal(c.columnTop(15, 1), 0);
  world.edit(-1, 127, 33, STONE);
  assert.equal(light.getSky(-1, 126, 33), 0);
  assert.equal(c.columnTop(15, 1), 127);
  world.edit(-1, 127, 33, WATER);
  assert.equal(light.getSky(-1, 126, 33), 14);
  assert.equal(c.columnTop(15, 1), 0);
  assert.equal(c.skyLight, skyLight);
  assert.equal(c.blockLight, blockLight);
});
