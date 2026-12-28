// Near-to-far terrain streaming. Ensure that meshing always sees neighboring
// blocks, including corner samples for ambient occlusion, without drawing a
// second ring of geometry outside the requested view.
(function (global) {
  'use strict';

  function create(world, rebuild, radius, now = () => performance.now()) {
    const order = [];
    for (let x = -radius; x <= radius; x++) {
      for (let z = -radius; z <= radius; z++) {
        order.push({ x, z, ring: Math.max(Math.abs(x), Math.abs(z)) });
      }
    }
    order.sort((a, b) => a.ring - b.ring || (a.x * a.x + a.z * a.z) - (b.x * b.x + b.z * b.z));

    function surrounding(cx, cz, ready) {
      for (let x = cx - 1; x <= cx + 1; x++) {
        for (let z = cz - 1; z <= cz + 1; z++) {
          const c = world.chunk(x, z);
          if (ready && c?.ready) ready.push(c.ready);
        }
      }
    }

    function prepare(cx, cz) {
      const ready = [];
      surrounding(cx, cz, ready);
      return Promise.all(ready);
    }

    function draw(cx, cz, playing) {
      const end = playing ? now() + 6 : Infinity;
      let built = 0;
      for (const offset of order) {
        if (!playing && offset.ring > 1) break;
        const c = world.chunk(cx + offset.x, cz + offset.z);
        if (!c?.dirty) continue;
        surrounding(c.cx, c.cz);
        rebuild(c);
        built++;
        if (playing && (built >= 4 || now() >= end)) break;
      }
      return built;
    }

    return { draw, prepare };
  }

  global.VoxelStream = { create };
})(window);
