// VoxelCraft — 玩家控制器 + AABB 物理
// 挂在 window.VoxelPlayer 上。纯逻辑，不涉及渲染和输入监听。
(function (global) {
  'use strict';

  const BLK = global.VoxelBlocks || { isSolid: (id) => id !== 0 && id !== 15, ID: { WATER: 15 } };
  const WATER = BLK.ID.WATER;
  const EPS = 1e-8;
  const MAX_STEP = 1 / 120;

  class Player {
    constructor() {
      this.pos = new (global.THREE ? global.THREE.Vector3 : Object)();
      this.pos.x = 8; this.pos.y = 70; this.pos.z = 8;

      this.vel = new (global.THREE ? global.THREE.Vector3 : Object)();
      this.vel.x = 0; this.vel.y = 0; this.vel.z = 0;

      this.yaw = 0;
      this.pitch = 0;
      this.onGround = false;
      this.flying = false;
      this.sneaking = false;
      this.inWater = false;
      this.health = 20;
      this.air = 20;

      this.WIDTH = 0.3;   // 半宽
      this.HEIGHT = 1.8;
      this.EYE = 1.62;

      // null = "还没记录本段坠落的起点"。绝不能预设成出生高度：
      // engine 构造完玩家后会把 pos 挪到地表（约 60 格），而 70 这个陈旧值
      // 会让玩家开局第一次落地就被判成从 70 格摔下，白掉 7 点血。
      this.fallApex = null;
    }

    update(dt, input, world) {
      if (!Number.isFinite(dt) || dt <= 0) return;
      // 按秒积分，小步检测碰撞。高刷新率时不积攒位移，低帧率时不跨过薄层水面。
      const elapsed = Math.min(dt, 0.1);
      const steps = Math.ceil(elapsed / MAX_STEP);
      this._steppedThisFrame = false;
      for (let i = 0; i < steps; i++) this.advance(elapsed / steps, input, world);
    }

    advance(dt, input, world) {
      const GRAVITY = 32;
      const JUMP_VEL = 8.6;
      const WALK = 4.3;
      const SPRINT = 5.6;
      const SNEAK = 1.3;
      const FLY_H = 10.9;
      const FLY_V = 7;
      const TERMINAL = -60;

      // 检测是否在水中
      this.inWater = false;
      for (let dy = 0; dy < this.HEIGHT; dy += 0.5) {
        const id = world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y + dy), Math.floor(this.pos.z));
        if (id === WATER) {
          this.inWater = true;
          break;
        }
      }

      // 输入方向
      const fwd = (input.forward || 0) - (input.back || 0);
      const side = (input.right || 0) - (input.left || 0);

      const jump = Boolean(input.jump);
      this.sneaking = Boolean(input.sneak && !this.flying && !this.inWater);
      let speed, vertical;
      if (this.flying) {
        speed = input.sprint ? 21 : FLY_H;
        this.vel.y = (Number(jump) - Number(Boolean(input.sneak))) * FLY_V;
        vertical = this.vel.y * dt;
        this.onGround = false;
      } else if (this.inWater) {
        speed = (input.sprint ? SPRINT : WALK) * 0.5;
        // dv/dt = 6 (target - v)，位移使用同一条曲线的积分。
        // 每帧固定乘阻力会让高刷屏上的上浮速度趋近零。
        const target = jump ? 2.6 : (input.sneak ? -4.5 : -2);
        const velocity = Math.max(-8, Math.min(8, this.vel.y));
        const response = -Math.expm1(-6 * dt);
        vertical = target * dt + (velocity - target) * response / 6;
        this.vel.y = velocity + (target - velocity) * response;
      } else {
        speed = this.sneaking ? SNEAK : (input.sprint ? SPRINT : WALK);
        if (this.fallApex === null || this.onGround) this.fallApex = this.pos.y;
        if (jump && this.onGround) this.vel.y = JUMP_VEL;
        const velocity = this.vel.y;
        const falling = Math.max(0, Math.min(dt, (velocity - TERMINAL) / GRAVITY));
        vertical = velocity * falling - 0.5 * GRAVITY * falling * falling + TERMINAL * (dt - falling);
        this.vel.y = Math.max(TERMINAL, velocity - GRAVITY * dt);
        if (velocity > 0 && this.vel.y <= 0)
          this.fallApex = Math.max(this.fallApex, this.pos.y + velocity * velocity / (2 * GRAVITY));
      }

      // 运动方向
      const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
      const fx = -sin, fz = -cos;
      const rx = cos, rz = -sin;

      let mx = fx * fwd + rx * side;
      let mz = fz * fwd + rz * side;
      const len = Math.hypot(mx, mz) || 1;
      mx = (mx / len) * speed;
      mz = (mz / len) * speed;

      // 应用横向速度
      this.vel.x = mx;
      this.vel.z = mz;

      this.moveAxis('y', vertical, world);
      this.moveAxis('x', this.vel.x * dt, world);
      this.moveAxis('z', this.vel.z * dt, world);

      // 掉落伤害
      if (!this.flying && !this.inWater) {
        if (this.fallApex === null) this.fallApex = this.pos.y;
        if (this.vel.y > 0) this.fallApex = Math.max(this.fallApex, this.pos.y);
        if (this.onGround) {
          const damage = Math.max(0, Math.floor(this.fallApex - this.pos.y - 3 + EPS));
          this.health = Math.max(0, this.health - damage);
          this.fallApex = this.pos.y;
        }
      } else {
        this.fallApex = this.pos.y;
      }

      // 掉出世界
      if (this.pos.y < -10) {
        this.pos.y = 100;
        this.fallApex = this.pos.y;
        this.vel.y = 0;
      }
    }

    moveAxis(axis, amount, world) {
      if (Math.abs(amount) < EPS) return;
      if (axis === 'y') this.onGround = false;

      const step = amount > 0 ? 0.05 : -0.05;
      let remaining = amount;

      while (Math.abs(remaining) > EPS) {
        const move = Math.abs(remaining) < Math.abs(step) ? remaining : step;
        this.pos[axis] += move;

        if (this.collides(world)) {
          this.pos[axis] -= move;

          // 自动上台阶。四个条件缺一不可：
          //   1. 横向移动、人确实站在实地上 —— 少了这条，坠落时每帧都会往上蹭一格，
          //      贴着墙往下掉反而会爬到墙顶，表现为"瞬移上去很多格"。
          //   2. 每帧只上 1 次（_steppedThisFrame），否则 x 和 z 两轴会各上 1 格。
          //   3. 抬升高度固定为脚下格的顶面 + 1，也就是只上得去 1 格。
          //   4. 抬升之后必须真的能往前挪出去 —— 这条最关键：少了它，
          //      人物贴在任何高度的墙面上都会逐帧各升 1 格（60 格/秒），
          //      看起来就是瞬移爬到墙顶。有了它，2 格及更高的墙在抬升后依然撞墙，
          //      整个上台阶动作被否决；只有真正的 1 格台阶能过。
          if (axis !== 'y' && !this.flying && this.onGround && !this._steppedThisFrame) {
            const oldY = this.pos.y;
            this.pos.y = Math.floor(this.pos.y + 1e-3) + 1;
            if (!this.collides(world)) {
              this.pos[axis] += move;                  // 补上刚被回退的横向位移
              if (!this.collides(world)) {
                this._steppedThisFrame = true;
                remaining -= move;                     // 正常消耗掉这一步，继续往前走
                continue;
              }
              this.pos[axis] -= move;
            }
            this.pos.y = oldY;
          }

          // 贴合实际接触面，避免停在离地面 0.05 格的空中。
          const extent = axis === 'y' ? (move < 0 ? 0 : this.HEIGHT) : this.WIDTH;
          const face = move < 0
            ? Math.floor(this.pos[axis] - extent + EPS) + extent
            : Math.ceil(this.pos[axis] + extent - EPS) - extent;
          if (Math.abs(face - this.pos[axis]) <= Math.abs(move) + EPS) this.pos[axis] = face;
          if (axis === 'y') this.onGround = move < 0;
          this.vel[axis] = 0;
          break;
        }
        if (axis !== 'y' && this.sneaking && this.onGround && !this.supported(world)) {
          this.pos[axis] -= move;
          this.vel[axis] = 0;
          break;
        }
        remaining -= move;
      }
    }

    supported(world) {
      const y = Math.floor(this.pos.y - 1e-5);
      const radius = this.WIDTH - EPS;
      for (const x of [this.pos.x - radius, this.pos.x + radius]) {
        for (const z of [this.pos.z - radius, this.pos.z + radius]) {
          if (BLK.isSolid(world.getBlock(Math.floor(x), y, Math.floor(z)))) return true;
        }
      }
      return false;
    }

    collides(world) {
      const W = this.WIDTH, H = this.HEIGHT;
      const x = this.pos.x, y = this.pos.y, z = this.pos.z;

      const x0 = Math.floor(x - W + EPS), x1 = Math.floor(x + W - EPS);
      const y0 = Math.floor(y + EPS), y1 = Math.floor(y + H - EPS);
      const z0 = Math.floor(z - W + EPS), z1 = Math.floor(z + W - EPS);

      for (let bx = x0; bx <= x1; bx++) {
        for (let by = y0; by <= y1; by++) {
          for (let bz = z0; bz <= z1; bz++) {
            const id = world.getBlock(bx, by, bz);
            if (BLK.isSolid(id)) return true;
          }
        }
      }
      return false;
    }

    getEyePosition() {
      if (global.THREE && global.THREE.Vector3) {
        return new global.THREE.Vector3(this.pos.x, this.pos.y + this.EYE, this.pos.z);
      }
      return { x: this.pos.x, y: this.pos.y + this.EYE, z: this.pos.z };
    }

    getForward() {
      const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
      const cosPitch = Math.cos(this.pitch), sinPitch = Math.sin(this.pitch);
      if (global.THREE && global.THREE.Vector3) {
        return new global.THREE.Vector3(-sin * cosPitch, sinPitch, -cos * cosPitch);
      }
      return { x: -sin * cosPitch, y: sinPitch, z: -cos * cosPitch };
    }
  }

  global.VoxelPlayer = { Player };
})(window);
