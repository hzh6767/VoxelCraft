// VoxelCraft — 生物 AI + 管理器
// 挂在 window.VoxelMobs 上。纯逻辑，引擎读取状态并渲染成方块。
(function (global) {
  'use strict';

  const BLK = global.VoxelBlocks || {
    isSolid: id => id !== 0 && id !== 15,
    ID: { STONE: 1, GRASS: 2, DIRT: 3, SNOW: 12, WATER: 15, SAND: 16, GRAVEL: 17, SNOW_GRASS: 18 },
  };
  const V3 = global.THREE && global.THREE.Vector3 ? global.THREE.Vector3 : class { constructor(x, y, z) { this.x = x || 0; this.y = y || 0; this.z = z || 0; } };

  const MAX_MOBS = 20;
  const TYPES = {
    pig: { passive: true, width: 0.9, height: 0.9, health: 10, speed: 2.0 },
    zombie: { hostile: true, width: 0.6, height: 1.8, health: 20, speed: 2.4, damage: 2, cooldown: 1.0, range: 1.6 },
  };

  // Use the actual loaded surface including edits, not a fixed altitude.
  const { STONE, GRASS, DIRT, SNOW, SAND, GRAVEL, SNOW_GRASS } = BLK.ID;
  const ground = new Set([STONE, GRASS, DIRT, SNOW, SAND, GRAVEL, SNOW_GRASS]);
  function surfaceY(world, x, z) {
    if (world.peek) {
      const chunk = world.peek(Math.floor(x / 16), Math.floor(z / 16));
      if (!chunk || chunk.reading) return null;
    }
    for (let y = 127; y >= 1; y--) {
      const id = world.getBlock(x, y, z);
      if (id === BLK.ID.WATER) return null;
      if (BLK.isSolid(id)) return ground.has(id) ? y + 1 : null;
    }
    return null;
  }

  class Mob {
    constructor(type, pos, random = Math.random) {
      this.type = type;
      const cfg = TYPES[type];
      this.pos = new V3(pos.x, pos.y, pos.z);
      this.vel = new V3();
      this.random = random;
      this.yaw = random() * Math.PI * 2;
      this.nextTurn = 3 + random() * 3;
      this.travel = 0;
      this.age = 0;
      this.pace = 0;
      this.health = cfg.health;
      this.alive = true;
      this.onGround = false;
      this.width = cfg.width;
      this.height = cfg.height;

      this.aiTimer = 0;
      this.attackCooldown = 0;
    }

    update(dt, world, player) {
      if (!this.alive) return;

      const cfg = TYPES[this.type];
      const GRAVITY = 32;
      const TERMINAL = -60;

      // 重力
      this.vel.y -= GRAVITY * dt;
      if (this.vel.y < TERMINAL) this.vel.y = TERMINAL;

      // AI
      this.aiTimer += dt;
      if (cfg.passive) {
        this.updatePassiveAI(dt, world);
      } else if (cfg.hostile) {
        this.updateHostileAI(dt, world, player);
      }

      const { x, z } = this.pos;
      this.moveAxis('y', this.vel.y * dt, world);
      this.moveAxis('x', this.vel.x * dt, world);
      this.moveAxis('z', this.vel.z * dt, world);

      const distance = Math.hypot(this.pos.x - x, this.pos.z - z);
      this.travel += distance;
      this.age += dt;
      const stride = dt > 0 ? Math.min(1, distance / (dt * cfg.speed)) : 0;
      this.pace += (stride - this.pace) * -Math.expm1(-12 * dt);
      if (this.pos.y < -10) this.alive = false;
    }

    updatePassiveAI(dt, world) {
      const cfg = TYPES[this.type];
      if (this.aiTimer >= this.nextTurn) {
        this.aiTimer = 0;
        this.nextTurn = 3 + this.random() * 3;
        this.yaw = this.random() * Math.PI * 2;
      }

      const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
      const x = Math.floor(this.pos.x - sin);
      const z = Math.floor(this.pos.z - cos);
      const y = Math.floor(this.pos.y);
      if (!BLK.isSolid(world.getBlock(x, y - 1, z)) || BLK.isSolid(world.getBlock(x, y, z))) {
        this.vel.x = this.vel.z = 0;
        this.yaw += Math.PI * 0.5;
      } else {
        this.vel.x = -sin * cfg.speed;
        this.vel.z = -cos * cfg.speed;
      }
    }

    updateHostileAI(dt, world, player) {
      const cfg = TYPES[this.type];
      this.attackCooldown -= dt;

      const dx = player.pos.x - this.pos.x;
      const dy = player.pos.y - this.pos.y;
      const dz = player.pos.z - this.pos.z;
      const dist = Math.hypot(dx, dy, dz);
      const distXZ = Math.hypot(dx, dz);

      if (dist < 24 && Math.abs(dy) < 6) {
        this.yaw = Math.atan2(-dx, -dz);
        if (dist < cfg.range) {
          this.vel.x = this.vel.z = 0;
          if (this.attackCooldown > 1e-8) return;
          const ray = global.VoxelRaycast?.raycast;
          const center = { x: this.pos.x, y: this.pos.y + 0.9, z: this.pos.z };
          // 参数 t = 1 对应玩家中心。中间有实心方块时不能隔墙造成伤害。
          if (!ray || ray(center, { x: dx, y: dy, z: dz }, 1, world, false)) return;
          player.health = Math.max(0, player.health - cfg.damage);
          this.attackCooldown = cfg.cooldown;
        } else {
          const speed = distXZ > 1e-6 ? cfg.speed / distXZ : 0;
          this.vel.x = dx * speed;
          this.vel.z = dz * speed;
        }
      } else {
        // 闲逛
        if (this.aiTimer > 2) {
          this.aiTimer = 0;
          this.yaw = this.random() * Math.PI * 2;
        }
        const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
        this.vel.x = -sin * cfg.speed * 0.3;
        this.vel.z = -cos * cfg.speed * 0.3;
      }
    }

    moveAxis(axis, amount, world) {
      if (axis === 'y') this.onGround = false;

      if (Math.abs(amount) < 1e-8) return;

      const step = amount > 0 ? 0.05 : -0.05;
      let remaining = amount;

      while (Math.abs(remaining) > 1e-8) {
        const move = Math.abs(remaining) < Math.abs(step) ? remaining : step;
        this.pos[axis] += move;

        if (this.collides(world)) {
          this.pos[axis] -= move;
          if (axis === 'y') {
            // 同 voxel-player.js 的修正：先清零、只在向下被挡住时置真，
            // 不能再用 "remaining !== 0 就清掉"（碰撞分支必然 break，remaining 恒非零）。
            if (this.vel.y <= 0) this.onGround = true;
            this.vel.y = 0;
          }
          break;
        }
        remaining -= move;
      }
    }

    collides(world) {
      const W = this.width / 2, H = this.height;
      const x0 = Math.floor(this.pos.x - W), x1 = Math.floor(this.pos.x + W);
      const y0 = Math.floor(this.pos.y), y1 = Math.floor(this.pos.y + H - 0.01);
      const z0 = Math.floor(this.pos.z - W), z1 = Math.floor(this.pos.z + W);

      for (let bx = x0; bx <= x1; bx++) {
        for (let by = y0; by <= y1; by++) {
          for (let bz = z0; bz <= z1; bz++) {
            if (BLK.isSolid(world.getBlock(bx, by, bz))) return true;
          }
        }
      }
      return false;
    }

    damage(n) {
      this.health -= n;
      if (this.health <= 0) this.alive = false;
    }
  }

  class MobManager {
    constructor(random = Math.random) {
      this.random = random;
      this.reset();
    }

    reset() {
      this.mobs = [];
      this.spawnTime = 0;
      this.removeTime = 0;
    }

    update(dt, world, player, timeOfDay = 0.5) {
      if (!Number.isFinite(dt) || dt <= 0) return;
      for (const mob of this.mobs) {
        mob.update(dt, world, player);
      }
      this.mobs = this.mobs.filter(m => m.alive);
      this.spawnTime += dt;
      this.removeTime += dt;
      if (this.removeTime >= 3 - 1e-9) {
        this.removeTime -= 3;
        this.despawn(player.pos);
      }
      if (this.spawnTime >= 2 - 1e-9) {
        this.spawnTime -= 2;
        this.spawn(player.pos, world, timeOfDay);
      }
    }

    spawn(playerPos, world, timeOfDay = 0.5) {
      if (this.mobs.length >= MAX_MOBS) return null;
      for (let tries = 0; tries < 10; tries++) {
        const angle = this.random() * Math.PI * 2;
        const dist = 17 + this.random() * 14;
        const x = Math.floor(playerPos.x + Math.cos(angle) * dist);
        const z = Math.floor(playerPos.z + Math.sin(angle) * dist);
        const y = surfaceY(world, x, z);
        if (y === null || this.mobs.some(m => Math.hypot(m.pos.x - x - 0.5, m.pos.z - z - 0.5) < 2))
          continue;
        const night = timeOfDay < 0.25 || timeOfDay >= 0.75;
        const type = night && this.random() < 0.4 ? 'zombie' : 'pig';
        const mob = new Mob(type, { x: x + 0.5, y, z: z + 0.5 }, this.random);
        if (mob.collides(world)) continue;
        this.mobs.push(mob);
        return mob;
      }
      return null;
    }

    despawn(farFrom) {
      this.mobs = this.mobs.filter(m => {
        const dx = m.pos.x - farFrom.x, dz = m.pos.z - farFrom.z;
        return Math.hypot(dx, dz) < 72;
      });
    }
  }

  global.VoxelMobs = { Mob, MobManager, TYPES, MAX_MOBS, surfaceY };
})(window);
