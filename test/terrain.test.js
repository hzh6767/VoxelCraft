'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
global.window = {};
require('../src/voxel-blocks.js');
require('../src/voxel-worldgen.js');
const { generateChunk } = window.VoxelWorldgen;

// v1.1.1 regenerates the terrain under each player's saved edits. Check all
// block IDs, including underground ores and caves, across all six biomes.
const samples = [
  [-9, 0, 'c0f823445fb7e23bc6ecb07fdc5eb2841948c36b2dddf13be1551e3a0e9a92a3'], // ocean
  [1, -12, '5020d8bd958a824fc825cb4fe541d5d9a957f56cfdebfe51fc14013a8cc763b8'], // plains
  [-54, -18, '9f952eee4ade6e30283b16ced3db24314a6a2db7760743f05eaf2aed2790bf34'], // desert
  [11, -12, '4c810f64df85a08d7f9eb5dc4366e11c48daec82837ed18fbf506d13c115a04e'], // forest
  [1, 0, '7073c151a6540f8be2261343c0183af75c29e4c2e150155fec97581c71ac8353'], // snow
  [-9, -12, 'b9d73d571352d3d1d5cb8b16ab17d26ffdd348b314d045447755815f82b1f1a0'], // hills
  [0, 0, '9b0ee8e9bdb5a61478ab5de80a5f8b11646d39a26ccfbff449a02d2adf520b4f'],
  [-1, -1, 'eda1b8df8f469896ba1d2379d02968adbd00b356189e74f113580d656fdc6542'],
  [-134217728, 134217727, '216acf02a82ce1642e601894e188891c7cfe06c271414f6073403d28464f68c1'],
];

test('terrain is byte-compatible with existing worlds across positive and negative coordinates', () => {
  for (const [cx, cz, checksum] of samples) {
    const actual = createHash('sha256').update(generateChunk(cx, cz)).digest('hex');
    assert.equal(actual, checksum, [cx, cz].join());
  }
});
