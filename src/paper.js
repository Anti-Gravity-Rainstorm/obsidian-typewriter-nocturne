/* 纸张与光照：从 Typewriter Nocturne 移植
   ==================================================================
   来源：Chaosnap/Typewriter-Nocturne（MIT）
     app/nocturne/papers.ts            纸张色与表面参数（本文件 PAPERS 逐字照抄数值）
     app/nocturne/light-model.ts       irradiance / toneMap / windowGobo
     app/nocturne/lighting-math.ts     smoothstep / spreadToCosine / 对比度下限
     lib/nocturne/lighting/paper-light.ts
                                       GLSL 的 hash12 / noise / fbm / relief / albedo
   原实现跑 WebGL2 着色器；这里把同一批公式用 JS 写一遍，一次性算成一张纹理。
   公式是照搬的，不是"看着像"。
*/

/* ---------- 纸张（数值照抄 papers.ts） ----------

   【vellum 是我们加的第 7 个字段，原作没有】
   2026-11-19 用户问「你确定现在的羊皮纸不是洋葱纸换了个颜色？」——
   诊断实测：两者 grain 形状相关 **0.9818**，确实就是同一张 relief 换了色
   （surface 只差 crinkle 0.08 → 0.25 这一个斜率）。
   原作 parchment 靠 age（烧边/潮线/折痕）区分，但**烧边按整张纸边界算**，
   而我们的纸是无限延伸的（上下无限衔接），抄不过来。
   所以给羊皮纸补一个专属纹理层：动物皮打磨后的纵向细纹（见 bakeGrain 的 s.vellum 分支）。
   其余纸种 vellum = 0，纹理与之前逐像素一致。 */
const PAPERS = {
  onionskin: {
    id: "onionskin", name: "洋葱纸", paper: "#f2f1ea", ink: "#2a2019",
    surface: { crinkle: 0.08, felt: 0, laid: 0, linen: 0, mottle: 0.04, age: 0, vellum: 0 },
  },
  cotton: {
    id: "cotton", name: "棉浆纸", paper: "#eee6d5", ink: "#2a2019",
    surface: { crinkle: 0.3, felt: 1, laid: 0, linen: 0, mottle: 0.08, age: 0, vellum: 0 },
  },
  laid: {
    id: "laid", name: "帘纹纸", paper: "#f1e9d6", ink: "#2a2019",
    surface: { crinkle: 0.22, felt: 0, laid: 1, linen: 0, mottle: 0.18, age: 0, vellum: 0 },
  },
  linen: {
    id: "linen", name: "亚麻纸", paper: "#ebe5d8", ink: "#2a2019",
    surface: { crinkle: 0.2, felt: 0, laid: 0, linen: 1, mottle: 0.08, age: 0, vellum: 0 },
  },
  parchment: {
    id: "parchment", name: "羊皮纸", paper: "#efdfbd", ink: "#2a2019",
    surface: { crinkle: 0.25, felt: 0, laid: 0, linen: 0, mottle: 1, age: 0.75, vellum: 1 },
  },
  night: {
    id: "night", name: "夜纸", paper: "#1d1a20", ink: "#e6e1ea",
    surface: { crinkle: 0.3, felt: 0, laid: 0, linen: 0, mottle: 0.1, age: 0, vellum: 0 },
  },
};

const PAPER_IDS = Object.keys(PAPERS);

/* ---------- 噪声（GLSL 的 JS 版） ---------- */

const fract = (x) => x - Math.floor(x);

function hash12(x, y) {
  let px = fract(x * 0.1031);
  let py = fract(y * 0.1031);
  let pz = fract(x * 0.1031);
  const d = px * (py + 33.33) + py * (pz + 33.33) + pz * (px + 33.33);
  px += d; py += d; pz += d;
  return fract((px + py) * pz);
}

function noise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash12(ix, iy);
  const b = hash12(ix + 1, iy);
  const c = hash12(ix, iy + 1);
  const d = hash12(ix + 1, iy + 1);
  const top = a + (b - a) * ux;
  const bottom = c + (d - c) * ux;
  return top + (bottom - top) * uy;
}

function fbm(x, y) {
  let v = 0, a = 0.5;
  for (let i = 0; i < 5; i++) {
    v += a * noise(x, y);
    x = x * 2.03 + 17.1;
    y = y * 2.03 + 17.1;
    a *= 0.5;
  }
  return v;
}

/* ---------- 表面起伏与反照率（照 GLSL） ---------- */

const TURN = [0.8, -0.6, 0.6, 0.8];
const turn = (x, y) => [TURN[0] * x + TURN[2] * y, TURN[1] * x + TURN[3] * y];

function relief(p, s, seed) {
  const wx = fbm(p[0] * 0.012 + seed, p[1] * 0.012 + seed);
  const wy = fbm(p[0] * 0.012 + seed + 9.2, p[1] * 0.012 + seed + 9.2);
  const vein = fbm(p[0] * 0.02 + wx * 3, p[1] * 0.02 + wy * 3);
  const veins = 1 - Math.abs(vein * 2 - 1);
  let r = 0.35 * Math.pow(veins, 6) + 0.35 * noise(p[0] * 0.6, p[1] * 0.18) + 0.3 * noise(p[0] * 1.9, p[1] * 1.9);

  // 棉浆纸：毡化的细小齿面，不是褶皱
  if (s.felt > 0) {
    const q = turn(p[0], p[1]);
    const t0 = turn(q[0] * 0.95 + 5.3, q[1] * 0.95 + 5.3);
    const tooth = 0.62 * noise(q[0] * 0.45, q[1] * 0.45) + 0.38 * noise(t0[0], t0[1]);
    const felt = 0.7 * tooth +
      0.2 * noise(q[0] * 0.11 + 2.1, q[1] * 0.11 + 2.1) +
      0.1 * noise(q[0] * 0.5, q[1] * 0.12);
    r = r + (felt - r) * s.felt;
  }

  // 帘纹 + 链线
  const laidLines = 0.5 + 0.5 * Math.sin((p[1] * 6.2831) / 4.2);
  const chain = Math.exp(-Math.pow(((p[0] % 96) - 48) / 3.2, 2));
  r = r + (r * 0.6 + laidLines * 0.18 + chain * 0.35 - r) * s.laid;

  // 亚麻织纹
  const weave = 0.5 + 0.5 * Math.sin((p[0] * 6.2831) / 3.4) * Math.sin((p[1] * 6.2831) / 3.4);
  const slub = noise(p[0] * 0.07, p[1] * 1.3);
  return r + (r * 0.3 + weave * 0.5 + slub * 0.35 - r) * s.linen;
}

const smoothstep = (e0, e1, x) => {
  if (e0 === e1) return x < e0 ? 0 : 1;
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

function albedo(p, s, w, h, seed) {
  const ux = p[0] / w, uy = p[1] / h;
  const mottle = fbm(p[0] * 0.006 + seed, p[1] * 0.006 + seed) * 0.65 +
    fbm(p[0] * 0.022 + seed * 2, p[1] * 0.022 + seed * 2) * 0.35;
  const m = smoothstep(0.35, 0.8, mottle) * 0.85;
  const tint = [
    1 + (0.86 - 1) * m,
    0.985 + (0.74 - 0.985) * m,
    0.95 + (0.55 - 0.95) * m,
  ];
  const base = [
    1 + (tint[0] - 1) * s.mottle,
    1 + (tint[1] - 1) * s.mottle,
    1 + (tint[2] - 1) * s.mottle,
  ];

  const tone = [1, 1, 1];
  const edge = Math.min(Math.min(ux, 1 - ux) * w, uy * h);
  const ragged = edge + (fbm(p[0] * 0.05 + 3, p[1] * 0.05 + 3) - 0.5) * 26;
  const e = (1 - smoothstep(0, 46, ragged)) * 0.85;
  tone[0] *= 1 + (0.62 - 1) * e;
  tone[1] *= 1 + (0.45 - 1) * e;
  tone[2] *= 1 + (0.28 - 1) * e;

  // 霉斑：几十个格子里随机撒的小褐点
  const cell = [Math.floor(p[0] / 70), Math.floor(p[1] / 70)];
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = cell[0] + i, cy = cell[1] + j;
      if (hash12(cx + seed, cy + seed) <= 0.16) continue;
      const centre = [
        (cx + hash12(cx + 1.7, cy + 1.7)) * 70,
        (cy + hash12(cx + 4.1, cy + 4.1)) * 70,
      ];
      const radius = 1.5 + (6.5 - 1.5) * hash12(cx + 8.3, cy + 8.3);
      const spot = 1 - smoothstep(radius * 0.4, radius * 2.4, Math.hypot(p[0] - centre[0], p[1] - centre[1]));
      tone[0] *= 1 + (0.8 - 1) * spot * 0.7;
      tone[1] *= 1 + (0.62 - 1) * spot * 0.7;
      tone[2] *= 1 + (0.45 - 1) * spot * 0.7;
    }
  }

  // 潮线
  const tide = smoothstep(0.015, 0, Math.abs(fbm(p[0] * 0.004 + seed + 31, p[1] * 0.004 + seed + 31) - 0.58));
  tone[0] *= 1 + (0.82 - 1) * tide * 0.35;
  tone[1] *= 1 + (0.7 - 1) * tide * 0.35;
  tone[2] *= 1 + (0.52 - 1) * tide * 0.35;

  const fold = (p[1] - h * 0.5) / 2.5;
  const foldF = 1 - 0.08 * Math.exp(-fold * fold) + 0.03 * Math.exp(-Math.pow(fold - 2.2, 2));
  tone[0] *= foldF; tone[1] *= foldF; tone[2] *= foldF;

  const age = s.age;
  return [
    base[0] * (1 + (tone[0] - 1) * age),
    base[1] * (1 + (tone[1] - 1) * age),
    base[2] * (1 + (tone[2] - 1) * age),
  ];
}

