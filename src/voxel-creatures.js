// Articulated block models. The scene reuses one batch of shaded parts and
// one unlit batch for the lanterns, even when the whole herd is visible.
(function (global) {
  'use strict';

  const { MAX_MOBS } = global.VoxelMobs;
  const sides = [-1, 1];

  function create(THREE) {
    const group = new THREE.Group();
    group.name = 'creatures';
    const cube = new THREE.BoxGeometry(1, 1, 1);
    const colors = new Map();
    const rotation = new THREE.Euler();
    const local = new THREE.Matrix4();
    const [root, body, head, joint, tip] = Array.from({ length: 5 }, () => new THREE.Matrix4());

    function batch(material, slots, lit) {
      const mesh = new THREE.InstancedMesh(cube, material, slots);
      mesh.name = lit ? 'creature-bodies' : 'lantern-light';
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = lit;
      mesh.count = 0;
      mesh.visible = false;
      group.add(mesh);
      return { mesh, last: [], dirty: false };
    }
    const solid = batch(new THREE.MeshLambertMaterial(), MAX_MOBS * 40, true);
    const glow = batch(new THREE.MeshBasicMaterial(), MAX_MOBS * 5, false);

    function pose(out, parent, x, y, z, rx = 0, ry = 0, rz = 0) {
      out.makeRotationFromEuler(rotation.set(rx, ry, rz, 'YXZ'));
      out.setPosition(x, y, z);
      if (parent) out.premultiply(parent);
    }

    function part(parent, color, x, y, z, w, h, d, target = solid) {
      const index = target.mesh.count++;
      local.makeScale(w, h, d).setPosition(x, y, z).premultiply(parent);
      target.mesh.setMatrixAt(index, local);
      if (target.last[index] !== color) {
        if (!colors.has(color)) colors.set(color, new THREE.Color(color));
        target.mesh.setColorAt(index, colors.get(color));
        target.last[index] = color;
        target.dirty = true;
      }
    }

    // 栗背野猪。四蹄按走过的距离交替摆动，停下后耳尖和鼻子仍轻微活动。
    function boar(mob) {
      const { pace, age } = mob;
      const phase = mob.travel * 6.4;
      const step = Math.sin(phase) * pace;
      const swing = Math.cos(phase) * pace;
      const lift = step * step * 0.018;
      pose(body, root, 0, 0.5 + lift, 0.045, 0.018 * Math.sin(age * 2.1), 0, step * 0.026);
      part(body, 0x9a5131, 0, 0, 0, 0.68, 0.44, 0.9);
      part(body, 0xb9683b, 0, 0.183, -0.05, 0.59, 0.18, 0.72);
      part(body, 0x57302a, 0, 0.27, -0.16, 0.18, 0.09, 0.54);
      part(body, 0x6f392b, 0, 0.235, 0.18, 0.16, 0.075, 0.2);
      for (const side of sides) {
        for (let i = 0; i < 3; i++) {
          part(body, i === 1 ? 0xe2a052 : 0xf1bf74, side * 0.34, 0.104 - i * 0.027,
            -0.21 + i * 0.223, 0.026, 0.104, 0.134);
        }
        for (const end of sides) {
          const diagonal = side * end;
          const angle = step * diagonal * 0.72;
          const hoofLift = Math.max(0, swing * diagonal) * 0.076;
          const hip = 0.136 + 0.209 * Math.cos(angle) + hoofLift;
          pose(joint, root, side * 0.212, hip, 0.05 + end * 0.267, angle);
          part(joint, 0x7d3f2c, 0, -0.102, 0, 0.17, 0.237, 0.17);
          pose(tip, joint, 0, -0.209, 0, -angle);
          part(tip, 0x482832, 0, -0.068, -0.012, 0.146, 0.136, 0.18);
        }
      }
      pose(joint, body, 0, 0.086, 0.43, 0.69, Math.sin(age * 4) * 0.58);
      part(joint, 0x5e302a, 0, 0.098, 0, 0.062, 0.22, 0.055);
      part(joint, 0x3e2424, 0, 0.199, 0.024, 0.09, 0.085, 0.088);

      const sniff = Math.sin(age * 2.5) * 0.064 - lift * 2;
      pose(head, body, 0, 0.012, -0.39, sniff, Math.sin(age * 1.18) * 0.086);
      part(head, 0x864328, 0, 0.035, -0.116, 0.555, 0.395, 0.423);
      part(head, 0x69332a, 0, -0.055, -0.35, 0.342, 0.2, 0.154);
      part(head, 0xdc8865, 0, -0.046, -0.445, 0.296, 0.143, 0.052);
      for (const side of sides) {
        part(head, 0x4c2626, side * 0.074, -0.042, -0.474, 0.044, 0.064, 0.012);
        part(head, 0x181726, side * 0.18, 0.072, -0.332, 0.079, 0.088, 0.026);
        part(head, 0xffdf9d, side * 0.17, 0.094, -0.348, 0.026, 0.029, 0.009);
        part(head, 0xc3723b, side * 0.183, 0.141, -0.343, 0.147, 0.045, 0.064);
        pose(joint, head, side * 0.181, 0.195, -0.096,
          0.12 + 0.1 * Math.sin(age * 4 + side), 0, -side * 0.35);
        part(joint, 0x653027, 0, 0.074, 0, 0.121, 0.166, 0.078);
        part(joint, 0xe58c62, 0, 0.074, -0.041, 0.069, 0.091, 0.02);
        pose(joint, head, side * 0.171, -0.115, -0.37, -0.25, 0, -side * 0.44);
        part(joint, 0xffe6b4, 0, 0.075, 0, 0.054, 0.17, 0.07);
      }
    }

    // 苔灯守卫。内部沿用 zombie 类型。身体由石节承托，灯罩随步伐摆动。
    function keeper(mob) {
      const { pace, age } = mob;
      const phase = mob.travel * 4.5;
      const stride = Math.sin(phase) * pace;
      const step = Math.cos(phase) * pace;
      const pulse = Math.sin(age * 2.7);
      const swing = Math.max(0, mob.attackCooldown - 0.62) / 0.38;
      const lift = stride * stride * 0.04;
      pose(body, root, 0, 0.83 + lift, 0, -0.07 - swing * 0.17, 0, stride * 0.04);
      part(body, 0x404f60, 0, -0.165, 0.02, 0.43, 0.31, 0.34);
      part(body, 0x697982, 0, 0.081, 0, 0.55, 0.37, 0.39);
      part(body, 0x334657, 0, 0.075, -0.201, 0.28, 0.26, 0.047);
      part(body, 0xff9e36, 0, 0.07, -0.235, 0.126, 0.151, 0.035, glow);
      part(body, 0x89aa55, 0, 0.257, 0, 0.62, 0.084, 0.446);
      for (const side of sides) {
        // Swing one knee while keeping the opposite sole level on the ground.
        const liftFoot = Math.max(0, side * step);
        const angle = side * stride * 0.5 + liftFoot * 0.24;
        const knee = -0.58 * liftFoot;
        const hip = 0.27 * Math.cos(angle) + 0.16 * Math.cos(angle + knee) + 0.13 + 0.12 * liftFoot;
        pose(joint, root, side * 0.139, hip, 0, angle);
        part(joint, 0x4d5c6e, 0, -0.14, 0, 0.18, 0.3, 0.205);
        pose(tip, joint, 0, -0.27, 0, knee);
        part(tip, 0x61717c, 0, -0.09, 0, 0.212, 0.19, 0.222);
        pose(joint, tip, 0, -0.16, 0, -angle - knee);
        part(joint, 0x30404c, 0, -0.065, -0.054, 0.24, 0.13, 0.33);

        pose(joint, body, side * 0.33, 0.192, 0, -side * stride * 0.45 + swing * 1.24, 0, side * 0.084);
        part(joint, 0x75888a, 0, -0.073, 0, 0.186, 0.22, 0.23);
        part(joint, 0x485a63, 0, -0.25, 0, 0.14, 0.185, 0.174);
        part(joint, 0x647581, 0, -0.405, -0.038, 0.213, 0.244, 0.257);
        part(joint, 0xadc36c, 0, -0.334, -0.038, 0.224, 0.051, 0.269);
      }
      pose(head, body, 0, 0.515 + pulse * 0.022, -0.034, 0.06, 0.065 * Math.sin(age * 1.2));
      part(head, 0x263a46, 0, 0, 0, 0.412, 0.351, 0.367);
      part(head, 0xab7343, 0, -0.164, 0, 0.512, 0.075, 0.485);
      part(head, 0xffb238, 0, 0, -0.189, 0.33, 0.214, 0.024, glow);
      part(head, 0xfff6bf, 0, 0.004, -0.207, 0.105, 0.198, 0.019, glow);
      for (const side of sides) {
        part(head, 0xffbd42, side * 0.209, 0, 0, 0.025, 0.166, 0.237, glow);
        part(head, 0x654c39, side * 0.207, 0, -0.182, 0.05, 0.336, 0.061);
      }
      part(head, 0x3d5f53, 0, 0.174, 0, 0.66, 0.086, 0.567);
      part(head, 0x6f9a51, -0.02, 0.25, 0, 0.502, 0.086, 0.448);
      part(head, 0xa8bf5e, -0.047, 0.31, 0.031, 0.35, 0.07, 0.295);
      pose(joint, head, -0.057, 0.32, 0, 0, 0, -0.44 + pulse * 0.125);
      part(joint, 0x7ba744, 0, 0.069, 0, 0.041, 0.171, 0.04);
      part(joint, 0xb6da74, 0.064, 0.146, 0, 0.172, 0.059, 0.092);
    }

    function update(mobs) {
      solid.mesh.count = glow.mesh.count = 0;
      let visible = 0;
      for (const mob of mobs) {
        if (!mob.alive) continue;
        if (visible++ === MAX_MOBS) break;
        pose(root, null, mob.pos.x, mob.pos.y, mob.pos.z, 0, mob.yaw);
        if (mob.type === 'pig') boar(mob);
        else keeper(mob);
      }
      for (const target of [solid, glow]) {
        target.mesh.visible = target.mesh.count > 0;
        if (target.mesh.visible) target.mesh.instanceMatrix.needsUpdate = true;
        if (target.dirty) target.mesh.instanceColor.needsUpdate = true;
        target.dirty = false;
      }
    }

    function dispose() {
      cube.dispose();
      for (const { mesh } of [solid, glow]) {
        mesh.material.dispose();
        mesh.dispose();
      }
      group.clear();
    }
    return { group, update, dispose };
  }
  global.VoxelCreatures = { create };
})(window);
