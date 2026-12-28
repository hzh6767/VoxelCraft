// A history belongs to one running world. All replays go through setBlock
// so lighting, neighbouring meshes and storage follow the usual edit path.
(function (global) {
  'use strict';

  const LIMIT = 128;
  const blocks = global.VoxelBlocks;

  class History {
    constructor(world, occupied) {
      this.world = world;
      this.occupied = occupied;
      this.clear();
    }
    clear() {
      this.past = [];
      this.future = [];
    }
    loaded(x, z) {
      const c = this.world.peek(Math.floor(x / 16), Math.floor(z / 16));
      return c && !c.reading;
    }
    change(x, y, z, after) {
      if (!this.loaded(x, z)) return false;
      const before = this.world.getBlock(x, y, z);
      if (before === after || (blocks.isSolid(after) && this.occupied(x, y, z))) return false;
      if (!this.world.setBlock(x, y, z, after)) return false;
      this.past.push({ x, y, z, before, after });
      if (this.past.length > LIMIT) this.past.shift();
      this.future.length = 0;
      return true;
    }
    replay(redo) {
      const source = redo ? this.future : this.past;
      const target = redo ? this.past : this.future;
      const entry = source.at(-1);
      const action = redo ? '重做' : '撤销';
      if (!entry) return '没有可' + action + '的操作';
      const { x, y, z, before, after } = entry;
      const where = ' · ' + [x, y, z].join(' / ');
      if (!this.loaded(x, z)) return '请靠近并等待区块加载' + where;
      if (this.world.getBlock(x, y, z) !== (redo ? before : after)) return '方块已改变，未覆盖' + where;
      const id = redo ? after : before;
      if (blocks.isSolid(id) && this.occupied(x, y, z)) return '此处有玩家或生物，请移开后重试' + where;
      if (!this.world.setBlock(x, y, z, id)) return action + '失败' + where;
      target.push(source.pop());
      return '已' + action + (after ? '放置' : '挖掘') + where;
    }
  }

  function shortcut(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing) return null;
    if (e.code === 'KeyZ') return e.shiftKey ? 'redo' : 'undo';
    return e.code === 'KeyY' && !e.shiftKey ? 'redo' : null;
  }

  global.VoxelHistory = { History, shortcut, LIMIT };
})(window);
