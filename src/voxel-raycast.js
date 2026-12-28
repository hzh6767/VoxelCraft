// VoxelCraft — 体素射线 DDA + 挖掘/放置逻辑
// 挂在 window.VoxelRaycast 上。纯逻辑。
(function (global) {
  'use strict';

  const BLK = global.VoxelBlocks || {
    isSolid: (id) => id !== 0 && id !== 15,
    isCross: () => false,
    hardnessOf: () => 1,
    ID: { AIR: 0, WATER: 15, BEDROCK: 6 },
  };

  /* ============================================================
   * DDA 射线投射
   * ============================================================ */
  function raycast(origin, dir, maxDist, world, includeWater, includePlants = false) {
    let x = Math.floor(origin.x);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z);

    const stepX = dir.x > 0 ? 1 : (dir.x < 0 ? -1 : 0);
    const stepY = dir.y > 0 ? 1 : (dir.y < 0 ? -1 : 0);
    const stepZ = dir.z > 0 ? 1 : (dir.z < 0 ? -1 : 0);

    const tDeltaX = stepX !== 0 ? Math.abs(1 / dir.x) : Infinity;
    const tDeltaY = stepY !== 0 ? Math.abs(1 / dir.y) : Infinity;
    const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dir.z) : Infinity;

    let tMaxX = stepX > 0 ? ((x + 1) - origin.x) / dir.x : (stepX < 0 ? (x - origin.x) / dir.x : Infinity);
    let tMaxY = stepY > 0 ? ((y + 1) - origin.y) / dir.y : (stepY < 0 ? (y - origin.y) / dir.y : Infinity);
    let tMaxZ = stepZ > 0 ? ((z + 1) - origin.z) / dir.z : (stepZ < 0 ? (z - origin.z) / dir.z : Infinity);

    let nx = 0, ny = 0, nz = 0;
    let dist = 0;

    for (let i = 0; i < 200; i++) {
      if (dist > maxDist) break;

      const id = world.getBlock(x, y, z);
      if (BLK.isCross(id) && !includePlants) {
        // 行动和视线检测忽略植物，挖掘时可选中。
      } else if (id === BLK.ID.WATER && !includeWater) {
        // 水默认穿透
      } else if (id !== BLK.ID.AIR) {
        return { x, y, z, nx, ny, nz, block: id };
      }

      // dist 必须取"跨入新格"那一刻的 t（也就是自增之前的 tMax），
      // 否则取到的是下一道面的距离，循环会在还没采样到合法方块时提前 break，
      // 表现为挖掘距离随朝向忽长忽短（正对轴最多差 1 格，45° 最多差 1.4 格）。
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        dist = tMaxX;
        x += stepX; tMaxX += tDeltaX;
        nx = -stepX; ny = 0; nz = 0;
      } else if (tMaxY < tMaxZ) {
        dist = tMaxY;
        y += stepY; tMaxY += tDeltaY;
        nx = 0; ny = -stepY; nz = 0;
      } else {
        dist = tMaxZ;
        z += stepZ; tMaxZ += tDeltaZ;
        nx = 0; ny = 0; nz = -stepZ;
      }
    }
    return null;
  }

  /* ============================================================
   * 挖掘进度
   * ============================================================ */
  class BreakProgress {
    constructor() {
      this.progress = 0;
      this.targetId = null;
    }

    update(dt, blockId) {
      if (blockId !== this.targetId) this.reset();
      this.targetId = blockId;

      const hardness = BLK.hardnessOf(blockId);
      if (hardness === Infinity) return;  // 基岩
      if (hardness === 0) {
        this.progress = 1;
        return;
      }

      this.progress += dt / hardness;
      if (this.progress > 1) this.progress = 1;
    }

    isDone() {
      return this.progress >= 1;
    }

    stage() {
      return Math.floor(this.progress * 10);
    }

    reset() {
      this.progress = 0;
      this.targetId = null;
    }
  }

  /* ============================================================
   * 放置检查
   * ============================================================ */
  function overlaps(actor, x, y, z) {
    const { x: px, y: py, z: pz } = actor.pos;
    const width = actor.WIDTH ?? actor.width / 2;
    const height = actor.HEIGHT ?? actor.height;
    const half = Number.isFinite(width) ? width : 0.3;
    const eps = 1e-8;
    return Math.abs(px - x - 0.5) < half + 0.5 - eps &&
      Math.abs(pz - z - 0.5) < half + 0.5 - eps &&
      py < y + 1 - eps && py + (height || 1.8) > y + eps;
  }

  function canPlaceAt(id, x, y, z, world, player) {
    if (y < 1 || y >= 128) return false;

    const target = world.getBlock(x, y, z);
    if (target !== BLK.ID.AIR && target !== BLK.ID.WATER) return false;

    // 十字植物需要固体地面
    if (BLK.isCross(id)) {
      const below = world.getBlock(x, y - 1, z);
      if (!BLK.isSolid(below)) return false;
    }

    return !BLK.isSolid(id) || !overlaps(player, x, y, z);
  }

  global.VoxelRaycast = {
    raycast,
    BreakProgress,
    canPlaceAt, overlaps,
  };
})(window);
