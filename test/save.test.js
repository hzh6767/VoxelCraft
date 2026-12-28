'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

function createSave(localStorage) {
  // Use the real module under Node without installing Electron or touching user data.
  const previous = global.window;
  try {
    global.window = {
      localStorage,
      get indexedDB() { throw new Error('storage unavailable'); },
    };
    for (const name of ['../src/voxel-blocks.js', '../src/voxel-trail.js', '../src/voxel-save.js']) {
      delete require.cache[require.resolve(name)];
      require(name);
    }
    return global.window.VoxelSave;
  } finally {
    global.window = previous;
  }
}

const player = {
  pos: [12.75, 88, -14], yaw: 1.7, pitch: -0.1, flying: true,
  selected: 6, timeOfDay: 0.43, hotbar: [2, 3, 4, 5, 6, 7, 8, 9, 27],
};

test('early edits survive unavailable storage and only the last ID per position remains', async () => {
  const save = createSave();
  for (let i = 0; i < 120; i++) save.saveBlockEdit(-1, 5, 10, 72, 11, i % 2 ? 0 : 27);
  save.saveBlockEdit(-1, 5, 11, 72, 11, 13);
  assert.deepEqual(await save.loadEdits(-1, 5), [[10, 72, 11, 0], [11, 72, 11, 13]]);
  assert.equal(save.isPersistent(), false);
});

test('snapshot round trip includes the selected slot and time, without shared references', async () => {
  const save = createSave();
  const value = { chunks: { '0,-1': [[15, 127, 0, 22]] }, player: structuredClone(player) };
  const loaded = await save.importWorld(value);
  value.player.pos[0] = 99;
  loaded.player.hotbar.fill(3);
  loaded.chunks['0,-1'][0][3] = 12;
  const exported = await save.exportWorld();
  assert.deepEqual(exported.player, player);
  assert.deepEqual(exported.chunks, { '0,-1': [[15, 127, 0, 22]] });
  exported.chunks['0,-1'].length = 0;
  assert.equal((await save.loadEdits(0, -1)).length, 1);
});

test('invalid snapshots and placeholder exports cannot replace the current world', async () => {
  const save = createSave();
  await save.savePlayer(player);
  await save.saveBlockEdit(1, 1, 0, 1, 0, 39);
  const before = await save.exportWorld();
  const cases = [
    null, [], {}, { chunks: [] }, { version: 2, chunks: {} }, { note: '使用 IndexedDB 时需异步导出', chunks: {} },
    { chunks: { '00,0': [] } }, { chunks: { '1,2,3': [] } },
    { chunks: { '134217728,0': [] } }, JSON.parse('{"chunks":{"__proto__":[]}}'),
    ...[[0, 0, 0, 4], [16, 5, 0, 4], [2, 128, 1, 4], [1, 1, -1, 4], [1, 1, 1, 40],
        [0, 100, 1, true], [0, 33.2, 2, 1], [0, 54, 2]].map(row => ({ chunks: { '1,1': [row] } })),
    ...[{ pos: [NaN, 1, 1] }, { selected: 9 }, { timeOfDay: 1 }, { yaw: Infinity },
        { hotbar: [2] }, { flying: 'yes' }].map(fields => ({ chunks: {}, player: { ...player, ...fields } })),
  ];
  for (const invalid of cases) {
    await assert.rejects(save.importWorld(invalid));
    assert.deepEqual(await save.exportWorld(), before);
  }
});

test('legacy world data replays duplicate edits in order', async () => {
  const save = createSave();
  await save.importWorld({ chunks: { '2,0': [[9, 77, 1, 3], [9, 77, 1, 6]] } });
  assert.deepEqual(await save.loadEdits(2, 0), [[9, 77, 1, 6]]);
  assert.equal(await save.loadPlayer(), null);
});

test('clear and import are ordered with edits already in flight', async () => {
  const save = createSave();
  save.saveBlockEdit(1, 1, 2, 42, 3, 27);
  save.clearWorld();
  save.saveBlockEdit(2, 2, 4, 5, 6, 7);
  assert.deepEqual((await save.exportWorld()).chunks, { '2,2': [[4, 5, 6, 7]] });
  await save.clearWorld();
  assert.deepEqual((await save.exportWorld()).chunks, {});
});

