// Keyboard state is independent of the renderer. Releasing one alias must
// leave an action active while its other physical key is still held.
(function (global) {
  'use strict';

  const bindings = {
    forward: ['KeyW', 'ArrowUp'], back: ['KeyS', 'ArrowDown'],
    left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
    jump: ['Space'], sneak: ['ShiftLeft', 'ShiftRight'], sprint: ['KeyR'],
  };
  const actions = new Map();
  for (const [action, codes] of Object.entries(bindings)) {
    codes.push('touch-' + action);
    for (const code of codes) actions.set(code, action);
  }

  function create() {
    const held = new Set();
    const input = {};
    function clear() {
      held.clear();
      for (const key of Object.keys(bindings)) input[key] = 0;
    }
    function set(code, down) {
      const action = actions.get(code);
      if (!action) return false;
      if (down) held.add(code);
      else held.delete(code);
      input[action] = Number(bindings[action].some(key => held.has(key)));
      return true;
    }
    clear();
    return { input, clear, set };
  }

  global.VoxelControls = { create };
})(window);
