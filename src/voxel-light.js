// VoxelCraft — 光照系统
// 挂在 window.VoxelLight 上。
// 天光从上往下，矿物光（荧石）从源点向外扩散。
// 关键：增量更新（onBlockChanged）必须快，不能每次都重算整个世界。
(function (global) {
  'use strict';

  const CHUNK_X = 16, CHUNK_Z = 16, CHUNK_Y = 128;

  const BLK = global.VoxelBlocks || { isOpaque: () => true, ID: { GLOWSTONE: 27, WATER: 15 } };
  const GLOWSTONE = BLK.ID.GLOWSTONE;
  const WATER = BLK.ID.WATER;

  const LAYER = CHUNK_X * CHUNK_Z;
  const VOLUME = LAYER * CHUNK_Y;
  const CENTER = 4 * VOLUME;

  function skyColumn(chunk, column) {
    let light = 15;
    for (let i = VOLUME - LAYER + column; i >= 0; i -= LAYER) {
      const id = chunk.blocks[i];
      chunk.skyLight[i] = light;
      if (BLK.isOpaque(id)) light = 0;
      else if (id === WATER && light) light--;
    }
  }

  // 光级最高 15，最多传播 14 步。改动的影响范围只会落在本区块和八邻区块。
  // 用 3×3 的行优先编号拼接区块内索引。队列只访问已经加载的区块。
  const pending = new Uint8Array(9 * VOLUME);
  const links = new Int32Array(6);
  function neighbors(address, slot, index) {
    const x = index & 15, z = (index >> 4) & 15;
    links[0] = x > 0 ? address - 1 : slot % 3 ? address - VOLUME + 15 : -1;
    links[1] = x < 15 ? address + 1 : slot % 3 < 2 ? address + VOLUME - 15 : -1;
    links[2] = z > 0 ? address - 16 : slot >= 3 ? address - 3 * VOLUME + 240 : -1;
    links[3] = z < 15 ? address + 16 : slot < 6 ? address + 3 * VOLUME - 240 : -1;
    links[4] = index >= LAYER ? address - LAYER : -1;
    links[5] = index < VOLUME - LAYER ? address + LAYER : -1;
  }

  // Each non-opaque cell is one step dimmer than its brightest neighbour.
  // Revisit neighbours on a change in either direction, including source removal.
  function spread(center, cx, cz, world, start) {
    const chunks = [];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        chunks.push(dx || dz ? world?.peek?.(cx + dx, cz + dz) : center);
      }
    }
    const queue = [];
    function enqueue(address) {
      if (address >= 0 && !pending[address] && chunks[address >>> 15]?.blockLight) {
        pending[address] = 1;
        queue.push(address);
      }
    }
    function seam(slot, inside, outside, stride) {
      const light = chunks[slot]?.blockLight;
      if (!light) return;
      for (let y = 0; y < VOLUME; y += LAYER) {
        for (let i = 0; i < 16 * stride; i += stride) {
          const index = y + i + outside;
          if (!light[index]) continue;
          enqueue(slot * VOLUME + index);
          if (center) enqueue(CENTER + y + i + inside);
        }
      }
    }

    if (start !== undefined) {
      enqueue(CENTER + start);
    } else {
      if (center) {
        center.blockLight.fill(0);
        const ids = center.blocks;
        for (let i = ids.indexOf(GLOWSTONE); i >= 0; i = ids.indexOf(GLOWSTONE, i + 1)) {
          enqueue(CENTER + i);
        }
      }
      // 加载、重新读取或卸载时，重新核对四条接缝两侧的亮度。
      seam(1, 0, 240, 1);
      seam(3, 0, 15, 16);
      seam(5, 15, 0, 16);
      seam(7, 240, 0, 1);
    }

    let changed = 0;
    for (let head = 0; head < queue.length; head++) {
      const address = queue[head];
      pending[address] = 0;
      const slot = address >>> 15, index = address & (VOLUME - 1);
      const chunk = chunks[slot], id = chunk.blocks[index];
      neighbors(address, slot, index);
      let level = id === GLOWSTONE ? 15 : 0;
      if (!level && !BLK.isOpaque(id)) {
        for (const adjacent of links) {
          const other = chunks[adjacent >>> 15];
          if (!other?.blockLight) continue;
          const candidate = other.blockLight[adjacent & (VOLUME - 1)] - 1;
          if (candidate > level) level = candidate;
        }
      }
      if (level === chunk.blockLight[index]) continue;
      chunk.blockLight[index] = level;
      changed |= 1 << slot;
      for (const adjacent of links) enqueue(adjacent);
    }
    for (let i = 0; i < 9; i++) {
      if (changed & (1 << i)) world?.markDirty?.(cx + i % 3 - 1, cz + Math.floor(i / 3) - 1);
    }
  }

  function computeChunkLight(chunk, world) {
    chunk.skyLight ??= new Uint8Array(VOLUME);
    chunk.blockLight ??= new Uint8Array(VOLUME);
    for (let i = 0; i < LAYER; i++) skyColumn(chunk, i);
    spread(chunk, chunk.cx ?? 0, chunk.cz ?? 0, world);
    chunk.lightReady = true;
  }

  function onBlockChanged(x, y, z, oldId, newId, world) {
    const cx = Math.floor(x / CHUNK_X), cz = Math.floor(z / CHUNK_Z);
    const chunk = world?.peek?.(cx, cz);
    if (chunk) {
      if (!chunk.lightReady) computeChunkLight(chunk, world);
      else {
        const column = (z & 15) * CHUNK_X + (x & 15);
        skyColumn(chunk, column);
        if (oldId === GLOWSTONE || newId === GLOWSTONE || BLK.isOpaque(oldId) !== BLK.isOpaque(newId)) {
          spread(chunk, cx, cz, world, y * LAYER + column);
        }
      }
    }
    if (world?.markDirty) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) world.markDirty(cx + dx, cz + dz);
      }
    }
  }

  function onChunkRemoved(chunk, world) {
    if (chunk.blockLight?.some(Boolean)) spread(null, chunk.cx, chunk.cz, world);
  }

  /* ============================================================
   * 查询接口
   * ============================================================ */
  function getSky(x, y, z) {
    if (y >= CHUNK_Y) return 15;
    if (y < 0) return 0;
    if (!world || typeof world.isLoaded !== 'function') return 15;

    const cx = Math.floor(x / CHUNK_X), cz = Math.floor(z / CHUNK_Z);
    if (!world.isLoaded(cx, cz)) return 15;  // 未加载按满光处理

    const chunk = world.peek(cx, cz);
    if (!chunk || !chunk.skyLight) return 15;

    const lx = x & 15, lz = z & 15;
    const idx = (y * CHUNK_Z + lz) * CHUNK_X + lx;
    // 注意不能用 || 15：天光 0 是合法值（洞穴、屋檐下），
    // 而 0 是假值，会把"全黑"读成"满天光"，导致洞穴在区块边界出现亮条纹。
    const v = chunk.skyLight[idx];
    return v === undefined ? 15 : v;
  }

  function getBlockLight(x, y, z) {
    if (y >= CHUNK_Y || y < 0) return 0;
    if (!world || typeof world.isLoaded !== 'function') return 0;

    const cx = Math.floor(x / CHUNK_X), cz = Math.floor(z / CHUNK_Z);
    if (!world.isLoaded(cx, cz)) return 0;

    const chunk = world.peek(cx, cz);
    if (!chunk || !chunk.blockLight) return 0;

    const lx = x & 15, lz = z & 15;
    const idx = (y * CHUNK_Z + lz) * CHUNK_X + lx;
    return chunk.blockLight[idx] || 0;
  }

  let world = null;

  global.VoxelLight = {
    CHUNK_X, CHUNK_Z, CHUNK_Y,
    computeChunkLight,
    onBlockChanged, onChunkRemoved,
    getSky,
    getBlockLight,
    _setWorld: (w) => { world = w; },  // 内部用，engine.js 会调用
  };
})(window);
