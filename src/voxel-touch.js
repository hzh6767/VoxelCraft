// Virtual stick, view drag and independent holds for touch-enabled screens.
(function (global) {
  'use strict';

  function stick(dx, dy, radius) {
    const length = Math.hypot(dx, dy);
    const scale = length ? Math.min(1, radius / length) : 1;
    const active = length > radius * 0.18;
    const threshold = Math.sin(Math.PI / 8) * length;
    return {
      x: dx * scale, y: dy * scale,
      forward: active && dy < -threshold,
      back: active && dy > threshold,
      left: active && dx < -threshold,
      right: active && dx > threshold,
      sprint: length >= radius * 0.9,
    };
  }

  function mount({ canvas, movement, look, mine, action }) {
    const pad = document.getElementById('touch-tools');
    const base = document.getElementById('touch-stick');
    const knob = base.firstElementChild;
    const holds = new Set();
    const down = pad.querySelector('[data-press="sneak"]');
    const up = pad.querySelector('[data-press="jump"]');
    const flight = pad.querySelector('[data-tool="fly"]');

    function capture(element, onStart, onMove, onEnd) {
      let pointer = null;
      function finish(event) {
        if (pointer === null || (event && pointer !== event.pointerId)) return;
        const id = pointer;
        pointer = null;
        if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
        holds.delete(finish);
        onEnd();
      }
      element.addEventListener('pointerdown', e => {
        if (pad.hidden || pointer !== null || e.button !== 0) return;
        e.preventDefault();
        pointer = e.pointerId;
        element.setPointerCapture(pointer);
        holds.add(finish);
        onStart(e);
      });
      if (onMove) element.addEventListener('pointermove', e => {
        if (pointer === e.pointerId) onMove(e);
      });
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        element.addEventListener(type, finish);
      }
    }

    function setStick(e) {
      const box = base.getBoundingClientRect();
      const position = stick(e ? e.clientX - box.left - box.width / 2 : 0,
        e ? e.clientY - box.top - box.height / 2 : 0, box.width * 0.35);
      for (const key of ['forward', 'back', 'left', 'right', 'sprint']) {
        movement.set('touch-' + key, position[key]);
      }
      knob.style.transform = 'translate(' + position.x + 'px,' + position.y + 'px)';
      base.classList.toggle('fast', position.sprint);
    }
    capture(base, setStick, setStick, () => setStick(null));
    let lastX, lastY;
    function remember(e) { lastX = e.clientX; lastY = e.clientY; }
    capture(canvas, remember, e => {
      look(e.clientX - lastX, e.clientY - lastY);
      remember(e);
    }, () => {});

    for (const button of pad.querySelectorAll('[data-press]')) {
      const name = button.dataset.press;
      function press(held) {
        button.classList.toggle('held', held);
        if (name === 'mine') mine(held);
        else movement.set('touch-' + name, held);
      }
      capture(button, () => press(true), null, () => press(false));
    }
    pad.addEventListener('click', e => {
      const tool = e.target.closest('[data-tool]')?.dataset.tool;
      if (!pad.hidden && tool) action(tool);
    });

    function release() {
      for (const end of holds) end();
    }
    function show(active) {
      if (!active) release();
      pad.hidden = !active;
      document.body.classList.toggle('touch-play', active);
    }
    function update(player) {
      if (pad.hidden) return;
      const flying = String(player.flying);
      if (flight.getAttribute('aria-pressed') !== flying) flight.setAttribute('aria-pressed', flying);
      const above = player.flying || player.inWater ? '上升' : '跳跃';
      const below = player.flying || player.inWater ? '下降' : '潜行';
      if (up.textContent !== above) up.textContent = above;
      if (down.textContent !== below) down.textContent = below;
    }
    return { show, active: () => !pad.hidden, release, update };
  }

  global.VoxelTouch = { mount, stick };
})(window);
