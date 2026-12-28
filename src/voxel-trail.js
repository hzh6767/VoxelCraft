// 每个世界独立保存地点。坐标精确到玩家脚下的位置，地图朝北（-Z）向上。
(function (global) {
  'use strict';

  const LIMIT = 24;
  const NAME_LENGTH = 24;
  const compass = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  const tau = 2 * Math.PI;

  function validPosition(pos) {
    return Array.isArray(pos) && pos.length === 3 && Number.isFinite(pos[0]) &&
      Number.isFinite(pos[1]) && Number.isFinite(pos[2]) &&
      Math.abs(pos[0]) < 2 ** 31 && Math.abs(pos[2]) < 2 ** 31 && pos[1] >= -10 && pos[1] <= 1e6;
  }

  function nameOf(value) {
    if (typeof value !== 'string' || !/[^\s\p{Cf}]/u.test(value) ||
        /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(value)) {
      throw new Error('请填写可见的地点名。');
    }
    const name = value.trim();
    if (name.length > NAME_LENGTH * 2 || [...name].length > NAME_LENGTH) {
      throw new Error('地点名最多 ' + NAME_LENGTH + ' 个字符。');
    }
    return name;
  }

  function point(name, pos) {
    if (!validPosition(pos)) throw new Error('地点坐标无效。');
    return { name: nameOf(name), pos: pos.slice() };
  }

  function checkIndex(index, length, min = 0) {
    if (!Number.isInteger(index) || index < min || index >= length) {
      throw new Error('地点序号无效。');
    }
  }

  function normalize(value) {
    if (!Array.isArray(value?.points) || value.points.length > LIMIT) {
      throw new Error('地点簿无效。');
    }
    checkIndex(value.target, value.points.length, -1);
    const points = Array.from(value.points, item => point(item?.name, item?.pos));
    return { points, target: value.target };
  }

  class Book {
    constructor() { this.load(); }
    load(data = { points: [], target: -1 }) {
      const copy = normalize(data);
      this.points = copy.points;
      this.target = copy.target;
    }
    snapshot() {
      return this.points.length ? normalize(this) : undefined;
    }
    add(name, pos) {
      if (this.points.length >= LIMIT) throw new Error('地点簿已满，请先移除一个地点。');
      this.points.push(point(name, pos));
      return this.points.length - 1;
    }
    rename(index, name) {
      checkIndex(index, this.points.length);
      this.points[index].name = nameOf(name);
    }
    remove(index) {
      checkIndex(index, this.points.length);
      this.points.splice(index, 1);
      if (this.target === index) this.target = -1;
      else if (this.target > index) this.target--;
    }
    track(index) {
      checkIndex(index, this.points.length, -1);
      this.target = index;
    }
  }

  // Camera forward is (-sin(yaw), -cos(yaw)) in the horizontal XZ plane.
  // Positive turns point right on the HUD. Report height separately when stacked.
  function guide(player, destination) {
    const dx = destination.pos[0] - player.pos.x;
    const dy = destination.pos[1] - player.pos.y;
    const dz = destination.pos[2] - player.pos.z;
    const horizontal = Math.hypot(dx, dz);
    const distance = Math.hypot(horizontal, dy);
    const bearing = Math.atan2(dx, -dz);
    const angle = bearing + player.yaw % tau;
    return {
      distance, horizontal, dy,
      arrived: distance < 1,
      direction: horizontal < 0.5 ? '' : compass[(Math.round(bearing * 4 / Math.PI) + 8) % 8],
      turn: Math.atan2(Math.sin(angle), Math.cos(angle)),
    };
  }

  // Auto-fit all points to a player-centred radar with three equally spaced rings.
  function mapScale(player, points) {
    let radius = 12;
    for (const p of points) radius = Math.max(radius, guide(player, p).horizontal);
    const base = 10 ** Math.floor(Math.log10(radius / 3));
    const unit = [1, 2, 5, 10].find(n => 3 * n * base >= radius);
    return 3 * unit * base;
  }

  // Keep the actual coordinate for the pin. Nearby numbers move onto a short
  // leader line so places on different floors can still be selected separately.
  function layout(player, points) {
    const reach = mapScale(player, points);
    const radius = 119;
    const markers = [];
    function available(x, y) {
      const r = Math.hypot(x, y);
      return r >= 23 && r <= radius + 3 &&
        markers.every(m => Math.hypot(m.x - x, m.y - y) >= 23);
    }
    for (const point of points) {
      const px = (point.pos[0] - player.pos.x) * radius / reach;
      const py = (point.pos[2] - player.pos.z) * radius / reach;
      let x = px, y = py;
      if (!available(x, y)) {
        // A fixed lattice always has free slots within this chart at LIMIT.
        let nearest = Infinity;
        for (let i = -5; i <= 5; i++) {
          for (let j = -6; j <= 6; j++) {
            const u = (i + (j % 2) * 0.5) * 23, v = j * 20;
            const d = Math.hypot(u - px, v - py);
            if (d < nearest && available(u, v)) {
              x = u; y = v;
              nearest = d;
            }
          }
        }
      }
      markers.push({ px, py, x, y });
    }
    return { radius, reach, markers };
  }

  global.VoxelTrail = { Book, LIMIT, NAME_LENGTH, validPosition, normalize, guide, mapScale, layout };
})(window);