test('old localStorage players load and invalid coordinates are ignored', async () => {
  const cache = new Map([['voxelcraft:player', JSON.stringify({ pos: [8, 72, 8], yaw: -0.75 })]]);
  const local = {
    getItem: key => cache.get(key),
    setItem: (key, value) => cache.set(key, value),
    removeItem: key => cache.delete(key),
  };
  const save = createSave(local);
  assert.equal((await save.loadPlayer()).yaw, -0.75);
  await save.savePlayer(player);
  assert.deepEqual(await createSave(local).loadPlayer(), player);
  cache.set('voxelcraft:player', '{"pos":[0,null,0]}');
  assert.equal(await createSave(local).loadPlayer(), null);
});

test('exports and reads respect player write order', async () => {
  const save = createSave();
  await save.savePlayer(player);
  const first = save.exportWorld();
  const read = save.loadPlayer();
  const change = save.savePlayer({ ...player, selected: 2 });
  const last = save.exportWorld();
  await change;
  assert.equal((await first).player.selected, player.selected);
  assert.equal((await read).selected, player.selected);
  assert.equal((await last).player.selected, 2);
});

test('a player write following a pending import belongs to the newly loaded world', async () => {
  const save = createSave();
  await save.ready;
  const importing = save.importWorld({ chunks: { '1,2': [[0, 1, 2, 3]] }, player });
  const moving = save.savePlayer({ ...player, selected: 4 });
  await Promise.all([importing, moving]);
  assert.equal((await save.loadPlayer()).selected, 4);
  assert.deepEqual(await save.loadEdits(1, 2), [[0, 1, 2, 3]]);
});

test('burst edits share a batch, respect intervening snapshot reads and keep air edits', async () => {
  const save = createSave();
  await save.ready;
  const a = save.saveBlockEdit(0, 0, 4, 80, 5, 13);
  const b = save.saveBlockEdit(0, 0, 4, 80, 5, 15);
  assert.equal(a, b);
  const first = save.exportWorld();
  const c = save.saveBlockEdit(0, 0, 4, 80, 5, 0);
  assert.notEqual(b, c);
  await c;
  assert.deepEqual((await first).chunks['0,0'], [[4, 80, 5, 15]]);
  assert.deepEqual(await save.loadEdits(0, 0), [[4, 80, 5, 0]]);
  assert.equal(await save.flush(), false);
});

test('loading an edit between two writes makes a read boundary', async () => {
  const save = createSave();
  await save.ready;
  const first = save.saveBlockEdit(-1, -1, 15, 127, 15, 38);
  const check = save.loadEdits(-1, -1);
  await save.saveBlockEdit(-1, -1, 15, 127, 15, 36);
  await first;
  assert.deepEqual(await check, [[15, 127, 15, 38]]);
  assert.deepEqual(await save.loadEdits(-1, -1), [[15, 127, 15, 36]]);
});

test('travel notes are optional, bounded and isolated across world replacements', async () => {
  const save = createSave();
  const note = { name: '🏕️ 北营地', pos: [-0.75, 72.25, 8] };
  const trail = { points: [note], target: 0 };
  const data = { chunks: {}, player: { ...player, trail: structuredClone(trail) } };
  const snapshot = await save.importWorld(data);
  data.player.trail.points[0].pos.fill(0);
  snapshot.player.trail.points[0].name = '';
  assert.deepEqual((await save.loadPlayer()).trail, trail);
  const broken = [
    null, {}, { points: [], target: 0 }, { ...trail, target: 0.5 }, { ...trail, target: -2 },
    { ...trail, points: Array(25).fill(note) },
    ...[null, {}, { name: 'XYZ', pos: new Array(3) },
        ...[null, 5, '\n', '\u200b', '\ud800', 'abc\u202e', '地'.repeat(25)].map(name => ({ ...note, name })),
        ...[[0, 0], [Infinity, 0, 0], [2 ** 31, 0, 0], [1, -11, 1], [1, 1, null]].map(pos => ({ ...note, pos })),
    ].map(invalid => ({ ...trail, points: [invalid] })),
  ];
  for (const bad of broken) {
    await assert.rejects(save.importWorld({ chunks: {}, player: { ...player, trail: bad } }));
    assert.deepEqual((await save.exportWorld()).player.trail, trail);
  }
  await save.importWorld({ chunks: {}, player });
  assert.deepEqual(await save.loadPlayer(), player);
});