/* ---------- 光照（照 light-model.ts） ----------
 *
 * 【为什么这里要改】
 * 之前 bakeLight 只会烘「一盏固定在左上的暖色台灯」，跟设置里的光照模式完全无关 ——
 * 于是用户切「字头灯 / 台灯 / 月光」，只有底部那 1/3 的 3D 机器在变，
 * 整页纸一动不动，看起来就是"光照模式没效果"。
 *
 * 原项目的光本来就打在纸上：lib/nocturne/lighting/paper-light.ts 输出
 * albedo × irradiance，用 mix-blend-mode: multiply 盖住整页。
 * 所以这里把 app/nocturne/light-model.ts 的 buildRig() 三分支照搬过来：
 *
 *   carriage   字头上一颗小灯（就在纸下沿），朝纸的上方打，距离近 → 衰减陡
 *   desk-lamp  桌面吊灯，位置更高，落到纸中上部
 *   moonlight  月光不是点光源，是**平行光**穿过窗棂，纸上有窗格与斜边
 *
 * 每种光源各自算一个 referenceIrradiance 来定曝光，保证"同样强度下亮度可比"。
 */

/* 光源清单的唯一真值（main.src.js 从这里取，别在两处手写） */
const LIGHT_SOURCES = ["carriage", "desk-lamp", "moonlight"];

/** 把设置里的值收敛成合法光源。非法值（旧配置/手改）落到 carriage。 */
function lightSourceOf(value) {
  return LIGHT_SOURCES.includes(value) ? value : "carriage";
}

/* 默认值照 app/nocturne/settings.ts 的 lighting 段，只把 source 拉出来当参数。
   windowScale / window.x,y 是本插件新增的可调项（原项目把它们写死在 light-model.ts 里）：
   原写法的窗格宽高各占纸面约 70%，窗心又偏左上，结果整圈窗框跑出纸外，
   看着像"整张纸被十字切开"。0.42 让窗格缩到约 29%×29%，正好落在纸内。 */
const LIGHT_DEFAULTS = {
  reach: 1,
  spread: 74,        // 度
  softness: 0.65,
  aim: 0,
  position: { x: 0.5, y: 0.1 },
  window: { columns: 3, rows: 2, slant: 0, x: 0.34, y: 0.23 },
  windowScale: 0.42,
  railOffset: 0,
};

