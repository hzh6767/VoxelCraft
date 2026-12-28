// VoxelCraft — 引擎粘合层
// 只做四件事：建场景、装配模块、跑主循环、驱动 UI。
// 所有游戏规则都在各自模块里；这里不实现任何一条规则。
//
// 装配原则：模块之间的调用一律经过下面的 pick()/call() 适配器。
// 模块由多个子智能体并行写成，个别签名可能和契约有细微出入；
// 适配器让引擎在签名漂移时降级而不是整个崩掉。
(function (global) {
  'use strict';

  /* ============================================================
   * 0. 常量
   * ============================================================ */
  const CHUNK_X = 16, CHUNK_Z = 16, CHUNK_Y = 128, SEA_LEVEL = 56;
  let needsRender = true;
  const compact = matchMedia('(pointer: coarse)').matches;
  const RENDER_DIST = compact ? 5 : 8;     // 区块
  const DAY_LENGTH = 12 * 60;            // 一昼夜 12 分钟

  /* ============================================================
   * 1. 模块适配器
   * ============================================================ */
  function mod(name) {
    const m = global[name];
    if (!m) console.warn('[engine] 模块缺失:', name);
    return m || {};
  }
  // 从若干候选名里取第一个存在的函数
  function pick(obj, names) {
    for (const n of names) if (typeof obj[n] === 'function') return obj[n].bind(obj);
    return null;
  }

  const TEX      = mod('VoxelTextures');
  const BLOCKS   = mod('VoxelBlocks');
  const WORLDGEN = mod('VoxelWorldgen');
  const CHUNKMOD = mod('VoxelChunk');
  const RAYCAST  = mod('VoxelRaycast');
  const PLAYERM  = mod('VoxelPlayer');
  const LIGHT    = mod('VoxelLight');
  const INV      = mod('VoxelInventory');
  const MOBS     = mod('VoxelMobs');
  const SOUND    = mod('VoxelSound');
  const SAVE     = mod('VoxelSave');
  const book = new global.VoxelTrail.Book();

  /* ============================================================
   * 2. three.js 场景
   * ============================================================ */
  const SKY_DAY = new THREE.Color(0x87ceeb);
  const SKY_NIGHT = new THREE.Color(0x0a0e1a);

  const scene = new THREE.Scene();
  scene.background = SKY_DAY.clone();
  scene.fog = new THREE.Fog(SKY_DAY.getHex(), RENDER_DIST * CHUNK_X * 0.55, RENDER_DIST * CHUNK_X - 8);

  const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.1, 600);
  camera.rotation.order = 'YXZ';

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: compact ? 'default' : 'high-performance',
      alpha: false,
    });
  } catch (err) {
    document.getElementById('go-text').textContent = '图形功能不可用';
    document.getElementById('loading-text').textContent = '请在支持 WebGL 的浏览器中打开，并启用图形加速。';
    console.warn('[engine] WebGL unavailable', err);
    return;
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, compact ? 1 : 1.5));
  renderer.setSize(innerWidth, innerHeight);
  document.getElementById('game').appendChild(renderer.domElement);

  // 阴影贴图：PCF 软阴影（类型值见 three.min.js，PCFSoftShadowMap = 2）。
  // 方向光的正交阴影相机在下面配置，并每帧跟随玩家（见 updateSky）。
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  /* ---- Bloom 后处理（电影级光晕）----
   * three.js r149 的 min 构建里没有 EffectComposer/RenderPass/UnrealBloomPass，
   * 所以这里用 ShaderMaterial + WebGLRenderTarget 自己搭一条最小管线：
   *   场景 -> sceneRT
   *   sceneRT 提亮（阈值以上）-> brightRT（半分辨率）
   *   横向模糊 + 纵向模糊，两次乒乓 -> 得到泛光
   *   合成：sceneRT + 泛光 * strength，带 ACES 色调映射与曝光
   * 全程不依赖任何外部文件。 */
  const BloomFX = (function () {
    const VERT = [
      'varying vec2 vUv;',
      'void main() {',
      '  vUv = uv;',
      '  gl_Position = vec4(position.xy, 0.0, 1.0);',
      '}',
    ].join('\n');

    // 亮度阈值提取
    const FRAG_BRIGHT = [
      'uniform sampler2D tDiffuse;',
      'uniform float uThreshold;',
      'uniform float uKnee;',
      'varying vec2 vUv;',
      'void main() {',
      '  vec3 c = texture2D(tDiffuse, vUv).rgb;',
      '  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));',
      '  // 软阈值，避免出现硬边',
      '  float soft = clamp(lum - uThreshold + uKnee, 0.0, 2.0 * uKnee);',
      '  soft = soft * soft / (4.0 * uKnee + 1e-4);',
      '  float contrib = max(soft, lum - uThreshold) / max(lum, 1e-4);',
      '  gl_FragColor = vec4(c * contrib, 1.0);',
      '}',
    ].join('\n');

    // 分离式高斯模糊（9 抽头）
    const FRAG_BLUR = [
      'uniform sampler2D tDiffuse;',
      'uniform vec2 uDirection;',
      'varying vec2 vUv;',
      'void main() {',
      '  float w[5];',
      '  w[0] = 0.227027; w[1] = 0.194594; w[2] = 0.121621; w[3] = 0.054054; w[4] = 0.016216;',
      '  vec3 sum = texture2D(tDiffuse, vUv).rgb * w[0];',
      '  for (int i = 1; i < 5; i++) {',
      '    vec2 off = uDirection * float(i) * 1.3;',
      '    sum += texture2D(tDiffuse, vUv + off).rgb * w[i];',
      '    sum += texture2D(tDiffuse, vUv - off).rgb * w[i];',
      '  }',
      '  gl_FragColor = vec4(sum, 1.0);',
      '}',
    ].join('\n');

    // 合成 + ACES 近似色调映射 + 曝光
    const FRAG_COMPOSITE = [
      'uniform sampler2D tScene;',
      'uniform sampler2D tBloom;',
      'uniform float uStrength;',
      'uniform float uExposure;',
      'varying vec2 vUv;',
      'vec3 aces(vec3 x) {',
      '  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;',
      '  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);',
      '}',
      'void main() {',
      '  vec3 scene = texture2D(tScene, vUv).rgb;',
      '  vec3 bloom = texture2D(tBloom, vUv).rgb;',
      '  vec3 c = scene + bloom * uStrength;',
      '  c *= uExposure;',
      '  c = aces(c);',
      '  gl_FragColor = vec4(c, 1.0);',
      '}',
    ].join('\n');

    function makeMat(frag, uniforms) {
      return new THREE.ShaderMaterial({
        uniforms: uniforms,
        vertexShader: VERT,
        fragmentShader: frag,
        depthTest: false,
        depthWrite: false,
      });
    }

    const fsGeo = new THREE.PlaneGeometry(2, 2);
    const fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const fsScene = new THREE.Scene();
    const fsQuad = new THREE.Mesh(fsGeo, makeMat(FRAG_BRIGHT, {
      tDiffuse: { value: null }, uThreshold: { value: 0.85 }, uKnee: { value: 0.3 },
    }));
    fsQuad.frustumCulled = false;
    fsScene.add(fsQuad);

    let w = 1, h = 1;
    const rtScene = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const rtBright = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const rtBlurA = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const rtBlurB = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });

    const brightMat = fsQuad.material;
    const blurMat = makeMat(FRAG_BLUR, { tDiffuse: { value: null }, uDirection: { value: new THREE.Vector2() } });
    const compMat = makeMat(FRAG_COMPOSITE, {
      tScene: { value: null }, tBloom: { value: null },
      uStrength: { value: 0.85 }, uExposure: { value: 1.05 },
    });

    function setSize(width, height) {
      w = Math.max(1, width | 0); h = Math.max(1, height | 0);
      const hw = Math.max(1, (w / 2) | 0), hh = Math.max(1, (h / 2) | 0);
      rtScene.setSize(w, h);
      rtBright.setSize(hw, hh);
      rtBlurA.setSize(hw, hh);
      rtBlurB.setSize(hw, hh);
    }

    function quad(renderer, material, target, uniforms) {
      fsQuad.material = material;
      if (uniforms) for (const k in uniforms) material.uniforms[k].value = uniforms[k];
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(fsScene, fsCam);
    }

    function render(renderer, scene, camera) {
      // 1) 场景 -> rtScene
      renderer.setRenderTarget(rtScene);
      renderer.clear();
      renderer.render(scene, camera);

      // 2) 提亮
      brightMat.uniforms.tDiffuse.value = rtScene.texture;
      quad(renderer, brightMat, rtBright);

      // 3) 横模糊
      blurMat.uniforms.tDiffuse.value = rtBright.texture;
      blurMat.uniforms.uDirection.value.set(1 / (w / 2), 0);
      quad(renderer, blurMat, rtBlurA);

      // 4) 纵模糊
      blurMat.uniforms.tDiffuse.value = rtBlurA.texture;
      blurMat.uniforms.uDirection.value.set(0, 1 / (h / 2));
      quad(renderer, blurMat, rtBlurB);

      // 5) 合成到屏幕
      compMat.uniforms.tScene.value = rtScene.texture;
      compMat.uniforms.tBloom.value = rtBlurB.texture;
      renderer.setRenderTarget(null);
      quad(renderer, compMat, null);
    }

    return { render, setSize, setStrength: (v) => { compMat.uniforms.uStrength.value = v; } };
  })();

  /* ---- 贴图图集 ---- */
  const tileNames = (BLOCKS.TILE_NAMES && BLOCKS.TILE_NAMES.length)
    ? BLOCKS.TILE_NAMES
    : (TEX.DEFAULT_ORDER || []);
  const atlas = (typeof TEX.buildAtlas === 'function')
    ? TEX.buildAtlas(tileNames)
    : null;

  let atlasTexture = null;
  if (atlas && atlas.canvas) {
    atlasTexture = new THREE.CanvasTexture(atlas.canvas);
    // 近距保持像素硬边（Nearest），远距用 mipmap 链消除闪烁。
    // 图集每格四周补了 8 像素边缘复制（见 textures.js），所以 mipmap 各层
    // 不会渗进邻格；三线性过滤在 mip 层之间过渡，各向异性过滤修正斜视角。
    atlasTexture.magFilter = THREE.NearestFilter;
    atlasTexture.minFilter = THREE.LinearMipMapLinearFilter;
    atlasTexture.generateMipmaps = true;
    atlasTexture.flipY = false;
    atlasTexture.anisotropy = (renderer.capabilities && renderer.capabilities.getMaxAnisotropy)
      ? renderer.capabilities.getMaxAnisotropy() : 1;
    atlasTexture.needsUpdate = true;
    // mesher 通过这个全局取每张贴图的 UV 范围。没有它 mesher 会退回
    // “整张图集”的 UV，导致每个方块面都贴上全部 42 张贴图。
    global.__voxelAtlas = atlas;
  } else {
    console.error('[engine] 图集构建失败，贴图将退化为纯色');
  }

  /* ---- 材质 ----
   * 用 MeshLambertMaterial：mesher 现在为三条流（不透明/水/十字）都输出 normal 属性
   * （见 voxel-chunk.js buildMesh 的 toGeo）。方向明暗、AO、天光已烘焙进顶点色，
   * 真实方向光只需接手 N·L —— 这两半必须成对：Basic 会让法线不参与光照，
   * Lambert 缺法线则整片地形发黑。昼夜由 sun/hemi 的强度与颜色驱动（见 updateSky），
   * 材质色保持白色，不再二次调制，避免把方向/昼夜项乘两遍。 */
  const matOpaque = new THREE.MeshLambertMaterial({
    map: atlasTexture, vertexColors: true, fog: true,
    // 图集里树叶的孔洞、植物镂空的像素是 alpha=0 的黑色。
    // 不做 alphaTest 的话这些像素会被画成黑块，树叶上就全是黑洞。
    alphaTest: 0.5,
  });
  const matWater = new THREE.MeshLambertMaterial({
    map: atlasTexture, vertexColors: true, fog: true,
    transparent: true, opacity: 0.72, depthWrite: false, side: THREE.DoubleSide,
  });
  const matCross = new THREE.MeshLambertMaterial({
    map: atlasTexture, vertexColors: true, fog: true,
    transparent: true, alphaTest: 0.5, side: THREE.DoubleSide,
  });
  const WORLD_MATS = [matOpaque, matWater, matCross];

  /* ---- 光照（电影级三级色温） ---- */
  const sun = new THREE.DirectionalLight(0xffffff, 1.0);
  sun.position.set(0.6, 1, 0.35).multiplyScalar(100);
  scene.add(sun);

  // 太阳阴影：正交阴影相机范围有限（约 70 单位），用分辨率换清晰度；
  // 相机每帧随玩家平移（见 updateSky），水平吸附到整格以免边缘抖动。
  const SHADOW_EXTENT = 70;
  sun.castShadow = true;
  sun.shadow.mapSize.set(compact ? 1024 : 2048, compact ? 1024 : 2048);
  sun.shadow.camera.left = -SHADOW_EXTENT;
  sun.shadow.camera.right = SHADOW_EXTENT;
  sun.shadow.camera.top = SHADOW_EXTENT;
  sun.shadow.camera.bottom = -SHADOW_EXTENT;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 320;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.04;
  sun.shadow.camera.updateProjectionMatrix();
  // 方向光带一个必须加入场景图的 target：不加的话 target 恒在原点，
  // 玩家走远后光源方向会被拉斜，阴影随之错位。
  const sunTarget = new THREE.Object3D();
  scene.add(sunTarget);
  sun.target = sunTarget;

  // 半球光补暗部，避免背光面死黑
  const hemi = new THREE.HemisphereLight(0xbfd8ff, 0x6b5a44, 0.45);
  scene.add(hemi);

  // 昼夜色温关键帧（清晨橙红 -> 正午纯白 -> 黄昏深蓝 -> 夜晚冷蓝）
  const TIME_KEYS = [
    { t: 0.00, sun: 0xffa04a, sky: 0xff8c66, fog: 0xffa888, intensity: 0.3 },  // 黎明
    { t: 0.15, sun: 0xfff0d0, sky: 0xffb880, fog: 0xffc89a, intensity: 0.8 },  // 清晨
    { t: 0.25, sun: 0xffffff, sky: 0x87ceeb, fog: 0xa8d8f0, intensity: 1.0 },  // 正午
    { t: 0.65, sun: 0xffe8c0, sky: 0xffa060, fog: 0xffb080, intensity: 0.85 }, // 黄昏
    { t: 0.75, sun: 0x6080c0, sky: 0x1a2844, fog: 0x2a3a58, intensity: 0.2 },  // 傍晚
    { t: 1.00, sun: 0x405080, sky: 0x0a0e1a, fog: 0x15192a, intensity: 0.15 }, // 深夜
  ];

  /* ---- 高亮框 ---- */
  const highlight = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1.002, 1.002, 1.002)),
    new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.4 })
  );
  highlight.visible = false;
  scene.add(highlight);

  /* ============================================================
   * 3. 世界
   * ============================================================ */
  const chunkKey = (typeof CHUNKMOD.key === 'function')
    ? CHUNKMOD.key
    : (cx, cz) => cx + ',' + cz;

  const ChunkClass = CHUNKMOD.Chunk;

  const world = {
    chunks: new Map(),
    overrides: new Map(),      // "cx,cz" -> Map("lx,y,lz" -> id)，玩家改动，存档用

    chunk(cx, cz) {
      const limit = 2 ** 27;
      if (cx < -limit || cx >= limit || cz < -limit || cz >= limit) return null;
      const k = chunkKey(cx, cz);
      let c = this.chunks.get(k);
      if (c) return c;

      if (typeof ChunkClass !== 'function') {
        console.error('[engine] VoxelChunk.Chunk 缺失，无法生成区块');
        return null;
      }
      c = new ChunkClass(cx, cz);
      c.key = k;
      c.dirty = true;
      this.chunks.set(k, c);

      // 地形
      if (typeof WORLDGEN.generateChunk === 'function') {
        const gen = WORLDGEN.generateChunk(cx, cz);
        if (gen && gen.length) c.blocks = gen;
      }
      // 玩家改动覆盖生成结果
      const ov = this.overrides.get(k);
      if (ov && typeof c.set === 'function') {
        for (const [pos, id] of ov) {
          const [lx, y, lz] = pos.split(',').map(Number);
          c.set(lx, y, lz, id);
        }
      }

      // 磁盘读取可能晚于玩家修改，或晚于切换世界。只合并仍属于这个区块的旧记录。
      if (typeof SAVE.loadEdits === 'function') {
        c.reading = true;
        c.ready = SAVE.loadEdits(cx, cz).then(edits => {
          if (!edits.length || this.chunks.get(k) !== c) return;
          let stored = this.overrides.get(k);
          if (!stored) { stored = new Map(); this.overrides.set(k, stored); }
          let changed = false;
          for (const [lx, y, lz, id] of edits) {
            const pos = lx + ',' + y + ',' + lz;
            if (stored.has(pos)) continue;
            stored.set(pos, id);
            c.set(lx, y, lz, id);
            changed = true;
            const dx = lx === 0 ? -1 : lx === 15 ? 1 : 0;
            const dz = lz === 0 ? -1 : lz === 15 ? 1 : 0;
            if (dx) this.markDirty(cx + dx, cz);
            if (dz) this.markDirty(cx, cz + dz);
            if (dx && dz) this.markDirty(cx + dx, cz + dz);
          }
          if (changed) {
            LIGHT.computeChunkLight?.(c, this);
            this.markDirty(cx, cz);
          }
        }).catch(() => console.warn('[engine] 区块存档读取失败', k))
          .finally(() => { c.reading = false; });
      }
      // 光照
      if (typeof LIGHT.computeChunkLight === 'function') {
        try { LIGHT.computeChunkLight(c, this); } catch (e) { console.warn('[engine] 光照计算失败', e); }
      }
      return c;
    },

    peek(cx, cz) { return this.chunks.get(chunkKey(cx, cz)); },

    getBlock(x, y, z) {
      if (x < -(2 ** 31) || x >= 2 ** 31 || z < -(2 ** 31) || z >= 2 ** 31) return BLOCKS.ID.BEDROCK;
      if (y < 0) return BLOCKS.ID ? BLOCKS.ID.BEDROCK : 6;
      if (y >= CHUNK_Y) return 0;
      const cx = x >> 4, cz = z >> 4;
      const c = this.chunks.get(chunkKey(cx, cz));
      if (!c) return 0;                       // 未加载区块按空气处理，避免卡死主线程
      return c.get(x & 15, y, z & 15);
    },

    setBlock(x, y, z, id, opts) {
      if (![x, y, z, id].every(Number.isInteger) || y < 1 || y >= CHUNK_Y ||
          x < -(2 ** 31) || x >= 2 ** 31 || z < -(2 ** 31) || z >= 2 ** 31 ||
          !Object.hasOwn(BLOCKS.DEF, id)) return false;
      const cx = x >> 4, cz = z >> 4, lx = x & 15, lz = z & 15;
      const c = this.chunks.get(chunkKey(cx, cz));
      if (!c) return false;

      const old = c.get(lx, y, lz);
      if (old === id) return false;
      c.set(lx, y, lz, id);

      // 记录改动 → 存档
      const k = chunkKey(cx, cz);
      let ov = this.overrides.get(k);
      if (!ov) { ov = new Map(); this.overrides.set(k, ov); }
      ov.set(lx + ',' + y + ',' + lz, id);
      if (typeof SAVE.saveBlockEdit === 'function') {
        try { SAVE.saveBlockEdit(cx, cz, lx, y, lz, id); } catch (e) { /* 存档失败不该打断游戏 */ }
      }

      // 标记重建：本区块，以及方块正好在边界时的邻居
      this.markDirty(cx, cz);
      if (lx === 0) this.markDirty(cx - 1, cz);
      if (lx === 15) this.markDirty(cx + 1, cz);
      if (lz === 0) this.markDirty(cx, cz - 1);
      if (lz === 15) this.markDirty(cx, cz + 1);

      // 光照增量更新 —— 不是全世界重算
      if (!opts || !opts.skipLight) {
        if (typeof LIGHT.onBlockChanged === 'function') {
          try { LIGHT.onBlockChanged(x, y, z, old, id, this); }
          catch (e) { console.warn('[engine] 光照增量更新失败', e); }
        }
      }
      return true;
    },

    markDirty(cx, cz) {
      const c = this.peek(cx, cz);
      if (c) { c.dirty = true; needsRender = true; }
    },

    // 供 mesher / 光照模块使用
    getSkyLight(x, y, z) {
      if (typeof LIGHT.getSky === 'function') {
        try { return LIGHT.getSky(x, y, z); } catch (e) { /* 未加载区块 */ }
      }
      return y >= SEA_LEVEL ? 15 : 0;
    },
    getBlockLightAt(x, y, z) {
      if (typeof LIGHT.getBlockLight === 'function') {
        try { return LIGHT.getBlockLight(x, y, z); } catch (e) { /* ignore */ }
      }
      return 0;
    },
    isLoaded(cx, cz) { return this.chunks.has(chunkKey(cx, cz)); },
  };

  // 光照模块需要反查世界。
  // VoxelLight 内部用的是模块私有的 world 变量，只有 _setWorld 能设置它；
  // 只挂 __voxelWorld 是没用的（该模块从不读这个全局），会导致 getSky 永远返回 15、
  // getBlockLight 永远返回 0 —— 跨区块的洞穴墙面会整片发亮。
  global.__voxelWorld = world;
  if (typeof LIGHT._setWorld === 'function') {
    try { LIGHT._setWorld(world); } catch (e) { console.warn('[engine] 光照世界绑定失败', e); }
  }

  /* ============================================================
   * 4. 区块网格
   * ============================================================ */
  const meshRoot = new THREE.Group();
  scene.add(meshRoot);

  const buildMeshFn = pick(CHUNKMOD, ['buildMesh', 'buildChunkMesh', 'mesh']);

  function rebuildChunk(c) {
    if (!c || !buildMeshFn) return;
    let geo;
    try {
      geo = buildMeshFn(c, world);
    } catch (e) {
      console.warn('[engine] 网格构建异常', c.cx, c.cz, e);
      c.dirty = false;
      return;
    }
    if (!geo) { c.dirty = false; return; }

    // 期望 {opaque, water, cross}；兼容只返回单个 geometry 的写法
    const parts = ('opaque' in geo || 'water' in geo || 'cross' in geo)
      ? geo
      : { opaque: geo };

    const slots = [
      ['mesh', parts.opaque, matOpaque],
      ['waterMesh', parts.water, matWater],
      ['crossMesh', parts.cross, matCross],
    ];
    for (const [prop, g, mat] of slots) {
      if (c[prop]) {
        meshRoot.remove(c[prop]);
        if (c[prop].geometry) c[prop].geometry.dispose();
        c[prop] = null;
      }
      if (g) {
        const m = new THREE.Mesh(g, mat);
        m.frustumCulled = true;
        // 不透明地形既投影也接收阴影；水/十字植物只接收
        // （半透明几何投影会留下硬边黑块）
        m.castShadow = (prop === 'mesh');
        m.receiveShadow = true;
        c[prop] = m;
        meshRoot.add(m);
      }
    }
    c.dirty = false;
  }

  function disposeChunk(c) {
    for (const p of ['mesh', 'waterMesh', 'crossMesh']) {
      if (c[p]) {
        meshRoot.remove(c[p]);
        if (c[p].geometry) c[p].geometry.dispose();
        c[p] = null;
      }
    }
  }

  /* ============================================================
   * 5. 区块流式加载
   * ============================================================ */
  const streamer = global.VoxelStream.create(world, rebuildChunk, RENDER_DIST);

  function unloadFarChunks() {
    const pcx = Math.floor(player.pos.x / CHUNK_X);
    const pcz = Math.floor(player.pos.z / CHUNK_Z);
    for (const [k, c] of world.chunks) {
      if (Math.max(Math.abs(c.cx - pcx), Math.abs(c.cz - pcz)) > RENDER_DIST + 2) {
        disposeChunk(c);
        world.chunks.delete(k);
        LIGHT.onChunkRemoved?.(c, world);
      }
    }
  }

  /* ============================================================
   * 6. 玩家
   * ============================================================ */
  const PlayerClass = PLAYERM.Player;
  const player = (typeof PlayerClass === 'function')
    ? new PlayerClass()
    : { pos: new THREE.Vector3(8, 70, 8), vel: new THREE.Vector3(), yaw: 0, pitch: 0,
        onGround: false, flying: false, sneaking: false, inWater: false, health: 20, air: 20 };
  player.pos = player.pos || new THREE.Vector3(8, 70, 8);

  // 落点：地表 +2
  function placeAtSurface() {
    if (typeof WORLDGEN.heightAt === 'function') {
      const h = WORLDGEN.heightAt(Math.floor(player.pos.x), Math.floor(player.pos.z));
      if (Number.isFinite(h)) player.pos.y = h + 2;
    }
  }
  let worldReady = false;
  let menu;

  /* ============================================================
   * 7. 输入
   * ============================================================ */
  const movement = global.VoxelControls.create();
  const input = movement.input;
  let playing = false;
  let mining = false;
  const editStatus = document.getElementById('edit-status');
  let hideEditStatus;

  const overlay = document.getElementById('overlay');
  const loadingText = document.getElementById('loading-text');
  const debugEl = document.getElementById('debug');
  const crackEl = document.getElementById('crack');

  /* ---- 设置：鼠标灵敏度 / FOV，存 localStorage ---- */
  const SETTINGS_KEY = 'voxelcraft:settings';
  const settings = Object.assign(
    { sens: 30, fov: 75 },
    (() => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch (e) { return {}; } })()
  );
  // 滑块 1..100 映射到弧度/像素。默认 30 对应 0.0012，
  // 比之前写死的 0.0022 低近一半 —— 那个值手感过快。
  function sensMultiplier() { return settings.sens * 0.00004; }

  settings.sens = Number.isFinite(settings.sens) ? Math.max(1, Math.min(100, settings.sens)) : 30;
  settings.touch = typeof settings.touch === 'boolean' ? settings.touch : compact;
  settings.fov = Number.isFinite(settings.fov) ? Math.max(60, Math.min(110, settings.fov)) : 75;

  function applyFov() {
    needsRender = true;
    camera.fov = settings.fov;
    camera.updateProjectionMatrix();
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {}
  }

  (function initSettingsUI() {
    const touchOption = document.getElementById('set-touch');
    if (!canvasCanLock()) settings.touch = true;
    touchOption.checked = settings.touch;
    touchOption.disabled = !canvasCanLock();
    document.body.classList.toggle('touch-mode', settings.touch);
    touchOption.addEventListener('change', () => {
      settings.touch = touchOption.checked;
      document.body.classList.toggle('touch-mode', settings.touch);
      saveSettings();
    });
    const sensEl = document.getElementById('set-sens');
    const sensVal = document.getElementById('set-sens-val');
    const fovEl = document.getElementById('set-fov');
    const fovVal = document.getElementById('set-fov-val');
    const panel = document.getElementById('settings');
    // 整个面板都不能冒泡到 overlay，否则拖滑块一松手就锁定鼠标进游戏
    if (panel) {
      panel.addEventListener('mousedown', e => e.stopPropagation());
      panel.addEventListener('click', e => e.stopPropagation());
    }
    if (sensEl) {
      sensEl.value = settings.sens;
      sensVal.textContent = settings.sens;
      sensEl.addEventListener('input', () => {
        settings.sens = +sensEl.value;
        sensVal.textContent = settings.sens;
        saveSettings();
      });
    }
    if (fovEl) {
      fovEl.value = settings.fov;
      fovVal.textContent = settings.fov;
      fovEl.addEventListener('input', () => {
        settings.fov = +fovEl.value;
        fovVal.textContent = settings.fov;
        applyFov();
        saveSettings();
      });
    }
    applyFov();
  })();

  function canvasCanLock() {
    return typeof renderer.domElement.requestPointerLock === 'function';
  }
  const canvas = renderer.domElement;
  const touch = global.VoxelTouch.mount({
    canvas, movement, look: (dx, dy) => turn(dx, dy, 4), mine: setMining, action: gameAction,
  });

  function setPlaying(active) {
    playing = active;
    needsRender = true;
    touch.show(active && settings.touch);
    overlay.classList.toggle('hide', active || menu.picking());
    if (!playing) {
      releaseInput();
      menu.paused();
      if (worldReady && !menu.busy()) saveNow();
    }
  }

  let contextLost = false;
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    contextLost = true;
    pause();
    loadingText.textContent = '图形连接中断，正在等待恢复。你仍可导出世界。';
  });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    needsRender = true;
    loadingText.textContent = '画面已恢复，点击继续游戏。';
  });

  function resume() {
    if (!worldReady || !menu.canPlay() || playing || contextLost) return;
    try { SOUND.init?.(); } catch { /* 静音环境也能进入游戏 */ }
    if (settings.touch) { setPlaying(true); return; }
    const help = () => { loadingText.textContent = '请允许鼠标锁定，或在设置中启用触屏控制'; };
    try { canvas.requestPointerLock()?.catch(help); } catch { help(); }
  }
  canvas.addEventListener('click', resume);

  function acceptsGameInput() {
    // Pointer ownership may change before the pointerlockchange event arrives.
    return worldReady && !contextLost && (touch.active() || document.pointerLockElement === canvas) && menu.canPlay();
  }

  document.addEventListener('pointerlockchange', () => {
    if (!touch.active()) setPlaying(document.pointerLockElement === canvas);
  });

  function pause() {
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    else if (playing) setPlaying(false);
  }

  function releaseInput() {
    touch.release();
    movement.clear();
    mining = false;
    editStatus.hidden = true;
    breakProgress?.reset();
    crackEl.style.display = 'none';
  }
  addEventListener('blur', () => {
    releaseInput();
    pause();
  });

  function persistOnLeave() {
    if (worldReady && menu.canPlay()) saveNow();
  }
  addEventListener('pagehide', persistOnLeave);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      persistOnLeave();
      pause();
    }
  });

  function turn(dx, dy, scale = 1) {
    const s = sensMultiplier() * scale;
    player.yaw -= dx * s;
    player.pitch -= dy * s;
    const lim = Math.PI / 2 - 0.001;
    player.pitch = Math.max(-lim, Math.min(lim, player.pitch));
  }
  document.addEventListener('mousemove', e => {
    if (document.pointerLockElement === canvas && acceptsGameInput()) turn(e.movementX, e.movementY);
  });

  function setMining(held) {
    mining = held;
    if (!held) {
      breakProgress?.reset();
      crackEl.style.display = 'none';
      return;
    }
    const hit = targetBlock();
    if (hit && BLOCKS.hardnessOf(hit.block) === 0) breakBlockAt(hit);
  }

  function gameAction(action) {
    if (!acceptsGameInput()) return;
    if (action === 'undo' || action === 'redo') {
      setMining(false);
      editStatus.textContent = editor.replay(action === 'redo');
      editStatus.hidden = false;
      clearTimeout(hideEditStatus);
      hideEditStatus = setTimeout(() => { editStatus.hidden = true; }, 2000);
    } else if (action === 'picker' || action === 'trail') {
      if (touch.active()) pause();
      if (action === 'picker') menu.openPicker();
      else menu.openTrail();
    } else if (action === 'pause') pause();
    else if (action === 'fly') player.flying = !player.flying;
    else if (action === 'pick') pickBlock();
    else if (action === 'place') {
      const hit = targetBlock();
      if (hit) placeBlockAt(hit);
    }
  }

  canvas.addEventListener('contextmenu', e => e.preventDefault());

  addEventListener('keydown', e => {
    if (!acceptsGameInput()) return;
    const action = global.VoxelHistory.shortcut(e);
    if (action) {
      e.preventDefault();
      if (!e.repeat) gameAction(action);
      return;
    }
    if (movement.set(e.code, true)) {
      e.preventDefault();
      return;
    }
    switch (e.code) {
      case 'Escape': if (touch.active()) pause(); break;
      case 'KeyF': if (!e.repeat) gameAction('fly'); break;
      case 'KeyE': if (!e.repeat) gameAction('picker'); break;
      case 'KeyM': if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) gameAction('trail'); break;
    }
    if (e.code.startsWith('Digit')) {
      const n = +e.code.slice(5);
      if (n >= 1 && n <= 9) selectHotbar(n - 1);
    }
  });

  addEventListener('keyup', e => movement.set(e.code, false));

  addEventListener('wheel', e => {
    if (acceptsGameInput() && e.deltaY !== 0) selectHotbar(hotbarIndex + (e.deltaY > 0 ? 1 : -1));
  }, { passive: true });

  canvas.addEventListener('mousedown', e => {
    if (!acceptsGameInput() || touch.active()) return;
    if (e.button === 0) setMining(true);
    // A complete click may occur between frames.
    else if (e.button === 2) gameAction('place');
    else if (e.button === 1) pickBlock();
  });
  addEventListener('mouseup', e => {
    if (e.button === 0 && !touch.active()) setMining(false);
  });

  addEventListener('resize', () => {
    needsRender = true;
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    BloomFX.setSize(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio());
  });

  /* ============================================================
   * 8. 背包 / 快捷栏 UI
   * ============================================================ */
  const InventoryClass = INV.Inventory;
  const inventory = (typeof InventoryClass === 'function')
    ? new InventoryClass()
    : null;

  let hotbarIndex = 0;
  const hotbarEl = document.getElementById('hotbar');
  hotbarEl.addEventListener('click', e => {
    const slot = e.target.closest('.slot');
    if (slot && touch.active()) selectHotbar(Array.prototype.indexOf.call(hotbarEl.children, slot));
  });

  // 默认给玩家一排方块，否则开局面朝空手没法试玩
  const STARTER = [2, 3, 4, 1, 12, 6, 9, 13, 27];  // 草/土/圆石/石/雪/基岩/木板/玻璃/荧石
  let hotbar = STARTER.slice();
  const icons = new Map();

  function tileCanvas(name, size) {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const x = c.getContext('2d');
    const recipe = TEX.RECIPES && TEX.RECIPES[name];
    if (recipe) {
      for (let py = 0; py < 16; py++) for (let px = 0; px < 16; px++) {
        x.fillStyle = recipe(px, py);
        x.fillRect(px, py, 1, 1);
      }
    }
    const img = document.createElement('canvas');
    img.width = img.height = size || 32;
    const g = img.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.drawImage(c, 0, 0, img.width, img.height);
    return img.toDataURL();
  }

  function blockIconURL(id) {
    const def = BLOCKS.DEF && BLOCKS.DEF[id];
    if (!def || !def.tiles) return null;
    if (!icons.has(id)) icons.set(id, tileCanvas(def.tiles[2] || def.tiles[0], 32));
    return icons.get(id);
  }

  function buildHotbar() {
    hotbarEl.innerHTML = '';
    for (let i = 0; i < 9; i++) {
      const id = hotbar[i];
      if (inventory) inventory.slots[i] = { id, count: 64 };
      const d = document.createElement('div');
      d.className = 'slot' + (i === hotbarIndex ? ' on' : '');
      const url = blockIconURL(id);
      const ic = document.createElement('div');
      ic.className = 'icon';
      if (url) ic.style.background = 'url(' + url + ') center/cover';
      else ic.style.background = '#888';
      d.appendChild(ic);
      const num = document.createElement('div');
      num.className = 'num'; num.textContent = (i + 1);
      d.appendChild(num);
      hotbarEl.appendChild(d);
    }
  }

  function selectHotbar(i) {
    hotbarIndex = ((i % 9) + 9) % 9;
    if (inventory && typeof inventory.selectHotbar === 'function') {
      try { inventory.selectHotbar(hotbarIndex); } catch (e) {}
    }
    [...hotbarEl.children].forEach((el, j) => el.classList.toggle('on', j === hotbarIndex));
  }

  function currentBlockId() { return hotbar[hotbarIndex]; }

  function assignBlock(id) {
    if (!id || !BLOCKS.DEF[id]) return;
    hotbar[hotbarIndex] = id;
    buildHotbar();
    saveNow();
  }

  function pickBlock() {
    const hit = targetBlock();
    if (!hit?.block) return;
    const slot = hotbar.indexOf(hit.block);
    if (slot === -1) assignBlock(hit.block);
    else selectHotbar(slot);
    try { SOUND.play?.('pop', { volume: 0.4 }); } catch { /* 声音不可用 */ }
  }

  /* ============================================================
   * 9. 拾取 / 挖掘 / 放置
   * ============================================================ */
  const editor = new global.VoxelHistory.History(world, (x, y, z) =>
    RAYCAST.overlaps(player, x, y, z) ||
    mobManager?.mobs.some(mob => mob.alive && RAYCAST.overlaps(mob, x, y, z)));
  const raycastFn = pick(RAYCAST, ['raycast', 'cast', 'rayCast']);
  const BreakProgress = RAYCAST.BreakProgress;
  let breakProgress = (typeof BreakProgress === 'function') ? new BreakProgress() : null;
  let lastTargetKey = '';

  const _dir = new THREE.Vector3();

  function eyePos() {
    if (typeof player.getEyePosition === 'function') return player.getEyePosition();
    return new THREE.Vector3(player.pos.x, player.pos.y + 1.62, player.pos.z);
  }

  function targetBlock() {
    if (!raycastFn) return null;
    camera.getWorldDirection(_dir);
    try {
      return raycastFn(eyePos(), _dir, 5.0, world, false, true);
    } catch (e) {
      // 签名漂移时退化为 (origin, dir, dist, world)
      try { return raycastFn(eyePos(), _dir, 5.0, world); } catch (e2) { return null; }
    }
  }

  function soundFor(id, action) {
    const def = BLOCKS.DEF && BLOCKS.DEF[id];
    const cls = (def && def.sound) || 'stone';
    return action + '.' + cls;
  }

  function breakBlockAt(hit) {
    const id = world.getBlock(hit.x, hit.y, hit.z);
    if (!id || id !== hit.block || BLOCKS.hardnessOf(id) === Infinity ||
        !editor.change(hit.x, hit.y, hit.z, BLOCKS.ID.AIR)) return;
    if (typeof SOUND.play === 'function') {
      try { SOUND.play(soundFor(id, 'break'), { volume: 0.7 }); } catch (e) {}
    }
  }

  function placeBlockAt(hit) {
    const id = currentBlockId();
    const x = hit.x + (hit.nx || 0), y = hit.y + (hit.ny || 0), z = hit.z + (hit.nz || 0);
    if (!RAYCAST.canPlaceAt(id, x, y, z, world, player)) return;
    if (editor.change(x, y, z, id) && typeof SOUND.play === 'function') {
      try { SOUND.play(soundFor(id, 'place'), { volume: 0.6 }); } catch (e) {}
    }
  }

  /* ============================================================
   * 10. 昼夜
   * ============================================================ */
  let timeOfDay = 0.28;   // 0..1，0.25 = 清晨

  // 在关键帧之间线性插值，得到连续变化的日光/天空/雾色
  const _cA = new THREE.Color(), _cB = new THREE.Color();
  function sampleTimeKeys(t) {
    let a = TIME_KEYS[0], b = TIME_KEYS[TIME_KEYS.length - 1];
    for (let i = 0; i < TIME_KEYS.length - 1; i++) {
      if (t >= TIME_KEYS[i].t && t <= TIME_KEYS[i + 1].t) {
        a = TIME_KEYS[i]; b = TIME_KEYS[i + 1]; break;
      }
    }
    const span = (b.t - a.t) || 1;
    const k = Math.max(0, Math.min(1, (t - a.t) / span));
    _cA.setHex(a.sun); _cB.setHex(b.sun);
    const sunC = _cA.clone().lerp(_cB, k);
    _cA.setHex(a.sky); _cB.setHex(b.sky);
    const skyC = _cA.clone().lerp(_cB, k);
    _cA.setHex(a.fog); _cB.setHex(b.fog);
    const fogC = _cA.clone().lerp(_cB, k);
    const intensity = a.intensity + (b.intensity - a.intensity) * k;
    return { sun: sunC, sky: skyC, fog: fogC, intensity };
  }

  function updateSky() {
    const ang = timeOfDay * Math.PI * 2 - Math.PI / 2;
    const elev = Math.sin(ang);
    const keys = sampleTimeKeys(timeOfDay);

    // 太阳沿天球运动，日落后压在地平线下但保留一点环境光。
    // 光源与阴影相机跟随玩家：水平位置吸附到整格，避免阴影边缘随移动抖动。
    const bx = Math.round(player.pos.x);
    const by = Math.round(player.pos.y);
    const bz = Math.round(player.pos.z);
    sunTarget.position.set(bx, by, bz);
    sun.position.set(
      bx + Math.cos(ang) * 100,
      by + Math.max(-20, elev * 100),
      bz + 40
    );
    sun.color.copy(keys.sun);

    // 强度选择：顶点色里已烘进天光/AO/方向明暗，满露天顶面 = 0.80×贴图。
    // 改 Lambert 前是 Basic：顶面最终 = 顶点色 0.80 × 材质色(正午≈ 1.0)。
    // 现在顶面最终 = 0.80 × (sunColor×sunI×N·L + skyColor×hemiI)，
    // 要让括号里的辐照度和在满光时 ≈ 1.0，顶面才与旧观感相当（legacy 光照下
    // 净贡献 = 颜色 × 强度）。几何正午（t=0.5，太阳在头顶）N·L=1，太阳项≈ keys.intensity≈0.9，
    // 所以半球只需补 ≈0.1-0.3：hemiI = 0.20 + 0.20×intensity。
    // 夜晚太阳落到地平线下、顶面 N·L≈0，由 hemi 的 0.20 地板提供环境光，不会死黑。
    sun.intensity = keys.intensity;
    hemi.intensity = 0.20 + keys.intensity * 0.20;

    scene.background.copy(keys.sky);
    if (scene.fog) scene.fog.color.copy(keys.fog);

    // 亮度系数：供后期曝光使用
    global.__daylight = Math.max(0, Math.min(1, (elev + 0.18) / 0.55));
    global.__skyKeys = keys;
  }

  /* ============================================================
   * 11. 生物
   * ============================================================ */
  let mobManager = null;
  if (typeof MOBS.MobManager === 'function') {
    try { mobManager = new MOBS.MobManager(); } catch (e) { console.warn('[engine] 生物管理器创建失败', e); }
  }
  const creatures = global.VoxelCreatures.create(THREE);
  scene.add(creatures.group);

  function syncMobs() {
    creatures.update(mobManager?.mobs || []);
  }

  /* ============================================================
   * 12. 主循环
   * ============================================================ */
  let prev = performance.now();
  let fps = 60, hudTimer = 0, saveTimer = 0, unloadTimer = 0;

  function updatePlayer(dt) {
    if (typeof player.update === 'function') {
      try {
        player.update(dt, input, world);
        return;
      } catch (e) { /* 落到下面的兜底 */ }
    }
    // 兜底：模块缺失时仍能走动，便于定位问题
    const sin = Math.sin(player.yaw), cos = Math.cos(player.yaw);
    const speed = (input.sprint ? 7 : 4.5) * (player.flying ? 2.5 : 1);
    const fx = -sin, fz = -cos, rx = cos, rz = -sin;
    let mx = fx * (input.forward - input.back) + rx * (input.right - input.left);
    let mz = fz * (input.forward - input.back) + rz * (input.right - input.left);
    const len = Math.hypot(mx, mz) || 1;
    player.pos.x += (mx / len) * speed * dt * (len > 0.01 ? 1 : 0);
    player.pos.z += (mz / len) * speed * dt * (len > 0.01 ? 1 : 0);
  }

  function tick() {
    requestAnimationFrame(tick);
    const now = performance.now();
    // 暂停时只绘制发生改变的画面，避免在设置菜单里持续构建远处区块。
    if (!worldReady || contextLost || (!playing && !needsRender)) { prev = now; return; }
    needsRender = false;
    let dt = (now - prev) / 1000;
    prev = now;
    if (dt > 0.1) dt = 0.1;             // 卡顿后别让物理一次跳太远
    fps = fps * 0.92 + (1 / Math.max(dt, 1e-4)) * 0.08;

    // 输入 → 物理
    if (playing) {
      updatePlayer(dt);
      // Keep coordinates inside the v1 save format even while flying.
      const edge = 2 ** 31 - 0.5;
      player.pos.x = Math.max(-edge, Math.min(edge, player.pos.x));
      player.pos.z = Math.max(-edge, Math.min(edge, player.pos.z));
      player.pos.y = Math.min(1e6, player.pos.y);
    }

    // 掉出世界兜底
    if (player.pos.y < -10) {
      player.pos.y = 100;
      player.vel && (player.vel.y = 0);
    }

    // 相机
    const eye = eyePos();
    camera.position.set(eye.x, eye.y, eye.z);
    camera.rotation.set(player.pitch, player.yaw, 0);

    // 区块流式
    streamer.draw(Math.floor(player.pos.x / CHUNK_X), Math.floor(player.pos.z / CHUNK_Z), playing);
    if (++unloadTimer % 90 === 0) unloadFarChunks();

    // 昼夜
    if (playing) timeOfDay = (timeOfDay + dt / DAY_LENGTH) % 1;
    updateSky();

    // 挖掘 / 放置
    const hit = targetBlock();
    if (hit) {
      highlight.visible = true;
      highlight.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);

      const key = hit.x + ',' + hit.y + ',' + hit.z;
      if (key !== lastTargetKey) {
        lastTargetKey = key;
        if (breakProgress && typeof breakProgress.reset === 'function') breakProgress.reset();
      }

      if (mining) {
        let done = false;
        if (breakProgress) {
          try {
            breakProgress.update(dt, hit.block);
            done = typeof breakProgress.isDone === 'function' && breakProgress.isDone();
            const st = typeof breakProgress.stage === 'function' ? breakProgress.stage() : 0;
            crackEl.style.display = st > 0 ? 'block' : 'none';
            if (st > 0) crackEl.style.background = crackPattern(st);
          } catch (e) {
            done = true;    // 挖掘逻辑异常时直接破坏，别卡住
          }
        } else {
          done = true;
        }
        if (done) {
          breakBlockAt(hit);
          if (breakProgress && typeof breakProgress.reset === 'function') breakProgress.reset();
          crackEl.style.display = 'none';
        }
      } else {
        crackEl.style.display = 'none';
        if (breakProgress && typeof breakProgress.reset === 'function') breakProgress.reset();
      }
    } else {
      highlight.visible = false;
      breakProgress?.reset();
      lastTargetKey = '';
      crackEl.style.display = 'none';
    }

    // 生物
    if (playing && mobManager && typeof mobManager.update === 'function') {
      try {
        mobManager.update(dt, world, player, timeOfDay);
      } catch (e) { /* 生物更新失败不该拖垮整个游戏 */ }
    }
    syncMobs();

    // 音频听者跟随
    if (typeof SOUND.setListener === 'function') {
      try { SOUND.setListener(eye.x, eye.y, eye.z); } catch (e) {}
    }

    // 按时间间隔保存，低帧率也能按时落盘。
    if (playing && now - saveTimer >= 10000) saveNow();

    // HUD
    menu.updateTrail(playing);
    touch.update(player);
    if (now - hudTimer > 200) {
      hudTimer = now;
      const p = player.pos;
      debugEl.textContent =
        'VoxelCraft  ' + fps.toFixed(0) + ' fps\n' +
        'XYZ ' + p.x.toFixed(1) + ' / ' + p.y.toFixed(1) + ' / ' + p.z.toFixed(1) + '\n' +
        '区块 ' + world.chunks.size + '   模式 ' + (player.flying ? '飞行' : '生存') +
        (player.inWater ? '   游泳' : '') + '\n' +
        '时间 ' + (timeOfDay * 24).toFixed(1) + 'h   生物 ' + (mobManager && mobManager.mobs ? mobManager.mobs.length : 0);
    }

    // 后处理合成（Bloom + ACES 色调映射）；失败则退回直接渲染
    try {
      BloomFX.render(renderer, scene, camera);
    } catch (e) {
      if (!boot._bloomWarned) { boot._bloomWarned = true; console.warn('[engine] Bloom 渲染失败，已退回直出', e); }
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    }
  }

  // 十级裂纹覆盖：用噪声纹理当破坏进度，不引入外部图片
  let crackCache = {};
  function crackPattern(stage) {
    if (crackCache[stage]) return crackCache[stage];
    const size = 16;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const x = c.getContext('2d');
    x.clearRect(0, 0, size, size);
    const density = stage / 9;
    const cx = size / 2, cy = size / 2;
    for (let i = 0; i < 4 + stage * 2; i++) {
      const a = (i / (4 + stage * 2)) * Math.PI * 2 + stage;
      x.strokeStyle = 'rgba(0,0,0,' + (0.35 + density * 0.45) + ')';
      x.lineWidth = 1;
      x.beginPath();
      x.moveTo(cx, cy);
      let px = cx, py = cy;
      const len = 2 + density * 6;
      for (let s = 0; s < 3; s++) {
        px += Math.cos(a + s * 0.4) * len / 3;
        py += Math.sin(a + s * 0.4) * len / 3;
        x.lineTo(px, py);
      }
      x.stroke();
    }
    const url = 'url(' + c.toDataURL() + ')';
    crackCache[stage] = url;
    return url;
  }

  /* ============================================================
   * 13. 启动
   * ============================================================ */
  function saveNow() {
    if (!worldReady) return Promise.resolve(false);
    saveTimer = performance.now();
    return SAVE.savePlayer({
      pos: [player.pos.x, player.pos.y, player.pos.z],
      yaw: player.yaw, pitch: player.pitch, flying: player.flying,
      hotbar, selected: hotbarIndex, timeOfDay, trail: book.snapshot(),
    });
  }

  async function prepareClose() {
    // 导入过程中不要把旧世界的玩家状态写入新存档。
    if (playing) {
      playing = false;
      touch.show(false);
      if (document.pointerLockElement) document.exitPointerLock();
    }
    if (worldReady && !menu.busy()) await saveNow();
    return SAVE.flush();
  }

  async function restoreWorld(snapshot) {
    worldReady = false;
    for (const c of world.chunks.values()) disposeChunk(c);
    world.chunks.clear();
    world.overrides.clear();
    editor.clear();
    editStatus.hidden = true;
    if (mobManager) { mobManager.reset(); syncMobs(); }
    lastTargetKey = '';
    breakProgress?.reset();
    if (typeof PlayerClass === 'function') Object.assign(player, new PlayerClass());
    const state = snapshot.player;
    if (state) {
      player.pos.set(...state.pos);
      player.yaw = state.yaw;
      player.pitch = state.pitch;
      player.flying = state.flying;
    } else {
      placeAtSurface();
    }
    book.load(state?.trail);
    hotbar = (state?.hotbar || STARTER).slice();
    timeOfDay = state?.timeOfDay ?? 0.28;
    buildHotbar();
    selectHotbar(state?.selected ?? 0);
    await streamer.prepare(Math.floor(player.pos.x / CHUNK_X), Math.floor(player.pos.z / CHUNK_Z));
    needsRender = true;
    worldReady = true;
  }

  async function boot() {
    menu = global.VoxelMenu.mount({
      save: SAVE, book, player, blocks: BLOCKS, icon: blockIconURL, resume, saveNow, restoreWorld,
      currentId: currentBlockId, select: selectHotbar, selected: () => hotbarIndex, assign: assignBlock,
    });
    await restoreWorld({ player: await SAVE.loadPlayer() });
    const missing = [];
    // 后处理渲染目标的尺寸必须与画布一致，否则 Bloom 会错位
    BloomFX.setSize(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio());
    if (!atlas) missing.push('贴图图集');
    if (!buildMeshFn) missing.push('区块网格 (VoxelChunk)');
    if (!raycastFn) missing.push('射线拾取 (VoxelRaycast)');
    if (typeof PlayerClass !== 'function') missing.push('玩家物理 (VoxelPlayer)');
    if (missing.length) {
      loadingText.style.color = '#ff9c6b';
      loadingText.textContent = '降级运行，缺失: ' + missing.join('、');
      console.warn('[engine] 缺失模块:', missing.join(', '));
    } else {
      loadingText.textContent = '就绪 · 渲染距离 ' + RENDER_DIST + ' 区块';
    }
    menu.ready();
    tick();
  }

  global.VoxelEngine = { scene, camera, renderer, world, player, inventory, atlas, saveNow, prepareClose };
  global.VoxelEngine.ready = boot().catch(err => {
    console.error('[engine] 启动失败', err);
    loadingText.textContent = '启动失败，请检查游戏文件和存储空间';
    throw err;
  });

})(window);
