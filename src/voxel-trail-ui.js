// 地点簿只在暂停时画地图，游戏内仅更新方向指针和距离。
(function (global) {
  'use strict';

  const { LIMIT, NAME_LENGTH, guide, layout } = global.VoxelTrail;
  const el = id => document.getElementById('trail-' + id);
  const coords = pos => pos.map(n => Math.floor(n)).join(' / ');
  const units = n => (n < 10 ? n.toFixed(1) : Math.round(n)) + ' 格';

  function describe(g) {
    if (g.arrived) return '已到达';
    if (!g.direction) return (g.dy > 0 ? '上方 ' : '下方 ') + units(Math.abs(g.dy));
    const altitude = Math.abs(g.dy) < 1 ? '' :
      (g.dy > 0 ? '上方 ' : '下方 ') + units(Math.abs(g.dy));
    return [g.direction, units(g.distance), altitude].filter(Boolean).join(' · ');
  }

  function drawMap(player, book) {
    const canvas = el('map');
    const ctx = canvas.getContext('2d');
    const { reach, radius, markers } = layout(player, book.points);
    const here = player.pos;
    const selected = markers[book.target];
    function line(x, y, x2, y2) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    function circle(x, y, size, color) {
      ctx.beginPath();
      ctx.arc(x, y, size, 0, Math.PI * 2);
      if (color) { ctx.fillStyle = color; ctx.fill(); }
      ctx.stroke();
    }
    function label(text, x, y, color) {
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
    }
    function marker(point, index) {
      const active = point === selected;
      const { x, y } = point;
      ctx.strokeStyle = active ? '#fff1c8' : '#90c6e0';
      ctx.lineWidth = 1.3;
      circle(x, y, active ? 11 : 9.5, active ? '#ffdb91' : '#22485a');
      label(index + 1, x, y + 0.4, active ? '#362812' : '#e1f7ff');
    }
    ctx.save();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(2, 2);
    ctx.translate(155, 155);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = '#365969';
    circle(0, 0, radius, '#0b2130');
    for (let i = 1; i < 3; i++) circle(0, 0, radius * i / 3);
    ctx.setLineDash([3, 5]);
    line(0, -radius, 0, radius);
    line(-radius, 0, radius, 0);
    ctx.setLineDash([]);
    ctx.font = 'bold 14px system-ui';
    label('北', 0, -141, '#ffdf99');
    label('东', 141, 0, '#a6cedf');
    label('南', 0, 141, '#a6cedf');
    label('西', -141, 0, '#a6cedf');
    for (const mark of markers) {
      if (mark.px === mark.x && mark.py === mark.y) continue;
      ctx.strokeStyle = mark === selected ? '#ffdb91' : '#6f9bb4';
      line(mark.px, mark.py, mark.x, mark.y);
      circle(mark.px, mark.py, 2.5, ctx.strokeStyle);
    }
    if (selected) {
      ctx.strokeStyle = '#ffd88b';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 4]);
      line(0, 0, selected.px, selected.py);
      ctx.setLineDash([]);
    }
    ctx.save();
    ctx.rotate(-player.yaw);
    ctx.fillStyle = '#80f6bd22';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 48, -2.06, -1.08);
    ctx.fill();
    ctx.restore();
    ctx.font = 'bold 11.5px system-ui';
    markers.forEach((point, i) => { if (point !== selected) marker(point, i); });
    if (selected) marker(selected, book.target);
    ctx.rotate(-player.yaw);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#143245';
    ctx.fillStyle = '#9cf5c5';
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 5);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    el('current').textContent = '你在 ' + coords([here.x, here.y, here.z]);
    el('scale').textContent = '每圈 ' + reach / 3 + ' 格 · 绿色箭头为朝向';
    return markers;
  }

  function mount({ book, player, save, saveNow, resume }) {
    const dialog = el('dialog');
    const field = el('name');
    const list = el('list');
    const hud = el('hud');
    const hint = '最多 ' + LIMIT + ' 个地点，每个名称最多 ' + NAME_LENGTH + ' 个字符。';
    let renaming = -1;
    let confirming = -1;
    let lastGuide = 0;
    let markers = [];

    function notice(message = hint, warning = false) {
      el('status').textContent = message;
      el('status').dataset.warning = String(warning);
    }

    function persist(message) {
      notice(message);
      if (!save.isPersistent()) notice(message + ' 请在退出前导出世界。', true);
      saveNow().then(ok => {
        if (!ok && dialog.open) notice('未能保存到本机，请在退出前导出世界。', true);
      });
    }

    function edit(index = -1) {
      renaming = index;
      const change = index >= 0;
      field.value = change ? book.points[index].name : '';
      el('submit').textContent = change ? '保存名称' : '标记这里';
      el('cancel').hidden = !change;
      field.disabled = el('submit').disabled = !change && book.points.length >= LIMIT;
    }

    function node(tag, text, cls) {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text !== '') n.textContent = text;
      return n;
    }

    function render() {
      markers = drawMap(player, book);
      el('count').textContent = book.points.length + ' / ' + LIMIT;
      list.replaceChildren();
      if (!book.points.length) {
        const empty = node('p', '');
        empty.id = 'trail-empty';
        empty.append(node('strong', '从这里开始'), '标记营地、矿洞或山顶，选中指引就能找到回来的方向。');
        list.append(empty);
      }
      book.points.forEach((p, i) => {
        const tracking = book.target === i;
        const row = node('div', '', tracking ? 'trail-entry active' : 'trail-entry');
        const details = node('div', '', 'text');
        details.append(node('bdi', p.name), node('small', coords(p.pos)), node('small', describe(guide(player, p))));
        row.append(node('span', i + 1, 'num'), details);
        function action(label, key, style) {
          const button = node('button', label, style);
          button.type = 'button';
          button.dataset.action = key;
          button.setAttribute('aria-label', label + ' · ' + p.name);
          row.append(button);
        }
        if (i === confirming) {
          action('确认移除', 'confirm', 'confirm');
          action('取消', 'keep');
        } else {
          action(tracking ? '停止' : '指引', 'track', 'track');
          action('改名', 'rename', 'more');
          action('移除', 'remove', 'more remove');
        }
        list.append(row);
      });
    }

    function focusAt(index, key) {
      const row = list.children[index];
      const button = row?.querySelector('[data-action="' + key + '"]');
      (button || el('close')).focus();
    }

    const map = el('map');
    function markerAt(event) {
      const rect = map.getBoundingClientRect();
      const x = (event.clientX - rect.left) * 310 / rect.width - 155;
      const y = (event.clientY - rect.top) * 310 / rect.height - 155;
      return markers.findIndex(m => Math.hypot(x - m.x, y - m.y) <= 11.5);
    }
    map.addEventListener('pointermove', e => {
      const i = markerAt(e);
      map.style.cursor = i < 0 ? '' : 'pointer';
      map.title = i < 0 ? '' : book.points[i].name;
    });
    map.addEventListener('click', e => {
      const index = markerAt(e);
      if (index < 0) return;
      if (confirming >= 0) {
        confirming = -1;
        render();
      }
      list.children[index].querySelector('[data-action="track"]').click();
    });
    function revealFocus() {
      const row = document.activeElement?.closest('.trail-entry');
      if (row) row.scrollIntoView({ block: 'nearest' });
    }
    global.addEventListener('resize', revealFocus);
    list.addEventListener('focusin', revealFocus);

    function open() {
      if (dialog.open) return;
      if (document.pointerLockElement) document.exitPointerLock();
      confirming = -1;
      edit();
      render();
      notice(field.disabled ? '地点簿已满，请先移除一个地点。' : hint);
      dialog.showModal();
      if (book.target >= 0) focusAt(book.target, 'track');
      else if (!field.disabled) field.focus();
    }

    el('close').addEventListener('click', () => dialog.close());
    el('play').addEventListener('click', () => { dialog.close(); resume(); });
    el('cancel').addEventListener('click', () => {
      const i = renaming;
      edit();
      notice();
      focusAt(i, 'rename');
    });
    el('form').addEventListener('submit', e => {
      e.preventDefault();
      if (e.isComposing) return;
      let i = renaming;
      try {
        if (i >= 0) {
          book.rename(i, field.value);
          persist('已修改地点名。');
        } else {
          const { x, y, z } = player.pos;
          i = book.add(field.value, [x, y, z]);
          persist('已标记当前位置。');
        }
      } catch (err) {
        notice(err.message, true);
        field.focus();
        return;
      }
      confirming = -1;
      edit();
      render();
      focusAt(i, 'track');
    });

    list.addEventListener('click', e => {
      const button = e.target.closest('button[data-action]');
      if (!button) return;
      const row = button.closest('.trail-entry');
      const i = Array.prototype.indexOf.call(list.children, row);
      const action = button.dataset.action;
      confirming = -1;
      let focus = 'track';
      switch (action) {
        case 'rename':
          edit(i);
          notice('修改名称会保留原来的坐标。');
          render();
          field.select();
          return;
        case 'track':
          book.track(book.target === i ? -1 : i);
          persist(book.target < 0 ? '指引已停止。' : '已开启指引，继续游戏后可见。');
          break;
        case 'remove':
          confirming = i;
          focus = 'keep';
          notice('移除地点不会改变世界里的方块。');
          break;
        case 'keep':
          focus = 'remove';
          notice();
          break;
        case 'confirm':
          book.remove(i);
          if (renaming === i) edit();
          else if (renaming > i) renaming--;
          else if (field.disabled) edit();
          persist('已移除地点。');
          break;
      }
      render();
      if (book.points.length) focusAt(Math.min(i, book.points.length - 1), focus);
      else field.focus();
    });

    function update(playing) {
      const p = book.points[book.target];
      if (!playing || !p) { hud.hidden = true; return; }
      const g = guide(player, p);
      const arrow = el('arrow');
      const symbol = g.arrived ? '✓' : g.direction ? '↑' : g.dy > 0 ? '⇧' : '⇩';
      if (arrow.textContent !== symbol) arrow.textContent = symbol;
      arrow.style.transform = 'rotate(' + (g.direction && !g.arrived ? g.turn : 0) + 'rad)';
      const now = performance.now();
      if (hud.hidden || now - lastGuide >= 100) {
        el('destination').textContent = p.name;
        el('distance').textContent = describe(g);
        lastGuide = now;
      }
      hud.hidden = false;
    }

    return { open, update, visible: () => dialog.open };
  }
  global.VoxelTrailUI = { mount };
})(window);