function normalize(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** 光束半角（度）转成着色器用的 cosine 阈值 —— 照 lighting-math.ts 的 spreadToCosine */
const spreadToCosine = (degrees) => Math.cos((Math.min(170, Math.max(5, degrees)) * Math.PI) / 360);

/** 窗棂半宽（像素）：窗格越小棂越细，但有上下限 —— 照 light-model.ts 的 barHalfWidth */
const barHalfWidth = (paneWidth, paneHeight) =>
  Math.min(16, Math.max(4, 0.04 * Math.min(paneWidth, paneHeight)));

/** 沿一个轴的"透过窗棂的比例"：0 在棂上、1 在格心，soft 是边缘的模糊半径 */
function between(offset, cell, bar, soft) {
  const t = offset / cell;
  const fromBar = Math.abs(t - Math.round(t)) * cell;
  return smoothstep(bar - soft, bar + soft, fromBar);
}

/** 月光穿过窗框的比例 —— 照 light-model.ts 的 windowGobo() */
function windowGobo(rig, x, y) {
  const w = rig.window;
  const soft = Math.max(0.5, w.softness);
  // 斜射进来的光把矩形窗照成平行四边形，所以先在 x 上做一个剪切
  const sx = x - (y - w.y) * w.skew;
  const dx = sx - w.x;
  const dy = y - w.y;
  const across = smoothstep(-soft, soft, w.width / 2 - Math.abs(dx));
  const down = smoothstep(-soft, soft, w.height / 2 - Math.abs(dy));
  // 格与格之间的棂；窗框本身就是最外圈那道棂
  const paneWidth = w.width / w.columns;
  const paneHeight = w.height / w.rows;
  const bar = barHalfWidth(paneWidth, paneHeight);
  const open =
    between(dx + w.width / 2, paneWidth, bar, soft) *
    between(dy + w.height / 2, paneHeight, bar, soft);
  // 0.3 的底：即使落在窗棂上，也有散射光，不是硬黑边
  return across * down * (0.3 + 0.7 * open);
}

/** 纸面上一点的光照强度（曝光之前）—— 照 light-model.ts 的 irradiance() */
function irradiance(rig, x, y, normal = [0, 0, 1]) {
  if (rig.source === "moonlight") {
    // 平行光：没有距离衰减，只有入射角 + 窗棂遮挡
    const toLight = [-rig.direction[0], -rig.direction[1], -rig.direction[2]];
    return Math.max(0, norm0(normal, toLight)) * windowGobo(rig, x, y);
  }
  const toPoint = [x - rig.position[0], y - rig.position[1], -rig.position[2]];
  const d2 = Math.max(1, toPoint[0] ** 2 + toPoint[1] ** 2 + toPoint[2] ** 2);
  const ray = normalize(toPoint);
  const cone = smoothstep(rig.cosOuter, rig.cosInner, norm0(ray, rig.direction));
  const lambert = Math.max(0, -norm0(normal, ray));
  // 平方反比 + 朗伯余弦 —— 这两条是"灯越近越亮"的来源
  return (cone * lambert) / d2;
}

const norm0 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const toneMap = (v) => 1 - Math.exp(-Math.max(0, v));

/** 纸面上某点的"光量" [0,1)。
 *
 *  【光晕层全靠它】`glow-layer.ts` 里三处都调这个函数：
 *    · 光池的每一像素（192 列低分辨率 imageData）
 *    · 每颗浮尘的亮度（决定它亮不亮、多亮）
 *    · 光池的 bloom
 *  原实现是 `lib/nocturne/light-model.ts` 第 117 行，逐字对应：
 *    lightAmount(rig, x, y, normal) = toneMap(irradiance(rig, x, y, normal) * rig.exposure)
 *  我们之前只导出了 irradiance / toneMap，没有这个合成量，
 *  所以移植光晕层时得先把它补齐 —— 否则每处都要手写一遍乘法，容易漏 exposure。
 */
const lightAmount = (rig, x, y, normal) =>
  toneMap(irradiance(rig, x, y, normal) * (rig.exposure == null ? 1 : rig.exposure));

/**
 * 搭一套灯 —— 照 light-model.ts 的 buildRig()，三个分支逐一对应。
 *
 * @param {object} opts
 * @param {string} opts.source     carriage / desk-lamp / moonlight
 * @param {number} opts.headX      字头在纸上的 x（carriage 用）
 * @param {number} opts.railY      导轨在纸上的 y（carriage 用）
 * @param {number} [opts.reach]    0.2–2，灯照多远
 * @param {number} [opts.intensity] 0–2，基准强度
 * @returns {object} rig，带 exposure（让基准点正好落在 intensity 上）
 */
function buildRig(opts = {}) {
  const source = lightSourceOf(opts.source);
  const width = opts.width || 1200;
  const height = opts.height || 900;
  const reach = opts.reach ?? LIGHT_DEFAULTS.reach;
  const spread = opts.spread ?? LIGHT_DEFAULTS.spread;
  const softness = opts.softness ?? LIGHT_DEFAULTS.softness;
  const aim = opts.aim ?? LIGHT_DEFAULTS.aim;
  const intensity = opts.intensity ?? 1;
  const position = opts.position ?? LIGHT_DEFAULTS.position;
  /* 月光窗格三个参数：大小倍率 + 窗心位置（纸宽/纸高的比例）。
     默认值在 LIGHT_DEFAULTS 里，调用方（设置界面）只传用户显式调过的值。 */
  const windowScale = opts.windowScale ?? LIGHT_DEFAULTS.windowScale;
  const frame = {
    ...(opts.window ?? LIGHT_DEFAULTS.window),
    x: opts.windowX ?? opts.window?.x ?? LIGHT_DEFAULTS.window.x,
    y: opts.windowY ?? opts.window?.y ?? LIGHT_DEFAULTS.window.y,
  };

  const halfAngle = Math.acos(spreadToCosine(spread));
  const cosOuter = Math.cos(halfAngle);
  const cosInner = Math.cos(halfAngle * (1 - 0.85 * softness));
  const base = {
    source,
    position: [0, 0, 1],
    direction: [0, 0, -1],
    cosOuter,
    cosInner,
    exposure: 1,
    window: { x: width / 2, y: height / 2, width, height, columns: 3, rows: 2, softness: 8, skew: 0 },
  };

  let rig;
  /** 基准点上收到多少光 —— 曝光按它定，所以"强度"在三种光源间可比 */
  let referenceIrradiance;

  const swivel = (Math.max(-45, Math.min(45, aim)) * Math.PI) / 180;

  if (source === "carriage") {
    /* 字头上的小灯：就在纸下沿之上一点点（12 + 2% 纸高），朝纸的上方打。
       headX / railY 由调用方给（字头在哪、导轨在哪），没给就用纸中线。

       【railOffset：把光池整体上/下挪】
       用户原话「字头灯的光照应该更靠下一点」。
       光池中心**不在** railY 上：灯挂在 (headX, railY)、朝 railY − throwLength 打，
       实体光池落在灯与瞄准点之间，比 railY 高 150~200px。
       但 railOffset 与光池位移是 1:1 的（+40 → 光池中心下移 40px，实测线性），
       所以这里直接把 railY 加上偏移量，"往下挪多少"就等于"光池往下挪多少"，
       不必再算第二套几何。正数 = 光池往下。
       具体默认值按纸面实测定，见 main.src.js 的 DEFAULT_SETTINGS.railOffset。 */
    const headX = opts.headX ?? width / 2;
    const railY = (opts.railY ?? height * 0.7) + (opts.railOffset ?? 0);
    const lamp = [headX, railY, 12 + 0.02 * height];
    const throwLength = 0.6 * reach * height;
    const target = [headX + Math.tan(swivel) * throwLength, railY - throwLength, 0];
    rig = {
      ...base,
      position: lamp,
      direction: normalize([target[0] - lamp[0], target[1] - lamp[1], target[2] - lamp[2]]),
    };
    // 基准点取"光柱正中间往前 0.5 reach"，不是灯本身（灯脚下必然是 1/d² 无穷大）
    const refLength = 0.5 * reach * height;
    referenceIrradiance = irradiance(rig, headX + Math.tan(swivel) * refLength, railY - refLength);
  } else if (source === "desk-lamp") {
    // 桌面吊灯：越高照得越远（reach），落在纸中上部（0.55h）
    const lamp = [position.x * width, position.y * height, (0.3 + 0.4 * reach) * height];
    const dx = width * 0.5 - lamp[0];
    const dy = height * 0.55 - lamp[1];
    const c = Math.cos(swivel);
    const sn = Math.sin(swivel);
    const target = [lamp[0] + dx * c - dy * sn, lamp[1] + dx * sn + dy * c, 0];
    rig = {
      ...base,
      position: lamp,
      direction: normalize([target[0] - lamp[0], target[1] - lamp[1], target[2] - lamp[2]]),
    };
    referenceIrradiance = irradiance(rig, target[0], target[1]);
  } else {
    /* 月光：40° 仰角的平行光，从窗外斜穿进来，在纸上留下带窗棂的一块。
       注意这里没有 position —— 平行光只有方向。 */
    const azimuth = Math.atan2(0.5 - position.y, 0.5 - position.x) + swivel;
    const elevation = (40 * Math.PI) / 180;
    const direction = normalize([
      Math.cos(azimuth) * Math.cos(elevation),
      Math.sin(azimuth) * Math.cos(elevation),
      -Math.sin(elevation),
    ]);
    /* 【窗格尺寸参数化】
       用户报"窗外月光模式的窗户投影太大了，缩小点"。
       原实现把窗格定成"能盖住大半张纸"：窗宽 ≈ 0.70·纸宽、窗高 ≈ 0.70·纸高，
       而且窗心在 (0.34w, 0.23h) 一带 —— 左缘 −11、上缘 −97，整圈窗框跑到纸外，
       看起来就是"整张纸被一个巨大的十字切成四块"，没有"窗外一扇窗"的感觉。

       现在拆成三个独立参数（都相对纸的尺寸，换窗口大小时比例不变）：
         windowScale  窗格大小倍率，1 = 旧行为；默认 0.42
         windowX/Y    窗心位置（0..1 的纸宽/纸高比例）
       窗格里的行/列数、棂的粗细、斜切都还是照原项目。 */
    const paneBase = (Math.min(width * 0.62, height * 0.7) * reach) / 2;
    const pane = Math.max(30, paneBase * windowScale);
    rig = {
      ...base,
      direction,
      window: {
        x: width * frame.x,
        y: height * frame.y,
        width: pane * frame.columns,
        height: pane * frame.rows,
        columns: frame.columns,
        rows: frame.rows,
        // 光在路上被散射 → 窗边和窗棂都糊，softness 越大越糊
        softness: 4 + 40 * softness,
        // 默认正立；slant 让窗斜过来，像贴着侧面打进来的光
        skew: Math.tan((Math.max(-35, Math.min(35, frame.slant)) * Math.PI) / 180),
      },
    };
    // 平行光没有位置，基准就是"斜射的余弦"（窗格中心不受棂影响）
    referenceIrradiance = Math.max(0, -direction[2]);
  }

  return { ...rig, exposure: referenceIrradiance > 0 ? intensity / referenceIrradiance : 0 };
}

/** 兼容旧调用点（测试里用的是 deskRig(w,h,opts)）：等价于一次 desk-lamp 的 buildRig */
function deskRig(w, h, opts = {}) {
  return buildRig({ ...opts, source: "desk-lamp", width: w, height: h, aim: opts.aim ?? 0 });
}

/* ---------- 对比度（照 color.ts / lighting-math.ts） ---------- */

function toUnit(hex) {
  const h = hex.replace("#", "");
  return [
    parseInt(h.slice(0, 2), 16) / 255,
    parseInt(h.slice(2, 4), 16) / 255,
    parseInt(h.slice(4, 6), 16) / 255,
  ];
}

const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
function contrast(a, b) {
  const la = lum(a), lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** 环境光的下限：再暗下去，墨与纸的对比就会低于 minRatio。 */
function ambientFloor(ink, paper, minRatio) {
  const i = toUnit(ink), p = toUnit(paper);
  const target = Math.min(minRatio, contrast(i, p));
  let low = 0, high = 1;
  for (let k = 0; k < 24; k++) {
    const mid = (low + high) / 2;
    if (contrast(i.map((v) => v * mid), p.map((v) => v * mid)) >= target - 1e-9) high = mid;
    else low = mid;
  }
  return high;
}

module.exports = {
  PAPERS,
  PAPER_IDS,
  relief,
  albedo,
  deskRig,
  buildRig,
  irradiance,
  windowGobo,
  toneMap,
  lightAmount,
  lookOf,
  ambientFloor,
  contrast,
  toUnit,
  noise,
  fbm,
  LIGHT_SOURCES,
  lightSourceOf,
  LIGHT_DEFAULTS,
  spreadToCosine,
  barHalfWidth,
};

/* ---------- 烘焙：把纸面与光照算成一张图 ---------- */

/**
 * 算一张纸的纹理。
 * @param {string} id        PAPER_IDS 之一
 * @param {number} w,h       纸的逻辑尺寸（像素）
 * @param {number} scale     采样倍数：2 = 半分辨率（纸不需要高分辨率）
 * @param {number} lamp      灯光强度 0–1
 * @returns {{width:number,height:number,data:Uint8ClampedArray,floor:number}}
 */
function bake(id, w, h, scale = 3, lamp = 0.55) {
  const spec = PAPERS[id] || PAPERS.onionskin;
  const s = spec.surface;
  const seed = (id.length * 7.31) % 100;

  const outW = Math.max(1, Math.round(w / scale));
  const outH = Math.max(1, Math.round(h / scale));
  const data = new Uint8ClampedArray(outW * outH * 4);

  const base = toUnit(spec.paper);
  // 环境光下限：灯照不到的地方也不能把对比压没
  const floor = Math.max(0.78, ambientFloor(spec.ink, spec.paper, 4.5));
  const rig = deskRig(w, h, { reach: 0.55 + 0.35 * lamp, spread: 58 });
  const reference = irradiance(rig, w * 0.5, h * 0.55);
  const exposure = reference > 0 ? lamp / reference : 0;

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const px = x * scale, py = (outH - 1 - y) * scale; // 纹理坐标向上

      const a = albedo([px, py], s, w, h, seed);

      // 法线：由 relief 的梯度近似（原实现同样由相邻采样求差）
      const e = 2.4;
      const h0 = relief([px, py], s, seed);
      const hx = relief([px + e, py], s, seed);
      const hy = relief([px, py + e], s, seed);
      const slope = 1.2 + 3.0 * s.crinkle;
      const n = normalize([-(hx - h0) * slope, -(hy - h0) * slope, 1]);

      const E = irradiance(rig, px, py, n) * exposure;
      const light = toneMap(E); // 0–1

      // 环境光 + 灯光；灯光带一点暖色（原主题的灯是暖的）
      const warm = [1.0, 0.985, 0.94];
      const ambient = [0.99, 0.965, 0.92];
      const k = [floor * ambient[0], floor * ambient[1], floor * ambient[2]];
      const i = (y * outW + x) * 4;
      data[i] = Math.round(255 * clamp01(base[0] * a[0] * (k[0] + (1 - k[0]) * light * warm[0])));
      data[i + 1] = Math.round(255 * clamp01(base[1] * a[1] * (k[1] + (1 - k[1]) * light * warm[1])));
      data[i + 2] = Math.round(255 * clamp01(base[2] * a[2] * (k[2] + (1 - k[2]) * light * warm[2])));
      data[i + 3] = 255;
    }
  }

  return { width: outW, height: outH, data, floor };
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

module.exports.bake = bake;

/* ---------- 可平铺的纸纹（无缝 + 可无限上下衔接） ----------
 *
 *  【为什么不能直接用 albedo() 做平铺块】
 *  用户原话：「纸纹可以粗一些（现在的纸纹相比原作应该是缩小了……一段纹理在纸上
 *  重复）。但是原作也有缺陷（它的纸纹不滚动），而我们是滚动的，所以需要能上下
 *  无限衔接的纸纹」。
 *
 *  现在的 bakeAlbedo(256) 有两个硬伤，都能在像素上量出来：
 *    ① 它把**整张纸**的烧边（`tone *= 1+(0.62-1)*e`，按 ux/uy 到边距算）、
 *       中间那道折痕（`foldF` 按 p[1] - h*0.5 算）、霉斑、潮线一并烘了进去。
 *       整张纸只烘一次时这些是"纸的特征"；切成 256 平铺之后，
 *       每块四周都自带一圈暗框 + 中间一道折痕 → 屏幕上就是一张网格。
 *    ② noise()/fbm() 是非周期噪声，块与块在接缝处对不上（实测接缝差 25~59 级）。
 *
 *  所以平铺块必须满足两件事：**环形噪声**（格点索引按周期取模）
 *  + **只烘"表面"**（颗粒、斑驳、霉点），烧边/折痕/潮线这些"整张纸"的东西留在别处。
 *
 *  【为什么是两层】单层平铺块无论多大，周期 = 块尺寸，屏幕上总有能看出重复的距离。
 *  两层**互质**周期把合成周期推到 lcm(512, 1455) = 744960px ≈ 931 屏，视觉上等于"无穷"：
 *    · grain  512  烘 1:1，显示 1:1        —— 细颗粒、纤维
 *    · mottle 485  烘 1:1，显示 3×（1455） —— 大斑驳、霉点（本身是软的，放大看不出来）
 *  CSS 侧用 background-blend-mode: multiply 把两层逐像素相乘，等价于 compose()。
 */

/* 平铺周期（px）。改这三个数必须同步改 styles.css 的 background-size ——
   所以 paintPaper() 会把实际尺寸写成 CSS 变量，别在 css 里写死。 */
const TILE = {
  grain: 512,          // 颗粒层，烘多少就显示多少
  /* 【mottle 取 485，不取 486】486×3 = 1458，而 gcd(512, 1458) = **2** ——
     不是互质。合成周期只剩 373248px（467 屏），是我原以为的一半。
     485×3 = 1455，gcd(512, 1455) = 1，合成周期 744960px ≈ 930 屏。
     差 1px 换一倍周期，没有任何理由不换。
     【这条是测试抓出来的】我原来在注释里写"486 与 512 互质"，
     那是心算错的；`test-paper-tile.js` 里断言 gcd(g1,g2)===1 直接报警。 */
  mottle: 485,
  mottleZoom: 3,       // 斑驳层显示放大倍数 → 1455px
};

/* 【纹理尺度：不做缩放，1:1 照原作】
 *
 * 上一版这里有个 TILE_SCALE = 1.7，理由是"原作主波长 83px，用户要粗一些"。
 * 那是**误读**：用户说的「一段纹理在纸上重复」不是"要更粗"，
 * 是"平铺块太小、能看出同一段纹理又出现一遍"（块 256）。
 * 把每一条频率都 ×1.7 的结果是：原作中频纤维 1.67×5.56px → 2.8×9.4px，
 * 细齿 0.53px → 0.9px，但**低频皱褶**同时被放大 1.7 倍，
 * 而皱褶是 fbm 里最显眼的一层 —— 屏幕上就是一片一片的圆丘，
 * 近看不像纸、远看像水泥墙。用户截图就是这个。
 *
 * 原作的比例是对的，别再动。要"不重复"，靠的是**两层互质周期**
 * （grain 512 + mottle 485×3），不是把纹理吹大。
 *
 * 下面这些常数全部照抄 paper-light.ts::relief() 里的频率。 */
const W_MOTTLE = 166;   // albedo 的 fbm(p*0.006) 主波长 ≈ 166px

const wrap = (a, n) => ((a % n) + n) % n;

/** 周期性 hash：格点坐标先按**各自**周期取模，于是 hash12 在边界处自然接上。
 *
 *  【必须两个周期分开】踩过：原型共用一个 P。拉丝那层 x 周期是 toothCells*3、
 *  y 周期只有 toothCells，y 用大周期取模 → 跨 v=1 时格点从 23 跳到 0，
 *  hash 值对不上，纵向接缝实测是相邻行的 4.7 倍（肉眼一条硬线）。
 *  横向因为 x 周期正好用对，接缝比 0.78~1.41（看不见）。 */
const hashP = (i, j, Px, Py) => hash12(wrap(i, Px), wrap(j, Py));

/** 周期性 value noise。Px / Py 是**格点**周期（不是像素周期），可分别给。 */
function noiseP(x, y, Px, Py) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hashP(ix, iy, Px, Py), b = hashP(ix + 1, iy, Px, Py);
  const c = hashP(ix, iy + 1, Px, Py), d = hashP(ix + 1, iy + 1, Px, Py);
  const top = a + (b - a) * ux;
  const bottom = c + (d - c) * ux;
  return top + (bottom - top) * uy;
}

