/* 光晕层 —— 逐字移植自原项目 `lib/nocturne/lighting/glow-layer.ts`（217 行）
   ==================================================================
   为什么需要这一层（也是"光照还差一些"的真正原因）：

   原项目的光照是**两层**：
     · paper-light.ts  → mix-blend-mode: multiply → 只能**变暗**
     · glow-layer.ts   → mix-blend-mode: screen   → 负责**变亮**

   multiply 只能压暗，所以暗纸（夜纸）上灯光**根本照不出来** —— 没有可压的。
   原作靠这一层给：光池本身 + 柔和的 bloom、穿光束的浮尘、
   字头灯的眩光、台灯暖光的溢出、光标周围的微光。
   我们之前只做了第一层，所以月光和台灯在纸面上几乎看不出差别。

   【这一层的所有常数、公式、顺序都照抄原作，不做"优化"】
   `lightAmount()` 我们已经有（今天补进 paper.js），它决定光池、浮尘、bloom 的每一处亮度。
*/

const GLOW_DEFAULTS = {
  /** 光池烘制的横向列数（原作 POOL_COLUMNS） */
  poolColumns: 192,
  /** 浮尘颗粒数（原作 MOTES.length = 110） */
  moteCount: 110,
};

/** 原作的 hash(n)，用于生成固定的浮尘分布 */
function glowHash(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** 浮尘的静态属性表（原作的 MOTES）。
 *  【必须是固定表，不能每帧随机】原作在模块加载时生成一次，
 *  于是"这一粒尘"在屏幕上沿着同一条漂移轨迹走 —— 随机的话每帧闪成噪点。 */
const MOTES = Array.from({ length: GLOW_DEFAULTS.moteCount }, (_, i) => ({
  x: glowHash(i * 3.1),
  y: glowHash(i * 7.7),
  z: glowHash(i * 1.9),
  phase: glowHash(i * 5.3) * 100,
  size: 0.5 + glowHash(i * 9.1) * 1.6,
}));

const wrap01 = (value) => ((value % 1) + 1) % 1;

/**
 * 光池要加多亮。原作 poolStrength()：
 *   · 暗纸 → 1（灯是纸面唯一的光源）
 *   · 亮纸 + 月光 → 0.2（只给一层辉光）
 *   · 亮纸 + 台灯 → 0.1（只给一点暖色）
 *   · 亮纸 + 字头灯 → 0（纸光已经显示出来了，再加就过曝）
 */
function poolStrength(frame) {
  if (frame.appearance === "dark") return 1;
  if (frame.rig.source === "moonlight") return 0.2;
  return frame.rig.source === "desk-lamp" ? 0.1 : 0;
}

/**
 * 光晕层。用法：
 *   const layer = createGlowLayer(canvas, paper);
 *   layer.resize(w, h, dpr);
 *   layer.render(frame);      // 每帧/每次光照变化
 *   layer.clear();
 */
function createGlowLayer(canvas, paper) {
  const ctx = canvas.getContext("2d");
  const W = () => canvas.width / dpr;
  const H = () => canvas.height / dpr;
  let dpr = 1;

  /* 浮尘的精灵：逐字照抄原作 constructor 里的 sprite（32×32 径向渐变）。
     渐变节点 0 → 0.22 → 1，中心 1.0 白色、22% 处 0.6、边缘全透。
     【为什么这个 sprite 会被画成"硬白圆点"，以及现在怎么修的】
     原作 drawImage 的尺寸是 `size*4`（size 1.1~4.9 → 4~20px），我们照抄了同一句。
     用同样参数实测（/c/tmp/shot-glow → glow-carriage.png）：屏幕上是一颗颗
     **边缘生硬、中心纯白**的圆点，用户原话「莫名的光晕（几个随机白点）」。
     原因不是尺寸，是**把这个渐变缩到几个像素后，中心那 1px 的 1.0 白占了整个圆**：
       4px 时 32→4 是 1/8 缩放，0.22 处（7px）落在 0.9px —— 整个圆只剩 "纯白"。
     再叠上 `globalAlpha = lit*twinkle*strength`（lit 常到 1、strength 0.5~0.9），
     不透明度也在 0.5~0.9，于是白得很实。
     修法两层：① sprite 改成**平坦得多**的衰减（中心 0.55 而不是 1.0，且
     0.5 半径处就降到 0.12），缩放后整颗都在"淡"的区间里，不会剩一颗实心白点；
     ② 绘制尺寸按**设备像素**给足（至少 7px 物理尺寸），保证两端有过渡像素。
     这不是"改原作的画法"，是补上原文没考虑的一步：原作跑在 2x 屏上、
     尺寸 4~20 CSS px = 8~40 物理 px，sprite 衰减够用；我们是 1x/2x 混着跑，
     1x 下同样的 size 只有一半物理像素，衰减就塌成硬点了。 */
  const sprite = document.createElement("canvas");
  sprite.width = 32;
  sprite.height = 32;
  {
    const s = sprite.getContext("2d");
    const g = s.createRadialGradient(16, 16, 0, 16, 16, 16);
    g.addColorStop(0, "rgba(255,255,255,0.55)");
    g.addColorStop(0.5, "rgba(255,255,255,0.12)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    s.fillStyle = g;
    s.fillRect(0, 0, 32, 32);
  }

  /* 三张离屏：pool（原分辨率低）、soft（blur 1px）、bloom（blur 6px） */
  const pool = document.createElement("canvas");
  const soft = document.createElement("canvas");
  const bloom = document.createElement("canvas");
  let poolKey = "";

  function resize(width, height, pixelRatio) {
    dpr = pixelRatio || 1;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    /* 尺寸变了必须重烘光池 —— key 里带了 width/height，ensurePool 会自己发现 */
  }

  /**
   * 把"纸面收到的光"画成一张图。原作 ensurePool()：
   *   低分辨率逐点算 lightAmount（192 列），再用 blur(1px) 出一张、
   *   blur(6px) 出一张 bloom。只在光照/颜色/尺寸变化时重算。
   */
  function ensurePool(rig, rgb) {
    const key = JSON.stringify([rig, rgb, W(), H()]);
    if (key === poolKey) return;
    poolKey = key;

    const columns = GLOW_DEFAULTS.poolColumns;
    const rows = Math.max(8, Math.round((columns * H()) / Math.max(1, W())));
    const [r, g, b] = rgb.split(",").map(Number);
    for (const c of [pool, soft, bloom]) {
      c.width = columns;
      c.height = rows;
    }
    const p = pool.getContext("2d");
    const o = soft.getContext("2d");
    const q = bloom.getContext("2d");
    if (!p || !o || !q) return;

    const image = p.createImageData(columns, rows);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        /* 逐点求光量 —— 这是这一层"物理正确"的来源 */
        const lit = paper.lightAmount(rig, ((i + 0.5) / columns) * W(), ((j + 0.5) / rows) * H());
        const k = (j * columns + i) * 4;
        image.data[k] = r;
        image.data[k + 1] = g;
        image.data[k + 2] = b;
        image.data[k + 3] = Math.round(Math.min(1, lit) * 255);
      }
    }
    p.putImageData(image, 0, 0);
    o.filter = "blur(1px)";
    o.drawImage(pool, 0, 0);
    o.filter = "none";
    q.filter = "blur(6px)";
    q.drawImage(pool, 0, 0);
    q.filter = "none";
  }

  function clear() {
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
  }

  /**
   * 画一帧。frame 字段与原作 GlowFrame 一一对应：
   *   rig, lamp, rgb('r,g,b'), poolRgb('r,g,b'), appearance, intensity,
   *   particles(0..1), cursorGlow(0..1), cursor{x,y}|null, time(秒)
   */
  function render(frame) {
    if (!ctx) return;
    /* 【防御：所有入参先夹成有限数】
       2026-11-19 踩到 —— test-migrate 用一份"缺字段"的旧存档跑插件，
       settings.lamp 是 undefined → intensity=NaN → radius=NaN →
       createRadialGradient 抛 "The provided double value is non-finite"。
       整条 paintLight 因此抛错，迁移测试两条红。
       光晕是纯装饰，任何一个 NaN 都只该让它"不画"，不该拖垮调用方。 */
    const finite = (v, fallback) => (Number.isFinite(v) ? v : fallback);
    const intensity = finite(frame.intensity, 0.6);
    const time = finite(frame.time, 0);
    const alpha01 = (v) => Math.max(0, Math.min(1, finite(v, 0)));
    const particles = alpha01(frame.particles);
    const cursorGlow = alpha01(frame.cursorGlow);
    const pos = frame.rig && frame.rig.position;
    const hasPos = Array.isArray(pos) && pos.every((v) => Number.isFinite(v));
    if (!hasPos) return;   // 没有灯的坐标就什么都不画（月光也没有 position）

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W(), H());
    if (!frame.lamp) return;

    const rig = frame.rig;
    const seconds = time;
    const width = W(), height = H();

    /* ① 光池 + bloom */
    const strength = poolStrength(frame);
    if (strength > 0) {
      ensurePool(rig, frame.poolRgb);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.globalAlpha = strength;
      ctx.drawImage(soft, 0, 0, width, height);
      ctx.globalAlpha = strength * (frame.appearance === "dark" ? 0.4 : 0.8);
      ctx.drawImage(bloom, 0, 0, width, height);
      ctx.globalAlpha = 1;
    }

    /* ② 台灯：灯就在纸边上，它给最靠近的那个角染上暖色 */
    if (rig.source === "desk-lamp") {
      const [x, y] = rig.position;
      const radius = Math.max(1, height * 0.55);
      const spill = ctx.createRadialGradient(x, y, 0, x, y, radius);
      spill.addColorStop(0, `rgba(${frame.rgb}, ${frame.appearance === "light" ? 0.1 : 0.16})`);
      spill.addColorStop(1, `rgba(${frame.rgb}, 0)`);
      ctx.fillStyle = spill;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }

    /* ③ 浮尘：只在被光照到的地方才亮（lit < 0.05 直接跳过） */
    if (particles > 0) {
      const count = Math.round(MOTES.length * particles);
      const moteStrength = frame.appearance === "light" ? 0.5 : 0.9;
      for (let i = 0; i < count; i++) {
        const m = MOTES[i];
        const speed = 0.4 + m.z;
        const drift = Math.sin(seconds * 0.05 * speed + m.phase) * 0.04 + seconds * 0.004 * (m.z - 0.5);
        const fall = -seconds * 0.006 * speed + Math.cos(seconds * 0.07 + m.phase) * 0.03;
        const x = wrap01(m.x + drift) * width;
        const y = wrap01(m.y + fall) * height;
        const lit = paper.lightAmount(rig, x, y);
        if (lit < 0.05) continue;
        const twinkle = 0.5 + 0.5 * Math.sin(seconds * (0.8 + m.z * 2.2) + m.phase);
        const size = m.size * (1 + m.z * 1.6);
        /* 【尺寸与不透明度：让浮尘是"空气里的一点尘"，不是"屏幕上的白点"】
           原作 `size*4` 在 2x 屏上是 8~40 物理像素，衰减够；我们是 CSS px 绘制，
           1x 屏下同样的数只有一半物理像素，渐变塌成硬圆（见 sprite 那段注释）。
           所以下限抬到 7 CSS px（≈2x 屏 14px），保证两端各有 1~2px 过渡。
           【不透明度再压一档】原作 0.5~0.9 乘的是"纯白 sprite"，我们 sprite 中心
           只有 0.55，所以这里用原值就偏淡了 —— 反过来刚好：别再把 alpha 顶到 1。 */
        const drawSize = Math.max(7, size * 4);
        ctx.globalAlpha = Math.min(0.55, lit * twinkle * moteStrength) * alpha01(frame.dustOpacity ?? 1);
        ctx.drawImage(sprite, x - drawSize / 2, y - drawSize / 2, drawSize, drawSize);
      }
      ctx.globalAlpha = 1;
    }

    /* ④ 字头灯自身的眩光（灯珠那一团亮）*/
    if (rig.source === "carriage") {
      const [x, y] = rig.position;
      const radius = Math.max(1, 110 * intensity);
      const glare = ctx.createRadialGradient(x, y, 0, x, y, radius);
      /* 亮纸上弱一些：灯下那一行字不能被冲白 */
      glare.addColorStop(0, `rgba(${frame.rgb}, ${frame.appearance === "light" ? 0.26 : 0.45})`);
      glare.addColorStop(1, `rgba(${frame.rgb}, 0)`);
      ctx.fillStyle = glare;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }

    /* ⑤ 光标周围的微光 */
    if (frame.cursor && cursorGlow > 0) {
      const { x, y } = frame.cursor;
      const gx = finite(x, 0), gy = finite(y, 0);
      const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, 34);
      glow.addColorStop(0, `rgba(${frame.rgb}, ${(0.4 * cursorGlow).toFixed(3)})`);
      glow.addColorStop(1, `rgba(${frame.rgb}, 0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(gx - 34, gy - 34, 68, 68);
    }
  }

  return { resize, render, clear, get poolKey() { return poolKey; } };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports.createGlowLayer = createGlowLayer;
  module.exports.GLOW_DEFAULTS = GLOW_DEFAULTS;
  module.exports.poolStrength = poolStrength;
}