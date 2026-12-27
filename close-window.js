'use strict';

// Stop the Electron window from disappearing while IndexedDB is still committing.
// This is one fixed call to the local renderer. No renderer IPC is exposed.
function protectClose(win, dialog, timeoutMs = 12000) {
  let approved = false;
  let waiting = false;

  win.on('close', async event => {
    if (approved || win.isDestroyed() || win.webContents.isDestroyed()) return;
    event.preventDefault();
    if (waiting) return;
    waiting = true;
    let timer;
    let saved = false;
    try {
      saved = await Promise.race([
        win.webContents.executeJavaScript('window.VoxelEngine?.prepareClose?.() ?? true'),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }),
      ]) === true;
    } catch {
      // A renderer crash or an interrupted write must not be reported as a save.
    } finally {
      clearTimeout(timer);
    }
    if (win.isDestroyed()) return;
    if (!saved) {
      try {
        const result = await dialog.showMessageBox(win, {
          type: 'warning',
          title: '还有未确认的存档',
          message: '尚未确认所有改动都已保存。',
          detail: '建议先返回游戏，在暂停菜单中导出世界。现在退出可能丢失最近的改动。',
          buttons: ['返回游戏', '仍然退出'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        approved = result.response === 1;
      } catch {
        approved = false;
      }
    } else {
      approved = true;
    }
    waiting = false;
    if (approved && !win.isDestroyed()) win.close();
  });
}

module.exports = { protectClose };