/** 周期性 fbm。cells 是基频格点数；每层 ×2，所以周期始终是 cells 的整数倍 ——
 *  【必须是整数倍】。原型里用过 toothCells*2.4，非整数直接毁掉周期，
 *  实测纵向接缝差 2~6 倍。x/y 周期可以不同（拉丝层就是 3:1）。 */
function fbmT(u, v, cellsX, cellsY, oct, seed) {
  let sum = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += amp * noiseP(u * cellsX * f + seed * 13.7, v * cellsY * f + seed * 7.3,
      cellsX * f, cellsY * f);
    norm += amp;
    f *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

/** 从低分辨率场里双线性采样（按周期取模）。烘大场之前先算 1/4 分辨率的低频。 */
function sampleField(f, N, u, v) {
  const x = u * N - 0.5, y = v * N - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const g = (i, j) => f[wrap(j, N) * N + wrap(i, N)];
  const a = g(x0, y0), b = g(x0 + 1, y0), c = g(x0, y0 + 1), d = g(x0 + 1, y0 + 1);
  const top = a + (b - a) * fx, bottom = c + (d - c) * fx;
  return top + (bottom - top) * fy;
}

/* ---------- 平铺纹理（v6：照抄原作频率，只做"周期化"） ---------- */

/* 斑驳层的最低强度（见 bakeMottle 里那段注释：它是唯一把可见重复推远的一层） */
const MOTTLE_FLOOR = 0.32;

/** 细颗粒层：输出**灰阶乘数**（255 = 不变暗），叠在纸色上用 multiply。
 *
 *  【频率全部照抄 paper-light.ts::relief()，一项不改】
 *    低频皱褶   fbm(p*0.012)           主波长 ≈83px，权重 0.35 且**只经 veins⁶**
 *    中频纤维   noise(0.6x, 0.18y)      格距 1.67×5.56px，权重 0.35
 *    细齿       noise(1.9x, 1.9y)      格距 0.53px，权重 0.30
 *    帘纹       sin(y*2π/4.2)          格距 4.2px
 *    链线       exp(-((x%96-48)/3.2)²) 96px 一组
 *    亚麻       sin(x*2π/3.4)·sin(y*2π/3.4)  格距 3.4px
 *
 *  【为什么不能"自己拍一套频率"】上一版就是这么坏的：把低频权重抬到 0.74、
 *  中频放在 21px、细齿放在 6.4px —— 结果整张纸只剩 21px 一格的圆丘，
 *  纸的"纤维感"（1.67px 与 0.53px 那两层）几乎没了。用户截图里
 *  那些圆疙瘩就是它，近看完全不像纸。
 *
 *  平铺靠的是**每个频率的周期都取整到块尺寸的整数分之一**，
 *  细节见下面 axisCells() 的注释。
 *  @param {number} size   平铺像素尺寸（= 显示尺寸）
 */
function bakeGrain(id, size = TILE.grain) {
  const spec = PAPERS[id] || PAPERS.onionskin;
  const s = spec.surface;
  const seed = (id.length * 7.31) % 100;

  /* 【把"每 px 多少格"换成"整块多少格"，且必须是整数】
     非整数会毁掉周期：跨接缝时格点从 k-0.3 跳到 0，hash 对不上 → 一条硬线。
     取整的代价是格距差 0.01~0.03px，肉眼不可见（原作 1.67px → 1.673px）。 */
  const axisCells = (perPx) => Math.max(1, Math.round(perPx * size));

  /* 低频皱褶 + 领域扭曲的位移场：原作是
     w = vec2(fbm(p*0.012), fbm(p*0.012 + 9.2))
     veins = 1 − |fbm(p*0.02 + w*3)|*2 − 1|
   两场都是低频（主波长 83px / 50px），按 1/4 分辨率算足够：
   它们只负责"把 veins 的坐标揉皱"，本身不提供高频细节。 */
  const N = Math.max(32, Math.round(size / 4));
  const macroCells = Math.max(2, Math.round(size / 83));    // 0.012/px → 83px
  const veinCells = Math.max(2, Math.round(size / 50));     // 0.02/px  → 50px
  const warp = new Float32Array(N * N * 2);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      warp[(y * N + x) * 2] = fbmT(u, v, macroCells, macroCells, 5, seed);
      warp[(y * N + x) * 2 + 1] = fbmT(u, v, macroCells, macroCells, 5, seed + 9.2);
    }
  }
  const sampleWarp = (u, v) => {
    const x = u * N - 0.5, y = v * N - 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = x - x0, fy = y - y0;
    const g = (i, j, k) => warp[(wrap(j, N) * N + wrap(i, N)) * 2 + k];
    const a0 = g(x0, y0, 0), b0 = g(x0 + 1, y0, 0), c0 = g(x0, y0 + 1, 0), d0 = g(x0 + 1, y0 + 1, 0);
    const a1 = g(x0, y0, 1), b1 = g(x0 + 1, y0, 1), c1 = g(x0, y0 + 1, 1), d1 = g(x0 + 1, y0 + 1, 1);
    const t0 = a0 + (b0 - a0) * fx, b0c = c0 + (d0 - c0) * fx;
    const t1 = a1 + (b1 - a1) * fx, b1c = c1 + (d1 - c1) * fx;
    return [t0 + (b0c - t0) * fy, t1 + (b1c - t1) * fy];
  };

  /* veins 本体是 fbm(p*0.02 + w*3)。它必须**逐像素**算：领域扭曲的意义
     就是把低频搬来搬去，降分辨率再插值等于把扭曲抹平。
     八度用 3（原作 5）——这一层最终被 pow(·,6) 压成窄脊，
     更高八度贡献 < 2%，而 5 个八度会让烘焙慢一倍。 */

  /* 中频纤维 / 细齿：格数就是原作每 px 格数 × size。
     1.67px 格 ↔ 0.6 格/px；5.56px ↔ 0.18 格/px；0.53px ↔ 1.9 格/px。 */
  const fibresX = axisCells(0.6);     // 拉丝：横密（1.67px）
  const fibresY = axisCells(0.18);    // 拉丝：纵疏（5.56px）
  const fineCells = axisCells(1.9);   // 细齿（0.53px）
  const kLaid = axisCells(1 / 4.2);   // 帘纹：4.2px 一格
  const kLinen = axisCells(1 / 3.4);  // 亚麻：3.4px 一格
  const chainCells = axisCells(1 / 96); // 链线：96px 一组

  /* 【强度：照原作那条链路，不是自己拍一个增益】
     LIGHT 着色器里：
       relief = uRelief * (1 - 0.4*lit)      （灯下安静一点，这里取 lit 的常态）
       bound  = (0.16*crinkle + 0.04) * relief
       irr   *= clamp(1 + (-nx*0.35 - ny*0.55)*(0.6 + 2.2*crinkle)*relief, 1-bound, 1+bound)
     其中 uRelief = 2 * paperIllumination。纸纹烘焙只负责 nx/ny 的形状，
     幅度必须由 bound 收 —— 上一版直接拿 GRAIN_GAIN 压灰度，等于把
     原作的 bound 夹子换成了一个我拍的数字，纸种之间强度比例全歪了。 */
  const RELIEF = 2;                   // paperIllumination 常态 = 1
  const bound = (0.16 * s.crinkle + 0.04) * RELIEF;

  const H = (uu, vv) => {
    /* 【veins：原作 0.35 * pow(veins, 6)】
       这是"纸的细筋"——只有闭合度很高（veins→1）的窄脊才亮，
       6 次方把它压成一条条细线而不是圆丘。上一版把这一项换成了
       平滑 fbm 本身（权重 0.74），所以整张纸变成一片丘 —— 就是这个错。

       【坐标必须真的被扭曲】原作 veins = 1 − |2*fbm(p*0.02 + w*3) − 1|，
       其中 w = vec2(fbm(p*0.012), fbm(p*0.012+9.2))。上一版只取了 w 的 x 分量
       且不乘 3，等于几乎没扭曲 —— 脊变成了一团团，而且梯度小。
       这里补到位：两个分量都取，位移 ×3。 */
    const w = sampleWarp(uu, vv);
    /* 【单位换算：w*3 是**噪声格**位移，所以除以 veinCells，不是除以 size】
       原作：vein = fbm(p*0.02 + w*3)，fbm 的实参单位就是"格"，
       所以位移 = 3w 格。这里 fbmT 的实参是归一化 u ∈ [0,1]，内部再乘 cells，
       于是 u 空间里 1 格 = 1/veinCells，位移应写 (3w) / veinCells。
       换算下来正好是 3w 格 —— 与原作逐字一致。

       【2026-11-19 用户报「不像原项目」，根因就是这里】
       上一版写的是 `(w*3) / (size / veinCells)`，分母里**多乘了一个 size**：
         size=512, veinCells=10 → 旧位移 = 3w/51.2 格 ≈ 0.29 格（w=0.5）
         正确                      = 3w/... = 1.50 格
       实测弱 **5.12 倍**。后果：veins 的脊几乎没被揉皱，从原作那种
       "缠绕的细筋"退化成一道道**平直的等高线** —— 形似而神不似，
       正是"纸没问题但不像原作"的来源。 */
    const veinShiftX = (w[0] * 3) / veinCells;
    const veinShiftY = (w[1] * 3) / veinCells;
    const vein = fbmT(uu + veinShiftX, vv + veinShiftY, veinCells, veinCells, 3, seed + 3.3);
    const veins = 1 - Math.abs(vein * 2 - 1);
    let h = 0.35 * Math.pow(veins, 6)
      + 0.35 * noiseP(uu * fibresX, vv * fibresY, fibresX, fibresY)
      + 0.30 * noiseP(uu * fineCells, vv * fineCells, fineCells, fineCells);

    if (s.felt > 0) {
      /* 棉浆纸：毡化的细小齿面（TURN 旋转后 noise）
         原作 q = TURN*p; tooth = 0.62*noise(q*0.45) + 0.38*noise(TURN*q*0.95+5.3)
         TURN 是 0.8/−0.6,0.6/0.8 —— 旋转后仍是整数格才不破周期：
         0.45*size 与 0.95*size 都要取整。 */
      const toothA = axisCells(0.45);
      const toothB = axisCells(0.95);
      /* 旋转 36.87° 在整格网格上不是整数映射，所以这里**不旋转坐标**，
         而是让两张噪声**各用不同的各向异性**来近似"纤维朝各个方向"。
         视觉上等价（都是细密的圆齿），但周期严格成立。 */
      const tooth = 0.62 * noiseP(uu * toothA, vv * toothA, toothA, toothA)
        + 0.38 * noiseP(uu * toothB, vv * toothB, toothB, toothB);
      const felt = 0.7 * tooth
        + 0.2 * noiseP(uu * axisCells(0.11), vv * axisCells(0.11),
          axisCells(0.11), axisCells(0.11))
        + 0.1 * noiseP(uu * axisCells(0.5), vv * axisCells(0.12),
          axisCells(0.5), axisCells(0.12));
      h = h + (felt - h) * s.felt;
    }
    if (s.laid > 0) {
      /* 帘纹 + 链线。原作 r*0.6 + laidLines*0.18 + chain*0.35：
         帘纹是**每 4.2px 一条横线**，链线是每 96px 一条竖亮线。
         权重 0.18 / 0.35 是原作值，不是调的。 */
      const line = 0.5 + 0.5 * Math.sin(2 * Math.PI * kLaid * vv);
      /* 链线：把 96px 周期换成整块里的整数条，峰位置随取整微移（<0.5px） */
      const period = 1 / chainCells;
      const t = ((uu % period) + period) % period;
      const chain = Math.exp(-Math.pow((t / period - 0.5) * period * size / 3.2, 2));
      h = h + (h * 0.6 + line * 0.18 + chain * 0.35 - h) * s.laid;
    }
    if (s.linen > 0) {
      /* 亚麻：r*0.3 + weave*0.5 + slub*0.35。slub 是 noise(0.07x, 1.3y)
         —— 横向极疏（14.3px）、纵向极密（0.77px）的"竹节"。 */
      const weave = 0.5 + 0.5 * Math.sin(2 * Math.PI * kLinen * uu) *
        Math.sin(2 * Math.PI * kLinen * vv);
      const slub = noiseP(uu * axisCells(0.07), vv * axisCells(1.3),
        axisCells(0.07), axisCells(1.3));
      h = h + (h * 0.3 + weave * 0.5 + slub * 0.35 - h) * s.linen;
    }
    if (s.vellum > 0) {
      /* 【羊皮纸：独立的皮革粒面 —— 不用原作 relief 结构】
       *
       * 2026-11-19 用户问「你确定现在的羊皮纸不是洋葱纸换了个颜色？」
       * 实测确认**是的**：原作 relief() 只认 felt/laid/linen/crinkle，
       * parchment 与 onionskin 都是 (0,0,0,x)，只差一个斜率，形状相关 0.9983。
       * 原作靠 age 的烧边/潮线/折痕区分，但那些都依赖"整张纸有边界"，
       * 我们的纸无限平铺，一铺就是方框网格（实测见过那圈矩形）。
       *
       * 所以这一层**独立 return**，不与 relief 混合 —— 混合等于"它是 relief 的变体"，
       * 那永远消不掉 0.9983。
       *
       * 【前几版为什么都不像，别重犯】
       *  ① 单组各向异性 + x 松 y 密 → 密集**横条纹**（像编织布）。
       *  ② fbm + 只 2 格 → 单波长被高八度拉成**细长毛丝**。
       *  ③ mix(h, vellumH, 1.0) 整个**替换** relief → 纤维全没，
       *     横向邻差 17.85 → 0.59 级（差 30 倍），纸上没纹理。
       *  ④ 潮线/折痕按整张纸算 → 平铺后出现**一个大方框**。
       *  ⑤ 单八度 noiseP + 26px 粗格 → 等值线是**Z 形折线**，
       *     屏幕上是"碎石/马赛克"，不是圆润的皮粒。
       *
       * 【这一版的要点：泡状要圆润，必须多八度】
       * 皮革粒面的视觉是"一堆挤在一起的圆泡"。单八度噪声的等值线是折线，
       * 两个八度叠加后轮廓才变圆。所以 pebble 用 fbmT(3 八度)。
       * 毛孔只在粒面之上做轻微拉长调制（±18%），不单独成型，避免碎段。
       */
      /* 皮革粒面：约 26px 的泡状起伏，3 个八度 → 轮廓圆润 */
      const pebbleCells = Math.max(6, Math.round(axisCells(0.038)));  // 26px
      const warpC = Math.max(2, Math.round(axisCells(0.0062)));
      const pw1 = noiseP(uu * warpC, vv * warpC, warpC, warpC) - 0.5;
      const pw2 = noiseP(uu * warpC + 13.1, vv * warpC + 13.1, warpC, warpC) - 0.5;
      const pu = uu + (pw1 * 0.6) / pebbleCells;
      const pv = vv + (pw2 * 0.6) / pebbleCells;
      const pebble = fbmT(pu, pv, pebbleCells, pebbleCells, 3, seed + 17.3);

      /* 毛孔：拉长比 1.8:1（50px × 28px），只做调制、不独立成型。
         【为什么不能更"长"】2.4:1 时屏幕上读作一段段**短划痕**（像铅笔刮痕），
         不是皮革。1.8:1 + 调制降到 ±12% 后，它只让粒面"略微有方向"，
         方向感交给 dirF 的低频场去分块，不会形成全局刷痕。 */
      const poreLong = Math.max(2, Math.round(axisCells(0.0202)));   // 50px
      const poreShort = Math.max(6, Math.round(axisCells(0.0357)));  // 28px
      const poreH = noiseP(uu * poreLong, vv * poreShort, poreLong, poreShort);
      const poreV = noiseP(uu * poreShort + 5.9, vv * poreLong + 5.9, poreShort, poreLong);
      /* 方向由极低频场决定（~227px），一块块地转向，没有全局条纹 */
      const dirC = Math.max(2, Math.round(axisCells(0.0044)));
      const dirF = clamp01((noiseP(uu * dirC, vv * dirC, dirC, dirC) - 0.35) / 0.3);
      const pores = poreH * (1 - dirF) + poreV * dirF;
      const poreMod = 1 + (pores - 0.5) * 0.24;                       // ±12%

      /* 皮的松垮：322px 缓慢起伏，只做底噪 */
      const sagC = Math.max(3, Math.round(axisCells(0.0031)));
      const sag = noiseP(uu * sagC, vv * sagC, sagC, sagC);

      /* 【细部层：格距必须 ≲1.5px，否则等值线是可见折线】
         上一版用 5.3px 格距（perPx 0.19）→ 每格 5 像素，
         插值出来的轮廓就是一条条**Z 形折线**，屏幕上是"碎石/马赛克"。
         这不是权重问题，是频率不够高：value noise 的轮廓可见性
         由格距决定，格距 >2px 就能看出折线。
         所以细齿放到 **1.35px 格距**（perPx 0.74），此时轮廓细分到像素级，
         只贡献"砂面"的微起伏，不再有形状。

         同时 pebble 从单八度（fbmT 3 八度已经在用）保持，
         poreMod 的调制幅度再降一档，避免它把粒面切碎。 */
      const wearC = Math.max(200, Math.round(axisCells(0.74)));       // 1.35px
      const wear = noiseP(uu * wearC, vv * wearC, wearC, wearC);
      return (pebble * poreMod * 0.60 + 0.16 * sag + 0.24 * wear) * 2.4;
    }
    return h;
  };

  /* 行缓存求梯度：每像素只算 1 次高度。三行循环复用。
     第 size 行要取模回第 0 行 —— 否则最低一行没梯度，接缝处出现一条硬边。 */
  const W1 = size + 1;
  let r0 = new Float32Array(W1), r1 = new Float32Array(W1), r2 = new Float32Array(W1);
  const fill = (buf, y) => {
    const v = y / size;
    for (let x = 0; x <= size; x++) buf[x] = H(x / size, v);
  };

  const out = new Uint8ClampedArray(size * size * 4);
  fill(r0, size - 1);
  fill(r1, 0);
  fill(r2, 1);

  /* 【两遍：先算「原始照度偏移」，再用原作的 bound 夹子压成灰度】
   *
   *  原作 LIGHT 着色器那三行（paper-light.ts 159~160）：
   *    bound = (0.16*crinkle + 0.04) * relief
   *    irr  *= clamp(1 + (-nx*0.35 - ny*0.55) * (0.6 + 2.2*crinkle) * relief,
   *                  1-bound, 1+bound)
   *
   *  注意这里**没有"按分布归一化"这一步**了。上一版之所以要算 lam 的
   *  中位数/MAD，是因为它把 shade 写成 `1 - GAIN*z`，必须自己定"多亮算正常"。
   *  原作不是这么做的：它算出相对照度偏移 t，然后夹在 ±bound 里。
   *  换了公式之后 mid/sd 那套就整个不需要了 —— 也就没有"MAD 阈值算错"
   *  那一类错误的空间（上一版在这上面崩过两次，sd 被低估/爆表各一次）。
   *
   *  为什么把 lam（法线·视线）换回 t：lam 是我自己发明的量，
   *  t 才是原作的口径；两者还差一个 (0.6+2.2*crinkle) 的斜率系数，
   *  各纸种的强度靠它区分，丢掉就等于把六种纸抹平。 */
  const slope = 0.6 + 2.2 * s.crinkle;
  const lamBuf = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      /* 梯度取 1px 邻差（原作 e = 0.9，差 10% 看不出来）。
         别乘 `* size * k`：512 × 0.0016 互相抵消，会把真实量级藏起来
         （原型就这么写坏过一次，shade 恒为 1.015 全白，纸纹完全看不见）。

         【slope 要乘两次，这里踩过】原作两处都乘：
           n  = normalize(vec3(-(h1-h0)*slope, -(h2-h0)*slope, 1))   ← 第一次
           irr*= clamp(1 + (-n.x*0.35 - n.y*0.55)*(0.6+2.2*crinkle)*relief, ...)  ← 第二次
         上一版只在最后乘了一次，等于"法线陡度"被当成 1，
         纹理只剩原作 0.55~0.62 倍幅度（实测 rms 7.46% → 4.60%）。
         纸看起来"太干净"、像打印纸而不是有纤维的纸。 */
      const gx = (r1[x + 1] - r1[x]) * slope;
      const gy = (r2[x] - r1[x]) * slope;
      const len = Math.sqrt(gx * gx + gy * gy + 1);
      const nx = -gx / len, ny = -gy / len;
      /* relief 取 2（原作 uRelief = 2 * paperIllumination，常态 = 1） */
      lamBuf[y * size + x] = (-nx * 0.35 - ny * 0.55) * slope * RELIEF;
    }
    const t = r0; r0 = r1; r1 = r2; r2 = t;
    fill(r2, y + 2);
  }

  const out2 = out;
  let mn = 255, mx = 0;
  for (let p = 0; p < lamBuf.length; p++) {
    const t = lamBuf[p];
    const clamped = Math.max(-bound, Math.min(bound, t));
    /* 【乘数只能 ≤ 1，所以起伏会少一半 —— 这里是实测标定，不是拍的】
       这一层是 8bit 乘数图（CSS multiply），像素 v/255 = 乘数，最大就是 1.0。
       而原作 irr 是 1+bound 到 1-bound 双边：t>0 的那一半在纸上**没有余量**
       （纸色已经 241，乘 1.1 会超过 255）。
       于是直接写 255*(1+t) 的结果是：正半边全被削平，起伏只剩 0.67x
       —— 纸看起来"干净得像打印纸"，正是上一版的样子。

       实测标定（/c/tmp/calib.js，口径 = 乘完纸色后 4px 盒糊残差）：
         乘数按 (1+t) 原样写 → 起伏 0.60~0.68x（偏弱）
         乘数按 (1+1.5t)     → 起伏 0.93~1.05x（对上原作）
       1.5 不是玄学：双边被砍成单边，而残差是**平方量**，
       幅度要放大 √2 ≈ 1.41 才能补回来；1.5 是它的实测最优值。

       代价是纸面平均亮度略降 6 级（238 → 228 左右）——
       表现出来就是"纸稍微陈一点"，这比"纸纹发灰看不见"好得多。 */
    const val = Math.round(255 * clamp01(1 + clamped * 1.5));
    const i4 = p * 4;
    out2[i4] = val; out2[i4 + 1] = val; out2[i4 + 2] = val; out2[i4 + 3] = 255;
    if (val < mn) mn = val;
    if (val > mx) mx = val;
  }
  return { width: size, height: size, data: out2, range: [mn, mx], bound: [1 - bound, 1 + bound] };
}

