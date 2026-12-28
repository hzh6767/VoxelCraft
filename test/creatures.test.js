'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
global.window = {};
const THREE = window.THREE = require('../src/lib/three.min.js');
require('../src/voxel-mobs.js');
require('../src/voxel-creatures.js');
const { Mob, MAX_MOBS } = window.VoxelMobs;

function actor(type) {
  return new Mob(type, { x: -1.3, y: 64, z: 11.8 }, () => 0);
}

test('a full herd shares geometry with bounded instance buffers and stable colors', () => {
  const rig = window.VoxelCreatures.create(THREE);
  const [body, light] = rig.group.children;
  assert.equal(body.geometry, light.geometry);
  assert.ok(body.isInstancedMesh && light.isInstancedMesh);
  assert.ok(light.material.isMeshBasicMaterial);
  const batches = [body, light];
  for (const type of ['pig', 'zombie']) {
    const mobs = Array.from({ length: MAX_MOBS }, () => actor(type));
    rig.update(mobs);
    const size = batches.map(mesh => mesh.count);
    assert.ok(body.count >= 20 * MAX_MOBS);
    assert.equal(light.visible, type === 'zombie');
    for (const mesh of batches) {
      if (!mesh.visible) continue;
      assert.ok(mesh.count <= mesh.instanceMatrix.count);
      assert.ok(mesh.count <= mesh.instanceColor.count);
      assert.ok(mesh.instanceColor.array.every(Number.isFinite));
      assert.ok(mesh.instanceMatrix.array.every(Number.isFinite));
      const version = mesh.instanceColor.version;
      rig.update([...mobs, mobs[0]]);
      assert.deepEqual(batches.map(b => b.count), size);
      assert.equal(mesh.instanceColor.version, version);
    }
  }
  const first = body.instanceColor.array.slice(0, 3);
  const lost = actor('zombie');
  lost.alive = false;
  rig.update([lost, actor('pig')]);
  assert.notDeepEqual(body.instanceColor.array.slice(0, 3), first);
  assert.equal(light.count, 0);
  rig.update([]);
  assert.ok(batches.every(mesh => !mesh.visible && mesh.count === 0));
  rig.dispose();
  assert.equal(rig.group.children.length, 0);
});

function bounds(mesh) {
  const matrix = new THREE.Matrix4();
  const box = new THREE.Box3();
  mesh.geometry.computeBoundingBox();
  for (let i = 0; i < mesh.count; ++i) {
    mesh.getMatrixAt(i, matrix);
    box.union(mesh.geometry.boundingBox.clone().applyMatrix4(matrix));
  }
  return box;
}

test('walking articulates limbs without tunneling below or floating off the ground', () => {
  const rig = window.VoxelCreatures.create(THREE);
  const [body] = rig.group.children;
  for (const type of ['pig', 'zombie']) {
    const a = actor(type);
    rig.update([a]);
    const rest = body.instanceMatrix.array.slice();
    for (let i = 0; i <= 200; ++i) {
      a.pace = 1;
      a.travel = i * 0.025;
      a.age = i * 0.01;
      a.yaw = i * 0.1;
      a.attackCooldown = 1 - a.age;
      rig.update([a]);
      const box = bounds(body);
      assert.ok(Math.abs(box.min.y - a.pos.y) < 0.00001);
      assert.ok(box.max.y - a.pos.y < a.height + 0.15);
      assert.ok(box.max.x - a.pos.x < 1.1 && a.pos.x - box.min.x < 1.1);
    }
    assert.notDeepEqual(body.instanceMatrix.array, rest);
  }
  rig.dispose();
});
