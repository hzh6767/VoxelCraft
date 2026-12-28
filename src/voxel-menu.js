// 暂停界面、方块选择及本地存档操作。全部使用浏览器 API。
(function (global) {
  'use strict';

  const names = [
    '空气', '石头', '草地', '泥土', '圆石', '苔石', '基岩', '橡木', '橡树叶', '橡木板',
    '云杉木', '云杉叶', '雪', '玻璃', '冰', '水', '沙', '砂砾', '雪地', '煤矿石',
    '铁矿石', '金矿石', '钻石矿石', '红石矿石', '青金石矿', '红砖', '石砖', '荧石',
    '黑曜石', '工作台', '绿宝石矿', '草丛', '红花', '黄花', '甘蔗', '砂岩', '白桦木',
    '云杉木板', '黏土', '南瓜',
  ];

  function mount({ save, book, player, blocks, icon, resume, saveNow, restoreWorld, currentId, select, selected, assign }) {
    const trail = global.VoxelTrailUI.mount({ book, player, save, saveNow, resume });
    const el = id => document.getElementById(id);
    const go = el('go-text');
    const picker = el('inventory');
    const grid = el('inv-grid');
    const file = el('world-file');
    const status = el('save-status');
    let staged = null;
    let busy = true;

    function notice(text, warning = false) {
      status.textContent = text;
      status.dataset.warning = String(warning);
    }

    function storageStatus() {
      if (save.isPersistent()) notice('本机自动存档已开启 · 暂停时保存进度');
      else notice('存储不可用或写入失败。请在退出前导出世界。', true);
    }

    function controls(waiting) {
      busy = waiting;
      go.disabled = busy || !!staged;
      el('trail-open').disabled = busy || !!staged;
      el('world-export').disabled = busy;
      el('world-import').disabled = busy;
      el('import-confirm').disabled = busy;
      el('import-cancel').disabled = busy;
      el('world-actions').hidden = !!staged;
      el('import-actions').hidden = !staged;
    }

    function updatePicker() {
      el('inv-hint').textContent = '按 1–9 选位置，点击方块放入第 ' + (selected() + 1) + ' 格 · ' +
        names[currentId()];
      for (const item of grid.children) {
        item.setAttribute('aria-pressed', String(Number(item.dataset.id) === currentId()));
      }
    }

    function closePicker(play) {
      picker.classList.remove('show');
      el('overlay').classList.remove('hide');
      if (play) resume();
      else go.focus();
    }

    function openPicker() {
      if (busy || staged) return;
      if (!grid.children.length) {
        for (const def of Object.values(blocks.DEF)) {
          if (!def.id) continue;
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.id = String(def.id);
          const img = document.createElement('img');
          img.alt = '';
          img.src = icon(def.id);
          button.append(img, names[def.id] || def.name);
          button.addEventListener('click', () => {
            assign(def.id);
            closePicker(true);
          });
          grid.appendChild(button);
        }
      }
      updatePicker();
      picker.classList.add('show');
      el('overlay').classList.add('hide');
      if (document.pointerLockElement) document.exitPointerLock();
      grid.querySelector('[aria-pressed="true"]')?.focus();
    }

    const picking = () => picker.classList.contains('show');
    el('inv-close').addEventListener('click', () => closePicker(false));
    picker.addEventListener('click', e => { if (e.target === picker) closePicker(false); });
    document.addEventListener('keydown', e => {
      if (e.code === 'Escape' && staged && !busy) el('import-cancel').click();
      if (!picking()) return;
      if (e.code === 'Escape') closePicker(false);
      if (e.code === 'KeyE' && !e.repeat) closePicker(true);
      if (/^Digit[1-9]$/.test(e.code)) {
        select(Number(e.code.slice(-1)) - 1);
        updatePicker();
      }
      if (e.code === 'Tab') {
        const first = el('inv-close'), last = grid.lastElementChild;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    function openTrail() {
      if (!busy && !staged && !picking()) trail.open();
    }
    el('trail-open').addEventListener('click', openTrail);
    go.addEventListener('click', resume);
    global.addEventListener('voxel-storage-warning', storageStatus);
    el('world-export').addEventListener('click', async () => {
      controls(true);
      notice('正在整理世界…');
      try {
        await saveNow();
        const snapshot = await save.exportWorld();
        const blob = new Blob([JSON.stringify(snapshot)], { type: 'application/json' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'VoxelCraft-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        notice('已生成下载文件 · ' + Object.keys(snapshot.chunks).length + ' 个改动区块');
      } catch {
        notice('导出失败，请检查本地存储后重试。', true);
      } finally { controls(false); }
    });

    el('world-import').addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const input = file.files[0];
      file.value = '';
      if (!input) return;
      controls(true);
      try {
        const data = save.validateWorld(JSON.parse(await input.text()));
        const count = Object.values(data.chunks).reduce((total, rows) => total + rows.length, 0);
        staged = data;
        const locations = data.player?.trail?.points.length || 0;
        notice('含 ' + count + ' 处方块改动和 ' + locations + ' 个地点。替换后原世界将被覆盖，无法撤销。', true);
      } catch {
        notice('文件格式或数据无效，当前世界保持不变。', true);
      } finally {
        controls(false);
        if (staged) el('import-cancel').focus();
      }
    });
    el('import-cancel').addEventListener('click', () => {
      staged = null;
      controls(false);
      storageStatus();
      el('world-import').focus();
    });
    el('import-confirm').addEventListener('click', async () => {
      if (!staged || busy) return;
      controls(true);
      notice('正在导入世界…');
      let loaded;
      try {
        loaded = await save.importWorld(staged);
      } catch {
        notice('导入未提交。原世界保持不变，请检查磁盘空间。', true);
      }
      if (loaded) {
        try {
          await restoreWorld(loaded);
          if (save.isPersistent()) notice('世界已导入，点击继续游戏。');
          else storageStatus();
        } catch {
          notice('存档已替换，场景刷新失败。请重新打开游戏。', true);
        }
      }
      staged = null;
      controls(false);
      go.focus();
    });

    return {
      picking, openPicker, openTrail, updateTrail: trail.update,
      busy: () => busy,
      canPlay: () => !busy && !staged && !picking() && !trail.visible(),
      ready() {
        go.textContent = '开始游戏';
        controls(false);
        storageStatus();
      },
      paused() { go.textContent = '继续游戏'; },
    };
  }

  global.VoxelMenu = { mount };
})(window);
