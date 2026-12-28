'use strict';

// Use a new temporary profile on a disposable test machine, never a player's world.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { _electron: electron } = require('playwright-core');

async function open(executablePath, root) {
  const userData = path.join(root, 'profile');
  const env = { ...process.env, APPDATA: root, LOCALAPPDATA: root };
  const app = await electron.launch({
    executablePath,
    env,
    args: ['--user-data-dir=' + userData, '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    timeout: 90000,
  });
  try {
    const profile = await app.evaluate(({ app }) => app.getPath('userData'));
    const relative = path.relative(root, profile);
    assert.ok(!path.isAbsolute(relative) && !relative.startsWith('..'), 'Expected an isolated profile');
    const page = await app.firstWindow({ timeout: 90000 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => window.VoxelEngine && window.VoxelSave, null, { timeout: 60000 });
    await page.evaluate(() => VoxelEngine.ready);
    assert.equal(await page.locator('#go-text').isEnabled(), true);
    assert.equal(await page.evaluate(() => VoxelSave.isPersistent()), true);
    return { app, page, errors };
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
}

async function closeWindow(app) {
  const closed = app.waitForEvent('close', { timeout: 45000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await closed;
}

async function run() {
  const executable = process.argv[2];
  if (!executable || !path.isAbsolute(executable)) throw new Error('Expected an absolute executable path');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'voxel-smoke-'));
  let current;
  try {
    current = await open(executable, root);
    await current.page.locator('#trail-open').click();
    await current.page.locator('#trail-name').fill('西坡小屋');
    await current.page.locator('#trail-submit').click();
    await current.page.locator('.trail-entry .track').click();
    await current.page.locator('#trail-close').click();
    const camp = await current.page.evaluate(() => VoxelEngine.player.pos.toArray());
    await current.page.evaluate(() => {
      VoxelEngine.player.pos.set(10.25, 106, 8.5);
      VoxelEngine.player.flying = true;
      for (let n = 0; n < 250; n++) {
        VoxelSave.saveBlockEdit(0, 0, n % 16, 99, Math.floor(n / 16), 1 + n % 39);
      }
    });
    await closeWindow(current.app);
    assert.deepEqual(current.errors, []);
    current = await open(executable, root);
    const snapshot = await current.page.evaluate(() => VoxelSave.exportWorld());
    assert.deepEqual(snapshot.player.pos, [10.25, 106, 8.5]);
    assert.equal(snapshot.player.flying, true);
    assert.deepEqual(snapshot.player.trail, { target: 0, points: [{ name: '西坡小屋', pos: camp }] });
    await current.page.locator('#trail-open').click();
    assert.equal(await current.page.locator('.trail-entry.active bdi').textContent(), '西坡小屋');
    await current.page.locator('#trail-close').click();
    assert.equal(snapshot.chunks['0,0'].length, 250);
    for (const [x, y, z, id] of snapshot.chunks['0,0']) {
      assert.equal(y, 99);
      assert.equal(id, 1 + (x + z * 16) % 39);
    }
    assert.equal(await current.page.evaluate(() => Object.keys(localStorage)
      .filter(key => key.startsWith('voxelcraft:pending:')).length), 0);
    await closeWindow(current.app);
    assert.deepEqual(current.errors, []);
    current = null;
    console.log('Native desktop saved and restored 250 edits, a tracked landmark and player state.');
  } finally {
    if (current) await current.app.close().catch(() => {});
    await fs.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 500 });
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
