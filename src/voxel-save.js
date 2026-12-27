// VoxelCraft 离线存档。保持 v1 数据库结构，兼容旧世界和旧版玩家位置。
(function (global) {
  'use strict';

  const PLAYER_KEY = 'voxelcraft:player';
  // IndexedDB 提交前临时保留每个位置的最后一次操作，重开时可重放。
  const JOURNAL = 'voxelcraft:pending:';
  let ticket = 0;
  let pendingBatch = null;
  let imports = 0;
  let deferredPlayers = 0;
  // 区块键只能是 "cx,cz"。保留一条元数据记录，让导入与玩家状态同时提交。
  const META = '@world';
  const memory = new Map();
  let db = null;
  let player = null;
  let worldId = '';
  let revision = 0;
  let initialized = false;
  let degraded = false;

  function validBlock(id) {
    return Number.isInteger(id) && id >= 0 &&
      (global.VoxelBlocks ? Object.hasOwn(global.VoxelBlocks.DEF, id) : id <= 39);
  }

  function chunkKey(cx, cz) {
    if (![cx, cz].every(n => Number.isInteger(n) && n >= -(2 ** 27) && n < 2 ** 27)) {
      throw new Error('区块坐标无效');
    }
    return cx + ',' + cz;
  }

  function compact(edits) {
    if (!Array.isArray(edits)) throw new Error('方块列表无效');
    const byPosition = new Map();
    for (const row of edits) {
      if (!Array.isArray(row) || row.length !== 4 || !row.every(Number.isInteger)) {
        throw new Error('方块记录无效');
      }
      const [x, y, z, id] = row;
      if (x < 0 || x > 15 || z < 0 || z > 15 || y < 1 || y >= 128 || !validBlock(id)) {
        throw new Error('方块坐标或类型无效');
      }
      // 0 是玩家挖掉的方块，必须保留。旧记录中同一位置以最后一次为准。
      byPosition.set((y * 16 + z) * 16 + x, row.slice());
    }
    return Array.from(byPosition.values());
  }

  function normalizePlayer(state) {
    if (state == null) return null;
    const { pos, yaw = 0, pitch = 0, flying = false, hotbar, selected = 0, timeOfDay = 0.28 } = state;
    if (!Array.isArray(pos) || pos.length !== 3 || !pos.every(Number.isFinite) ||
        Math.abs(pos[0]) >= 2 ** 31 || Math.abs(pos[2]) >= 2 ** 31 ||
        pos[1] < -10 || pos[1] > 1e6 || !Number.isFinite(yaw) || !Number.isFinite(pitch) ||
        Math.abs(pitch) > Math.PI / 2 || typeof flying !== 'boolean' ||
        !Number.isInteger(selected) || selected < 0 || selected > 8 ||
        !Number.isFinite(timeOfDay) || timeOfDay < 0 || timeOfDay >= 1) {
      throw new Error('玩家位置、视角或时间无效');
    }
    const result = { pos: pos.slice(), yaw, pitch, flying, selected, timeOfDay };
    if (hotbar !== undefined) {
      if (!Array.isArray(hotbar) || hotbar.length !== 9 || !hotbar.every(id => id !== 0 && validBlock(id))) {
        throw new Error('快捷栏数据无效');
      }
      result.hotbar = hotbar.slice();
    }
    return result;
  }

  function validateWorld(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.note ||
        (value.format !== undefined && value.format !== 'VoxelCraft') ||
        (value.version !== undefined && value.version !== 1) ||
        !value.chunks || Array.isArray(value.chunks) || typeof value.chunks !== 'object') {
      throw new Error('无法识别此世界存档或版本');
    }
    const chunks = {};
    for (const [key, rows] of Object.entries(value.chunks)) {
      const coords = key.split(',').map(Number);
      if (coords.length !== 2 || key !== chunkKey(...coords)) throw new Error('区块名称无效');
      chunks[key] = compact(rows);
    }
    return { format: 'VoxelCraft', version: 1, chunks, player: normalizePlayer(value.player) };
  }

  function openDB() {
    return new Promise(resolve => {
      let request;
      let blocked = false;
      try {
        if (!global.indexedDB) return resolve(null);
        request = global.indexedDB.open('VoxelCraft', 1);
      } catch {
        return resolve(null);
      }
      request.onblocked = () => { blocked = true; resolve(null); };
      request.onerror = () => resolve(null);
      request.onupgradeneeded = () => {
        const d = request.result;
        if (!d.objectStoreNames.contains('chunks')) d.createObjectStore('chunks', { keyPath: 'key' });
      };
      request.onsuccess = () => {
        if (blocked) return request.result.close();
        resolve(request.result);
      };
    });
  }

  // 所有写入均等到事务提交。请求成功之后整个事务仍有可能因空间不足而回滚。
  function transaction(mode, run) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('chunks', mode);
      let response;
      tx.oncomplete = () => resolve(response?.result);
      tx.onabort = () => reject(tx.error || new Error('存档事务已回滚'));
      try {
        response = run(tx.objectStore('chunks'));
      } catch (err) {
        tx.abort();
        reject(err);
      }
    });
  }

  function markDegraded() {
    degraded = true;
    if (global.dispatchEvent) global.dispatchEvent(new Event('voxel-storage-warning'));
  }

  function cachedPlayer() {
    try { return JSON.parse(global.localStorage.getItem(PLAYER_KEY)); }
    catch { return null; }
  }

  function cachePlayer(state, id, serial) {
    try {
      if (state) global.localStorage.setItem(PLAYER_KEY, JSON.stringify({ ...state, worldId: id, revision: serial }));
      else global.localStorage.removeItem(PLAYER_KEY);
      return true;
    } catch { return false; }
  }

  function journalKey(key, [x, y, z]) {
    return JOURNAL + key + ':' + ((y * 16 + z) * 16 + x);
  }

  function stageEdit(key, edit) {
    if (!db || !initialized || imports) return null;
    const slot = journalKey(key, edit);
    const raw = JSON.stringify([worldId, ++ticket, key, edit]);
    try {
      global.localStorage.setItem(slot, raw);
      return { slot, raw };
    } catch {
      // localStorage 不可用时仍可以正常提交 IndexedDB。不要留下同一位置的旧记录。
      try { global.localStorage.removeItem(slot); } catch { /* 存储被禁用 */ }
      return null;
    }
  }

  function addEdit(changes, key, edit, journal) {
    if (!changes.has(key)) changes.set(key, new Map());
    changes.get(key).set(journalKey(key, edit), { edit, journal });
  }

  function forget(changes) {
    for (const entries of changes.values()) {
      for (const { journal } of entries.values()) {
        if (!journal) continue;
        try {
          // 事务等待期间玩家可能再次修改同一位置。只清理刚提交的那一条。
          if (global.localStorage.getItem(journal.slot) === journal.raw) {
            global.localStorage.removeItem(journal.slot);
          }
        } catch { /* 重放同一条操作仍得到同一世界 */ }
      }
    }
  }

  async function commitEdits(changes) {
    if (pendingBatch?.changes === changes) pendingBatch = null;
    const rows = new Map();
    for (const [key, entries] of changes) {
      const edits = Array.from(entries.values(), item => item.edit);
      rows.set(key, [...(memory.get(key) || []), ...edits]);
    }
    if (db) {
      try {
        await transaction('readwrite', store => {
          for (const [key, edits] of rows) {
            const read = store.get(key);
            read.onsuccess = () => {
              try {
                store.put({ key, edits: compact([...(read.result?.edits || []), ...edits]) });
              } catch { store.transaction.abort(); }
            };
          }
        });
        for (const key of rows.keys()) memory.delete(key);
        forget(changes);
        return true;
      } catch { markDegraded(); }
    }
    // 事务失败时，导出也要包含这些改动。下次落盘时一并重试。
    for (const [key, edits] of rows) memory.set(key, compact(edits));
    return false;
  }

  async function recoverEdits() {
    const changes = new Map();
    try {
      const storage = global.localStorage;
      for (let i = storage.length - 1; i >= 0; --i) {
        const slot = storage.key(i);
        if (!slot?.startsWith(JOURNAL)) continue;
        try {
          const raw = storage.getItem(slot);
          const [id, serial, key, row] = JSON.parse(raw);
          if (id !== worldId) {
            // 上一次导入前异常关闭的旧世界记录不能写入新世界。
            storage.removeItem(slot);
            continue;
          }
          const coords = key.split(',').map(Number);
          const [edit] = compact([row]);
          if (!Number.isSafeInteger(serial) || coords.length !== 2 || key !== chunkKey(...coords) ||
              slot !== journalKey(key, edit)) throw new Error('待保存记录无效');
          ticket = Math.max(ticket, serial);
          addEdit(changes, key, edit, { slot, raw });
        } catch { markDegraded(); }
      }
    } catch { /* 浏览器可能只允许 IndexedDB */ }
    if (changes.size) await commitEdits(changes);
  }

  const ready = (async () => {
    db = await openDB();
    let meta;
    if (db) {
      db.onversionchange = () => { db.close(); db = null; markDegraded(); };
      try { meta = await transaction('readonly', store => store.get(META)); }
      catch { markDegraded(); }
    }
    worldId = meta?.worldId || '';
    revision = meta?.revision || 0;
    const local = cachedPlayer();
    try { player = normalizePlayer(meta?.player); } catch { markDegraded(); }
    // 退出时 localStorage 同步写入，可能比最后一个已提交的事务更新。
    if (local && (!meta || (local.worldId === worldId && local.revision > revision))) {
      try {
        player = normalizePlayer(local);
        revision = Number.isSafeInteger(local.revision) ? local.revision : revision;
      } catch { markDegraded(); }
    }
    if (db && !degraded) await recoverEdits();
    initialized = true;
  })();

  let writes = ready;
  function enqueue(operation) {
    pendingBatch = null;
    const result = writes.then(operation);
    writes = result.catch(() => {});
    return result;
  }

  function saveBlockEdit(cx, cz, lx, y, lz, id) {
    const key = chunkKey(cx, cz);
    const [edit] = compact([[lx, y, lz, id]]);
    if (!pendingBatch) {
      const changes = new Map();
      const result = enqueue(() => commitEdits(changes));
      pendingBatch = { changes, result };
    }
    addEdit(pendingBatch.changes, key, edit, stageEdit(key, edit));
    return pendingBatch.result;
  }

  async function loadEdits(cx, cz) {
    const key = chunkKey(cx, cz);
    // 读取是批次边界，后续写入不应混入此次快照。不同区块仍可并行读取。
    pendingBatch = null;
    await writes;
    const fallback = memory.get(key) || [];
    let stored;
    if (db) {
      try { stored = await transaction('readonly', store => store.get(key)); }
      catch { markDegraded(); }
    }
    return compact([...(stored?.edits || []), ...fallback]);
  }

  function savePlayer(state) {
    const next = normalizePlayer(state);
    const deferred = !initialized || imports > 0 || deferredPlayers > 0;
    let meta;
    let cached;
    function reserve() {
      meta = { key: META, worldId, revision: ++revision, player: next };
      cached = cachePlayer(next, worldId, meta.revision);
    }
    // 可以同步写退出缓存，但玩家快照必须等前面的导出/导入完成后再切换。
    if (deferred) deferredPlayers++;
    else reserve();
    return enqueue(async () => {
      if (deferred) {
        deferredPlayers--;
        reserve();
      }
      player = next;
      if (db) {
        try {
          await transaction('readwrite', store => store.put(meta));
          return true;
        } catch { markDegraded(); }
      }
      return cached;
    });
  }

  function loadPlayer() {
    return enqueue(() => normalizePlayer(player));
  }

  function flush() {
    return enqueue(() => !!db && !degraded);
  }

  function exportWorld() {
    return enqueue(async () => {
      const chunks = {};
      if (db) {
        const records = await transaction('readonly', store => store.getAll());
        for (const row of records) {
          if (row.key !== META) chunks[row.key] = row.edits;
        }
      }
      for (const [key, rows] of memory) chunks[key] = [...(chunks[key] || []), ...rows];
      return validateWorld({ chunks, player });
    });
  }

  async function importWorld(value) {
    // 完整校验在清空数据库之前。任何写入失败都由同一事务回滚。
    const snapshot = validateWorld(value);
    imports++;
    return enqueue(async () => {
      const nextId = global.crypto?.randomUUID?.() || String(Date.now()) + '-' + Math.random();
      if (db) {
        await transaction('readwrite', store => {
          store.clear();
          for (const [key, edits] of Object.entries(snapshot.chunks)) store.put({ key, edits });
          store.put({ key: META, worldId: nextId, revision: 0, player: snapshot.player });
        });
      }
      memory.clear();
      if (!db) {
        for (const [key, edits] of Object.entries(snapshot.chunks)) memory.set(key, compact(edits));
      }
      degraded = false;
      worldId = nextId;
      revision = 0;
      player = normalizePlayer(snapshot.player);
      cachePlayer(player, worldId, revision);
      return snapshot;
    }).finally(() => { imports--; });
  }

  global.VoxelSave = {
    ready, flush, saveBlockEdit, loadEdits, savePlayer, loadPlayer, exportWorld, importWorld, validateWorld,
    clearWorld: () => importWorld({ chunks: {}, player: null }),
    isPersistent: () => !!db && !degraded,
  };
})(window);