/** 大斑驳层：输出**彩色乘数**（255 = 不变暗）。烘小、显示时放大数倍。
 *  周期 485 × 3 = 1455 与 grain 的 512 互质 → 合成周期 744960px ≈ 930 屏。
 *
 *  【2026-11-19：为什么要补 age】用户问「你确定现在羊皮纸不是洋葱纸换个颜色？」
 *  诊断实测（/c/tmp/paper-identity.js）：两者 grain 层形状相关 **0.9818** ——
 *  **确实就是同一张纹理换了色**。原因是这一层只做了 age 四件套里的「霉斑」，
 *  而原作 parchment 的辨识度（mottle=1 + age=0.75）主要来自
 *    · 烧边  tone *= 1+(0.62-1)·e，按整张纸 uv 边距算
 *    · 潮线  |fbm(p*0.004)−0.58| 的等值线
 *    · 折痕  按 p.y−h*0.5 的一道横贯暗线
 *
 *  【烧边为什么不能照抄】原作纸有**固定物理边界**；我们的纸是无限延伸的
 *  （上下无限衔接正是用户要的），"整张纸的四条边"根本不存在。
 *  照抄的结果就是上一版那个网格 bug（每块自带一圈暗框）。
 *  所以这里用**可周期化**的那几件：
 *    · 潮线（fbm 0.004/px，485 块里约 2 格）→ 环形噪声
 *    · 折痕 → 改成**随机走向的若干道**，而不是"整张纸正中一道"
 *    · 旧纸暗纹（新增）→ 低频 + 各向异性拉丝，让羊皮纸的纹理**形状**本身不同
 *  并把它们统一乘在 s.age 上，于是 age=0 的五个纸种（onionskin 等）
 *  这三个特征权重为 0，纹理与十一轮完全一致，不受影响。
 */
