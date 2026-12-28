'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
global.window = {};
for (const name of ['blocks', 'raycast', 'worldgen', 'chunk', 'mobs']) require('../src/voxel-' + name + '.js');
const { Mob, MobManager, surfaceY } = window.VoxelMobs;
const { AIR, GRASS, DIRT, STONE, WATER, OAK_LEAVES, TALL_GRASS } = window.VoxelBlocks.ID;
const plain = height => ({ getBlock: (x, y) => y === height ? GRASS : y < height ? DIRT : AIR });
const pos = { x: -0.5, y: 70, z: -32 };
const zero = () => 0;

test('spawns use the local surface on both sides of sea level', () => {
  for (const height of [56, 59, 62, 64, 65, 66, 67, 71, 83, 106, 124]) {
    const world = plain(height);
    for (const [clock, type] of [[0.4, 'pig'], [0.95, 'zombie']]) {
      const m = new MobManager(zero);
      const actor = m.spawn(pos, world, clock);
      assert.equal(actor.type, type);
      assert.equal(actor.pos.y, height + 1);
      assert.ok(!actor.collides(world));
      assert.equal(m.spawn(pos, world, clock), null, 'avoid spawning on another actor');
    }
  }
});

test('water, tree canopies and pending chunk edits do not provide a spawn surface', () => {
  const world = plain(55);
  for (const id of [WATER, OAK_LEAVES, TALL_GRASS]) {
    const patched = { getBlock: (x, y, z) => y === 56 ? id : world.getBlock(x, y, z) };
    assert.equal(surfaceY(patched, -1, 0), id === TALL_GRASS ? 56 : null);
  }
  for (const state of [null, { reading: true }]) {
    const blocked = { peek: () => state, getBlock() { throw Error('premature read'); } };
    assert.equal(new MobManager(zero).spawn(pos, blocked), null);
  }
});

test('ground and clearance agree with generated chunks after column edits', () => {
  let placed = 0;
  for (const [cx, cz] of [[0, 0], [-1, -2], [7, 3], [99, -8]]) {
    const c = new window.VoxelChunk.Chunk(cx, cz);
    c.blocks = window.VoxelWorldgen.generateChunk(cx, cz);
    const world = {
      peek: (x, z) => x === cx && z === cz ? c : null,
      getBlock: (x, y, z) => c.get(x & 15, y, z & 15),
    };
    for (let x = cx * 16; x < cx * 16 + 16; x++) {
      for (let z = cz * 16; z < cz * 16 + 16; z++) {
        const y = surfaceY(world, x, z);
        if (y == null) continue;
        assert.ok(window.VoxelBlocks.isSolid(world.getBlock(x, y - 1, z)));
        assert.equal(new Mob('zombie', { x: x + 0.5, z: z + 0.5, y }, zero).collides(world), false);
        assert.notEqual(world.getBlock(x, y, z), WATER);
        placed++;
      }
    }
    c.set(0, 120, 0, STONE);
    assert.equal(surfaceY(world, cx * 16, cz * 16), 121);
    c.set(0, 121, 0, WATER);
    assert.equal(surfaceY(world, cx * 16, cz * 16), null);
  }
  assert.ok(placed > 50);
});

test('spawn and cleanup schedules follow elapsed game time and reset with the world', () => {
  for (const hz of [10, 30, 60, 120, 240, 360]) {
    const m = new MobManager(zero);
    let spawns = 0, removals = 0;
    m.spawn = () => spawns++;
    m.despawn = () => removals++;
    for (let i = 0; i < hz * 12; i++) m.update(1 / hz, {}, { pos });
    assert.equal(spawns, 6);
    assert.equal(removals, 4);
    m.reset();
    assert.equal(m.spawnTime, 0);
    assert.equal(m.removeTime, 0);
  }
});

test('a cliff turn clears old velocity, completed movement drives the stride', () => {
  const p = new Mob('pig', { x: 0.5, y: 1, z: 1.5 }, zero);
  const cliff = { getBlock: (x, y, z) => z >= 0 && y <= 0 ? GRASS : AIR };
  p.update(0.05, cliff);
  assert.ok(p.travel > 0 && p.pace > 0);
  p.pos.z = 0.5;
  const distance = p.travel;
  p.update(0.05, cliff);
  assert.equal(p.pos.z, 0.5);
  assert.equal(p.travel, distance);
});

test('nearby actors have to reach the player on the same level and with clear sight', () => {
  const m = new Mob('zombie', { x: 0.65, y: 1, z: 0.4 }, zero);
  const player = { pos: { x: 2.15, y: 1, z: 0.4 }, health: 3 };
  const wall = { getBlock: (x, y) => x === 1 || y <= 0 ? STONE : AIR };
  m.update(0.05, wall, player);
  assert.equal(player.health, 3);
  const floor = plain(0);
  player.pos.y = 5;
  m.update(0.05, floor, player);
  assert.equal(player.health, 3);
  player.pos.y = 1;
  m.update(0.05, floor, player);
  assert.equal(player.health, 1);
  for (let i = 0; i < 19; i++) m.update(0.05, floor, player);
  assert.equal(player.health, 1);
  m.update(0.05, floor, player);
  assert.equal(player.health, 0);
});
