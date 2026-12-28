'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const THREE = global.THREE = require('../src/lib/three.min.js');
global.window = { THREE };
for (const name of ['blocks', 'chunk', 'stream']) require('../src/voxel-' + name + '.js');
const { Chunk, buildMesh } = window.VoxelChunk;
const { STONE } = window.VoxelBlocks.ID;

function setup(delay = 4, operation) {
  const chunks = new Map(), built = [];
  const world = {
    chunk(x, z) {
      const key = [x, z].join();
      if (!chunks.has(key)) chunks.set(key, new Chunk(x, z));
      return chunks.get(key);
    },
    getBlock(x, y, z) {
      return chunks.get([x >> 4, z >> 4].join()).get(x & 15, y, z & 15);
    },
  };
  let clock = 0;
  function rebuild(c) {
    for (let x = c.cx - 1; x <= c.cx + 1; x++) {
      for (let z = c.cz - 1; z <= c.cz + 1; z++) assert.ok(chunks.has([x, z].join()));
    }
    if (operation) operation(c, world);
    built.push([c.cx, c.cz]);
    c.dirty = false;
    clock += delay;
  }
  const stream = window.VoxelStream.create(world, rebuild, 3, () => clock);
  return { chunks, built, world, stream };
}

test('the arrival area waits for all nine local edit reads before play', async () => {
  const { world, chunks, stream } = setup();
  let resolve, complete = false;
  world.chunk(-1, -1).ready = new Promise(r => { resolve = r; });
  const started = stream.prepare(0, 0).then(() => { complete = true; });
  await Promise.resolve();
  assert.equal(complete, false);
  assert.equal(chunks.size, 9);
  resolve();
  await started;
  assert.ok(complete);
});

test('pause stops at the first ring, play respects time and count limits and prioritizes nearby edits', () => {
  const { chunks, built, world, stream } = setup();
  assert.equal(stream.draw(-3, 0, false), 9);
  assert.deepEqual(built[0], [-3, 0]);
  assert.equal(chunks.size, 25);
  assert.equal(stream.draw(-3, 0, true), 2);
  assert.equal(stream.draw(-3, 0, false), 0);
  world.chunk(-3, 0).dirty = true;
  assert.equal(stream.draw(-3, 0, true), 2);
  assert.deepEqual(built[11], [-3, 0]);
  while (stream.draw(-3, 0, true)) { /* finish the remaining rings */ }
  assert.equal(built.length, 50);
  assert.equal(chunks.size, 81);
  assert.equal(setup(0).stream.draw(0, 0, true), 4);
  assert.equal(setup(10).stream.draw(0, 0, true), 1);
});

test('a solid border has no internal faces even in the first frame', () => {
  const { world, stream } = setup(10, (c, w) => {
    const geo = buildMesh(c, w);
    assert.equal(geo.counts.opaque, 5);
    geo.opaque.dispose();
  });
  world.chunk(-1, 0).set(15, 32, 0, STONE);
  world.chunk(0, 0).set(0, 32, 0, STONE);
  stream.draw(-1, 0, true);
});