function bakeMottle(id, size = TILE.mottle) {
  const spec = PAPERS[id] || PAPERS.onionskin;
  const s = spec.surface;
  const seed = (id.length * 7.31) % 100;
  const cells = Math.max(2, Math.round(size / W_MOTTLE));
  const N = Math.max(32, Math.round(size / 4));

  const f = new Float32Array(N * N);
  const f2 = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      f[y * N + x] = fbmT(u, v, cells, cells, 3, seed + 5.5);
      f2[y * N + x] = fbmT(u, v, cells * 2, cells * 2, 3, seed + 11.3);
    }
  }

  /* 【潮线：已删除，因为它在平铺块里必然变成矩形框】
     原作潮线是 |fbm(p*0.004) − 0.58| < 0.015 的**等值线**，
     按整张纸（≈700×900px）算时它是一条横贯的水渍边，很自然。
     但 0.004/px 在 485 的块里只有 **1.94 格** —— 这么粗的噪声场，
     等值线就是一个巨大的闭环；平铺后首尾相接，屏幕上直接出现**一个大方框**。
     实测（/c/tmp/paper-side.png）右半边那圈"矩形框"就是它。
     同理删掉的还有**折痕**：原作是"整张纸正中一道"，每 485px 重复一道
     会变成规律的横线，比不要更糟。
     结论：age 里只有**霉斑（foxing）**是局部特征、可以平铺，其余三件
     （烧边/潮线/折痕）都依赖"整张纸有边界"这个前提，我们的纸没有。
     所以羊皮纸的身份改由**真正的纹理层**承担，见 bakeGrain 的 s.vellum。 */

  /* 【旧纸暗纹】低频 + 各向异性拉丝，主波长 ~330px，权重很小但**改变形状**：
     羊皮纸因此不再是"洋葱纸的 relief + 更暗"，而是多了一层自己的漫漶。 */
  const stainCells = Math.max(2, Math.round(size / 330));
  const stain = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      /* 拉丝：x 方向极疏、y 方向较密（像羊皮纸打磨留下的纵向纹） */
      const fib = noiseP(u * Math.max(1, Math.round(size * 0.02)),
        v * Math.max(1, Math.round(size * 0.012)),
        Math.max(1, Math.round(size * 0.02)), Math.max(1, Math.round(size * 0.012)));
      stain[y * N + x] = fbmT(u, v, stainCells, stainCells, 3, seed + 47) * 0.75 + fib * 0.25;
    }
  }

  /* 霉斑：格子按周期取模 → 跨接缝的斑点也接得上。
     【按格子建桶】逐像素遍历全部点会慢一个量级（实测 2.7s → 0.72s）。 */
  const cellN = Math.max(6, Math.round(size / 90));
  const buckets = new Array(cellN * cellN);
  if (s.age > 0) {
    for (let gy = 0; gy < cellN; gy++) {
      for (let gx = 0; gx < cellN; gx++) {
        if (hash12(gx + seed, gy + seed) <= 0.34) continue;
        (buckets[gy * cellN + gx] || (buckets[gy * cellN + gx] = [])).push({
          x: (gx + hash12(gx + 1.7, gy + 1.7)) / cellN,
          y: (gy + hash12(gx + 4.1, gy + 4.1)) / cellN,
          r: 0.8 + 3.4 * hash12(gx + 8.3, gy + 8.3),
        });
      }
    }
  }

  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const a = sampleField(f, N, u, v), b = sampleField(f2, N, u, v);
      /* 【为什么要有 MOTTLE_FLOOR】s.mottle 是原作的"斑驳强度"，
         洋葱纸只有 0.04、棉浆纸 0.08 —— 原作整张纸只烘一次，那点斑驳就是它该有的样子。
         但平铺方案里 mottle 是**唯一**把可见重复推远的那层（周期 1455 vs grain 512）。
         幅度若只有 1~2 级灰，整张纸面就由 grain 的 512 周期完全主导，
         平移 512 后相关系数 0.97~0.99 = 用户说的"一段纹理在纸上重复"。
         底座垫 0.32 下限后：五个弱斑驳纸种统一变成 7 级灰幅度（实测
         onionskin/cotton/laid/linen/night 全部 248..255），parchment 仍是 35 级
         —— 只动 2~4 级灰，看不见"脏"，只负责破坏周期性。

         【注意别再拿"自相似"当判据】上一版我为了把自相似压到 0.9 以下去抬这个
         下限，等于**用量代理指标反过来改实现**。自相似按定义必被 512 颗粒层钉住，
         真正该守的不变量是 gcd(512,1455)=1 与合成周期 ≥ 100 屏（见 test-paper-tile）。 */
      const m = clamp01((0.62 * a + 0.38 * b - 0.42) / 0.34) *
        Math.max(MOTTLE_FLOOR, s.mottle);
      /* 斑驳是偏黄褐的暗块（乘数 < 1）：蓝通道减得最多，所以"旧"是往暖里走 */
      let rr = 1 - m * 0.085, gg = 1 - m * 0.125, bb = 1 - m * 0.185;

      let spot = 0;
      if (buckets.length) {
        const cx = Math.floor(u * cellN), cy = Math.floor(v * cellN);
        for (let j = -1; j <= 1; j++) {
          for (let i = -1; i <= 1; i++) {
            const list = buckets[wrap(cy + j, cellN) * cellN + wrap(cx + i, cellN)];
            if (!list) continue;
            for (const sp of list) {
              /* 距离也按环形算：dx 取 min(dx, 1-dx)，否则跨接缝的斑点会被切断 */
              let dx = Math.abs(u - sp.x); dx = Math.min(dx, 1 - dx);
              let dy = Math.abs(v - sp.y); dy = Math.min(dy, 1 - dy);
              const d = Math.hypot(dx * size, dy * size);
              if (d < sp.r * 2.6) {
                const t = 1 - clamp01((d - sp.r * 0.3) / (sp.r * 2.3));
                if (t > spot) spot = t;
              }
            }
          }
        }
      }
      const age = s.age * 0.55;
      rr *= 1 + (0.86 - 1) * spot * age;
      gg *= 1 + (0.70 - 1) * spot * age;
      bb *= 1 + (0.52 - 1) * spot * age;

      /* —— 旧纸漫漶（低频暗块）——
         这是 age 里唯一能平铺的部分，乘 s.age，所以 age=0 的纸种完全不受影响。 */
      if (s.age > 0) {
        const sv = sampleField(stain, N, u, v);
        const stainAmt = clamp01((sv - 0.44) / 0.32) * s.age;   // 0..1
        rr *= 1 - stainAmt * 0.055;
        gg *= 1 - stainAmt * 0.075;
        bb *= 1 - stainAmt * 0.115;                   // 蓝减最多 → 更暖、更"旧"
      }

      const i4 = (y * size + x) * 4;
      out[i4] = Math.round(255 * Math.min(1, rr));
      out[i4 + 1] = Math.round(255 * Math.min(1, gg));
      out[i4 + 2] = Math.round(255 * Math.min(1, bb));
      out[i4 + 3] = 255;
    }
  }
  return { width: size, height: size, data: out };
}

module.exports.bakeGrain = bakeGrain;
module.exports.bakeMottle = bakeMottle;
module.exports.TILE = TILE;

/* ---------- 两层拆开：纸纹（跟随纸） + 灯光（固定在房间里） ---------- */

/** 只算纸本身：底色 × 反照率，不含任何光照。可以平铺。 */
function bakeAlbedo(id, size = 256, scale = 2, seedOffset = 0) {
  const spec = PAPERS[id] || PAPERS.onionskin;
  const s = spec.surface;
  const seed = (id.length * 7.31 + seedOffset) % 100;
  const out = Math.max(1, Math.round(size / scale));
  const data = new Uint8ClampedArray(out * out * 4);
  const base = toUnit(spec.paper);

  // 纸纹的"齿面"要经过法线才看得见：原实现里法线是一张纹理、由光的着色器采样。
  // 这里把斜光烘进纸纹，于是纤维感会跟着纸一起滚。
  const L = normalize([-0.42, -0.34, 0.84]);
  const e = 2.4;
  for (let y = 0; y < out; y++) {
    for (let x = 0; x < out; x++) {
      const px = x * scale, py = y * scale;
      const a = albedo([px, py], s, size, size, seed);

      const h0 = relief([px, py], s, seed);
      const hx = relief([px + e, py], s, seed);
      const hy = relief([px, py + e], s, seed);
      const slope = 1.2 + 3.0 * s.crinkle;
      const n = normalize([-(hx - h0) * slope, -(hy - h0) * slope, 1]);
      const lam = Math.max(0, n[0] * L[0] + n[1] * L[1] + n[2] * L[2]);
      // 压到 0.88–1.06，只做"轻微起伏"，不要变成砂纸
      const shade = 0.945 + 0.075 * lam;

      const i = (y * out + x) * 4;
      data[i] = Math.round(255 * clamp01(base[0] * a[0] * shade));
      data[i + 1] = Math.round(255 * clamp01(base[1] * a[1] * shade));
      data[i + 2] = Math.round(255 * clamp01(base[2] * a[2] * shade));
      data[i + 3] = 255;
    }
  }
  return { width: out, height: out, data };
}

/** 每种光源的"房间底光"与"灯光色"。
 *
 *  照原项目 stage-controller.ts 的 lightFrame()：
 *     tint         灯光颜色（换光源就换色温）
 *     ambientTint  房间底光 —— 月光下阴影明显偏蓝（strength 0.75），台灯下只有 0.4
 *     floor        环境光下限：再暗也不能把墨/纸对比压没（纸亮时至少 0.55）
 *     vignette     光池外侧压暗多少
 */
/** 各光源的色温表（与 bakeLight 内部用的同一张） */
function lookOf(source) {
  return LIGHT_LOOK[lightSourceOf(source)];
}

const LIGHT_LOOK = {
  carriage: {
    // 字头小灯：贴在纸下沿的小暖灯，光池小、掉得快
    tint: [1.0, 0.9, 0.74],
    ambientTint: [1.02, 0.99, 0.94],
    ambience: 0.42,   // 光池之外压到 1−0.42 = 0.58
    vignette: 0.26,
  },
  "desk-lamp": {
    // 桌面吊灯：偏暖（2700K 上下），光池大而软
    tint: [1.0, 0.94, 0.82],
    ambientTint: [1.02, 0.98, 0.92],
    ambience: 0.36,
    vignette: 0.30,
  },
  moonlight: {
    // 月光：冷蓝。暗处压得最狠 —— 夜里"看不见的地方"是深蓝，不是灰
    tint: [0.62, 0.74, 1.0],
    ambientTint: [0.86, 0.94, 1.08],
    ambience: 0.50,
    vignette: 0.34,
  },
};

/**
 * 光照图：用于 mix-blend-mode: multiply 的一层。
 *
 * 原项目 paper-light.ts 的 LIGHT pass 就是这个：albedo × irr 作为 multiply 源，
 * 所以这里输出的不是"亮度"，而是**乘数**（1 = 不变暗）。
 *
 * @param {number} w,h       纸的像素尺寸
 * @param {number} lamp      灯光强度 0–1（设置里的「台灯强度」）
 * @param {number} scale     采样倍数（4 = 1/4 分辨率，够用）
 * @param {object} [opts]    { source, headX, railY, reach, spread, softness }
 */
function bakeLight(w, h, lamp = 0.6, scale = 4, opts = {}) {
  const outW = Math.max(1, Math.round(w / scale));
  const outH = Math.max(1, Math.round(h / scale));
  const data = new Uint8ClampedArray(outW * outH * 4);

  const source = lightSourceOf(opts.source);
  const look = LIGHT_LOOK[source];

  // 曝光已由 buildRig 归一化：基准点正好收到 intensity 那么多光。
  // 所以这里 lamp 直接就是 intensity，不需要再自己除 reference ——
  // 之前那版自己算 exposure，结果三种光源的"基准点"各不相同，亮度没法比。
  const rig = buildRig({
    source,
    width: w,
    height: h,
    headX: opts.headX,
    railY: opts.railY,
    // reach 只跟光源本身有关，不再随 lamp 变 ——
    // 之前写成 0.55+0.35*lamp，于是"调暗"同时把灯挪近了，越调越亮。
    reach: opts.reach ?? 1,
    spread: opts.spread ?? 58,
    softness: opts.softness,
    // 月光窗格的位置要能透传（默认值是原项目的 0.34/0.23）。
    // 漏了这一行 → 不管设置怎么改，窗都钉死在默认位置，看起来"月光毫无变化"。
    window: opts.window,
    windowScale: opts.windowScale,
    windowX: opts.windowX,
    windowY: opts.windowY,
    // 字头灯的光池纵向偏移（像素，正数往下）；见 buildRig 的 carriage 分支
    railOffset: opts.railOffset,
    intensity: lamp,
  });

  /* 环境光下限。
     这一层是 multiply，**整体乘一个系数不改变墨/纸的对比度**，
     所以不需要 ambientFloor（那是给"加光"用的）。下限只用来避免暗处变纯黑。 */
  const floor = 0.4;

  /* 【晕影的坐标口径必须钉在"整张纸"上，不能钉在这块图自己身上】
     烘贴片时这块图比可见区宽 2×margin（见 bakeLightStrip），
     如果 ux 除以 w（=拼出来的宽度），晕影中心虽然还对（贴片中心 == 纸中心），
     但边缘方向被压平了 —— 同一块纸，切出来的窄图比整页图四周更亮，
     两种光源并排看就"不是一个场景"。所以贴片会传 paperWidth + originX，
     把采样点换回**纸坐标**再算晕影。整页调用（不传）时行为不变。 */
  const vigW = Number.isFinite(opts.paperWidth) ? opts.paperWidth : w;
  const originX = Number.isFinite(opts.originX) ? opts.originX : 0;

  /* 坐标口径：**纸坐标**，y 从纸上沿往下。
     bakeLight 的输出是按行写的，第 0 行是图的顶部 = 纸上沿 ——
     照着这个顺序直接采样纸坐标，就不要在中间再翻一次
     （之前那段写的是 (outH-1-y)*scale，那是"纹理坐标向上"的 GL 口径，
      搬到这里会把整个光斑上下颠倒）。 */
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const px = (x + 0.5) * scale;
      const py = (y + 0.5) * scale;

      /* 「纸面当平的」——照原项目注释：低角度的灯照出每根纤维的影子
         会让整页变成麻点，所以光模型只算平面法线。纸纹起伏在 albedo 层里。 */
      const e = toneMap(irradiance(rig, px, py) * rig.exposure);

      /* 原项目的合成是：irr = ambientTint × ambient + (1 − ambient) × lit × tint
         ambient 由 vignette 决定（离光池越远越暗）。
         这里的 multiply 图想要"乘数"，所以把它写成 k = ambient + (1−ambient) × e。 */

      /* 【晕影坐标必须与实际显示位置一致 —— 贴片平移时不能跟着走】
         用户报：「字头经过纸约 2/3 处（向右）／1/3 处（向左）时背景亮度会变化，
         不是 100% 触发」。

         上一版把晕影按纸坐标烘进贴片（originX / paperWidth 那一套），
         纸坐标本身是对的，但**贴片会被 background-position 平移**，
         晕影就跟着一起搬走了。实测（bakeLightStrip + margin 616）：
           贴片烘在字头 40、平移到 593 处显示，纸点 (90,120) 得到 118；
           而按字头 593 重新烘焙得到 134 —— 差 16/255，就是肉眼看到的"亮一下"。
         差值随"离纸中心的距离"变大（px=90 差 16、px=600 差 7、px=810 差 3），
         正是晕影被整体搬移的特征。

         修法：贴片模式下把晕影钉在**贴片自身的固定参考点**上（flatVignette），
         于是它在图里是常量偏移，平移多少都不产生相对变化。
         "离中心越远越暗"这件事交给台灯/月光那种整页烘焙（它们不平移）。
         字头灯本来光池只在字头附近，环境亮度几乎恒定，
         丢掉那点跨纸的暗角变化，换来"怎么走都不闪"，是划算的。 */
      const ux = (px + originX) / vigW, uy = py / h;
      const vig = opts.flatVignette
        ? smoothstep(0.15, 1.1, Math.hypot(0, (uy - 0.55) * 1.15))
        : smoothstep(0.15, 1.1, Math.hypot((ux - 0.5) * 1.0, (uy - 0.55) * 1.15));
      const ambience = 1 - look.ambience * (1 - 0.3 * vig) - look.vignette * vig;
      const amb = Math.max(floor, ambience);

      const k = amb + (1 - amb) * e;
      const i = (y * outW + x) * 4;
      // 灯色与房间底色分别乘上去：月光那张会明显偏蓝，台灯那张偏暖
      data[i] = Math.round(255 * clamp01(k * look.ambientTint[0] * (0.55 + 0.45 * look.tint[0])));
      data[i + 1] = Math.round(255 * clamp01(k * look.ambientTint[1] * (0.55 + 0.45 * look.tint[1])));
      data[i + 2] = Math.round(255 * clamp01(k * look.ambientTint[2] * (0.55 + 0.45 * look.tint[2])));
      data[i + 3] = 255;
    }
  }
  /* 【把 rig 一起带出去 —— 光晕层必须用**同一个** rig】
     2026-11-19 加光晕层时，我先在 paper.js 里另写了个 rigOf() 重算一遍，
     结果 exposure 算出 1381520（差六个数量级），因为那些参数
     （reach/spread/softness/window…）与这里的调用不可能逐项手动对齐。
     光池（screen 提亮）与纸光（multiply 压暗）的 rig 只要差一点，
     屏幕上就是"两团光叠不到一起"。
     所以直接把它挂在返回值上：光晕层拿 `light.rig`，零重复、绝不可能错位。 */
  return { width: outW, height: outH, data, source, rig, look };
}

/** 烘一张「光池贴片」——只覆盖字头周围的一段，不是整页。
 *
 *  【为什么要有这个函数】
 *  用户报的两个现象其实是同一个根因的两面：
 *    ① "光照每打两个字才移动" —— 因为整页重烘要 13ms（scale=4 时 ~300×200 输出），
 *       每帧都烘会掉帧，只能靠 120ms 节流，而打字每 ~80ms 一个字，于是永远是"攒够才跳"。
 *    ② "有锯齿" —— 为了省时间把分辨率压到 1/4，光斑边缘在 1210px 宽的纸上被放大 4 倍。
 *
 *  本质：字头灯的**光池形状是固定的**，字头只做**横向平移**。
 *  所以正确做法是烘**一张宽贴片**（覆盖可见宽度 + 两侧余量），
 *  然后逐帧只改 transform 平移 —— 零成本、零延迟、零滞后。
 *  只有平移量超出余量时才需要重烘。这跟原项目把纸当成无限长平面的思路一致。
 *
 *  @param {number} w      可见宽度（px）
 *  @param {number} h      可见高度（px）
 *  @param {number} lamp   亮度 0..1
 *  @param {number} scale  降采样倍数（1 = 原尺寸）
 *  @param {object} opts   { headX, railY, margin, source, ... }
 *  @returns {{width,height,data,source,margin,scale,originX}} 贴片图 + 平移元数据
 */
function bakeLightStrip(w, h, lamp = 0.6, scale = 2, opts = {}) {
  const margin = Math.max(0, Math.round(opts.margin ?? 0));
  /* 贴片的虚拟画布比可见区宽 2×margin：纸坐标 x 从 -margin 到 w+margin。
     烘焙时把 headX 一起平移，让光池落在贴片中央区，
     之后调用方靠 transform 把它左右挪即可。 */
  const stripW = w + 2 * margin;
  const headX = opts.headX;
  const shifted = Number.isFinite(headX) ? headX + margin : undefined;

  /* 【把晕影采样换回纸坐标】见 bakeLight 里 vigW/originX 的说明：
     贴片宽 w+2margin，必须告诉 bakeLight「整张纸其实是 w 宽、左缘在 -margin」，
     否则晕影按贴片自己的宽高算，边缘会比整页那张亮，两图并排不是一个场景。

     【但 flatVignette 必须开】
     贴片会被 background-position 平移，烘在里面的晕影就跟着搬走，
     于是"重烘一次"等于把晕影整体挪回去 —— 表现就是背景亮度突然变一下
     （实测 16/255，见 bakeLight 里的注释）。所以贴片模式钉住横向晕影，
     让它成为图内的常量，平移不产生相对变化。 */
  const img = bakeLight(stripW, h, lamp, scale, {
    ...opts, width: stripW, headX: shifted, paperWidth: w, originX: -margin,
    flatVignette: true,
  });
  img.margin = margin;
  img.scale = scale;
  /* originX：贴片左缘对应的纸坐标（负数 = 贴在可见区左边界之外） */
  img.originX = -margin;
  /* 【cssWidth/cssHeight 与 width/height 不是一回事】
     width/height 是**栅格**尺寸（= 逻辑尺寸 / scale），
     cssWidth/cssHeight 是它该铺多大才 1:1 还原纸坐标。
     调用方写 background-size 必须用 css 那两个：拿栅格尺寸去铺，
     scale=2 时整张光斑会被横竖都压掉一半，光池位置全错。 */
  img.cssWidth = stripW;
  img.cssHeight = h;
  return img;
}

module.exports.bakeAlbedo = bakeAlbedo;
module.exports.bakeLight = bakeLight;
module.exports.bakeLightStrip = bakeLightStrip;
