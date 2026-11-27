const { Plugin, PluginSettingTab, Setting, Notice, MarkdownView, editorLivePreviewField, getFrontMatterInfo, setIcon } = require("obsidian");

/* Typewriter Nocturne for Obsidian
   ==================================================================
   灵感与美术参考：Typewriter Nocturne（Chaosnap, MIT）。
   那边是终端；这里搬的是"纸 / 灯 / 墨"以及**送纸**这件事。

   两层，彼此独立，都能单独关：
   1) 外观（CSS 类挂在当前笔记的视图上）
        tn-on / tn-paper / tn-reading / tn-lamp / tn-ink
   2) 送纸（行为，JS）
        纸是无限长的：光标所在行被送到机头下（锚线），视口跟着走。
        用户自己滚动 → 机器松手；一按键 → 重新送纸。
*/

let paperKit = null;
try {
  paperKit = require("./paper.js"); // 从 Typewriter Nocturne 移植的纸张与光照
} catch (e) {
  console.warn("Typewriter Nocturne: 纸张模块没加载上，退回纯色纸。", e);
}

/* 光晕层：glow-layer.ts 的移植（screen 混合，负责"变亮"那一半光照）。
   build.js 会把这个占位符整块替换成内联实现。 */
let glowKit = null;
try {
  glowKit = require("./glow.js");
} catch (e) {
  console.warn("Typewriter Nocturne: 光晕模块没加载上，光照只剩压暗那一半。", e);
}

/* 落字层：ink-layer.ts 的移植（canvas 覆盖式，不是 CSS 改原字）。
   build.js 会把这个占位符整块替换成内联实现。 */
let inkKit = null;
try {
  inkKit = require("./ink.js");
} catch (e) {
  console.warn("Typewriter Nocturne: 落字模块没加载上，沉降退回 CSS 近似。", e);
}

let selectionKit = null;
try {
  selectionKit = require("./selection.js");
} catch (e) {
  console.warn("Typewriter Nocturne: 选区动画模块没加载上，保留 CodeMirror 默认选区。", e);
}

let soundKit = null;
try {
  soundKit = require("./sound.js"); // 从 Typewriter Nocturne 移植的合成音
} catch (e) {
  console.warn("Typewriter Nocturne: 声音模块没加载上，静音运行。", e);
}

/* 落字沉降要用 CodeMirror 的装饰 API。这些模块在 Obsidian 进程里可以 require，
   但拿不到也不能崩，所以全部包在 try 里（诊断命令会显示是否可用）。 */
let CM = null;
try {
  CM = { view: require("@codemirror/view"), state: require("@codemirror/state") };
} catch (e) {
  console.warn("Typewriter Nocturne: 拿不到 CodeMirror 模块，落字沉降关闭。", e);
}

/* three.js 与 3D 机头：构建时由 build.js 内联进来（源码里这两行是占位） */
let THREE = null;
let machineKit = null;
try {
  THREE = THREE_INLINE;
  machineKit = MACHINE_INLINE;
} catch (e) {
  console.warn("Typewriter Nocturne: 3D 机器没加载上。", e);
}

const PAPERS = paperKit ? paperKit.PAPER_IDS : ["onionskin"];
const NOTE_PROPERTY = "nocturne";

/* 光照模式 —— 照原项目 app/nocturne/types.ts 的 LightSource。
   只认这三个；存进 settings 的值万一坏了（旧配置/手改），落到 carriage。 */
const LIGHT_SOURCES = ["carriage", "desk-lamp", "moonlight"];
const RAIL_OFFSET_LIMITS = { min: -100, max: 200, step: 5 };

/** 把设置里的值收敛成合法光源。非法值（旧配置/手改）落到 carriage，
    免得 machine.js 走进未知分支、灯全灭。
    抽成纯函数是为了测试能直接调 —— machineSpec 必须保持纯，不能读 this.settings。 */
function lightSourceOf(value) {
  return LIGHT_SOURCES.includes(value) ? value : "carriage";
}

const DEFAULT_SETTINGS = {
  enabled: true,
  paper: "onionskin", // onionskin / cotton / parchment
  lamp: 55,           // 台灯强度 0-100
  /* 光照模式，照原项目 types.ts 的 LightSource：
     carriage（字头灯）/ desk-lamp（台灯）/ moonlight（月光） */
  lightSource: "carriage",
  roomBackdrop: true, // 编辑视图背后的固定机位室内布景
  inkCursor: true,    // 墨团光标
  /* 墨团的呼吸闪烁（原项目 block-cursor.tsx 的 SINK/SPREAD）。
     用户要求做成开关："是否闪烁也给个开关"。
     关掉时：墨块恒为满墨、晕影不出现、敲键也不缩放 —— 光标就是一个安静的墨块。
     实现是一条 body 类 `tn-ink-still`，CSS 里把这几种动画全部去掉，
     而不是靠 JS 停动画（那样一帧都不能漏，且会和元素复用打架）。 */
  inkBreathe: true,   // 墨团呼吸（沉下去再洇上来）
  readingView: true,  // 阅读视图也铺纸
  settle: true,       // 落字沉降
  sound: true,        // 打字声
  /* 行尾小铃：字车快到右止点时"叮"一声（照原项目 marginBell，默认 true）。
     真打字机在离纸边还剩几个字的时候敲铃，提醒你该掰回车杆了。
     关掉这个开关只影响铃，不影响按键声。 */
  marginBell: true,
  /* 离右止点还剩几个"当前字宽"时敲铃。原项目 bellColumnsFromEnd 默认 8。
     用"字宽"而不是"列数"：比例字体下 8 个中文字和 8 个拉丁字母的物理距离差一半，
     折算成字宽才能让中英混排听感一致。 */
  bellColumns: 8,
  /* 送纸声：纸被送出去一格的声音（return = 走一架齿 + 字车滑回 + 边档）。
     用户原话：「送纸声在换行的时候都响（现在是只有按 enter 响）」——
     所以判据是**视觉行变了**（软换行也算），不是"按了 Enter"。 */
  feedSound: true,
  /* 滚轮自由滑动（手动滚动 / 触摸 / 滚轮）也发声。
     用户原话：「加个开关决定要不要在滚轮自由滑动的时候也响」。
     默认关：自由滑动是自己看纸，不是机器在送纸，多数人不想听。
     开着时用 history（滚筒转格），与"换行"的 return 区分开。 */
  scrollSound: false,
  voice: "standard",  // standard / portable / electric / whisper
  volume: 55,         // 0-100
  feed: true,         // 送纸（视口跟着光标）
  anchor: 100,        // 光标停在打字点的百分之几（100 = 紧贴压纸杆上方）
  machine: true,      // 显示机头（唯一开关）
  /* 【原来这里还有 machine3d：「用 3D 机头（three.js）；关掉则退回 2D 示意」。
     已删除 —— 用户原话：「'显示机头'和'3D机头'效果一致——现在还有2D示意吗？
     有的话删了，只保留3D，只保留'显示机头'开关」。
     2D 那套（HEAD_SVG + .tn-machine/.tn-head + @keyframes tn-strike）整段删掉了。
     留下 machine3d 这个键也没意义：它的**唯一**作用就是选 2D/3D，
     2D 没有了，它就恒等于 true。存档里的 machine3d 键由 migrateSettings 当孤儿清掉。 */
  /* 【关掉机头时，字头灯要不要一起灭】
     用户原话：「在关掉显示机头的同时'字头灯'模式的光照会消失（因为没有字头了），
     当然这个可以做个开关自行调整」。
     默认 true：灯是挂在字头上的，字头没了光就不该还在。
     关掉这个开关 = 保留"无字头的字头灯"（纯纸上一团光，有人就喜欢那种感觉）。 */
  lampFollowsHead: true,
  // 字头灯光池的纵向像素偏移。正值下移，直接加在 paper.js 的 railY 上。
  railOffset: 40,
  /* 浮尘（原项目 "Dust in the beam"，0–100 ↔ 原作 0–1，默认 45）。
     【为什么默认 45 而不是 100】原项目 app/nocturne/settings.ts 的
     `particles: 0.45`（balanced 预设）就是 0.45；cinematic 才 0.75。
     我们上一版写死 1（110 颗全开），是原作的两倍多。

     【更关键的一条：它只在画面"在动"时才出现】
     原项目 stage-controller.ts 第 707 行：
       `particles: this.moves() ? lighting.particles : 0`
     moves() = 效果开着 && 不在专注模式 && 不是 basic && 没开减少动效 && 非受限。
     也就是说：**静止时一颗都不画**，只有打字/滚动/机器在动的那 1.x 秒里，
     光束里才看得见浮尘。我们上一版恒定全开 —— 于是静止看文档时，
     纸面上永远浮着几十个白点，正是用户说的「不管什么光照模式下都有莫名的光晕」。
     现在照它的语义：最近活动过才给非零 value（见 paintGlow 里的活跃判定）。 */
  dust: 45,
  /* 光标周围那团微光（原作 cursorGlow，默认 0.35 ↔ 我们 0–100 就是 35）。
     上一版写死 0.6，同样偏亮。 */
  cursorGlow: 35,
  /* 窗前月光：窗格大小（相对"能盖住大半张纸"的旧尺寸的百分比）与窗心位置。
     旧实现窗宽窗高各占纸面约 70%，窗心又偏左上，整圈窗框跑到纸外，
     看着像"整张纸被十字切开"。42% → 约 29%×29%，落在纸内。 */
  windowScale: 42,    // 10–200（%）
  windowX: 34,        // 窗心水平位置，占纸宽 0–100
  windowY: 30,        // 窗心垂直位置，占纸高 0–100
  /* 设置版本。用来识别"旧口径存下来的值"。
     v1：anchor 是**视口高**的百分比（默认 45）
     v2：anchor 是**打字点**的百分比（默认 100 = 紧贴字头）
     v3：加入光照参数（railOffset / windowScale / windowX / windowY）
     同一个数字在两套口径下差 300+ 像素，必须显式迁移，不能靠"读出来正好"碰运气。 */
  /* v5：加入送纸声（feedSound）与滚轮自由滚动发声（scrollSound）。
     这两个键缺了会走 Object.assign 拿默认值，所以迁移只需推版本号。 */
  /* v6：加入浮尘强度（dust）与光标微光（cursorGlow）。
     这两条原来是写死的（1 和 0.6），现在按原项目的设置项交还给用户。 */
  settingsVersion: 6,
};

function normalizeRailOffset(value) {
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.railOffset;
  const { min, max, step } = RAIL_OFFSET_LIMITS;
  const clamped = Math.max(min, Math.min(max, value));
  return min + Math.round((clamped - min) / step) * step;
}

/** 把旧版本存下来的设置迁移到当前口径。返回是否改动过。
 *
 *  不迁移的后果（用户实际遇到）：data.json 里 anchor=45，
 *  新代码把它当成"打字点的 45%"，于是目标线比打字点高了 300px，
 *  垂直方向就差出十几行 —— 看起来就是"光标和字头隔了好几行"。 */
function migrateSettings(data) {
  const s = data || {};
  let changed = false;
  const version = typeof s.settingsVersion === "number" ? s.settingsVersion : 1;
  if (version < 2) {
    /* v1 的 anchor 是视口百分比（20–70），和 v2 的打字点百分比没有可靠换算 ——
       45% 视口 ≈ 90% 打字点，但也可能是别的。直接回到默认 100（紧贴字头），
       让"光标出现在字头正上方一点"这个默认行为成立；想调高的人自己拖滑块。 */
    s.anchor = DEFAULT_SETTINGS.anchor;
    /* v1 没有光照模式这个字段；补上默认值，免得 machineSpec 收到 undefined */
    if (s.lightSource === undefined) s.lightSource = DEFAULT_SETTINGS.lightSource;
    changed = true;
  }
  if (version < 3) {
    /* v3 才有光照参数。旧配置里没有这几个键 → 保持 undefined，
       让 Object.assign 用默认值补上（这里**不要**写死数字，默认值只在一处）。
       用户真调过就一定有键，不会被吃掉。 */
    if (s.railOffset === undefined) s.railOffset = DEFAULT_SETTINGS.railOffset;
    if (s.windowScale === undefined) s.windowScale = DEFAULT_SETTINGS.windowScale;
    if (s.windowX === undefined) s.windowX = DEFAULT_SETTINGS.windowX;
    if (s.windowY === undefined) s.windowY = DEFAULT_SETTINGS.windowY;
    changed = true;
  }
  if (version < 4) {
    /* v4 才有行尾小铃。
       marginBell 走 Object.assign 拿默认值就行（缺键 = 用默认 true）；
       bellColumns 同理。这里只需要把版本号推上去，让旧存档被识别为"已迁移"。 */
    if (s.marginBell === undefined) s.marginBell = DEFAULT_SETTINGS.marginBell;
    if (s.bellColumns === undefined) s.bellColumns = DEFAULT_SETTINGS.bellColumns;
    changed = true;
  }
  if (version < 5) {
    /* v5 才有送纸声。同理：缺键走默认值（feedSound=true / scrollSound=false），
       这里只补键 + 推版本号，好让老存档被识别为"已迁移"。 */
    if (s.feedSound === undefined) s.feedSound = DEFAULT_SETTINGS.feedSound;
    if (s.scrollSound === undefined) s.scrollSound = DEFAULT_SETTINGS.scrollSound;
    changed = true;
  }
  if (version < 6) {
    /* v6 才有浮尘与光标微光这两条滑块。
       缺键走 Object.assign 的默认值（dust=45 / cursorGlow=35），
       这里只补键 + 推版本号。 */
    if (s.dust === undefined) s.dust = DEFAULT_SETTINGS.dust;
    if (s.cursorGlow === undefined) s.cursorGlow = DEFAULT_SETTINGS.cursorGlow;
    changed = true;
  }
  if (s.railOffset !== undefined) {
    const offset = normalizeRailOffset(s.railOffset);
    if (offset !== s.railOffset) {
      s.railOffset = offset;
      changed = true;
    }
  }
  /* 【清孤儿字段】这几个曾经存在过，但代码里已经没有任何读取者了：
       clipScrollbar  从未实现的"改变滚动条"，用户 data.json 里还留着 true
       machineOffset  "3D 机头高度微调"的槽位，从来没有生效过（写了不读）
       clip           旧版纸夹配置键。滚动条现在使用编辑器原生样式。
       machine3d      2D 机头已删，这个键唯一的用途（选 2D/3D）不存在了。
     留着它们会让设置文件越来越像一个谎言 —— 用户以为调过什么。 */
  for (const orphan of ["clipScrollbar", "machineOffset", "clip", "machine3d"]) {
    if (orphan in s) {
      delete s[orphan];
      changed = true;
    }
  }
  s.settingsVersion = DEFAULT_SETTINGS.settingsVersion;
  return changed;
}

/** 把烘焙结果转成 data URL（PNG 编码由浏览器完成） */
function toDataUrl(img) {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext("2d");
  const data = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
  ctx.putImageData(data, 0, 0);
  return c.toDataURL("image/png");
}

/* ---------- 纯逻辑（可单测，不碰 DOM） ---------- */

/** 光标行要停在视口的哪个高度：返回相对视口顶部的像素。
 *
 *  【口径变了】以前传的是**视口高**，锚线是视口的百分比；现在传的是**打字点**
 *  （压纸杆上方那条线，见 layoutVars 的 printPoint），锚线是"打字点的百分比"：
 *    anchor = 100 → 光标紧贴压纸杆（默认）
 *    anchor = 50  → 光标停在纸中间
 *  这样默认就满足"光标出现在字头正上方一点"，同时保留手动调高的余地。
 *  算式和原来一样（viewTop + len×pct），所以老的单元测试仍然成立。 */
function anchorY(viewTop, printPoint, anchorPercent) {
  return viewTop + (printPoint * anchorPercent) / 100;
}

/** 要把光标送到锚线，滚动量是多少（正数 = 往下滚） */
function feedDelta(caretTop, targetY, idle) {
  const d = caretTop - targetY;
  return Math.abs(d) <= idle ? 0 : Math.round(d);
}

/**
 * 机头的纵向基准：**跟随光标那一行**，并且限制在视口内。
 * 为什么要限制：文件开头/结尾滚不动时，光标到不了锚线；
 * 如果机头钉死在锚线上，就会出现"在打字但机头不动"。
 */
function machineY(caretTop, viewTop, viewBottom) {
  return Math.max(viewTop + 6, Math.min(caretTop, viewBottom - 8));
}

/** 字头的横向坐标。
    机器里的正交相机是 (0, width, 0, -height)，所以 parts.head.position.x 就是**画布坐标**：
    画布左缘是 0，不是纸面左缘。headX = 光标屏幕 x − 画布左缘。
    （原先多减了一个 sheet.x，整台字头就左移一个纸边距，看着"对不准"。） */
function headXOf(caretLeft, canvasLeft) {
  return caretLeft - canvasLeft;
}

/** 字头该对准的**屏幕 x**：两种光标的"中央"不是同一个点。
 *
 *  【用户的要求（2026-11-18）】
 *    「启用墨团光标时，字头中央和墨团块中央对齐；
 *      禁用墨团光标时（使用普通光标时），字头和光标中央对齐。」
 *
 *  【为什么两者天然差半个字宽】
 *    CM6 的 coordsAtPos(head).left 是插入符所在的**那个边界**，也就是字符格**左缘**：
 *      · 墨团光标：墨块从 left 铺到 left + 字宽、覆盖整格，
 *        所以"墨块中央" = left + 字宽/2，字头要往右挪半个字。
 *      · 普通光标：原生插入符是 1~2px 的细竖线，就画在 left 上、
 *        几乎没宽度，"光标中央" = left，不需要补偿。
 *    上一版两种情况一律用 left，于是开着墨团时字头看着偏左半格。
 *
 *  【advance 必须是"画出来的那块墨的宽度"，不是猜的字号】
 *    调用方从 .tn-ink-cursor 的 inline style 上读（RectangleMarker.adjust 写的那个 px）。
 *    这样"字头对准的点"与"墨块的中心"用的是**同一个数**，
 *    不会出现"各算一遍、各偏一点"。墨块不存在时传 0 → 不偏移。
 *
 *  纯函数，抽出来是为了测试能直接调 —— 别在调用处再写一遍 ±w/2。 */
function headCenterOf(caretLeft, advance) {
  const w = Number.isFinite(advance) && advance > 0 ? advance : 0;
  return caretLeft + w / 2;
}

/** 量"一个字符占多宽"（= 墨块该有多宽）。
 *
 *  【为什么提到模块级】
 *  两个地方要用同一个数，必须是同一个函数：
 *    · 墨团光标的 markers() —— 用它定墨块的宽度；
 *    · tick() 里的字头定位 —— 要用它算"墨块中央"。
 *  如果后者另写一份（读 DOM、或自己量一遍），两条路径就会不同步
 *  （读 DOM 那条实测有竞态，见 caretCenterX 的注释）。
 *
 *  【口径踩过的坑（probe-scrolled.js 实测，别改回去）】
 *  同一个位置 pos=35（"第3行..."里的"第"后），几种量法给出几个数：
 *    domAtPos(34) + Range      → 8.92   （半个中文，**错**）
 *    domAtPos(35) + Range      → 16.02  （正好一个字，**对**）
 *    domAtPos(36) + Range      → 4.11   （量到空格，**错**）
 *    coordsAtPos 差 34→35      → 8.91   （**错**，同一个半字问题）
 *    coordsAtPos 差 35→36      → 16.00  （**对**）
 *  也就是说：**光标在字后时（日常打字），往后量一格才是那个字的完整宽度**；
 *  往前量得到的是"半个字"。原因是位置 35 恰好落在"第"与"3"之间，
 *  而两者之间还有一个隐藏的间距，往前量只吃到了字形那一半。
 *
 *  可见字形仍用周围的字形和插入符估算。空白有自己的前进宽，不能借相邻字形的宽度。 */
function advanceAt(view, pos) {
  const doc = view.state.doc;
  const ch = pos < doc.length ? doc.sliceString(pos, pos + 1) : "";
  if (ch && ch !== "\n" && ch !== "\r" && /^\s$/.test(ch)) {
    const rect = view.coordsForChar?.(pos);
    if (rect && Number.isFinite(rect.right - rect.left) && rect.right > rect.left) {
      return rect.right - rect.left;
    }

    // Tab 可能由控件渲染，改用同一显示行上的插入符边界测量。
    const start = view.coordsAtPos(pos, 1);
    const end = view.coordsAtPos(pos + 1, -1);
    const width = start && end && Math.abs(end.top - start.top) < 2 ? Math.abs(end.left - start.left) : 0;
    // 折行点的空白可能没有显示宽度，此时保留一条细光标。
    return Number.isFinite(width) && width > 0 ? width : 1;
  }

  const measureByRange = (p) => {
    try {
      const a = view.domAtPos(p);
      if (!a || !a.node || a.node.nodeType !== 3) return 0;
      const len = a.node.nodeValue.length;
      if (len === 0) return 0;
      let i = a.offset;
      if (i >= len) i = len - 1;
      if (i < 0) return 0;
      const rg = document.createRange();
      rg.setStart(a.node, i);
      rg.setEnd(a.node, i + 1);
      return rg.getBoundingClientRect().width;
    } catch (e) {
      return 0;
    }
  };

  const diffByCoords = (p, q) => {
    const a = view.coordsAtPos(p), b = view.coordsAtPos(q);
    if (!a || !b || Math.abs(a.top - b.top) >= 2) return 0;
    return Math.abs(b.left - a.left);
  };

  const cands = [];
  /* 往后一格（光标在字后时，这是那个字的完整宽度） */
  if (pos < doc.length) cands.push(measureByRange(pos), diffByCoords(pos, pos + 1));
  /* 往前一格（行首时光标在字前，往后量才是它） */
  if (pos > 0) cands.push(measureByRange(pos - 1), diffByCoords(pos - 1, pos));

  const best = Math.max(0, ...cands.filter((w) => w > 1));
  /* 上限保护：布局异常时可能量到一个巨大的数（比如整行），别让它撑爆墨块 */
  const cap = (view.defaultCharacterWidth || 8) * 3.2;
  return best > 1 ? Math.min(best, cap) : (view.defaultCharacterWidth || 8);
}

/* ---------- 行尾小铃（照原项目 stage-layout / terminal-bridge 的口径） ----------
 *
 *  【原项目怎么判】
 *  app/nocturne/settings.ts: bellColumnsFromEnd 默认 8，marginBell 默认 true。
 *  terminal-bridge.ts:
 *      const bellColumn = term.cols - bellColumnsFromEnd;
 *      if (col < bellColumn - 1)                       bellArmed = true;
 *      else if (bellArmed && col >= bellColumn
 *               && Date.now() - lastTypedAt < 500)  {  bellArmed = false; 响一次 }
 *  三个要点，缺一个就会响得不对：
 *    ① **离右边界还有多少个字**决定"到点了"，不是"换行了"。真打字机在离纸边
 *       还有几个字的地方就敲铃，提醒你快该回车了。
 *    ② **上膛（armed）**：只响一次。否则停在行尾继续打字会每一下都叮。
 *    ③ 往回退到离边界更远（< bellColumn - 1）才算重新上膛。两个阈值差 1，
 *       是为了避免"刚好卡在边界上左右抖动"时反复上膛/响铃。
 *
 *  【我们的口径为什么不是列号】
 *  原项目是终端，等宽网格，`cols` 数得出来。这里是比例字体的 CM6：
 *  "还有 8 个字"在中文里是 128px、在拉丁里是 64px —— 用字数算会明显偏。
 *  真打字机的铃是**机械**的：字车上一个触点撞到止点前的簧片。
 *  所以这里用**几何量**：字车（光标）到右止点（railRight）还有多远，
 *  换算成"还能打几个字"，再用同一个 bellColumnsFromEnd 阈值 ——
 *  这样中文文档和英文文档听感一致（都是还剩 8 个"当前字宽"的距离）。
 */
const BELL_DEFAULTS = {
  /* 离右止点还剩几个"当前字宽"时敲铃。照原项目默认 8。 */
  columnsFromEnd: 8,
  /* 最近一次击键离现在多久之内才算"正在打字"（毫秒）。照原项目 500。
     作用是：光标被鼠标点到行尾时不响 —— 只有真的在打，才该听到铃。 */
  recentKeyMs: 500,
};

/**
 * 要不要敲铃、要不要重新上膛。纯函数，不碰 DOM / 时间。
 *
 * @param {object} p
 * @param {number} p.headLeft     字车当前左缘（画布坐标，同 railLeft 口径）
 * @param {number} p.railRight    右止点（画布坐标；字头走到这里就撞页边）
 * @param {number} p.cellWidth    当前字号下"一个字"的宽度（像素）
 * @param {number} p.columnsFromEnd 还剩几个字时敲
 * @param {boolean} p.armed       上一帧的上膛状态
 * @param {boolean} p.typing      最近有没有击键（见 recentKeyMs）
 * @param {boolean} p.enabled     用户是否开着"行尾小铃"
 * @returns {{ring:boolean, armed:boolean, remainCols:number}}
 *          ring  = 这一帧该不该响
 *          armed = 这一帧之后应该记住的上膛状态
 */
function bellStep(p) {
  const safe = (v, d) => (typeof v === "number" && isFinite(v) ? v : d);
  const cell = Math.max(1, safe(p.cellWidth, 8));
  const railRight = safe(p.railRight, NaN);
  const headLeft = safe(p.headLeft, NaN);
  const cols = Math.max(1, Math.round(safe(p.columnsFromEnd, BELL_DEFAULTS.columnsFromEnd)));

  /* 几何拿不到就别响 —— 宁可不响，也不要在错误的位置乱叮 */
  if (!isFinite(railRight) || !isFinite(headLeft)) {
    return { ring: false, armed: !!p.armed, remainCols: NaN };
  }

  const remain = railRight - headLeft;       // 还能往右走多少像素
  const remainCols = remain / cell;          // 折成"还能打几个字"

  /* ③ 重新上膛：退到阈值之外（原项目是 bellColumn - 1，即比响铃点再远一个字） */
  let armed = !!p.armed;
  if (remainCols >= cols + 1) armed = true;

  /* ① 到点 ② 上膛 ③ 真在打字 —— 三个都成立才响，响完立刻卸膛 */
  const atBell = remainCols < cols;
  const ring = !!(p.enabled && armed && atBell && p.typing);
  if (ring) armed = false;

  return { ring, armed, remainCols };
}

/* ---------- 送纸声（换行 / 滚轮自由滚动） ----------
 *
 *  【用户的两条要求（2026-11-18）】
 *    ① 「送纸声在换行的时候都响（现在是只有按 enter 响）」
 *    ② 「加个开关决定要不要在滚轮自由滑动的时候也响」
 *
 *  【"换行"到底指什么 —— 这条搞错了后面全错】
 *    不是 Enter。Enter 只是**产生**换行的一种方式；把一行打长到自动折行，
 *    纸同样要被送出去一格（真打字机上这叫"软回车"，字车到边档后手推一把）。
 *    所以判据只能是**视觉行变了**，不能是"按了哪个键"。
 *
 *  【为什么用"内容坐标"，不用视口坐标，也不用硬行号】
 *    实测（line-probe2.js，真 CM6 6.43）：
 *      · 硬行号 docLine：软换行时不变（同一段里折行还是第 1 行）→ 漏掉软换行
 *      · 视口 y coordsAtPos().top：手动滚动、送纸都会变 → 把"看纸"当成"送纸"
 *      · 内容 y = coordsAtPos().top − view.documentTop：软换行变、回车变、
 *        滚动**不变**（滚动时两者一起动，相减抵消）→ 只有它同时满足两条要求
 *    三条都是实测，不是推断。
 *
 *    【这个"滚动不变"的性质很关键，别把它优化掉】
 *    因为 contentY 对滚动免疫，"送纸把纸抽走"不会伪装成"换了行"，
 *    所以"换行"和"自由滚动"可以判得干干净净：
 *      换行 → contentY 变（跟有没有滚无关）
 *      滚动 → contentY 不变，只有 scroll 标志被置起
 *    两边互不干扰，不需要"哪个优先级高"的规则。
 */
const FEED_DEFAULTS = {
  /* 两次送纸声之间至少隔多久。滚轮一秒能派发 60+ 个 scroll 事件，
     不设间隔就是机关枪。70ms ≈ 每秒最多 14 声，接近真机器连续摇滚筒的密度。 */
  minGapMs: 70,
  /* 判断"换了视觉行"的容差：内容坐标差超过这么多像素才算跨行。
     取半个行高（行高 ~22–24px）—— 亚像素抖动、行内基线微调都在这之内。 */
  rowTolerance: 11,
};

/**
 * 这一帧该不该发一声送纸，以及该用哪种声音。纯函数，不碰 DOM / 音频。
 *
 * @param {object} p
 * @param {number} p.lastY       上一帧的光标内容坐标（NaN = 还没有基准）
 * @param {number} p.contentY    这一帧的光标内容坐标（coordsAtPos().top − documentTop）
 * @param {number} p.lastAt      上一次发声的时刻（Date.now()）
 * @param {number} p.now         现在（Date.now()）
 * @param {boolean} p.enabled    用户是否开着"送纸声"
 * @param {boolean} p.scroll     这一帧之前发生过滚动（送纸 / 手动 / 触摸）—— 只在"没换行"时才用
 * @param {boolean} [p.scrollSound] 用户是否开着"滚轮自由滑动也响"
 * @param {boolean} [p.typing]   最近有没有在打字（自由滚动只在没打字时才发声）
 * @returns {{ring:boolean, kind:string, lastY:number, lastAt:number}}
 *          kind = "return"（换行，送纸走齿）/ "history"（滚筒转格）
 */
function feedStep(p) {
  const gap = FEED_DEFAULTS.minGapMs;
  const tol = FEED_DEFAULTS.rowTolerance;
  const prev = (typeof p.lastY === "number" && isFinite(p.lastY)) ? p.lastY : NaN;
  const y = (typeof p.contentY === "number" && isFinite(p.contentY)) ? p.contentY : NaN;

  /* 位置状态**总是**更新，即使不发声 —— 否则被间隔挡掉的那次会攒着，
     等间隔一过立刻补响（听起来就是"延迟一声"）。 */
  const next = { lastY: isFinite(y) ? y : prev, lastAt: p.lastAt || 0 };

  if (!isFinite(y) || !isFinite(prev)) return { ring: false, kind: "return", ...next };

  const delta = y - prev;
  const lineChanged = Math.abs(delta) > tol;
  const on = !!p.enabled;
  const recent = (p.now || 0) - (p.lastAt || 0) >= gap;

  if (!on || !recent) return { ring: false, kind: lineChanged ? "return" : "history", ...next };

  /* 【换行：上下都响】
     用户明确要求「声音没问题，但是只有向下换行有，向上也应该有」。
     上一版这里写成 `lineChanged && delta > 0`，理由是"真打字机上纸只往外出"——
     这个理由只对**打字**成立，对这个插件不成立：
       · 方向键 ↑ / PageUp：光标上移一行，纸被滚筒倒回来一格
       · 撤销（Ctrl+Z）：刚打的换行被收回
       · 退格把行首的字删掉：软换行合并，光标跳回上一行
     这三种在视觉上都是「纸走了一格」，机器会响一下。真打字机上把纸
     往回摇（滚筒旋钮往反方向拧）同样有齿声 —— 缺的那一下不是设计，是我漏了。

     所以判据回到唯一正确的那个：**视觉行变了**，不看方向。
     上下用同一个 `return`（走一架齿 + 字车滑回 + 边档）；
     往上时字车其实不滑回，但那是音色细节，先保证"会响"。
     注意这里**不看** p.scroll：contentY 对滚动免疫，凡是跨行就一定是真跨行，
     哪怕同一帧里送纸也在写 scrollTop（打字换行时本来就是这样）。 */
  const wrapped = lineChanged;
  if (wrapped) return { ring: true, kind: "return", lastY: next.lastY, lastAt: p.now };

  /* 【滚轮自由滑动】没换行但有滚动 → 滚筒转一格。
     两个开关都要开：scrollSound 是用户的选择，enabled 是送纸声总开关。 */
  if (p.scroll && p.scrollSound) return { ring: true, kind: "history", lastY: next.lastY, lastAt: p.now };

  return { ring: false, kind: "history", ...next };
}

/** 光标的**内容坐标** y：把视口坐标换成"离文档开头多远"。
 *
 *  = coordsAtPos(pos).top − view.documentTop
 *
 *  【为什么必须是这一个量，不能自己另算】
 *   line-probe2.js 实测（真 CM6 6.43）三个候选：
 *     docLine（硬行号）     软换行时不变 → 漏掉软换行
 *     coordsAtPos().top     滚动/送纸都会变 → 把"看纸"当"送纸"
 *     本函数                软换行变、回车变、滚动**不变** → 只有它能用
 *   而 documentTop 内部就是 contentDOM 的矩形顶 + paddingTop，
 *   两者同源，滚动时一起动，相减正好抵消 —— 这就是它免疫滚动的原因。
 *
 *  【抽成模块级函数的原因】
 *   测试要拿**同一个算式**验（test-feed-real.js 直接用它）。
 *   如果测试里手抄一遍 `c.top - top`，那么"实现改坏了"根本测不出来 ——
 *   本轮的反向验证真踩到了：把实现改成不减 documentTop，测试**没变红**。
 *   手抄的算式验的是"我以为的实现"，不是实现本身。
 *
 *  量不到（编辑器正在销毁、还没布局）时返回 NaN —— feedStep 对 NaN 的处理
 *  是"只记录位置、不发声"，正好是想要的降级行为。
 *
 *  @param {object} view CM6 的 EditorView
 *  @returns {number} 内容坐标 y（px），量不到时 NaN
 */
function contentYOf(view) {
  try {
    const pos = view.state.selection.main.head;
    const c = view.coordsAtPos(pos);
    const top = view.documentTop;
    if (c && Number.isFinite(c.top) && Number.isFinite(top)) return c.top - top;
  } catch (e) {
    /* 落下去当 NaN */
  }
  return NaN;
}

/** 由 spec 算出所有"纸/机器怎么叠"的 CSS 变量值（纯函数，副作用为零）。
 *
 *  抽出来是为了让测试用**同一份口径**：测试自己抄一遍公式，抄错了会"通过"，线上却是错的
 *  （--tn-band 就这么错过一次）。测试里也直接调这个函数取期望值。
 *
 *  照原项目 stage-layout.ts 的口径：纸一直伸到滚筒中心线（platenY），
 *  之后被滚筒/压纸杆挡住。原项目靠 3D 的 occluder（写深度不写颜色）完成遮挡，
 *  纸本身是**固定大小**的一块平面 —— 永远够长，永远进机器。
 *
 *  返回 { band, tuck, sheetMin, sheetPt, printPoint }，单位都是 px。
 */
function layoutVars(spec, sheetBottom, paperTop, firstLineEnd) {
  const { height, machineTop, platenY, bailY } = spec.layout;

  /* 纸往机器里伸多少：机器顶沿 → 滚筒中心线。
     数出来只为给测试和文档一个可读的名字，不再参与裁切（见下面 sheetMin 的说明）。 */
  const tuck = Math.max(0, Math.round(platenY - machineTop));

  /* 【打字点】当前书写行应该落在哪 —— 这是整个纵向对齐的基准。
   *  原项目 stage-layout.ts：text.height = bailY - 16，即文字在压纸杆上方 16px 结束。
   *  字头在真机器上固定在导轨上，永远不会上下跑（原项目 render() 只改 headX），
   *  所以"光标贴着字头"只能靠**纸走位**实现 —— 纸被送到打字点为止。 */
  const PRINT_GAP = 16;
  const printPoint = Math.round(bailY - PRINT_GAP);

  /* 正文底部留白：滚到底时最后一行正好停在打字点。
     视口底（= 纸底，因为 .cm-scroller 的下内边距是 0）到打字点就是这段距离。
     原先是 height - machineTop + 8，比打字点高 78px —— 表现为"光标离字头差好几行"。
     注意 band 与 tuck 是**两件事**：band 决定"正文能到多低"，tuck 决定"纸能伸多深"。 */
  const band = Math.max(60, Math.round(height - printPoint));

  /* 滚到文首时，第一行的文字底边落在打字点。往后的行通过送纸到达同一位置。 */
  const topRel = (typeof paperTop === "number" && isFinite(paperTop)) ? paperTop : 0;
  const lineEnd = Number.isFinite(firstLineEnd) ? firstLineEnd : 0;
  const sheetPt = Math.max(0, Math.round(printPoint - topRel - lineEnd));

  /* 【纸的保底长度】这是"纸一定进机器"的唯一保证。
   *
   *  用户报的现象：文档短的时候，纸在机器顶沿之前就结束了，
   *  于是机器那段本该是纸的区域透出**页面背景色** ——
   *  看着像"背景和纸一起被塞进了机器"，因为滚筒根本没露出来。
   *
   *  原项目不会有这个问题：它的纸是一块**固定尺寸**的平面，
   *  永远从视口顶铺到 platenY + SHEET_OVERHANG，跟内容长短无关。
   *
   *  所以这里照抄这个语义：给纸一个几何下限 —— 从纸顶到「滚筒中心 + 12」。
   *  纸够长之后，**由机器自己把它截住**（机器在 platenY 以下是实心几何），
   *  不需要 CSS 裁切。这也是为什么 clip-path 被删掉：
   *  它在 Chromium 里对这个元素只影响命中测试、不影响绘制，
   *  留着只会让测试假通过（实测过：裁切量设成 0/210/400/540，截图一模一样）。
   *
   *  paperTop 用**摊平滚动量**后的位置（placeMachine 里算），
   *  否则滚动一下这个下限就跟着变，纸会忽长忽短。 */
  const SHEET_OVERHANG = 12;   // 照原项目 stage-layout.ts
  const sheetMin = Math.max(0, Math.round(platenY + SHEET_OVERHANG - topRel));

  return { band, tuck, sheetMin, sheetPt, printPoint };
}

/** 把 layoutVars 的结果写到 body 上，并且**把上下内边距压到纸元素的内联样式里**。
 *
 *  【为什么必须写内联】
 *  内联的 important 可以覆盖主题的纸张内边距。上方的送纸留白只写到当前编辑器。
 *
 * @param {HTMLElement} el        body（变量挂这儿）
 * @param {object} spec
 * @param {number} sheetBottom
 * @param {number} paperTop
 * @param {number} firstLineEnd
 * @param {HTMLElement} [paperEl] 纸元素（.cm-content）；给了才写内联
 * @param {HTMLElement} [scrollerEl] 滚动容器（.cm-scroller）；下内边距必须是 0，--tn-band 才算得准
 */
function applyLayoutVarsTo(el, spec, sheetBottom, paperTop, firstLineEnd, paperEl, scrollerEl, writePadding) {
  writePadding ||= (node, key, value) => node.style.setProperty(key, value, "important");
  const v = layoutVars(spec, sheetBottom, paperTop, firstLineEnd);
  el.style.setProperty("--tn-band", v.band + "px");
  el.style.setProperty("--tn-tuck", v.tuck + "px");
  el.style.setProperty("--tn-sheet-min", v.sheetMin + "px");
  el.classList.toggle("tn-tuck", v.tuck > 0);

  /* 正文在上下两端均可到达打字点，保留纸张本身的最小页边距。 */
  if (paperEl && paperEl.style) {
    // 就地读变量：写成外部小函数的话，测试"抽函数"时容易漏掉它（运行时才炸）
    let py = 44;
    try {
      const raw = getComputedStyle(el).getPropertyValue("--tn-sheet-py").trim();
      const n = parseFloat(raw);
      if (Number.isFinite(n)) py = n;
    } catch (e) {
      /* 拿不到就用默认 44px */
    }
    const pt = Math.max(py, v.sheetPt);
    const pb = Math.max(py, v.band);
    writePadding(paperEl, "padding-top", pt + "px");
    writePadding(paperEl, "padding-bottom", pb + "px");
  }

  /* 滚动容器的下内边距必须是 0：--tn-band = 视口高 − 打字点，
     它假设"视口底 = 纸底"。主题给 .cm-scroller 加下内边距会让这句话失效。 */
  if (scrollerEl && scrollerEl.style) {
    writePadding(scrollerEl, "padding-bottom", "0px");
  }

  return v;
}

/* ---------- 字车碰撞 + 字头摆动（照原项目 carriage-physics.ts 逐行搬） ----------
   原项目 lib/nocturne/machine/typewriter-machine.js 的注释：
     "The head hangs from the rail (a pivot), so it sways with inertia when it accelerates or
      hits the margin stop."

   但**关键的机制在 app/nocturne/carriage-physics.ts**，不在这句注释里：

   1) 字车本身是一个带**恢复系数**的实体：撞到止点时不"停在止点"，
      而是 `velocity = -velocity * restitution` —— 速度反向、大小打三折。
      于是它是**真的往右退了一小段**，再被主弹簧推回止点，退的过程中又被止点挡住…
      这就形成了"向右弹一下"的可见位移。
   2) 摆动（sway）由**加速度**驱动，不是由撞击冲量驱动：
       `stepSway(body, acceleration, dt)`
       `velocity += (-ω²·position - 2ζω·velocity - acceleration/SWAY.length) * h`
       acceleration = (这一帧的速度 − 上一帧的速度) / dt。
       **撞墙那一帧速度突然反向**，加速度极大 → 摆角被甩出去 → 弹簧拉回。
   3) 摆角很小（maxTilt 0.09 rad ≈ 5°），频率 4.2Hz、阻尼比 0.16（很欠阻尼，会来回晃几下）。

   之前我写的是"位置永远贴在止点、只注入一个角冲量"，所以看起来是**原地晃**：
   位置没退、只有角度在摆。用户报的正是这个。
   现在把 1) 和 2) 都搬过来：位置真的退，角度由加速度甩。 */

/* 原项目常数，一个不改 */
const SWAY = { frequency: 4.2, damping: 0.16, length: 3600, maxTilt: 0.09 };
/** 一个字键的擒纵：猛推、几乎不回弹 */
const ESCAPEMENT = { acceleration: 60000, maxSpeed: 3200, restitution: 0.22 };
/** 回车：慢推、撞到页边止点时听得见的"咚" */
const CARRIAGE_RETURN = { acceleration: 14000, maxSpeed: 2600, restitution: 0.3 };
const PHYS_SUBSTEP = 1 / 480;
const PHYS_REST_SPEED = 25;
const PHYS_REST_DISTANCE = 0.25;

/**
 * 把字车朝 target 推，撞到止点时按恢复系数弹回。照原项目 stepImpact()。
 * 返回 {position, velocity}，position 是**实际**位置（可能停在止点右侧一点点）。
 */
function stepImpact(state, target, params, dt) {
  let { position, velocity } = state;
  let remaining = Math.max(0, Math.min(dt, 0.1));
  while (remaining > 0) {
    const h = Math.min(PHYS_SUBSTEP, remaining);
    remaining -= h;
    const offset = target - position;
    if (Math.abs(offset) < PHYS_REST_DISTANCE && Math.abs(velocity) < PHYS_REST_SPEED) {
      return { position: target, velocity: 0 };
    }
    const direction = Math.sign(offset) || -Math.sign(velocity);
    velocity += direction * params.acceleration * h;
    velocity = Math.max(-params.maxSpeed, Math.min(params.maxSpeed, velocity));
    const next = position + velocity * h;
    // 越过止点 = 撞上了：反速、打三折，留在来的那一侧
    if ((next - target) * (position - target) < 0 || next === target) {
      position = target - Math.sign(velocity) * 1e-6;
      velocity = -velocity * params.restitution;
    } else {
      position = next;
    }
  }
  return { position, velocity };
}

/**
 * 字头挂在导轨上像单摆：字车的水平加速度把它甩起来（惯性伪力 −a/L），
 * 重力回正、轴套摩擦阻尼。照原项目 stepSway()。
 */
function stepSway(state, acceleration, dt) {
  const omega = 2 * Math.PI * SWAY.frequency;
  let { position, velocity } = state;
  let remaining = Math.max(0, Math.min(dt, 0.1));
  while (remaining > 0) {
    const h = Math.min(PHYS_SUBSTEP, remaining);
    remaining -= h;
    velocity += (-omega * omega * position - 2 * SWAY.damping * omega * velocity - acceleration / SWAY.length) * h;
    position = Math.max(-SWAY.maxTilt, Math.min(SWAY.maxTilt, position + velocity * h));
  }
  if (Math.abs(position) < 1e-4 && Math.abs(velocity) < 1e-3) {
    return { position: 0, velocity: 0 };
  }
  return { position, velocity };
}

/** 目标位置大幅左移 = 回车，用 CARRIAGE_RETURN 那套慢推参数 */
function isCarriageReturn(prev, next, cellWidth) {
  return next < prev - 4 * Math.max(1, cellWidth || 9);
}

/** 用户自己滚过之后，机器该不该松手 */
function shouldRelease(lastManualAt, now, delay) {
  return now - lastManualAt < delay;
}

/** 字头灯 / 月光窗格的可调参数 —— 纯函数，测试可直接调。
 *
 *  【单位在这里换一次，别处不要重复换算】
 *  设置里给人看的是**百分数整数**（滑块好拖）：windowScale 42 = 42%，
 *  windowX 34 = 纸宽的 34%。而 paper.js 的引擎口径是倍率与 0–1 比例。
 *  所以只在 lightLookOf 这一处做 /100，下游一律用引擎口径，
 *  免得"某处忘了除"变成窗格飞出纸面。 */
function lightParamsOf(input, src) {
  const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);
  const out = {};
  if (src === "moonlight") {
    out.windowScale = Math.max(0.05, num(input.windowScale, DEFAULT_SETTINGS.windowScale) / 100);
    out.windowX = Math.max(0, Math.min(1, num(input.windowX, DEFAULT_SETTINGS.windowX) / 100));
    out.windowY = Math.max(0, Math.min(1, num(input.windowY, DEFAULT_SETTINGS.windowY) / 100));
  }
  if (src === "carriage") {
    out.railOffset = normalizeRailOffset(input.railOffset);
  }
  return out;
}

/** 字头灯需要的那份几何 —— 纯函数，测试可直接调。
 *
 *  光照图盖在 .view-content 上，尺寸 = 容器的 clientWidth/Height，
 *  所以它的坐标原点就是 .view-content 的左上角。
 *    headX：光标屏幕 x − 容器左缘
 *    railY：导轨那条线（打字点）换算到容器坐标
 *
 *  非字头灯不需要几何。字头灯拿不到几何时给合理默认（纸中线 / 72% 高），
 *  别让整层光照消失。 */
function lightLookOf(input) {
  const src = lightSourceOf(input && input.lightSource);
  const w = input && input.width;
  const h = input && input.height;
  const look = { source: src };
  if (!(w > 0) || !(h > 0)) return look;
  look.width = w;
  look.height = h;
  /* 光照参数要在这里就带上 —— 月光不跟字头走，但它的窗格参数必须能到 bakeLight，
     否则设置里拖滑块，整页一点反应都没有（"光照模式没效果"就是这么来的）。 */
  Object.assign(look, lightParamsOf(input || {}, src));
  if (src !== "carriage") return look;
  const headX = Number.isFinite(input.headX) ? input.headX : w / 2;
  const railY = Number.isFinite(input.railY) ? input.railY : Math.round(h * 0.72);
  look.headX = Math.max(0, Math.min(w, Math.round(headX)));
  look.railY = Math.max(0, Math.min(h, Math.round(railY)));
  return look;
}

/* 【2D 机头已删除】
   这里原本是 HEAD_SVG —— 一个 72×34 的 SVG 字头示意，配合 .tn-machine/.tn-head
   和 @keyframes tn-strike 做 2D 版机头。用户要求「只保留 3D，只保留'显示机头'开关」，
   整套 2D 实现已移除（SVG、DOM 元素、两个 CSS 规则、strike() 动画重播）。
   3D 机头（machine.js + three.js）是唯一的实现。 */




/**
 * 从一次文档变更里挑出新插入的区间。
 * 参数是 CodeMirror iterChanges 的回调参数，抽成纯数组便于单测：
 *   [{fromA, toA, fromB, toB}, ...] → [{from, to}, ...]
 */
function freshRanges(changes) {
  const out = [];
  for (const c of changes) {
    if (c.toB > c.fromB) out.push({ from: c.fromB, to: c.toB });
  }
  return out;
}

/* 落字沉降：新插入的字暂时加重、微微晕开，420ms 后落回普通印刷。
   参数照 ink-layer.ts：SETTLE_MS=420、scale 1.07、shadowBlur 2.4k、叠印 0.55k。
   CM6 里没有逐字 canvas，所以用 mark 装饰 + CSS 动画近似。

   【这一版为什么重写：上一版从未生效】
   旧实现是「ViewPlugin.update 里检测 docChanged → dispatch 一个 addFresh 效果」。
   而 CM6 明确禁止在更新周期内再开事务：

     update(t){ if(this.updateState != 0) throw new Error(
       "Calls to EditorView.update are not allowed while an update is in progress") }

   于是**每敲一个字都抛一次异常**，被 CM6 的插件异常处理吞掉（logException →
   插件 deactivate）。表现就是：开关是开的、CSS 也在，但一个字都没沉降过 ——
   用户说的"从未生效"就是这个。

   正确做法：沉降本来就不需要"额外的事务"。
   装饰直接在 StateField.update 里从**当前这个事务的 changes** 算出来即可 ——
   同一个 update 周期内就能生效，一次 dispatch 都不用。
   清除也不是靠定时器开新事务（那会污染用户的 undo 栈），
   而是等**下一个**事务来时把旧标记丢掉（tr.docChanged 时重建）。
   见下面 oldFresh 的处理：新事务到达时，上一批标记自然过期。 */

/* 沉降时长，与原项目 ink-layer.ts 的 SETTLE_MS 一致；CSS 动画也用它（420ms） */
const SETTLE_MS = 420;

function buildSettleExtension(plugin) {
  if (!CM || !inkKit) return null;
  return [CM.view.ViewPlugin.define(view => inkKit.createSettleView(view, plugin))];
}

/** 选区墨迹层：移植原项目 selection-layer.ts。
 *
 * CM6 继续掌管 selection、复制和输入；这里仅按公开的 EditorView 坐标
 * 采集当前可见字符，在每个编辑器自己的 canvas 上画 wash 与逐字溶解。
 * 不改 contentDOM，不派发事务，也不依赖全局 querySelector，避免分栏时串画。
 */
function selectionColorToRgba(color, alpha) {
  const fallback = [43, 38, 34];
  const s = String(color || "");
  let m = s.match(/^rgba?\(\s*([\d.]+)[, ]+\s*([\d.]+)[, ]+\s*([\d.]+)/i);
  if (m) return `rgba(${Math.round(Number(m[1]))},${Math.round(Number(m[2]))},${Math.round(Number(m[3]))},${alpha})`;
  m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (m) {
    const hex = m[1].length === 3 ? m[1].split("").map((x) => x + x).join("") : m[1];
    return `rgba(${parseInt(hex.slice(0, 2), 16)},${parseInt(hex.slice(2, 4), 16)},${parseInt(hex.slice(4, 6), 16)},${alpha})`;
  }
  return `rgba(${fallback.join(",")},${alpha})`;
}

function selectionHostOf(view) {
  if (!view || !view.dom) return null;
  return view.dom.closest?.(".view-content") || view.dom.parentElement || null;
}

function buildSelectionExtension(plugin) {
  if (!CM || !selectionKit || typeof selectionKit.createSelectionLayer !== "function") return null;
  const { ViewPlugin } = CM.view;
  if (typeof ViewPlugin?.fromClass !== "function") return null;
  const instances = new Set();
  if (plugin) {
    plugin.refreshSelectionLayers = () => {
      for (const instance of instances) instance.sync(false);
    };
  }

  return ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.canvas = null;
      this.layer = null;
      this.host = null;
      this.timer = 0;
      this.raf = 0;
      this.selectionKey = this.selectionStamp(view.state.selection);
      this.pendingAnimate = false;
      instances.add(this);
      // 配置事务尚未结束时不能读 coordsAtPos；分栏可能已经有非空选区。
      this.timer = window.setTimeout(() => { this.timer = 0; this.sync(false); }, 0);
    }

    selectionStamp(selection) {
      return (selection && selection.ranges || [])
        .map((range) => `${range.from}:${range.to}:${range.empty ? 1 : 0}`)
        .join("|");
    }

    update(update) {
      if (!update.docChanged && !update.selectionSet && !update.geometryChanged && !update.viewportChanged) return;
      /* CM6 在 update 回调后才完成本轮 DOM/行盒更新；延一轮再量 coordsAtPos。
         不读过期的 ViewUpdate，避免选区刚变时画到上一行。 */
      window.clearTimeout(this.timer);
      const nextSelectionKey = this.selectionStamp(this.view.state.selection);
      if (update.transactions.some(tr => tr.isUserEvent("select.pointer"))) {
        // A drag is a moving range, not a series of newly printed glyphs.
        this.pendingAnimate = false;
        this.layer?.stopAnimation();
      } else if (nextSelectionKey !== this.selectionKey) this.pendingAnimate = true;
      this.selectionKey = nextSelectionKey;
      this.timer = window.setTimeout(() => {
        this.timer = 0;
        const animate = this.pendingAnimate;
        this.pendingAnimate = false;
        try { this.sync(animate); }
        catch (e) { if (plugin) plugin._selectionError = (e && e.message) || String(e); }
      }, 0);
    }

    destroy() {
      instances.delete(this);
      window.clearTimeout(this.timer);
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.layer?.clear?.();
      this.canvas?.remove();
      this.canvas = null;
      this.layer = null;
      this.host = null;
    }

    ensureLayer() {
      const host = selectionHostOf(this.view);
      if (!host) return null;
      if (this.canvas && this.canvas.isConnected && this.host === host && this.layer) {
        const w = Math.max(1, host.clientWidth || host.getBoundingClientRect().width);
        const h = Math.max(1, host.clientHeight || host.getBoundingClientRect().height);
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        if (this._w !== w || this._h !== h || this._dpr !== dpr) {
          this._w = w; this._h = h; this._dpr = dpr;
          this.layer.resize(w, h, dpr);
        }
        return host;
      }
      this.canvas?.remove();
      const canvas = document.createElement("canvas");
      canvas.className = "tn-selection-layer";
      canvas.setAttribute("aria-hidden", "true");
      host.appendChild(canvas);
      this.host = host;
      this.canvas = canvas;
      this.layer = selectionKit.createSelectionLayer(canvas);
      this._w = Math.max(1, host.clientWidth || host.getBoundingClientRect().width);
      this._h = Math.max(1, host.clientHeight || host.getBoundingClientRect().height);
      this._dpr = Math.min(2, window.devicePixelRatio || 1);
      this.layer.resize(this._w, this._h, this._dpr);
      return host;
    }

    cellsForSelection(host) {
      const view = this.view;
      const doc = view.state.doc;
      const hostRect = host.getBoundingClientRect();
      const ranges = view.state.selection.ranges || [];
      const visible = view.visibleRanges && view.visibleRanges.length
        ? view.visibleRanges : [{ from: 0, to: doc.length }];
      const cells = [];
      const maxCells = 12000;
      for (const range of ranges) {
        if (!range || range.empty) continue;
        const selectedFrom = Math.max(0, Math.min(range.from, range.to));
        const selectedTo = Math.min(doc.length, Math.max(range.from, range.to));
        for (const span of visible) {
          const from = Math.max(selectedFrom, span.from);
          const to = Math.min(selectedTo, span.to);
          for (let pos = from; pos < to && cells.length < maxCells; pos++) {
            const ch = doc.sliceString(pos, pos + 1);
            if (!ch || ch === "\n" || ch === "\r") continue;
            // At a soft wrap or a bidi boundary, the next caret can be on the opposite
            // side of the editor. Measure the glyph, not the space between two carets.
            const glyphRect = view.coordsForChar?.(pos);
            const left = glyphRect || view.coordsAtPos(pos, 1);
            const right = glyphRect || view.coordsAtPos(pos + 1, -1);
            if (!left || !right || Math.max(left.top, right.top) >= Math.min(left.bottom, right.bottom)) continue;
            const top = Math.min(left.top, right.top) - hostRect.top;
            const bottom = Math.max(left.bottom, right.bottom) - hostRect.top;
            const x0 = Math.min(left.left, right.left) - hostRect.left;
            const x1 = Math.max(left.right, right.right) - hostRect.left;
            const width = Math.max(1, x1 - x0);
            const height = Math.max(1, bottom - top);
            if (!Number.isFinite(x0) || !Number.isFinite(top) || !Number.isFinite(width) || !Number.isFinite(height)) continue;
            let font = "400 16px sans-serif";
            let color = "#2b2622";
            try {
              const a = view.domAtPos(pos);
              const node = a && a.node;
              const el = node && (node.nodeType === 3 ? node.parentElement : node);
              const cs = getComputedStyle(el || view.contentDOM);
              font = `${cs.fontStyle || "normal"} ${cs.fontWeight || "400"} ${cs.fontSize || "16px"} ${cs.fontFamily || "sans-serif"}`;
              color = cs.color || color;
            } catch (e) { /* 字体取不到时用 canvas 兜底 */ }
            cells.push({
              pos,
              char: ch,
              x: x0,
              y: top,
              width,
              height,
              baseline: bottom - height * 0.18,
              color,
              font,
            });
          }
        }
      }
      return cells;
    }

    styleFor(host) {
      const cs = getComputedStyle(this.view.contentDOM || host);
      const paper = cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)"
        ? cs.backgroundColor : (document.body.classList.contains("tn-paper-night") ? "#1d1a20" : "#f2f1ea");
      const ink = cs.color || "#2b2622";
      return {
        enabled: !!(plugin && plugin.settings && plugin.settings.enabled),
        paper,
        wash: selectionColorToRgba(ink, 0.16),
        ink,
        font: `${cs.fontStyle || "normal"} ${cs.fontWeight || "400"} ${cs.fontSize || "16px"} ${cs.fontFamily || "sans-serif"}`,
      };
    }

    sync(animate) {
      if (!this.layer) this.ensureLayer();
      if (!this.layer) return;
      const host = this.ensureLayer();
      const enabled = !!(plugin && plugin.settings && plugin.settings.enabled);
      const cells = enabled && host ? this.cellsForSelection(host) : [];
      this.layer.set(cells, performance.now(), !!animate && cells.length <= 900);
      /* 给诊断和真实回归测试一个不依赖内部对象的观测口；
         只写数据属性，不参与布局，也不伪造 CM6 DOM。 */
      if (this.canvas) {
        this.canvas.dataset.tnSelectionCount = String(cells.length);
        this.canvas.dataset.tnSelectionAnimating = String(this.layer.animatedCount > 0);
      }
      this.startLoop();
    }

    startLoop() {
      if (this.raf || !this.layer) return;
      const step = () => {
        this.raf = 0;
        if (!this.layer) return;
        const more = this.layer.render(performance.now(), this.styleFor(this.host));
        this.canvas.dataset.tnSelectionAnimating = String(more);
        if (more) this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    }
  });
}

/** 墨团光标：用 CM6 官方 layer() 自绘一个"主光标"。
 *
 *  【为什么必须自己画 —— 这条查了四轮，真因终于拿实了】
 *  用户诊断截图（真机 Obsidian 1.15）：
 *      .cm-cursorLayer：在
 *      .cm-cursor：     **没有**
 *  于是 styles.css 里 `body.tn-ink .cm-cursor {...}` 的命中数恒为 0，
 *  改宽度/圆角/渐变/动画全作用在空气上 —— 这就是"墨团光标从未生效"。
 *
 *  为什么 layer 在而 cursor 不在？看 Obsidian 打包的 drawSelection
 *  （被压缩成 `ute`，调用点 `Wn.push(ute())`；上一轮我按字面量搜 drawSelection 漏了它）：
 *    markers: { let n = (r == selection.main); if (r.empty ? !n : conf.drawRangeCursor) { … } }
 *  **主 range 的空选区 → `!n` 为 false → 不产生 .cm-cursor**。
 *  也就是说上游只在"多光标/选区"时才画那个元素，日常单光标根本不建。
 *  （cmtest 里的 @codemirror/view 6.43.15 行为不同，所以离线测 .cm-cursor 一直是绿的，
 *   这也是我前几轮误判的直接原因 —— 离线环境跟真机不是同一份 CM6。）
 *
 *  解法：自己注册一个 layer。layer() 与 RectangleMarker 都是 CM6 **公开导出**的 API
 *  （Obsidian 的导出表里有 `layer` 和 `RectangleMarker`），
 *  不碰 internalPlugins、不注入 DOM 改核心视图，属于"平行实现"。
 *  产出 .tn-ink-cursor，外观由 styles.css 负责。
 *
 *  【坐标基准：RectangleMarker 要的是 scrollDOM 的**内容**坐标，不是视口坐标】
 *  第一版把 coordsAtPos 的返回值（视口坐标）直接塞进去，于是墨团整体偏移
 *  一个"编辑器在页面里的位置 + 滚动量"。用户看到的现象精确对应：
 *      「浮在纸面其他地方，跟着光标动，但始终保持一个相对距离，而且距离和方位会变」
 *  —— 方位会变，因为滚动时 scrollLeft/scrollTop 跟着变；静止时距离恒定。
 *  实测（夹具里把编辑器右移 140、下移 340）：dx=140、dyTop=340，一像素不差。
 *
 *  正确做法与 CM6 自己的 RectangleMarker.forRange 完全一致：
 *      base.left = scrollDOM.left − scrollLeft（RTL 时取右边）
 *      base.top  = scrollDOM.top  − scrollTop
 *      marker.left = coords.left − base.left
 *  这里直接用官方导出的 `RectangleMarker.forRange(view, 类名, 空选区)` ——
 *  空选区正好走 getBase() 的那条分支，既不许我手抄一遍换算式（抄错了测试也发现不了），
 *  也自动处理 RTL 与缩放。元素带的就是 declaredClass，CSS 照样命中。
 *
 *  【只在开启「墨团光标」时挂】
 *  关闭时不注册这个 layer，连元素都不会建 —— 于是"关掉即完全消失"是真的，
 *  不是靠 CSS display:none 遮住。 */
function buildInkCursorExtension(plugin) {
  if (!CM) return null;
  const { layer, RectangleMarker } = CM.view;
  /* 这两个 API 少一个就不挂 —— 宁可退回"只有墨色 caret"，也不要抛错把整条链掐掉 */
  if (typeof layer !== "function" || typeof RectangleMarker !== "function") return null;

  /** 光标**底下那个字**：要在墨块上用纸色反白写出来。
   *
   *  【为什么必须反白 —— 用户看着像"字被打了个黑方块"】
   *  墨块盖住整个字格是对的（原项目就是终端式 block cursor），
   *  但只盖不写，光标停在某个字前面时那个字就整块消失了。
   *  原项目 block-cursor.tsx 有三层：.tn-ink-halo / .tn-ink-blot / **.tn-ink-glyph**，
   *  最后一层正是"把字用纸色画在墨上"，而且它与墨块**同一条 SINK 动画**
   *  —— 墨沉下去时字也跟着淡，底下真正的字就露出来了，所以永远不会失读。
   *
   *  【取哪个字：**只**取光标后面那个，没有就留空 —— 不许回退到前一个】
   *  上一版在行尾（pos == 行末）退回 pos-1，画出行尾前那个字。
   *  用户实测的效果是："一行是 abcd，光标在 d 后面，墨块里闪出一个 d，
   *  看着变成 abcdd"。这是**语义错误**，不是观感问题：
   *  插入符在"字与字之间"，墨块压在**后面**那一格；后面没有字，那一格就是空的。
   *  终端里的 block cursor 也是这样：光标在行尾时是一个空的黑块。
   *
   *  所以这里只有一个分支：看 pos 处有没有字。没有就返回空字符串，
   *  由调用方把 .tn-ink-glyph 藏起来（`glyph.style.display = "" : "none"`）。
   *
   *  换行符与空白也不画（画出来是空气，白白让墨块看起来"缺了字"）。 */
  function glyphAt(view, pos) {
    try {
      const doc = view.state.doc;
      if (pos >= doc.length) return "";
      const ch = doc.sliceString(pos, pos + 1);
      if (!ch || ch === "\n" || ch === "\r" || /^\s+$/.test(ch)) return "";
      return ch;
    } catch (e) {
      /* 越界或视图已销毁：不画字，退化成纯墨块 */
      return "";
    }
  }

  /** 反白字要用**正文自己的字体**，否则和纸上的字对不上（字号/字族一错就露馅）。
   *  从光标所在的文本节点上取计算样式 —— 拿不到就返回空对象，CSS 里的兜底值生效。 */
  function cellFont(view, pos) {
    try {
      const a = view.domAtPos(pos);
      const node = a && a.node;
      const el = node && (node.nodeType === 3 ? node.parentElement : node);
      const target = el || view.contentDOM;
      const cs = getComputedStyle(target);
      return {
        family: cs.fontFamily,
        size: cs.fontSize,
        style: cs.fontStyle,
        weight: cs.fontWeight,
        spacing: cs.letterSpacing === "normal" ? "" : cs.letterSpacing,
      };
    } catch (e) {
      return {};
    }
  }

  /** 墨块标记：一个容器 + 三层子元素，**与原项目 block-cursor.tsx 同构**。
   *
   *  【为什么是三层子元素，而不是"父元素带背景 + ::before 当晕影"】
   *  上一版就是这么干的，两个毛病：
   *    1. 父元素的 opacity 动画会把**所有子层**一起乘掉。晕影本来峰值 0.3，
   *       乘上墨块沉底时的 0.34，屏幕上只有 0.1 —— 比原项目淡三倍。
   *       原项目里晕影是**兄弟节点**，只受自己那条 SPREAD 控制，不与墨块相乘。
   *    2. 父元素的 filter:blur(0.3px) 会把反白字一起糊掉；原项目的 blur 只在 blot 上。
   *  伪元素只有 ::before/::after 两个名额，凑不出「晕影 + 墨块 + 字」三层，
   *  所以老老实实建三个真实子元素 —— 顺带的好处是每层都有自己的动画对象，
   *  `getAnimations()` 能读到，测试和预览页都能直接观测。
   *
   *  【为什么子元素必须复用、不能每次重建】
   *  CSS 动画绑在元素上，元素一换就是从 0 重新开始。markers() 在打字/移动光标时
   *  会反复重算，若每次 draw() 都新建 halo，晕影就会一直停在第 0 帧（opacity 0），
   *  用户看到的是"晕影时有时无"。所以这里按 key 比对，只在**字变了**才改 DOM。
   *
   *  【eq 必须把字和字体算进去】
   *  sameMarker 先比 constructor 再比 eq()。eq 若只比几何，把「规」改成「矩」
   *  （宽度相同、left 不变）时标记被判为"没变"，反白的还是上一个字。
   *  等宽字体下这种"几何不变、内容变了"是常态。 */
  class InkMarker extends RectangleMarker {
    constructor(left, top, width, height, glyph, font, space) {
      super("tn-ink-cursor", left, top, width, height);
      this.glyph = glyph || "";
      this.font = font || {};
      this.space = space;
    }
    draw() {
      const el = document.createElement("div");
      el.className = this.className;
      this.adjust(el);
      return el;
    }
    update(el, prev) {
      if (!prev || prev.className !== this.className) return false;
      this.adjust(el);
      return true;
    }
    /** 位置 + 三层子元素。draw 与 update 都走这里，保证复用。 */
    adjust(el) {
      super.adjust(el);
      this.layers(el);
    }
    layers(el) {
      el.classList.toggle("tn-ink-space", this.space);
      let halo = el.__tnHalo, blot = el.__tnBlot, glyph = el.__tnGlyph;
      /* 子元素一次性建好。**顺序即层序**：晕影在底、墨块居中、字在最上
         （三者都是定位元素，DOM 顺序覆盖同级 z 序） */
      if (!halo) {
        halo = el.__tnHalo = document.createElement("div");
        halo.className = "tn-ink-halo";
        el.appendChild(halo);
      }
      if (!blot) {
        blot = el.__tnBlot = document.createElement("div");
        blot.className = "tn-ink-blot";
        el.appendChild(blot);
      }
      if (!glyph) {
        glyph = el.__tnGlyph = document.createElement("span");
        glyph.className = "tn-ink-glyph";
        el.appendChild(glyph);
      }
      /* 只写 textContent —— 字符来自文档，绝不当 HTML 解析 */
      if (glyph.textContent !== this.glyph) glyph.textContent = this.glyph;
      const key = JSON.stringify(this.font);
      if (el.__tnFontKey !== key) {
        el.__tnFontKey = key;
        const f = this.font;
        glyph.style.fontFamily = f.family || "";
        glyph.style.fontSize = f.size || "";
        glyph.style.fontStyle = f.style || "";
        glyph.style.fontWeight = f.weight || "";
        glyph.style.letterSpacing = f.spacing || "";
      }
      /* 【没有字时**不许** display:none —— 那是"白字和黑块不同步"的根因】
         上一版在行尾/空行时写 `glyph.style.display = "none"`，理由是
         "空 span 在个别主题下会让居中规则偏 1px"。

         实测后果（probe-glyph-reset）：元素被移出渲染树 → **CSS 动画被取消**。
         回到字上时动画从 0 重跑，而墨块早就跑到 1.7 秒处：
             回到字上：墨块 t=1721ms op=0.08 / 白字 t=254ms op=1.00
             相位差 1467ms（接近一整个呼吸周期）
         用户看到的就是"白字消失之后，黑块才跟着淡下去"。

         正确做法：元素**永远留在渲染树里**，只清空字符内容。
         - 不用 display:none：动画会被取消。
         - 不用 opacity:0：会被呼吸引擎自己的 opacity 动画覆盖。
         - 用 color:transparent：字形不画，但元素、动画、层叠位置全都在。
         这样三层从创建那一刻起就在同一条时间轴上，永远不会分叉。

         顺带也不再需要"空 span 让居中偏 1px"那个顾虑 ——
         没有字形就没有字形包围盒，flex 居中对空内容没有可测量的偏移。 */
      const empty = !this.glyph;
      if (empty) {
        if (glyph.textContent !== "") glyph.textContent = "";
        if (!el.__tnGlyphHidden) {
          el.__tnGlyphHidden = true;
          glyph.style.color = "transparent";
        }
      } else if (el.__tnGlyphHidden) {
        el.__tnGlyphHidden = false;
        /* 交回 CSS 的纸色（行内 style 清空即可，CSS 里 color: var(--tn-sheet) 生效） */
        glyph.style.color = "";
      }
    }
    eq(p) {
      return super.eq(p) && this.glyph === p.glyph && this.space === p.space &&
        JSON.stringify(this.font) === JSON.stringify(p.font);
    }
  }

  return layer({
    above: true,
    markers(view) {
      /* 【开关在这里判，不在扩展注册处判】
         registerEditorExtension 对**已打开**的编辑器无效（见 onload 注释），
         所以 layer 必须常驻；能不能画由这里决定，每次重画都会重读设置，
         于是切换开关立刻生效，不必重建编辑器。 */
      const s = plugin && plugin.settings;
      if (!s || !s.enabled || !s.inkCursor) return [];

      const sel = view.state.selection.main;
      /* 和系统光标同样的条件：只在**空选区**时画（有选中文字时不该有插入符） */
      if (!sel.empty) return [];

      /* 【位置走官方 forRange：空选区 → getBase() 那条分支】
         它内部就是 coords.left − (scrollDOM.left − scrollLeft)，
         并处理 RTL / scaleX / scaleY。自己手抄这段换算，
         抄错了测试也未必发现 —— 上一版正是"手抄了错误的基准"。

         注意 forRange 对空 range 传的 width 是 null（不给 width 样式）。
         这里拿到它算好的 left/top/height，再按字符宽度重建一个：
         位置仍由官方保证，宽度由我们自己定。 */
      const rect = RectangleMarker.forRange(view, "tn-ink-cursor", sel);
      if (!rect.length) return [];
      const m = rect[0];
      const w = advanceAt(view, sel.head);
      const glyph = glyphAt(view, sel.head);
      const space = !glyph && sel.head < view.state.doc.lineAt(sel.head).to;
      return [new InkMarker(m.left, m.top, w, m.height, glyph, cellFont(view, sel.head), space)];
    },
    update(update, dom) {
      /* 【敲字那一下：墨被压进纸里（原项目 blot.animate(FRESH)：scale 1.12 → 1，160ms）】
         挂在**层容器**上、由 CSS 用后代选择器咬住 .tn-ink-cursor，
         这样不需要在每个 marker 元素上单独处理 —— marker 每次重画都会新建/复用。

         【必须"摘 → reflow → 挂"】跟落字沉降同一个坑：
         类名一直在时再 add 一次不会重播动画。 */
      if (update.docChanged && dom) {
        window.clearTimeout(this._pressTimer);
        dom.classList.remove("tn-ink-press");
        void dom.offsetWidth; /* 强制 reflow，否则两次变化被合并，动画不重播 */
        dom.classList.add("tn-ink-press");
        /* 【260ms，不是 200ms】晕影那一下是 240ms（原项目 FRESH_HALO），
           摘早了会把动画截在半途 —— 屏幕上表现为"敲字时晕影闪一下就断"。 */
        this._pressTimer = window.setTimeout(() => {
          try { dom.classList.remove("tn-ink-press"); } catch (e) { /* 已销毁 */ }
        }, 260);
      }

      /* 任何一种会改变光标位置/形状的情况都要重画。
         focus 也要算 —— CM6 在失焦时不画光标，重新聚焦得补上。 */
      return (
        update.docChanged ||
        update.selectionSet ||
        update.geometryChanged ||
        update.focusChanged
      );
    },
    class: "tn-ink-cursor-layer",
  });
}

/** 光池/浮尘的"画面在动"判定 —— 抽成纯函数，测试可直接调。
 *
 *  【照原作 stage-controller.ts 第 707 行】
 *    particles: this.moves() ? lighting.particles : 0
 *  原作的 moves() 是"效果开着 && 不在专注模式 && 不是 basic && 没开减少动效 && 非受限"。
 *  我们没有那一整套状态，但这个语义可以等价表达成"最近有没有动过" ——
 *  用户报的「不管什么光照模式下都会有莫名的光晕（几个随机白点）」，
 *  根因就是上一版**恒定显示**浮尘：静止看文档时纸上永远浮着几十个白点。
 *
 *  · lastKey    击键时刻（onKey 记的，打字/换行都算）
 *  · lastManual 手动滚动/点选（markManual 记的）
 *  窗口 1600ms：比"打字态"（tn-typing 的 1200ms）略长，让最后一下的余量还在，
 *  停手后 1.6s 内会明显静下来。
 *
 *  注意 0 表示"从未" —— `now - 0` 是个巨大的数，自然判为不活动，正确。
 */
const GLOW_ACTIVE_MS = 1600;

function glowIsMoving(now, lastKey, lastManual) {
  const since = Math.min(
    now - (Number.isFinite(lastKey) ? lastKey : 0),
    now - (Number.isFinite(lastManual) ? lastManual : 0)
  );
  return since < GLOW_ACTIVE_MS;
}

module.exports = class TypewriterNocturne extends Plugin {
  async onload() {
    const saved = await this.loadData();
    /* 先把旧口径的值迁移掉，再和默认值合并 ——
       顺序反了的话，迁移函数会把"刚补进来的默认值"当成用户旧值再改一遍。 */
    const migrated = migrateSettings(saved);
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved || {});
    if (migrated) {
      // 立刻落盘：不落盘的话每次启动都会重跑迁移，用户手动调过的值会被吃掉
      await this.saveData(this.settings);
      console.log("Typewriter Nocturne: 设置已从 v1 迁移到 v2（anchor 口径变了，已回到默认）");
    }
    this.lastManual = 0;
    this.programmatic = false;
    this.machine = null;
    this.ticker = 0;
    this.cm = null;
    this.noteWrites = new WeakMap();
    /* 行尾小铃：上膛 = "还没敲过铃"。打字往右靠到止点附近抬响一次，回车后自动复位。 */
    this.marginBellArmed = true;
    this.marginBellRemain = NaN;
    /* 送纸声的状态：
         feedLastY   上一帧光标的内容坐标（NaN = 还没基准）
         feedLastAt  上一次发声的时刻（最小间隔靠它）
         scrollFlag  "刚才滚过"的一次性标记（tick 读完就清） */
    this.feedLastY = NaN;
    this.feedLastAt = 0;
    this.scrollFlag = false;
    /* 每个 CM6 视图独立跟踪正在落定的字。 */
    this.settleExt = buildSettleExtension(this);

    /* 选区墨迹：每个 CM6 View 自己建 canvas，避免分栏串画。
       CM6 的 selection/copy 仍是唯一真源；这一层只提供原作的视觉动画。 */
    this.selectionExt = buildSelectionExtension(this);
    const inkExt = buildInkCursorExtension(this);
    this.visualEffects = [this.settleExt, this.selectionExt, inkExt].filter(Boolean);
    if (CM?.state.Compartment) {
      this.noEffects = [];
      this.visualSlot = new CM.state.Compartment();
      this.registerEditorExtension(this.visualSlot.of(this.noEffects));
    }

    this.machine?.remove();
    this.machine = null;

    this.addSettingTab(new TnSettingTab(this.app, this));

    this.addCommand({
      id: "tn-show-machine",
      name: "临时显示机头（3 秒）",
      callback: () => {
        /* 【这条命令原来是给 2D 机头用的】
           它 ensureMachine() 之后直接改 div.tn-machine 的 transform。
           2D 已经删掉，3D 机头的位置由 machineLayout() 算 —— 所以这里改成
           "重摆一次 3D 机器 + 把 tn-typing 亮 3 秒"，让用户能确认它在哪儿。
           顺手保留诊断信息：没机头时说明为什么没有，别只说"没建出来"。 */
        this.m3dKey = null;
        this.machineLayout();
        const has3d = !!this.m3d && !!this.m3dCanvas;
        if (!has3d) {
          const why = !this.settings.machine ? "设置里「显示机头」是关的"
            : (!THREE || !machineKit) ? "three.js 或机器模块没加载"
            : (this.m3dError ? "3D 创建失败：" + this.m3dError : "没有可用的编辑器视图");
          new Notice("机头没出来：" + why);
          return;
        }
        const host = this.note.host;
        host.classList.add("tn-typing");
        const rect = this.m3dCanvas.getBoundingClientRect();
        new Notice("3D 机头已重摆：" + Math.round(rect.width) + "×" + Math.round(rect.height) +
          " @ " + Math.round(rect.left) + "," + Math.round(rect.top) +
          "\n送纸：" + (this.settings.feed ? "开" : "关"));
        window.clearTimeout(this.showTimer);
        this.showTimer = window.setTimeout(() => host.classList.remove("tn-typing"), 3000);
      },
    });

    this.addCommand({
      id: "tn-test-sound",
      name: "试听：敲一下按键声",
      callback: () => {
        if (!soundKit) {
          new Notice("声音模块缺失");
          return;
        }
        this.engine ||= soundKit.createEngine();
        const ok = this.engine.play("key", {
          voice: this.settings.voice,
          volume: Math.max(0.2, this.settings.volume / 100),
        });
        new Notice(ok ? "已发出一次击键声" : "音频不可用（系统未授权？）");
      },
    });

    this.addCommand({
      id: "tn-diagnose-cursor",
      name: "检查墨团光标（看真实 DOM 里光标长什么样）",
      callback: () => {
        /* 【为什么需要这条命令】
           「墨团光标从未生效」查了三轮：CSS 在真 CM6 里 100% 命中、
           接线也正确（body.tn-ink 确实加上了）、用户主题也不覆盖 .cm-cursor。
           剩下唯一没验证的环节是**真实 Obsidian 里的光标 DOM**。
           而 Obsidian 打包的是自己的 CM6 版本，它是否启用了 drawSelection()
           决定了 .cm-cursor 元素到底存不存在 —— 这一步只能在实际运行的
           Obsidian 里量，任何离线分析都是猜。
           所以把真实 DOM 的判断依据直接摊给用户看。 */
        const body = this.note?.host.classList || document.body.classList;
        const layer = document.querySelector(".cm-cursorLayer");
        const cur = document.querySelector(".cm-cursor");
        const focused = document.querySelector(".cm-editor.cm-focused");
        const cs = cur ? getComputedStyle(cur) : null;
        const nativeCaret = (() => {
          const c = document.querySelector(".cm-content");
          if (!c) return "无 .cm-content";
          return getComputedStyle(c).caretColor;
        })();
        const lines = [
          `tn-ink 类：${body.contains("tn-ink") ? "有" : "**没有**"}（设置里的「墨团光标」= ${this.settings.inkCursor ? "开" : "关"}）`,
          `.cm-editor.cm-focused：${focused ? "在" : "没有（编辑器没焦点时 CM6 不画光标）"}`,
          `.cm-cursorLayer：${layer ? "在" : "**没有**（CM6 没启用 drawSelection → 没有 .cm-cursor 元素可改）"}`,
          `.cm-cursor：${cur ? "在" : "**没有**（同上）"}`,
          cur && cs
            ? `光标样式：宽 ${cs.width} / 左边框 ${cs.borderLeftWidth} ${cs.borderLeftStyle} ${cs.borderLeftColor} / 背景 ${cs.backgroundColor} / 动画 ${cs.animationName}`
            : "光标样式：（量不到）",
          `.cm-content 的 caret-color：${nativeCaret}`,
          `说明：若上面 .cm-cursorLayer 是"没有"，那么改 .cm-cursor 的样式永远不会有效果 ——` +
            `Obsidian 用的是 contenteditable 的原生光标（caret-color 那条），要改得走别的路子。`,
        ];
        new Notice("Typewriter Nocturne — 墨团光标诊断\n" + lines.join("\n"), 30000);
      },
    });

    this.addCommand({
      id: "tn-diagnose",
      name: "检查夜曲状态（模块 / 音频 / 设置）",
      callback: () => {
        const s = this.settings;
        const ctx = this.engine?.context;
        this.machineLayoutCount = (this.machineLayoutCount || 0);
        const lines = [
          `显示机头：${s.machine ? "开" : "关"}`,
          `字头灯跟随机头：${s.lampFollowsHead ? "开（关掉机头灯一起灭）" : "关（无头也留灯）"}`,
          `THREE：${THREE ? "已加载" : "缺失"}`,
          `机器模块：${machineKit ? "已加载" : "缺失"}`,
          `布局机器次数：${this.machineLayoutCount}`,
          `纸张模块：${paperKit ? "已加载（" + paperKit.PAPER_IDS.length + " 张）" : "缺失"}`,
          `声音模块：${soundKit ? "已加载（" + Object.keys(soundKit.VOICES || {}).length + " 组音色）" : "缺失"}`,
          `音频上下文：${ctx ? ctx.state : "尚未创建（还没按过键）"}`,
          `声音：${s.sound ? "开" : "关"}  音量：${s.volume}  机身：${s.voice}`,
          `落字沉降：${CM ? (s.settle ? "开" : "关") : "不可用（拿不到 CodeMirror）"}`,
          `送纸：${s.feed ? "开" : "关"}`,
          `编辑器绑定：${this.cm ? "已绑定" : "未绑定（送纸和机头都不会工作）"}`,
          `3D 机器：${this.m3d ? (this.m3dReady ? "已就绪" : "已创建，等 shader 编译") : (this.m3dError ? "失败：" + this.m3dError : "未创建")}`,
          `3D 画布：${this.m3dCanvas ? this.m3dCanvas.style.width + "×" + this.m3dCanvas.style.height + " @ " + this.m3dCanvas.style.left + "," + this.m3dCanvas.style.top : "无"}`,
          `3D 舞台：${this.m3dSpec ? this.m3dSpec.layout.width + "×" + this.m3dSpec.layout.height : "无"}`,
          `3D 纸面：${this.m3dSpec ? "x=" + this.m3dSpec.layout.sheet.x + " 宽=" + this.m3dSpec.layout.sheet.width : "无"}`,
          `3D headX：${this.m3dHeadX !== undefined ? Math.round(this.m3dHeadX) : "未计算"}`,
          `3D 重建 key：${this.m3dKey || "无"}`,
          `正文底留白：${this.note?.host.style.getPropertyValue("--tn-band") || "未设置"}`,
        ];
        new Notice("Typewriter Nocturne\n" + lines.join("\n"), 20000);
      },
    });

    const workspace = this.app.workspace;
    this.registerEvent(workspace.on("active-leaf-change", () => this.syncNote()));
    this.registerEvent(workspace.on("file-open", () => this.syncNote()));
    this.registerEvent(workspace.on("layout-change", () => {
      if (!this.syncNote()) this.machineLayout();
    }));
    const cache = this.app.metadataCache;
    if (cache) this.registerEvent(cache.on("changed", (file) => {
      if (this.noteWrites.get(file)?.saved) this.noteWrites.delete(file);
      if (this.activeMarkdown()?.file === file && !this.syncNote()) this.machineLayout();
    }));
    this.registerDomEvent(window, "resize", () => {
      this.machineLayout();
      this.schedulePaint();
    });
    this.registerDomEvent(document, "scroll", (event) => {
      if (event.target === this.lampEditor?.scrollDOM) this.clipLampToPaper();
    }, true);

    /* 窗口没焦点时布局不跟手。
       现象：把 Obsidian 留在另一个显示器 / 被挡在后面，直接在它的边框上拖 ——
       机器长度不变；在窗口里点一下（拿到焦点）之后才变。
       原因有两层：
         1) 窗口不可见时 rAF 停摆，tick 里的 headX 不更新，也不重新量布局；
         2) 有些平台在窗口无焦点时不派发 resize，ResizeObserver 也被节流。
       这里补：visibilitychange / focus 时强制重排一次，另外在拿回焦点时清掉缓存 key，
       让机器按**当前真实尺寸**重建，而不是沿用拖拽前的旧值。 */
    const pauseGlow = () => {
      this.glowPaused = true;
      this.glowStamp = null;
      this.drawGlow(true);
    };
    const resume = () => {
      if (document.hidden) return;
      this.glowPaused = false;
      this.glowResumeAt = Date.now(); // focus itself is not typing or scrolling
      this.glowStamp = null;
      if (!this.syncNote() && this.note?.cm) {
        this.machineLayout();
        this.paintLight();
      }
    };
    this.registerDomEvent(window, "blur", pauseGlow);
    this.registerDomEvent(window, "focus", resume);
    this.registerDomEvent(document, "visibilitychange", () => document.hidden ? pauseGlow() : resume());

    // 声音挂在 document 上（捕获阶段），只看焦点在不在正文里。
    // 这样换视图、切分栏、送纸关掉，都不影响声音。
    this.registerDomEvent(
      document,
      "keydown",
      (ev) => {
        const el = ev.target;
        if (!this.note?.cm?.contentDOM.contains(el)) return;
        this.click(ev);
      },
      true
    );
    this.app.workspace.onLayoutReady(() => {
      if (this.unloaded) return;
      this.addNoteStatus();
      this.syncNote();
    });
    this.register(() => this.stop());
  }

  onunload() {
    this.unloaded = true;
    this.deactivate();
    this.engine?.dispose();
  }

  activeMarkdown() {
    return this.app.workspace.getActiveViewOfType(MarkdownView);
  }

  cachedNoteEnabled(file) {
    return this.app.metadataCache?.getFileCache(file)?.frontmatter?.[NOTE_PROPERTY] === true;
  }

  noteEnabled(file) {
    const write = this.noteWrites.get(file);
    return write?.saved ? write.enabled : this.cachedNoteEnabled(file);
  }

  syncNote(force = false) {
    if (this.unloaded) return false;
    const view = this.activeMarkdown();
    const file = view?.file;
    const mode = view?.getMode();
    const cm = mode === "source" ? view.editor?.cm : null;
    const host = view?.contentEl || cm?.dom?.closest(".view-content");
    const usable = host?.isConnected && (mode === "source" ? cm?.dom?.isConnected && host.contains(cm.dom)
      : mode === "preview" && this.settings.readingView);
    const enabled = Boolean(file && this.noteEnabled(file));
    this.updateNoteStatus(file, enabled);
    const current = this.note;
    if (!this.settings.enabled || !enabled || !usable) {
      this.deactivate();
      return Boolean(current);
    }
    const changed = current?.file !== file || current.host !== host || current.cm !== cm || current.mode !== mode;
    if (changed) {
      this.deactivate();
      this.note = { file, host, cm, mode };
    }
    if (changed || force) {
      this.apply();
      this.bind();
      this.machineLayout();
      this.paintPaper();
      this.watchResize();
    } else {
      this.configureVisuals(cm, true);
    }
    return changed || force;
  }

  addNoteStatus() {
    const item = this.addStatusBarItem?.();
    if (!item) return;
    const button = item.createEl("button", { cls: "clickable-icon tn-note-status", attr: { type: "button" } });
    setIcon(button, "keyboard");
    this.noteButton = button;
    this.registerDomEvent(button, "click", () => void this.toggleNote());
    this.registerDomEvent(button, "contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openSettings();
    });
    this.registerDomEvent(button, "keydown", (event) => {
      if (event.key === "Enter" && event.shiftKey) {
        event.preventDefault();
        this.openSettings();
      }
    });
  }

  openSettings() {
    this.app.setting.open();
    this.app.setting.openTabById(this.manifest.id);
  }

  updateNoteStatus(file, enabled) {
    const button = this.noteButton;
    if (!button) return;
    const busy = file && this.noteWrites.get(file)?.saved === false;
    const status = !file ? "打开 Nocturne 设置" : busy ? "正在保存笔记属性"
      : `当前笔记${enabled ? "已开启" : "已关闭"}${this.settings.enabled ? "" : "，全局已暂停"}，左键切换，右键设置`;
    button.title = `Nocturne · ${status}`;
    button.setAttribute("aria-label", button.title);
    if (file) button.setAttribute("aria-pressed", String(enabled));
    else button.removeAttribute("aria-pressed");
    button.setAttribute("aria-busy", String(Boolean(busy)));
    button.classList.toggle("is-active", enabled && this.settings.enabled);
  }

  async toggleNote() {
    const file = this.activeMarkdown()?.file;
    if (!file) { this.openSettings(); return; }
    if (this.noteWrites.get(file)?.saved === false) return;
    const enabled = this.noteEnabled(file);
    const write = { enabled: !enabled, saved: false };
    this.noteWrites.set(file, write);
    this.updateNoteStatus(file, enabled);
    try {
      await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
        frontmatter[NOTE_PROPERTY] = write.enabled;
      });
      write.saved = true;
      if (this.cachedNoteEnabled(file) === write.enabled) this.noteWrites.delete(file);
    } catch (error) {
      this.noteWrites.delete(file);
      new Notice("Nocturne 无法保存当前笔记的开关");
      console.error("Typewriter Nocturne: 笔记属性保存失败", error);
    }
    this.syncNote();
  }

  configureVisuals(cm, on) {
    if (!this.visualSlot || !cm?.dom?.isConnected) return;
    const effects = on ? this.visualEffects : this.noEffects;
    const current = this.visualSlot.get(cm.state);
    if (current === effects || (!current && !on)) return;
    cm.dispatch({ effects: current ? this.visualSlot.reconfigure(effects)
      : CM.state.StateEffect.appendConfig.of(this.visualSlot.of(effects)) });
  }

  deactivate() {
    if (!this.note) return;
    const { cm, host } = this.note;
    // 只撤回送纸的滚动。选区、正文或滚动位置已有新变化时保留用户的当前位置。
    const native = cm && this.nativeScroll?.get(cm);
    const restore = native && cm.dom?.isConnected && Number.isFinite(native.last) &&
      native.last === cm.scrollDOM.scrollTop && cm.state.doc === native.doc && cm.state.selection.eq?.(native.selection);
    this.nativeScroll = null;
    this.stop();
    window.clearTimeout(this.paintTimer);
    window.clearTimeout(this.showTimer);
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    this.configureVisuals(cm, false);
    this.lampLayer?.remove();
    this.lampLayer = this.lampStrip = this.lampHost = null;
    this.lampEditor = null;
    this.removeGlow();
    this.m3dCanvas?.remove();
    this.m3d?.dispose?.();
    this.m3d = this.m3dCanvas = this.m3dSpec = this.m3dKey = null;
    this.m3dReady = false;
    this.releaseLayout();
    const b = host;
    b.classList.remove("tn-on", "tn-paper", "tn-lamp", "tn-ink", "tn-ink-still", "tn-reading", "tn-room", "tn-settle", "tn-released", "tn-typing");
    delete b.dataset.tnRoomLight;
    delete b.dataset.tnPaper;
    for (const key of ["lamp", "tile-a", "tile-b", "tile-a-size", "tile-b-size", "paper-color", "ink-color"]) b.style.removeProperty("--tn-" + key);
    if (restore) cm.scrollDOM.scrollTop = native.top;
    if (cm?.dom?.isConnected) cm.requestMeasure?.();
    this.note = null;
    this.firstLineEditor = null;
    if (cm) this.firstLineEnds?.delete(cm);
    this.m3dCanvasRect = null;
    this.carriage = null;
    this.lastManual = this.lastKey = 0;
    this.feedLastY = NaN;
  }

  /* ---------- 设置 → body 类 ---------- */

  apply() {
    const s = this.settings;
    const { host: b, cm } = this.note;
    const cls = b.classList;
    if (!s.enabled || this.unloaded) { this.deactivate(); return; }
    if (!this.nativeScroll) {
      this.nativeScroll = new WeakMap();
      this.rememberScroll(cm);
    }
    this.configureVisuals(cm, true);
    cls.toggle("tn-on", !!s.enabled);
    const roomActive = !!s.enabled && s.roomBackdrop !== false;
    cls.toggle("tn-room", roomActive);
    if (roomActive) {
      const source = lightSourceOf(s.lightSource);
      const headLampHidden = source === "carriage" && !s.machine && s.lampFollowsHead;
      b.dataset.tnRoomLight = s.lamp > 0 && !headLampHidden ? source : "off";
    } else {
      delete b.dataset.tnRoomLight;
    }
    cls.toggle("tn-paper", !!s.enabled);
    cls.toggle("tn-reading", !!s.enabled && !!s.readingView);
    cls.toggle("tn-lamp", !!s.enabled && s.lamp > 0);
    cls.toggle("tn-ink", !!s.enabled && !!s.inkCursor);
    /* 【"不要闪烁"是一条独立的 body 类】
       只在墨团开着时才有意义（关掉墨团时 tn-ink 已经让整层消失）。
       做成类名而不是改 JS 里的动画参数：
         · 动画是 CSS 的，加一条 `animation: none` 就彻底停，
           不存在"JS 忘了停某一层"的可能；
         · 切换开关时不用重建任何元素，也不会打断别的状态。 */
    cls.toggle("tn-ink-still", !!s.enabled && !!s.inkCursor && !s.inkBreathe);

    b.style.setProperty("--tn-lamp", String(Math.max(0, Math.min(100, s.lamp)) / 100));
    b.dataset.tnPaper = PAPERS.includes(s.paper) ? s.paper : PAPERS[0];
    cls.toggle("tn-settle", !!s.enabled && !!s.settle);

    if (!s.feed) this.release(true);

    /* 【墨团光标：按开关把 layer 挂上/摘下】
       必须在 apply() 里做 —— 所有会改动设置的入口最后都走这里，
       一处判断覆盖"设置页切换 / 迁移后首次加载 / 总开关变化"。
       用 reconfigure 而不是重建编辑器：只换这一段扩展，
       光标位置、折叠状态、滚动位置都保留。 */
    this.applyInkCursor();
    this.refreshSelectionLayers?.();
  }

  /* 关掉墨团光标时不需要动任何扩展 —— layer 的 markers 会直接返回空数组
     （见 buildInkCursorExtension），所以关掉即完全消失。
     Compartment 那条路走不通：registerEditorExtension 对已打开的编辑器无效
     （Obsidian 的 updateOptions 只 reconfigure getDynamicExtensions），
     详见 onload 里的注释。 */

  applyInkCursor() {
    /* layer 常驻，开关只影响它画不画（markers 里读设置）。
       但 layer 只在**编辑器 update 时**才会重画 —— 用户在设置页拨开关时
       编辑器没有任何变更，画面不会更新。所以这里主动让所有 markdown 视图
       重画一次：派发一个空事务，selection/doc 都没变，但足以触发
       ViewPlugin.update → layer 重新测量 → markers 重跑一遍读到新设置。

       空事务不会进 undo 栈（没有 changes），也不会动光标。 */
    const cm = this.cm;
    if (!cm || typeof cm.requestMeasure !== "function") return;
    try {
      cm.requestMeasure();
    } catch (e) {
      /* 编辑器正在销毁/还没布局好，忽略即可 —— 下次 update 自然会带上正确状态 */
    }
  }

  /** 等分栏拖拽停下来再按新的尺寸重烘灯光。 */
  schedulePaint() {
    if (!this.note?.cm || this.unloaded) return;
    window.clearTimeout(this.paintTimer);
    this.paintTimer = window.setTimeout(() => this.paintLight(), 150);
  }

  /** 把 3D 画布坐标里的字头位置换成**纸坐标**（光照层的坐标原点）。
 *
 *  【为什么必须换算，不能直接用 m3dHeadX】
 *  两个坐标系的原点不是同一个：
 *    · m3dHeadX = 光标屏幕 x − **画布**左缘（headXOf，画布 = cm.scrollDOM 的矩形）
 *    · 光照层的纸坐标原点 = **.view-content** 的左缘（lampLayer 是 inset:0 铺在它上面）
 *  Obsidian 里 .view-content 里还套着 .markdown-source-view / .cm-editor / .cm-scroller，
 *  只要 scroller 有左内边距或边框，两个左缘就差几个像素 ——
 *  光池会整体偏那么多，而且"越往右打偏得越多"（因为夹取边界也错）。
 *  实测（test-light-follow）：不换算时字头被夹到纸宽，贴片每帧重烘。
 *
 *  取不到 DOM 时退回 m3dHeadX —— 总比不画好。
 *
 *  【名字不能叫 lampHeadX】
 *  paintLight 的台灯/月光分支曾经写过 `this.lampHeadX = null`（想表示"没在跟字头"），
 *  而这里本来也叫 lampHeadX —— 给实例字段赋值会**盖住原型方法**，
 *  于是切回字头灯之后 this.lampHeadX(...) 变成"null 不是函数"，
 *  tick 每帧抛错被 catch 吞掉，光池再也不跟手。改用 paperHeadX，两者不再同名。 */
  paperHeadX(canvasHeadX) {
    if (!Number.isFinite(canvasHeadX)) return canvasHeadX;
    const host = this.lampHost || this.note?.host;
    if (!host || !this.m3dCanvasRect) return canvasHeadX;
    const dx = this.m3dCanvasRect.left - host.getBoundingClientRect().left;
    return canvasHeadX + dx;
  }

  /** 字头该对准的**屏幕 x**：把"墨团光标开着没有"这件事收敛成一个数，交给 headCenterOf。
   *
   *  【为什么不用"读 DOM 上墨块的 style.width" —— 量出来的竞态，别改回去】
   *  一开始就是那么写的（"直接问画面你画了多宽"），听着最可靠，实测不成立：
   *  墨块的重画要等 CM6 的 measure 周期，而 tick() 是**另一条 rAF 链**，
   *  两者没有先后保证。probe-width-race.js 逐位置量（doc = "中文字abc…"）：
   *      →pos=3（"a"）  立刻读 8，  200ms 后 16   ← 拿到的是上一个字的宽度
   *      →pos=5（"c"）  立刻读 16， 200ms 后 16   ← 应为 8，偏了一倍
   *      →pos=10（"b"） 立刻读 16， 200ms 后 8
   *  症状就是"光标一跳到中文，字头先偏半个字，过一会儿自己回来"——比不做还糟。
   *
   *  正确做法：**调用墨块自己用的那个函数** advanceAt(view, head)。
   *  墨块的 width 也是它算的（见 markers() 里的 `advanceAt(view, sel.head)`），
   *  所以两者在构造上同源，不需要"等 DOM 写完"，也不存在取整差异。
   *  取不到值时（有选区、墨团关着）advance 传 0 → 不偏移。 */
  caretCenterX(caretLeft, pos) {
    const s = this.settings;
    if (!s || !s.enabled || !s.inkCursor) return headCenterOf(caretLeft, 0);
    const cm = this.cm;
    if (!cm || typeof pos !== "number") return headCenterOf(caretLeft, 0);
    /* 有选区时不画墨块（markers 里同一条判断），字头就该对光标 */
    const sel = cm.state && cm.state.selection && cm.state.selection.main;
    if (sel && !sel.empty) return headCenterOf(caretLeft, 0);
    return headCenterOf(caretLeft, advanceAt(cm, pos));
  }

  /** 字头灯跟着字头走。
 *
 *  【这里以前是 120ms 节流 + 9px 阈值，两个都是问题】
 *  用户原话是"光照我每打两个字才移动，会错位"。实测（probe-follow）：
 *  连打 20 个字，paintLight 调用 **0 次**，滞后累积到 180px。
 *  因为浏览器每帧 ~16ms，`now - lightAt < 120` 要等 7~8 帧才可能通过一次，
 *  而打字每 80ms 一个字 —— 永远是"攒够 120ms 才跳一格"，看起来就是打两个字动一下。
 *
 *  【现在为什么不节流也不掉帧】
 *  光池形状是固定的，字头只横向平移。所以贴片烘一次（bakeLampStrip），
 *  之后每帧只改 background-position —— 那是纯合成层操作，不重算 irradiance，
 *  零成本。只有平移量超出贴片余量（默认 ±35% 视口宽）时才需要重烘。
 *  于是"跟手"和"不卡"可以同时成立，不必二选一。 */
  maybeRepaintLight(headX) {
    if (!paperKit) return;
    if (lightSourceOf(this.settings.lightSource) !== "carriage") return;

    /* 【必须和 look.headX 用同一套夹取，否则每帧都重烘】
       传进来的 headX 是 m3dHeadX，它是"光标 − 画布左缘"的**原始值**，
       可以超出纸宽（光标被点到纸右侧、或窗口很窄时）。
       而贴片是按 look.headX 烘的，look.headX 在 lightLookOf 里已经 clamp 到 [0,w]。
       两边口径不一致 → 差值恒大于余量 → paintLight 每帧重烘一次，
       实测（test-light-follow）120 字烘了 45 次，等于退回"每帧全烘"。
       所以这里先夹到同一个区间，再谈"余量够不够"。 */
    const w = this.lampStripW || Math.max(360, this.lampStrip?.cssWidth || 0);
    const x = Number.isFinite(headX) ? headX : this.lampStripHeadX;
    if (!Number.isFinite(x)) return;
    const clamped = w ? Math.max(0, Math.min(w, x)) : x;

    /* 没有贴片（比如刚启动、刚切光源）就先烘一张 */
    if (!this.lampStrip) {
      this.paintLight();
      return;
    }

    /* 贴片的余量快用完了才重烘。留一点余量，避免正好在边界上反复重烘。 */
    const m = this.lampStripMargin || 0;
    const dx = clamped - (this.lampStripHeadX ?? 0);
    if (Math.abs(dx) > m * 0.9) {
      this.paintLight();
      return;
    }
    this.applyLampOffset(clamped);
  }

  /* ---------- 纸纹与灯光：两张图，各管一件事 ---------- */

  paintPaper() {
    const s = this.settings;
    const body = this.note?.host.style;
    if (!body) return;
    if (!paperKit || !s.enabled) {
      body.removeProperty("--tn-tile-a");
      body.removeProperty("--tn-tile-b");
      this.lampLayer?.remove();
      this.removeGlow();
      this.lampLayer = null;
      return;
    }

    const id = PAPERS.includes(s.paper) ? s.paper : PAPERS[0];
    const spec = paperKit.PAPERS[id];

    /* 【两层平铺，逐像素相乘】—— 为什么不能用一张
       用户原话：「纸纹可以粗一些……但是原作也有缺陷（它的纸纹不滚动），
       而我们是滚动的，所以需要能上下无限衔接的纸纹」。
       单层平铺的重复周期 = 块尺寸，多大都能看出网格；
       两层取互质周期，合成周期 lcm(512, 1455) = 744960px，
       视觉上就是"无限衔接"。

       第一层 grain：512 烘 1:1 显示（细颗粒、纤维、帘纹/织纹）
       第二层 mottle：485 烘、放大 3 倍显示（大斑驳、霉点 —— 本身是软的，放大看不出来）
       尺寸也一起写进 CSS 变量，别在 styles.css 里写死第二份数字。 */
    const g = paperKit.bakeGrain(id, paperKit.TILE.grain);
    const m = paperKit.bakeMottle(id, paperKit.TILE.mottle);
    const mz = paperKit.TILE.mottleZoom;
    body.setProperty("--tn-tile-a", `url(${toDataUrl(g)})`);
    body.setProperty("--tn-tile-b", `url(${toDataUrl(m)})`);
    body.setProperty("--tn-tile-a-size", `${g.width}px ${g.height}px`);
    body.setProperty("--tn-tile-b-size", `${m.width * mz}px ${m.height * mz}px`);
    body.setProperty("--tn-paper-color", spec.paper);
    body.setProperty("--tn-ink-color", spec.ink);

    this.paintLight();
  }

  paintLight() {
    const s = this.settings;

    /* 【不许先拆后建 —— 那会在纸上留一个"没有光照层"的空窗】
       用户报：「在字头灯模式下，字头打字经过纸从左到右约 2/3 处时，
       和字头删字到纸从左往右 1/3 处时，背景亮度会发生变化。不是 100% 触发」。

       上一版的顺序是 remove() → 烘焙 46ms → appendChild，
       而烘焙是真的同步算像素（900×700 降到 1/2 再算 irradiance）。
       这 46ms 里纸上**没有任何 multiply 层**，于是整页回到未加光照的亮度，
       烘完再暗回去 —— 肉眼就是"背景亮了一下"。它不是固定发生在 1/3、2/3，
       而是发生在**余量用完、需要重烘**的那一刻，而余量按纸宽算，
       所以在同一条行上走到接近中点附近就会撞上，看起来像"某个位置会闪"。

       现在改成：新层烘好、挂上去之后，才拆旧层。中途旧层一直在，
       纸上始终有一层光照，亮度不会断。 */
    const oldLayer = this.lampLayer;
    // 这几个字段描述的是"当前正在显示的贴片"，重建期间先别让 tick 读到半成品
    this.lampStrip = null;
    this.lampLayer = null;

    if (!paperKit || !this.note?.cm || s.lamp <= 0) {
      oldLayer?.remove();
      this.removeGlow();
      return;
    }

    const { host, cm } = this.note;

    const w = Math.max(360, host.clientWidth);
    const h = Math.max(360, host.clientHeight);
    /* 记住这个容器：tick 每帧要按**它的左缘**把字头换算成纸坐标。
       光照层是 inset:0 铺在它上面的，所以纸坐标原点就是它的左缘；
       而 m3dHeadX 的原点是 3D 画布左缘（= 滚动容器左缘），两者未必重合
       —— 见 paperHeadX()。 */
    this.lampHost = host;
    this.lampEditor = cm;

    /* 光照模式的**落点**就在这里。
       原项目的光打在纸上：paper-light.ts 输出 albedo × irr，multiply 盖住整页。
       所以换光源必须换这一层，否则只有底部那 1/3 的 3D 机器在变，
       整页纸纹丝不动 —— 用户报的"光照模式没效果"就是这么来的。

       字头灯要跟着字头走（光是从那颗小灯往下照的），所以把当前字头的
       纸坐标一起传进去；没算出来时退回纸中线。 */
    const look = lightLookOf({
      ...this.lightGeometry(w, h),
      lightSource: s.lightSource,
      /* 三个光照参数直接来自设置。少了这一句，滑块拖到天荒地老，
         光照图都不会变 —— lightLookOf 拿不到值就永远用默认。 */
      railOffset: s.railOffset,
      windowScale: s.windowScale,
      windowX: s.windowX,
      windowY: s.windowY,
    });
    const source = lightSourceOf(s.lightSource);

    /* 【关掉机头 → 字头灯的光一起消失（可由开关关掉这个联动）】
       用户原话：「在关掉显示机头的同时'字头灯'模式的光照会消失（因为没有字头了），
       当然这个可以做个开关自行调整」。

       放在**这里**而不是 tick 里，是因为换光源/调亮度/改窗口都会走 paintLight，
       一处判断覆盖所有入口。条件写全：
         source === carriage  只对字头灯生效（台灯/月光是房间里的光，跟机头无关）
         s.machine            机头关着
         s.lampFollowsHead    用户没把联动关掉
       满足就拆掉旧层 —— 这一条**必须**拆，不能像上面几处那样留着旧层：
       "光没了"本身就是这里要的效果。 */
    if (source === "carriage" && !s.machine && s.lampFollowsHead) {
      oldLayer?.remove();
      this.removeGlow();
      return;
    }

    const el = document.createElement("div");
    el.className = "tn-lamp-layer";
    el.dataset.tnSource = source;
    host.appendChild(el);
    this.lampLayer = el;
    this.clipLampToPaper();

    let light = null;
    if (source === "carriage") {
      /* 【字头灯：烘宽贴片 + 逐帧平移】
        光池形状固定，字头只横向平移。所以烘一张比可见区宽的图，
        之后每次字头动**只改 background-position**，不必重算 irradiance。 */
      this.bakeLampStrip(w, h, look);
      /* 必须用 look.headX：贴片就是按它烘的（bakeLightStrip 内部把它整体 +margin），
         所以此刻偏移量正好是 0，贴片落在 -margin —— 铺上去就是"光在光标处"。
         曾经这里写的是"上一帧记下的字头 x"，而那个字段在 carriage 分支从来没被赋值，
         于是重烘一次光池就跳回纸中线，再被下一帧 applyLampOffset 拉回来 ——
         "会错位"的另一半原因。 */
      this.applyLampOffset(look.headX);
      light = this.lampStrip;
    } else {
      /* 台灯/月光：光池不跟字头走，整页烘一次就够。
         贴片要丢掉 —— 它跟 lampLayer 是上一次字头灯烘焙的产物，留着会让下帧误用。 */
      light = paperKit.bakeLight(w, h, s.lamp / 100, 2, look);
      el.style.backgroundImage = `url(${toDataUrl(light)})`;
      el.style.backgroundSize = "100% 100%";
      this.lampStrip = null;
    }

    /* 【新层已经挂好、贴片也烘完了，这时才拆旧层】
       到这里纸上至少有一层完整的光照，拆旧的不会造成"空窗"。
       早拆一步就是用户看到的"背景亮一下"：那 46ms 里 multiply 层是空的。 */
    if (oldLayer && oldLayer !== el) oldLayer.remove();

    /* 【第二层：光晕（screen 混合）—— 2026-11-19 补】
       原作光照是两层：paper-light 走 multiply（只能变暗），
       glow-layer 走 screen（负责变亮）。我们之前只做了前一层，
       所以暗纸上灯光照不出来、月光和台灯看不出差别、没有浮尘和眩光。
       glow.js 是 glow-layer.ts 的逐字移植，这里只负责喂 frame + 挂 canvas。 */
    this.paintGlow(w, h, look, source, light);
  }

  

  /** 光晕层：逐帧画光池/bloom/浮尘/眩光/暖光溢出/光标微光。
   *  【为什么要独立 canvas】screen 混合必须与 multiply 层分开 ——
   *  同一层里既有变暗又有变亮是不可能的（multiply 永远只会变暗）。 */
  paintGlow(w, h, look, source, light) {
    const s = this.settings;
    /* 【lamp 可能是 undefined（旧存档缺字段）】用 <= 0 判断时 undefined <= 0 是 false，
       于是往下走到 intensity = undefined/100 = NaN → createRadialGradient 抛错。
       一律先取有限数。 */
    const lamp = Number.isFinite(s.lamp) ? s.lamp : 60;
    if (!glowKit || !s.enabled || !(lamp > 0)) {
      this.removeGlow();
      return;
    }
    /* 光晕只在"真的有一盏灯"时有意义；而且字头灯关掉机头时灯也没了
       （与上面的 lampFollowsHead 同一条件，保持一致） */
    if (source === "carriage" && !s.machine && s.lampFollowsHead) {
      this.removeGlow();
      return;
    }
    const host = this.lampHost;
    if (!host) return;

    if (!this.glowCanvas?.isConnected || this.glowCanvas.parentNode !== host) {
      this.removeGlow();
      const c = document.createElement("canvas");
      c.className = "tn-glow-layer";
      host.appendChild(c);
      this.glowCanvas = c;
      this.glowLayer = glowKit.createGlowLayer(c, paperKit);
    }
    /* 尺寸用 CSS 像素 × dpr，与 lamp 层同口径 */
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.glowLayer.resize(w, h, dpr);

    /* 【rig 必须来自 bakeLight 的返回值，不能在这里重算】
       我先试过在 paper.js 里另写个 rigOf() 重算一遍，结果 exposure 差了六个数量级 ——
       那些参数（reach/spread/softness/window/railOffset…）与 bakeLight 内部那次
       buildRig 不可能逐项手动对齐。而光池（screen 提亮）与纸光（multiply 压暗）
       一旦用的不是同一个 rig，屏幕上就是"两团光叠不到一起"。
       所以 bakeLight 现在把 rig 一起带出来，这里直接拿。 */
    const rig = light && light.rig;
    if (!rig) return;

    /* frame 字段与原作 GlowFrame 一一对应。
       rgb / poolRgb 的来源照 stage-controller.ts：
         rgb     = 灯的色温 × 255（look.tint 是 lightLookOf 算出来的同一份）
         poolRgb = 暗纸上用"纸被照亮后的颜色"，亮纸上用灯色温 */
    const tint = (paperKit.lookOf(source) || {}).tint || [1, 0.9, 0.74];
    const to255 = (c) => c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255)).join(",");
    const paperHex = (paperKit.PAPERS[s.paper] || paperKit.PAPERS.onionskin).paper.replace("#", "");
    const paperRgb = [0, 2, 4].map((i) => parseInt(paperHex.substr(i, 2), 16));
    /* 暗纸：光池是"纸色被照亮"，微微提亮（灯是那里唯一的光源）；
       亮纸：用灯自己的色温（纸光已经显示了灯，这层只补辉光） */
    const dark = rig.source !== "moonlight" && /^night$/.test(String(s.paper || ""));
    const poolRgb = dark
      ? paperRgb.map((v) => Math.min(255, Math.round(v * 0.85 + 40))).join(",")
      : to255(tint);

    // 原作 moves() 是环境动效许可，并非最近输入。移植版在静读时主动收去浮尘；
    // drawGlow 只更新叠加层，不为动画重烘纸张或 multiply 光照贴片。
    const dust = Number.isFinite(s.dust) ? Math.max(0, Math.min(100, s.dust)) : DEFAULT_SETTINGS.dust;
    const glowAmt = Number.isFinite(s.cursorGlow)
      ? Math.max(0, Math.min(100, s.cursorGlow))
      : DEFAULT_SETTINGS.cursorGlow;

    this.glowFrame = {
      rig: source === "carriage" ? {...rig, position: [rig.position[0] + (light.originX || 0), ...rig.position.slice(1)]} : rig,
      lamp: true,
      rgb: to255(tint),
      poolRgb,
      appearance: dark ? "dark" : "light",
      intensity: lamp / 100,
      /* 浮尘：设置值 × "画面在动" */
      particles: dust / 100,
      cursorGlow: glowAmt / 100,
      /* 光标微光的位置：字头处（纸坐标） */
      cursor: { x: look.headX, y: look.railY },
    };
    this.drawGlow(true);
  }

  drawGlow(force = false, stamp = performance.now()) {
    const f = this.glowFrame;
    if (!f || !this.glowLayer) return;
    const active = f.particles > 0 && !this.glowPaused && !document.hidden &&
      !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches &&
      Math.max(this.lastKey || 0, this.glowManualAt || 0) > (this.glowResumeAt || 0) &&
      glowIsMoving(Date.now(), this.lastKey, this.glowManualAt);
    const prev = this.glowStamp;
    const dt = prev == null ? 0 : Math.max(0, Math.min(64, stamp - prev));
    if (!force && !this.glowDirty && ((!active && !this.glowWasActive) || (active && prev != null && stamp - prev < 40))) return;
    this.glowStamp = active ? stamp : null;
    this.glowTime = (this.glowTime || 0) + (active ? dt / 1000 : 0);
    const age = Date.now() - Math.max(this.lastKey || 0, this.glowManualAt || 0);
    // Fade opacity, not particle count: the same motes remain on their trajectories.
    const fade = Math.max(0, Math.min(1, (GLOW_ACTIVE_MS - age) / 400));
    this.glowLayer.render({...f, particles:active ? f.particles : 0, dustOpacity:fade, time:this.glowTime});
    this.glowWasActive = active;
    this.glowDirty = false;
  }

  removeGlow() {
    this.glowCanvas?.remove();
    this.glowCanvas = this.glowFrame = this.glowLayer = this.glowStamp = null;
  }

  /** 烘字头灯用的宽贴片。
 *
 *  【余量要盖住整张纸的横向取值范围，否则"偶尔重烘"会变成"每 40 字重烘"】
 *  贴片烘的是"字头在 look.headX 处"的样子，屏幕上靠 background-position 平移。
 *  dx = 当前字头 − 烘焙时的字头，取值区间是 [−headX, w−headX]，
 *  绝对值最大为 max(headX, w−headX) ≤ w。所以余量给 w/2 就能覆盖**任意**光标位置
 *  （以纸中线为烘焙点），再加上一点安全边际即可。
 *
 *  上一版取 margin = w*0.35 = 420，于是同一行内走 378px（约 42 字）就耗尽余量、
 *  必须重烘一次 —— 实测（test-light-follow）378 字换了 6 行，重烘 12 次。
 *  而贴片只在"打开文件 / 切光源 / 调亮度"时烘一次，
 *  代价从 ~39ms 变成 ~46ms，完全划算：换来的是**整个会话一次都不重烘**。 */
  bakeLampStrip(w, h, look) {
    const s = this.settings;
    /* 余量 = 半纸宽 + 安全边际。夹一个上限，防止超宽屏把烘焙时间拖到 150ms 以上
       （那种宽度下光标本来也不会真的横跨整屏，退化成"偶尔重烘"也无妨）。 */
    const margin = Math.round(Math.min(900, Math.ceil(w / 2) + 8));
    const strip = paperKit.bakeLightStrip(w, h, s.lamp / 100, 2, { ...look, margin });
    if (!strip) return;
    this.lampStrip = strip;
    this.lampLayer.style.backgroundImage = `url(${toDataUrl(strip)})`;
    /* 必须用 cssWidth/cssHeight —— 那是"1:1 还原纸坐标"的尺寸，
       不是栅格尺寸。写 strip.width 会让整张光斑被压掉一半。 */
    this.lampLayer.style.backgroundSize = strip.cssWidth + "px " + strip.cssHeight + "px";
    this.lampLayer.style.backgroundRepeat = "no-repeat";
    /* 贴片烘的是"字头在 look.headX 处"的样子；把它的左缘钉在 -margin。 */
    this.lampStripHeadX = look.headX;
    this.lampStripW = w;
    this.lampStripMargin = margin;
  }

  /** 只改 transform 让贴片跟着字头走 —— 这是"不打字也跟手"的关键。
   *  dx = 字头当前 x − 烘焙时假设的 x。超出余量才需要重烘。 */
  applyLampOffset(headX) {
    const strip = this.lampStrip;
    if (!strip || !this.lampLayer) return;
    const dx = (Number.isFinite(headX) ? headX : this.lampStripHeadX) - (this.lampStripHeadX ?? 0);
    const m = this.lampStripMargin || 0;
    /* 夹在 ±m 内：超出去贴片就露边，这时交给调用方重烘。
       （"要不要重烘"由 maybeRepaintLight 判定，这里不重复记状态 ——
        原先写过 lampAppliedDx / lampWantsRebake 两个字段，一个读的人都没有。） */
    const clamped = Math.max(-m, Math.min(m, dx));

    /* 【不许把位移取整到整像素】
       用户报：「字头经过纸约 2/3 处（向右）、1/3 处（向左）时背景亮度会变化，
       不是 100% 触发」。

       上一版这里写的是 Math.round(-m + clamped)。贴片是 2× 超采样烘的
       （bakeLightStrip 的 scale=2），一个屏幕像素对应两个采样点；
       把位移四舍五入到整像素，等于每次平移都丢掉最多半个采样点，
       图被"半像素错位"地铺上去。在光斑**边缘**（亮度梯度最陡的地方）
       这点错位会被放大成 9~17/255 的偏差，而背景上就是肉眼可见的亮一下。

       更糟的是它会**累积**：dx 越大误差越大（实测 dx=300 时背景点偏 9），
       直到余量用完触发重烘、dx 归零 —— 误差在一帧之内从最大值跳回 0。
       那就是用户看到的"亮度突然变化"，也解释了为什么它总发生在
       行程的中段（≈1/3、2/3 处）而不是行首行尾，且"不是 100% 触发"
       （要看那一刻恰好走到哪个亚像素相位）。

       修法：直接给亚像素值。CSS 的 background-position 接受小数，
       浏览器按实际浮点定位，不再有取整误差。 */
    this.lampLayer.style.backgroundPosition =
      (-m + clamped).toFixed(2) + "px 0px";
    const f = this.glowFrame;
    if (f?.rig.source === "carriage" && f.rig.position[0] !== headX) {
      f.rig.position[0] = headX;
      f.cursor.x = headX;
      this.glowDirty = true;
    }
  }

  /** 从 DOM 里量出字头的几何（屏幕坐标 → 光照图坐标）。只负责"量"，逻辑在 lightLookOf。 */
  clipLampToPaper() {
    const layer = this.lampLayer;
    const cm = this.lampEditor;
    if (!layer || !cm || this.settings.roomBackdrop === false) return;
    // The room image already has its own lighting. Apply the multiply layer only on the visible paper.
    const host = this.lampHost.getBoundingClientRect();
    const paper = cm.contentDOM.getBoundingClientRect();
    const viewport = cm.scrollDOM.getBoundingClientRect();
    const top = Math.max(paper.top, viewport.top) - host.top;
    const right = host.right - Math.min(paper.right, viewport.right);
    const bottom = host.bottom - Math.min(paper.bottom, viewport.bottom);
    const left = Math.max(paper.left, viewport.left) - host.left;
    layer.style.clipPath = `inset(${[top, right, bottom, left].map(n => Math.max(0, n) + "px").join(" ")})`;
  }

  lightGeometry(w, h) {
    const cm = this.lampEditor;
    const host = this.lampHost;
    if (!host || !cm) return { width: w, height: h };
    try {
      const hostRect = host.getBoundingClientRect();
      const head = cm.state?.selection?.main?.head;
      const caret = typeof head === "number" ? cm.coordsAtPos(head) : null;
      const scrollerTop = cm.scrollDOM.getBoundingClientRect().top - hostRect.top;
      // 有 m3dSpec 就用它的 bailY —— 和 3D 机器同一份几何，不会打架
      const bailY = this.m3dSpec ? this.m3dSpec.layout.bailY : Math.round(h * 0.72);

      /* 【headX 必须优先取**字车**，不能只用光标】—— 2026-11-18 修
       *
       * 用户原话：「字头灯模式时，"回车"时灯比字头回得快（灯是瞬移，但字头不是）；
       *            修成灯始终跟着字头」。
       *
       * 上一版只改了 tick 里那条"每帧平移"的路径（maybeRepaintLight 传入 carriage.position），
       * 却漏了**重烘**这条路径：paintLight → lightGeometry 仍然返回光标位置，
       * 于是余量一耗尽、重烘一次，贴片就按**光标**烘出来 —— 灯瞬间跳到光标处，
       * 下一帧才被 applyLampOffset 拉回字车。
       * 实测（test-light-follow）：k=81 余量耗尽那一帧，灯先向左跳 363px 再回来。
       * 这正是"灯是瞬移"的另一半原因，而且它只在重烘时才出现 ——
       * 所以现象是"不是 100% 触发"。
       *
       * 现在两处口径统一：都优先字车（带惯性的实际位置），
       * 字车还没算出来时才退回光标。 */
      let headX = null;
      if (this.carriage && Number.isFinite(this.carriage.position) && this.m3dCanvasRect) {
        /* 字车是**画布坐标**，这里要的是**纸坐标**（宿主左缘为原点）。
           换算必须走 paperHeadX()，和 tick 那条路径同一份公式。 */
        headX = this.paperHeadX(this.carriage.position);
      }
      if (!Number.isFinite(headX)) {
        /* 字车还没算出来时才退回光标 —— 口径与 tick 一致：
           墨团开着要取墨块的中央，否则"灯跟字头、字头却偏左半格"。 */
        headX = caret ? this.caretCenterX(caret.left, head) - hostRect.left : NaN;
      }

      return {
        width: w,
        height: h,
        headX,
        railY: scrollerTop + bailY,
      };
    } catch (e) {
      return { width: w, height: h };
    }
  }

  async saveSettings() {
    this.syncNote(true);
    await this.saveData(this.settings);
  }

  bind() {
    this.stop();
    const cm = this.note?.cm;
    if (!cm) return;
    this.rememberScroll(cm);
    this.cm = cm;

    const scroller = cm.scrollDOM;
    /* 【scrollFlag：告诉下一帧 tick「刚才滚过」】
       为什么不用 lastManual（那个也有）：lastManual 是 900ms 的宽窗口，
       用来判断"用户接管了纸"（送纸暂停）。它太宽，不能当"这一次真的滚了"用。
       这里要的是一个**精确的一次性标记**：置起 → 下一帧读走 → 立刻清。

       手动（wheel / touchmove）**和** scroll 都置它。scroll 事件里那条
       !this.programmatic 的判断挡住了"送纸自己滚"，但**没有挡**住
       "拖滚动条 / 键盘 PageUp / 平滑滚动" —— 那些也该算用户滚动。 */
    const markScroll = () => { this.scrollFlag = true; };
    const onScroll = () => {
      if (!this.programmatic) this.markManual();
      markScroll();
    };
    const onManual = (ev) => {
      this.nativeScroll?.delete(cm);
      // A click that focuses a window is not ambient movement. Layout scrolls aren't either.
      if (ev.type !== "mousedown") this.glowManualAt = Date.now();
      this.markManual(); markScroll();
    };
    const onKey = () => {
      this.lastManual = 0;   // 一按键就重新送纸
      this.lastKey = Date.now();
      this.strikeT = 1;   // 3D 机头：敲击（strikeT 衰减驱动 strikeGroup 后退、色带跟退）
    };

    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("wheel", onManual, { passive: true });
    scroller.addEventListener("touchmove", onManual, { passive: true });
    scroller.addEventListener("mousedown", onManual, { passive: true });
    cm.dom.addEventListener("keydown", onKey, true);

    this.cleanup = () => {
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", onManual);
      scroller.removeEventListener("touchmove", onManual);
      scroller.removeEventListener("mousedown", onManual);
      cm.dom.removeEventListener("keydown", onKey, true);
    };

    this.start();
  }

  stop() {
    if (this.ticker) cancelAnimationFrame(this.ticker);
    if (this.feedRaf) cancelAnimationFrame(this.feedRaf);
    this.feedRaf = this.ticker = 0;
    this.programmatic = false;
    this.cleanup?.();
    this.cleanup = null;
    /* 2D 机头已经不存在了；这里保留清理是为了把**旧版本可能残留在页面上的**
       div.tn-machine 摘掉（升级插件时不会 reload 页面）。 */
    this.machine?.remove();
    this.machine = null;
    this.cm = null;
  }

  /** 按键 → 声音。分类照原项目的用法：回车走纸、左右跳齿、上下转滚筒。 */
  click(ev) {
    const s = this.settings;
    if (!soundKit || !s.sound || !s.enabled) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return; // 快捷键不响

    let kind = "key";
    if (ev.key === "Enter") {
      /* 【回车不在这里发声了 —— 交给 tick 的送纸声】
         用户原话：「送纸声在换行的时候都响（现在是只有按 enter 响）」。
         要求是"换行都响"，而 Enter 只是**产生换行的一种方式**。
         如果把 Enter 留在 keydown 里，就会出现：
           · 按 Enter → 响两下（keydown 一下 + tick 发现跨行又一下）
           · 软换行   → 只响一下，但和 Enter 那一下**音色来源不同**，听感不一致
         所以统一收到 tick 的 updateFeedSound 里，按"视觉行变了"判定。
         代价：Enter 的响声晚一帧（~16ms），听不出来。 */
      return;
    }
    else if (ev.key === " ") kind = "space";
    else if (ev.key === "Backspace" || ev.key === "Delete") kind = "backspace";
    else if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") kind = "arrow";
    else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") kind = "history";
    else if (ev.key.length !== 1) return; // 功能键、输入法合成过程不响

    this.engine ||= soundKit.createEngine();
    this.engine.play(kind, { voice: s.voice, volume: s.volume / 100, pan: this.panNow() });
  }

  /** 声音的立体声位置：−1（左）… 1（右），按**字头在纸上的横向位置**算。
   *
   *  【为什么声音要定位】原项目 PlayOptions.pan 由 stage-controller 按字头位置算：
   *  字头走到左边，敲击声就从左边来。没有这一条，打字机听起来是
   *  "贴在你耳朵上"而不是"摆在桌面上"。
   *
   *  字头 x 用 m3dHeadX（画布坐标里的光标位置），纸宽用 lampStripW；
   *  两者都拿不到时返回 0（居中），宁可居中也不要瞎偏。
   */
  panNow() {
    const headX = this.m3dHeadX;
    const w = this.lampStripW;
    if (!Number.isFinite(headX) || !(w > 0)) return 0;
    /* 归一化到 [−1, 1]：纸中心 = 0，左缘 = −1，右缘 = +1。
       【要夹一个 0.8 的上限】舞台比纸宽，字头在纸缘时 pan 就顶满 ±1，
       听起来像"声音在耳朵外面"。真打字机最响的偏心也就 0.8 左右。 */
    const t = headX / w;                  // 0..1
    return Math.max(-0.8, Math.min(0.8, (t - 0.5) * 2 * 0.8));
  }

  markManual() {
    this.lastManual = Date.now();
    this.note?.host.classList.add("tn-released");
  }

  release(force) {
    if (force) this.lastManual = Date.now() + 1e9;
    this.note?.host.classList.add("tn-released");
  }

  /* ---------- 3D 打字机（原项目的机器） ---------- */

  /** 盯住编辑区的尺寸：收起侧栏、切分栏、改字号都不发 window resize，
      只靠 resize 事件的话机器会停在旧尺寸上（画布和正文错位）。 */
  watchResize() {
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    if (!this.note?.cm || this.unloaded || typeof ResizeObserver === "undefined") return;
    const { host, cm } = this.note;
    const paper = cm.contentDOM;
    let width = host.clientWidth;
    let height = host.clientHeight;
    this.resizeObs = new ResizeObserver((entries) => {
      if (this.note?.host !== host || this.note?.cm !== cm) return;
      if (!host.isConnected || !cm.dom.isConnected) { this.syncNote(); return; }
      if (entries.some(entry => entry.target === host)) {
        this.machineLayout();
        if (width !== host.clientWidth || height !== host.clientHeight) {
          width = host.clientWidth;
          height = host.clientHeight;
          this.schedulePaint();
        }
      }
      this.clipLampToPaper();
    });
    this.resizeObs.observe(host);
    if (paper) this.resizeObs.observe(paper);
  }

  /** 实时预览把 YAML 显示成属性区，纸张对齐从它下面的正文开始。 */
  firstPaperPosition(cm) {
    const doc = cm.state.doc;
    const livePreview = editorLivePreviewField && cm.state.field(editorLivePreviewField, false);
    if (!livePreview || doc.line(1).text.trim() !== "---") return 0;
    const info = getFrontMatterInfo(doc.toString());
    if (!info.exists) return 0;
    let line = doc.lineAt(Math.min(doc.length, info.contentStart));
    if (info.contentStart === line.to && line.text.trim() === "---" && line.number < doc.lines) line = doc.line(line.number + 1);
    while (!line.text.trim() && line.number < doc.lines) line = doc.line(line.number + 1);
    return line.from;
  }

  /** 独立布局机器：不依赖送纸开关。 */
  machineLayout() {
    this.machineLayoutCount = (this.machineLayoutCount || 0) + 1;
    /* 【这里以前还要求 settings.machine3d】
       那个字段已经删了（2D 机头不存在，只剩 3D），所以只看「显示机头」。 */
    if (this.unloaded || !this.note?.cm) return;
    if (!this.settings.machine) {
      this.m3dCanvas?.remove();
      this.m3dCanvas = null;
      this.m3d?.dispose?.();
      this.m3d = null;
      this.m3dKey = null;
      this.m3dSpec = null;
      this.m3dReady = false;
      /* 三个变量一起清：只清 --tn-band 会留下 --tn-sheet-min，
         机器关掉后纸还硬撑到滚筒那个位置（底下没有任何东西挡），很怪。 */
      this.releaseLayout();
      return;
    }
    const { cm } = this.note;
    if (!cm.dom?.isConnected) { this.syncNote(); return; }

    const m = this.ensureMachine3d();
    if (m) {
      const paperRect = cm.contentDOM?.getBoundingClientRect?.();
      /* 滚动量必须**从这里传进去**：placeMachine 是独立方法，里面没有 cm 这个变量。
         （上一版在里面直接写了 cm.scrollDOM，运行时 ReferenceError，
          placeMachine 整个抛掉 —— 表现就是"纸对了，但机器不见了"。） */
      const firstPosition = this.firstPaperPosition(cm);
      this.note.firstPosition = firstPosition;
      const firstLineEnd = cm.viewport?.from <= firstPosition ? cm.coordsAtPos(firstPosition)?.bottom - cm.documentTop : NaN;
      const firstLineEnds = this.firstLineEnds ||= new WeakMap();
      // Keep the last measurement while CodeMirror is rendering a distant part of the note.
      if (firstLineEnd > 0) firstLineEnds.set(cm, firstLineEnd);
      this.placeMachine(cm.scrollDOM.getBoundingClientRect(), paperRect,
        cm.scrollDOM.scrollTop || 0, firstLineEnds.get(cm) ?? cm.defaultLineHeight, cm);
    }
  }



  ensureMachine3d() {
    if (!THREE || !machineKit) return null;
    if (this.m3d) return this.m3d;

    const ownerDocument = this.note?.host.ownerDocument || document;
    const canvas = ownerDocument.createElement("canvas");
    canvas.className = "tn-machine3d";
    ownerDocument.body.appendChild(canvas);

    try {
      // 原项目的接口：build(spec) 搭场景，render(state) 驱动
      this.m3d = machineKit.createMachine(canvas, () => {
        this.m3dReady = true;
        this.renderMachine();
      });
    } catch (e) {
      console.warn("Typewriter Nocturne: 3D 机器创建失败", e);
      canvas.remove();
      this.m3d = null;
      this.m3dError = e && e.message;
      if (!this.m3dNotified) {
        this.m3dNotified = true;
        new Notice("3D 机器创建失败：" + this.m3dError, 15000);
      }
      return null;
    }
    this.m3dCanvas = canvas;
    return this.m3d;
  }

  /** 舞台度量（照 stage-layout.ts），返回 spec 给机器。
      rect / paperRect 都是**活的 DOMRect**，字段全在原型 getter 上：
      绝对不能走 { ...rect }（展开出来是空对象，width 变 NaN → 画布 NaNpx → 机器画不出来） */
  machineSpec(rect, paperRect, lightSource) {
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    const machineHeight = clamp(height * 0.34, 200, 340);
    const margins = width < 720 ? 40 : 2 * clamp(width * 0.085, 64, 150);
    const narrowest = Math.round(Math.max(160, Math.min(width - margins, 1240)));
    const margin = Math.round((width - narrowest) / 2);
    /* 【注意：这里的 reach 已删除】
       它原来是"滚筒比最窄纸再伸出多少"，跟着窗口边距算 —— 但 Obsidian 的纸不随窗口变宽
       （--file-line-width 卡在 ~700），按窗口算出来的 reach 在大屏上会把机器拉得比纸长一倍。
       现在 reach 在拿到 sheetWidth 之后按**纸宽**重算（见下面 platen 那段）。 */
    const machineTop = height - machineHeight;

    // 纸面用 DOM 实测：猜的话机器和正文永远差十几二十个像素
    let sheetX, sheetWidth;
    if (paperRect && paperRect.width > 0) {
      sheetX = Math.round(paperRect.left - rect.left);
      sheetWidth = Math.round(paperRect.width);
    } else {
      /* 没有 paperRect（还没测出来 / 阅读视图）时的估算：就是"最窄那张纸"。
         原来这里写 narrowest + 2*reach*0.35 —— 那时 reach 按窗口边距算，
         等于让"估出来的纸"跟着窗口变宽，在大屏上和真实纸差得很远。
         既然 paperRect 缺失时本来就在猜，就猜最保守的那张：narrowest 本身。 */
      sheetWidth = narrowest;
      sheetX = Math.round((width - sheetWidth) / 2);
    }
    const cellW = 9;
    const cols = Math.max(8, Math.floor((sheetWidth - 104) / cellW));

    /* 【滚筒两端：长度跟**窗口**走，不跟纸走】
       用户原话（2026-11-19）：「上次我说『把机器两边露出来一点』，
       结果现在机器大小不会随窗口横向大小变长/变短了。」

       【上一版错在哪】我把 reach 改成按 `sheetWidth * 0.055` 算，注释还写着
       「窗口多宽与机器该比纸长出多少无关」—— 这句话是错的。
       Obsidian 的纸由 --file-line-width 钉死（≈700px），窗口从 1080 拉到 1920
       纸一步没动，于是机器也一步没动，变成一块固定尺寸的家具浮在窗口底部。
       原项目 stage-layout.ts 第 8 行写得很清楚：
         "The machine is proportioned to the window, not to the sheet:
          the platen keeps its length while the sheet is made wider."

       【公式：原作形状 + 一条留白封顶】
       原作：
         narrowest = width - 两侧边距（clamp 到 1240）
         margin    = (width - narrowest) / 2
         reach     = min(margin * 0.45, 90)
         platen    = {left: margin - reach, right: margin + narrowest + reach}
       把它化简就得到「两端各留 inset = margin - reach」。问题出在
       narrowest 撞 1240 上限之后：margin 继续变大，reach 卡在 90，
       于是 inset 越留越宽、**机器长度从此不再变**。
       实测（原作公式原样）：1600 → 1420，1920 → 1420，2560 → 1420。
       用户的屏是 2560，这就等于"永远不随窗口变"。

       所以只加一条：**留白封顶**。
         inset = min(margin - reach, INSET_MAX)    // INSET_MAX = 96
         platen = {left: inset, right: width - inset}
       小窗口下 margin - reach 本来就小于 96，**与原作逐像素相同**；
       大窗口下机器继续随窗口变长，两端又始终留着 96px 放端盖和旋钮。
         窗口  800 → inset 37  → 机器  726
         窗口 1080 → inset 51  → 机器  978
         窗口 1440 → inset 67  → 机器 1306
         窗口 1600 → inset 90  → 机器 1420   （在此与原作重合）
         窗口 1920 → inset 96  → 机器 1728
         窗口 2560 → inset 96  → 机器 2368
       全程单调变长，且两端端盖完整可见 —— 两个要求同时成立。 */
    const INSET_MAX = 96;
    /* reach 仍按原作：min(margin * 0.45, 90) —— 它决定"机器比纸各伸出多少"。
       只在下面被"留白封顶"接住，不再直接当左右端点用。 */
    const reach = Math.min(margin * 0.45, 90);

    /* 【留白必须大于"端盖+旋钮+扳手"的实际外伸量，否则机器会贴到画布边上】
       2026-11-19 实测：platen 端点距画布 51px 时，机器仍有像素落在第 0 列和第 1079 列。
       因为机器比 platen 还宽（这些部件挂在 platen 端点**之外**）：
         端盖 earW(≤30) → 再 6px 间隙 → 旋钮 knobW(≤40) ≈ 每端外伸 76px
         左端还要再加回车扳手（roller-lever）的握把 + 摆臂
       所以"留白 = platen 到边的距离"这个口径本身不够 ——
       机器真正的跨度是 platen 长度 + 2×外伸量。

       解法：留白取「窗口给的自然留白」与「外伸量 + 呼吸余量」两者的大者。
       earW/knobW 用的是与原作**同一条 clamp 表达式**，别在两处写不同公式。 */
    /* 【外伸量必须与 machine.js 用**同一个表达式**】
       上一版这里写 `clamp(margin * 0.18, ...)`，而 machine.js 那边已改成按机器高度 ——
       两边算出来的端盖/旋钮宽度不同，留白就跟实际外伸量对不上，
       实测两端各贴边 67 个像素。
       现在两处都写 `clamp(machineHeight * 0.088/0.118, ...)`，
       改任一处都要同步另一处（machine.js::measures 里有一模一样的注释）。 */
    const earW = clamp(machineHeight * 0.088, 14, 30);
    const knobW = clamp(machineHeight * 0.118, 18, 40);
    const armSpan = Math.round(earW + 6 + knobW);       // 端盖+旋钮伸出 platen 的量
    const insetFloor = Math.min(Math.round(width * 0.06), armSpan + 6);
    const inset = clamp(
      Math.max(Math.min(margin - reach, INSET_MAX), insetFloor),
      insetFloor,
      Math.round(width / 2 - 20)
    );
    let platen = {
      left: Math.round(inset),
      right: Math.round(width - inset),
    };
    /* 【兜底一：机器至少把纸包住】
       原作假设「最窄的纸 = narrowest」，可 Obsidian 允许用户把 --file-line-width
       拉到比 narrowest 还宽（或者把窗口拖窄而纸不动）。那时原作公式会算出一台
       比纸还短的机器 —— 屏幕上就是纸两边戳出来、机器藏在纸后面。
       所以只在"纸比原作以为的更宽"时把两端撑到纸外，正常情况一个字不动。 */
    const paperRight = sheetX + sheetWidth;
    if (platen.left > sheetX || platen.right < paperRight) {
      const grow = Math.round(clamp(sheetWidth * 0.055, 12, 60));
      platen = {
        left: Math.min(platen.left, Math.round(sheetX - grow)),
        right: Math.max(platen.right, Math.round(paperRight + grow)),
      };
    }
    /* 【兜底二：两端不许被画布裁掉】
       上面两步都以"纸居中、窗口够宽"为前提。窄窗口（<720，边距只有 40）时仍可能越界，
       那样端盖和旋钮又只剩半个弧 —— 那正是上一版修掉的老毛病。
       留 2px 让端盖正好压在边上。 */
    if (platen.left < 0) {
      platen.right = Math.min(width, platen.right - platen.left);
      platen.left = 0;
    }
    if (platen.right > width) {
      platen.left = Math.max(0, platen.left - (platen.right - width));
      platen.right = width;
    }

    /* 滚筒中心线。抽成局部变量，别在两处各写一遍表达式 ——
       写两遍时只要一处改了（多 +12 / 少 ceil），纸底和滚筒就对不上。 */
    const platenY = machineTop + machineHeight * 0.24;

    /* 【导轨/齿条/导槽/刻度尺的横向基准：纸中心，不是"纸左缘 + 52"】
       用户原话（2026-11-19）：「字头下面的导轨并不是居中的，稍微调一下。」

       【上一版错在哪】`gridLeft = sheetX + 52`，而格子数
       `cols = floor((sheetWidth − 104) / 9)` —— 除法余下的那几像素**全部堆在右边**：
         纸宽 804 → cols 77 → 格宽 693 → 52 + 693 + 52 = 797，右边多出 7px
       于是 `railCx = (gridLeft + gridRight) / 2` 比机器中心偏左 **3.5px**，
       齿条、导槽、底下的刻度尺全都跟着偏 —— 截图里字车明显不在机器正中。

       现在先定格子总宽，再以**纸中心**对称铺开（余数两边各摊一半）。
       选纸中心而不是机器中心，是因为"文字区域"本来就属于纸：
       纸被 --file-line-width 钉死，机器长度随窗口变 —— 钉在纸上，字位永远正确；
       而纸本身居中于画布（`sheetX = (width − sheetWidth) / 2`），
       所以导轨随之落在机器中心，两边是一致的。
       左右各留的边距也自然相等（各 ≥52），不再"左 52 右 59"。 */
    const gridSpan = cols * cellW;
    const gridLeft = Math.round(sheetX + (sheetWidth - gridSpan) / 2);

    /* 【窄窗口：导轨要撞上两端机构时，只保留导轨】
       用户原话（2026-11-19）：「当窗口宽度缩小到这个导轨会和两边的滚轮重叠时，
       改为只显示到导轨部分，隐藏掉两边的机构。」

       为什么会重叠：导轨的渲染长度 = 格子总宽 + 30（machine.js 的 `m.railLen + 30`），
       它**不随窗口缩**（格子数由纸宽定，纸宽由 --file-line-width 钉死）；
       而机器长度随窗口缩（改回"跟窗口走"之后）。
         窗口 1080 → 滚筒 950，两端机构各占 ~45，内侧可用 860 ≥ 导轨 723   ✓
         窗口  950 → 滚筒 836，内侧可用 746 < 导轨 723+                ✗ 导轨戳进端盖
         窗口  800 → 滚筒 800，内侧可用 676，导轨长出 47px             ✗ 更明显
       所以判据用**几何**，不用窗口宽度门槛：导轨装不进"滚筒 − 两端机构"时就降级。

       降级时滚筒和底座延伸到画布边缘，machine.js 不建端盖、旋钮、回车扳手和色带盘。
       `trimEnds` 交给 machine.js（它是几何层，知道哪些零件算"两端机构"）。 */
    const railSpan = gridSpan + 30;                 // 导轨渲染长度（与 machine.js 同口径）
    const armSpanEach = Math.round(earW + 6 + knobW); // 每端端盖+旋钮占掉的横向量
    /* 【判据必须只看两个"与滚筒无关"的量】
       第一版写成 `railSpan > (滚筒长 − 2×armSpan)` —— 也就是"把导轨塞进现成的滚筒里"。
       实测它会**抖动**（窗口 1400→640 每 20px 扫一遍，出现"窄→常→窄"）：
         960 → 滚筒 844，内侧 720 < 导轨 723 → 降级
         900 → 滚筒 892，内侧 768 ≥ 导轨 723 → 恢复
         840 → 滚筒 840，内侧 716 < 导轨 723 → 又降级
       原因是滚筒长度会被"兜底一：机器至少包住纸"突然撑大（900 那档纸比滚筒宽，
       于是两端各撑出去一截），于是"装得下/装不下"来回翻。
       窗口拖过那一段时会**闪一下**，比一直降级更难看。

       正解：完整机器**需要**多宽 = 导轨 + 两端机构；窗口**能给**多宽 = width。
       这两个量都与滚筒无关（railSpan 由纸宽定、armSpan 由机器高度定），
       窗口变窄时它单调变差 —— 不会翻。
       下面 tiers 那条断言就是守这个单调性。 */
    // 正对下轨的是两只色带盘，不是滚筒端盖。用建模时的同一组盘心、外缘和齿条端点。
    const reels = machineKit.spoolLayout(width, machineHeight, margin, gridLeft, gridLeft + gridSpan);
    const trimEnds = reels.clearance < 1 || railSpan + 2 * armSpanEach > width;
    if (trimEnds) {
      // 只隐藏两端机构；滚筒和底座铺满编辑区，纸、齿条和字车仍用原来的文字网格。
      platen = { left: 0, right: width };
    }

    return {
      layout: {
        width, height, machine: true, machineHeight, machineTop,
        margin,
        /* 纸往下一直延伸到**滚筒中心线**，照原项目 stage-layout.ts：
             sheet: {x, y: -SHEET_OVERHANG, width, height: Math.ceil(platenY + SHEET_OVERHANG)}
           SHEET_OVERHANG = 12。原先写的是 machineTop + 12 —— 纸底停在机器顶沿，
           于是纸看着"浮在机器上方的一块板"，底下有一条平直的边。
           原项目里纸是**钻到滚筒背后**的，纸底根本看不见：
           压纸杆（bail）和滚筒（platen）挡在它前面，那才是"穿过纸孔"的样子。 */
        sheet: { x: sheetX, y: -12, width: sheetWidth, height: Math.ceil(platenY + 12) },
        platen,
        platenY,
        platenRadius: machineHeight * 0.12,
        bailY: machineTop + machineHeight * 0.08,
        /* 两端到画布边缘的距离（像素）。**正数 = 机器整体在画布内，端盖看得见**；
           负数 = 这一端被画布裁掉了（旧口径 overhang 就是这样，两个旋钮只剩半个弧）。 */
        edgeInset: {
          left: platen.left,
          right: width - platen.right,
        },
      },
      grid: { left: gridLeft, cols, cellWidth: cellW },
      /* 【窄窗口降级】为 true 时 machine.js 藏掉两端机构（端盖/旋钮/回车扳手/
         色带盘/机身两侧），只留导轨与字车。判据见上面 trimEnds 那段注释：
         导轨装不进"滚筒 − 两端机构"的时候就降级，不靠窗口宽度的经验阈值。 */
      trimEnds,
      paper: { appearance: "light", color: "#f2ece0" },
      theme: {
        trim: "#c9a35c",
        environment: 0.55,
        exposure: 1,
        room: "#241a14",
        light: "#ffd29a",
        // 三种光源由用户选（见设置里的「光照模式」），machine.js 按它定灯光方向/色温
        source: lightSourceOf(lightSource),
      },
      serif: '"EB Garamond", "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif',
      quality: "high",
      /* 【为什么固定 2，不是"跟着 dpr 走"】
        用户报"有锯齿，那两条红绳也有黑色锯齿边"。
        实测（test-machine-quality.js，像素级）：
          1x → 红绳红色像素 3360，紧贴暗边的比例 **65%**
          2x → 红绳红色像素 13438，比例降到 **32.65%**，且肉眼边缘平滑
        可是用户的屏是 2560×1600 / 100% 缩放，`devicePixelRatio` 就是 1 ——
        "跟着系统 dpr 走"在这台机器上等于**永不超采样**，锯齿就一直在。
        而红绳几何只有 3.6 个世界单位宽（≈3.6px），压着纯暗背景，
        1:1 渲染时边缘必然是硬阶梯。

        2 是收益拐点：4K 屏 / 200% 缩放本来 dpr 就是 2；
        150% 缩放（dpr=1.5）用 2 也对；dpr=3 的屏用 2 已足够，再往上只线性涨像素。
        代价是像素数 ×4，但机器只占画面底部 ~34%，是静态家具，帧率压力很小。 */
      pixelRatio: 2,
    };
  }

  /** 画布罩住整个编辑区（透明），机器在底部；正文底部留白到压纸杆之上。
   *  scrollTop 由调用方传入（这里拿不到 cm）—— 它只用来把纸顶**摊平滚动量**。 */
  placeMachine(rect, paperRect, scrollTopArg, firstLineEnd, cm) {
    const m = this.m3d;
    if (!m) return;

    // 尺寸算不出来就别往下走：写 NaNpx 会让画布零尺寸，看起来就是"机器没了"
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return;

    const canvas = this.m3dCanvas;
    const spec = this.machineSpec(rect, paperRect, this.settings.lightSource);
    if (!Number.isFinite(spec.layout.width) || !Number.isFinite(spec.layout.height) ||
        spec.layout.width <= 0 || spec.layout.height <= 0) {
      console.warn("Typewriter Nocturne: 舞台尺寸无效，跳过摆机器", spec.layout.width, spec.layout.height);
      return;
    }
    this.m3dSpec = spec;

    canvas.style.left = Math.round(rect.left) + "px";
    canvas.style.top = Math.round(rect.top) + "px";
    this.m3dCanvasRect = rect;
    canvas.style.width = spec.layout.width + "px";
    canvas.style.height = spec.layout.height + "px";

    /* 所有"纸/机器怎么叠"的几何量都在这里一次算完，写成 CSS 变量。
       抽成纯函数是为了**测试能复用同一份口径** ——
       测试自己抄一遍公式，抄错了就会"通过"，而线上是错的。
       纸底必须**实测**（paperRect.bottom）：纸的元素底随内容长度和 padding 变。 */
    const sheetBottom = paperRect && paperRect.height > 0
      ? paperRect.bottom - rect.top
      : null;

    /* 纸顶也要**摊平滚动量**再算：
       --tn-sheet-min 是"纸至少得多长"，它是元素高度，跟当前滚动到哪无关。
       直接拿 paperRect.top 会在滚动时忽大忽小，纸就会忽长忽短。 */
    const scrollTop = scrollTopArg || 0;
    const paperTop = paperRect && paperRect.height > 0
      ? paperRect.top - rect.top + scrollTop
      : null;

    this.applyLayoutVars(spec, sheetBottom, paperTop, firstLineEnd, cm);

    /* 重建的判据不能只看宽高：换纸/换视图/调缩放时尺寸可能一模一样，
       但纸面位置变了，机器里的 sheet / grid 就全错位。

       【每一维都必须取整】spec.layout 里的 bailY / platenY 是
         machineTop + machineHeight × 0.08  这类乘出来的浮点，
       实测会落到 553.1959999999999 这种值。以前直接 join 进 key：
       只要某帧的 paperRect 或 rect 有亚像素差异，key 就变 → 重调 build() →
       而 build() 会 disposeScene() 并把 generation+1，
       于是**上一次的 shader 编译轮询全部作废**（poll 里 current !== generation 直接 return，
       ready 永远不回 true）→ render() 永远不执行 → 画布一直空着。
       这就是"机器明明在、却一个像素都没画"的成因。
       取整之后 key 只反映真实布局变化，搬一次就稳一次。 */
    const r0 = (v) => Math.round(Number(v) || 0);
    const key = [
      r0(spec.layout.width), r0(spec.layout.height),
      r0(spec.layout.sheet.x), r0(spec.layout.sheet.width),
      r0(spec.layout.machineTop), r0(spec.layout.bailY), r0(spec.layout.platenY),
      // 光源变了也要重建：灯的方向/颜色是在 build 里定的
      spec.theme.source,
    ].join(",");

    if (this.m3dKey !== key) {
      this.m3dReady = false;
      try {
        m.build(spec);
        this.m3dKey = key;
      } catch (e) {
        console.warn("Typewriter Nocturne: 3D 机器搭建失败", e);
        this.m3dError = e && e.message;
        if (!this.m3dNotified) {
          this.m3dNotified = true;
          new Notice("3D 机器搭建失败：" + this.m3dError, 15000);
        }
      }
    } else {
      this.renderMachine();
    }
  }

  /** 把纸/机器的叠放几何写成 CSS 变量（--tn-band / --tn-tuck / --tn-sheet-min），
   *  并把上下内边距压到纸元素的内联样式上（主题抢不掉）。
   *  真正的公式在模块级 layoutVars()：测试复用同一份，避免口径漂移。 */
  applyLayoutVars(spec, sheetBottom, paperTop, firstLineEnd, cm = this.cm) {
    return applyLayoutVarsTo(
      this.note.host, spec, sheetBottom, paperTop, firstLineEnd,
      cm?.contentDOM, cm?.scrollDOM, (node, key, value) => {
        const styles = this.layoutStyles ||= new Map();
        if (!styles.has(node)) styles.set(node, new Map());
        const props = styles.get(node), s = node.style;
        let prev = props.get(key);
        if (!prev || s.getPropertyValue(key) !== prev.last || s.getPropertyPriority(key) !== "important") {
          prev = { value: s.getPropertyValue(key), priority: s.getPropertyPriority(key) };
          props.set(key, prev);
        }
        s.setProperty(key, value, "important");
        prev.last = s.getPropertyValue(key);
      }
    );
  }

  releaseLayout() {
    for (const [node, props] of this.layoutStyles || []) {
      for (const [key, p] of props) {
        const s = node.style;
        if (s.getPropertyValue(key) !== p.last || s.getPropertyPriority(key) !== "important") continue;
        if (p.value) s.setProperty(key, p.value, p.priority);
        else s.removeProperty(key);
      }
    }
    this.layoutStyles?.clear();
    const host = this.note?.host;
    for (const key of ["band", "tuck", "sheet-min"]) host?.style.removeProperty("--tn-" + key);
    host?.classList.remove("tn-tuck");
  }

  rememberScroll(cm) {
    if (!cm?.state || !cm.scrollDOM || !this.nativeScroll || this.nativeScroll.has(cm)) return;
    this.nativeScroll.set(cm, { top: cm.scrollDOM.scrollTop, doc: cm.state.doc, selection: cm.state.selection });
  }

  /** 驱动机器：headX 跟光标，敲击下沉，字车撞止点真的退回再推回（照原项目物理） */
  renderMachine() {
    const m = this.m3d;
    /* 【这里以前还有一道 && this.m3dReady】
       那道闸门是"一帧都不画"的元凶：
         m3dReady 由 machine.js 的 onReady 回调置位，而 onReady 要等 shader 编译轮询结束；
         轮询在无 GPU / 驱动不回报 parallel-shader-compile 的环境里会一直等到上限，
         期间只要 build() 再被调用一次（布局收敛、换光源、改窗口都会），
         旧轮询就作废（generation 变了）—— 于是 m3dReady 永远是 false，
         renderMachine() 每次都从第一行 return，画布停在 300×150 的空白。
       但 render() 自己已经有 `if (!scene || lost || !ready) return false` 这道判断，
       "现在能不能画"由 three 那边说了算。这里再加一道**上游**闸门毫无意义，
       只会把"还没编译完"永久变成"永远不画"。
       所以现在只要求"场景在"，能不能出像素交给 render() 的返回值。 */
    if (!m || !this.m3dSpec) return;

    const now = performance.now() / 1000;
    const dt = Math.min(0.05, now - (this.m3dLast || now));
    this.m3dLast = now;
    // dt 为 0 时算加速度会除零；给一个帧长的下限
    const step = Math.max(dt, 1 / 240);

    this.strikeT = Math.max(0, (this.strikeT || 0) - dt / 0.14);

    const spec = this.m3dSpec;
    const targetX = this.m3dHeadX || 0;

    /* 字车实体：{position, velocity}。
       position 会**偏离** target —— 撞到止点时它真的往右退一小段，这是"弹开"的来源。 */
    this.carriage ||= { position: targetX, velocity: 0 };
    const cellW = spec ? spec.grid.cellWidth : 9;

    /* 回车用慢推参数（原项目 CARRIAGE_RETURN），单格挪动用 ESCAPEMENT。
       判据照 aimCarriage：目标比当前位置左移超过 4 格 = 回车。 */
    if (targetX !== this.m3dTargetX) {
      if (isCarriageReturn(this.carriage.position, targetX, cellW)) this.m3dReturning = true;
      else if (!this.m3dReturning) this.m3dReturning = false;
      this.m3dTargetX = targetX;
    }

    /* 止点：字车只能在正文格子的左右边之间。
       一旦目标越界，就把它夹到止点上 —— 然后 stepImpact 会自己撞、自己弹。 */
    let goal = targetX;
    let railLeft = -Infinity, railRight = Infinity;
    if (spec) {
      railLeft = spec.grid.left;
      railRight = spec.grid.left + spec.grid.cols * spec.grid.cellWidth;
      goal = Math.min(railRight, Math.max(railLeft, goal));
    }

    const beforeV = this.carriage.velocity;
    const params = this.m3dReturning ? CARRIAGE_RETURN : ESCAPEMENT;

    /* 【回车前先把"向右的惯性"收掉，否则字头会冲出轨道末端】
       用户原话：「有时候连续按一个按键一直打字的时候，字头"回车"时会"过度"——
       字头跑到轨道末端的外面，再回到光标下方。同样不是 100% 触发」。

       成因（可复现）：连续打字时字车向右加速、贴在右止点上反复撞（velocity 仍为正），
       这时回车指令把 goal 从右端换成左端。stepImpact 先看 offset = goal − position
       （负），于是决定"向左加速"—— 可它要**先把已有的正速度减掉**才真的往左走。
       减速期间 position 继续向右滑，实测冲出右止点 **50px**；velocity 归零之后才掉头回来，
       看上去就是"先跑出轨道外，再回到光标下方"。
       触发条件是"回车那一刻恰好还有向右的速度"，所以它不是每次都发生。

       修法：进入回车的那一帧，如果是"位置已到右止点、速度还在往右"，直接把速度清零 ——
       真机器上这里的擒纵/止回爪也会把它按住，不该带着惯性往回甩。
       只在这一种组合下清零，别的方向（正常回车、向左回车）都不动，
       免得把"撞墙弹回"的手感一起抹掉。 */
    if (this.m3dReturning && railRight < Infinity &&
        this.carriage.position >= railRight - 1.5 && this.carriage.velocity > 0) {
      this.carriage = { position: Math.min(this.carriage.position, railRight), velocity: 0 };
    }

    this.carriage = stepImpact(this.carriage, goal, params, step);

    /* 【最后一道闸：字车位置夹在轨道内】
       上面那处已经处理了"回车带右向惯性"这个已复现的成因，但物理积分在极端 dt
       （掉帧后 step 被放大到 0.05s）下仍可能算过头一点点。
       字头是"挂在导轨上的零件"，跑到轨道外就是穿模 —— 这种观感错误一次都不该出现，
       所以位置在交给渲染前**夹死**。夹的代价是丢掉一点点多余的位移，
       比让零件飞到机器外面好。 */
    if (railRight < Infinity) {
      const clampedPos = Math.min(railRight, Math.max(railLeft, this.carriage.position));
      if (clampedPos !== this.carriage.position) {
        this.carriage = { position: clampedPos, velocity: 0 };
      }
    }

    /* 摆动由**加速度**驱动（原项目 stepSway 的第三个机制）：
       撞墙那一帧速度反向，加速度极大 → 摆角被甩出去 → 弹簧拉回。
       这就是"向右弹"的观感：位置退了、角度也甩过去了，不是原地晃。 */
    const acceleration = (this.carriage.velocity - beforeV) / step;
    this.m3dSway ||= { position: 0, velocity: 0 };
    this.m3dSway = stepSway(this.m3dSway, acceleration, step);

    // 回到止点了就退出回车模式
    if (this.carriage.velocity === 0 && this.carriage.position === goal) this.m3dReturning = false;

    m.render({
      headX: this.carriage.position,
      platenTurn: this.platenTurn || 0,
      vibrator: this.strikeT,
      spool: (this.spool = (this.spool || 0) + this.strikeT * dt * 4),
      sway: this.m3dSway.position,
      strike: this.strikeT,
      lamp: this.settings.lamp > 0,
      intensity: (this.settings.lamp || 55) / 100,
    });
  }

  /* 字头的横向坐标见类外 headXOf() */

  /* 【原 ensureMachine() / strike() 已删除】
     这两个方法建的是 **2D 机头**（一个 div.tn-machine 里塞 HEAD_SVG，
     靠 @keyframes tn-strike 播敲击动画）。用户要求只保留 3D，所以：
       · ensureMachine 唯一的作用就是"没有 3D 时建 2D 兜底" → 没有 2D 了，无意义
       · strike() 只给 2D 元素加动画类 → 3D 的敲击由 renderMachine() 的 strikeT 驱动
     保留 this.machine 字段是为了让 stop()/onunload 的清理代码不用改结构
     （它现在恒为 null），也免得旧存档里残留的 DOM 节点没人摘。 */
  strike() {
    /* 空实现：3D 机头不需要 DOM 动画。保留空壳是因为 tick()/onKey 还调它 ——
       与其散着改三处调用，不如留一个明确标注的空方法。
       真正让 3D 字头"敲一下"的是 strikeT（见 renderMachine 的 strike 参数）。 */
  }

  start() {
    /* 关键：先排下一帧，再跑本帧。
       原来是"先 tick 再排帧"，tick 里一抛错（比如 coordsAtPos 在某些状态下会抛），
       整条 rAF 链就断了 —— 表现是机头从此再也不出现。
       现在抛错只打断"这一帧"，下一帧照排；错误照原样进控制台，别吞掉。 */
    const tick = () => {
      this.ticker = requestAnimationFrame(tick);
      try {
        this.tick();
        this.drawGlow();
      } catch (e) {
        console.error("Typewriter Nocturne: tick 抛错（下一帧继续）", e);
      }
    };
    this.ticker = requestAnimationFrame(tick);
  }

  /** 每帧：把光标送到锚线，并驱动机器 */
  tick() {
    const cm = this.cm;
    if (!cm) return;

    const released = shouldRelease(this.lastManual, Date.now(), 900);
    this.note.host.classList.toggle("tn-released", released);

    // 机头只在打字时露头：停手一会儿就淡出，免得它变成纸上的一个装饰
    const typing = Date.now() - (this.lastKey || 0) < 1200;
    this.note.host.classList.toggle("tn-typing", typing && !released);

    const scroller = cm.scrollDOM;
    const head = cm.state?.selection?.main?.head;
    if (typeof head !== "number") return;
    const first = Math.min(this.note.firstPosition ?? 0, cm.state.doc?.length ?? 0);
    const atFirstLine = cm.viewport?.from <= first && cm.state.doc.lineAt(Math.max(head, first)).from === first;
    // Re-measure on return to the first line after opening a note in the middle of its text.
    if (atFirstLine && this.firstLineEditor !== cm && this.m3d) this.machineLayout();
    this.firstLineEditor = atFirstLine ? cm : null;
    const writingPos = Math.max(head, Math.min(this.note.firstPosition ?? 0, cm.state.doc?.length ?? 0));
    const caret = cm.coordsAtPos(writingPos);
    if (!caret) return;

    /* 【滚动标记：读完就清】
       一次 scroll 事件只该产生一次"滚动"判定。如果不清，之后每一帧都会
       带着 scroll=true，滚动声就变成一直响（还会把跨行判定也带偏）。
       注意它**不压制换行** —— contentY 对滚动免疫，跨行一定是真跨行。 */
    const scrolled = !!this.scrollFlag;
    this.scrollFlag = false;

    /* 【这里原来是"2D 机头自愈"】
       条件是 `!this.machine && settings.machine && !(settings.machine3d && this.m3d)`，
       即在"该显示机头、但 3D 没建起来"时补一个 2D 示意。2D 已删，
       该由 machineLayout() 负责建 3D（它在 layout-change / resize / saveSettings 时都跑）。
       真需要自愈的场合只剩"3D 建失败"，那是 ensureMachine3d 里报 m3dError 的事，
       这里不该悄悄换个降级方案糊过去 —— 用户会以为 3D 好好的。 */

    const rect = scroller.getBoundingClientRect();
    /* 送纸目标 = **打字点**（压纸杆上方 16px），不是视口的百分比。
       字头固定不动，光标要贴着它，就只能把纸送到这条线上；
       settings.anchor 保留成"打字点的百分之几"，100 = 紧贴（默认），
       有人想让光标停高一点可以调小。 */
    const printPoint = (this.m3dSpec && this.m3dSpec.layout.bailY - 16) || rect.height * 0.9;
    const target = anchorY(rect.top, printPoint, this.settings.anchor);

    // 送纸：视口跟着光标走（只在送纸开关打开时）
    if (this.settings.feed && !released) {
      // 和文首留白使用同一条基准线：文字底边落在打字点。
      const caretEdge = (typeof caret.bottom === "number") ? caret.bottom : caret.top;
      const delta = feedDelta(caretEdge, target, 2);
      if (delta) {
        this.programmatic = true;
        scroller.scrollTop += delta;
        const original = this.nativeScroll?.get(cm);
        if (original) original.last = scroller.scrollTop;
        cancelAnimationFrame(this.feedRaf || 0);
        this.feedRaf = requestAnimationFrame(() => (this.programmatic = false));
      }
    }

    /* 【送纸声：不依赖 3D 机头】
       用户可能关掉机头但仍想听换行的送纸声，所以它必须在 if (this.m3d) 之外。

       "换行"的判据是**视觉行变了**，不是"按了 Enter"：
       一行打长了自动折行、粘贴多行、撤销回来，全都走同一条判定（见 feedStep）。
       所以 Enter 那一声要在 click() 里**让位** —— 否则按一下 Enter 会响两下：
       一下来自 keydown 的 return，一下来自 tick 发现跨行。 */
    this.updateFeedSound(cm, head, scrolled);

    /* 3D 机器：机头的唯一实现。
       原先这段嵌在 if (this.machine) 里（那个条件指 2D 元素），
       而 3D 模式下 ensureMachine() 一上来就把 this.machine 置 null ——
       于是 headX 永远不更新，表现就是"机器在，但头不动"。2D 已删，直接用 machine。 */
    if (this.m3d) {
      /* 尺寸自愈：画布/舞台跟当前容器尺寸对不上就重排。
         窗口失焦时 resize 事件可能不派发、rAF 也会被节流，
         所以不靠事件，每帧比一次真实尺寸 —— 代价是两次 getBoundingClientRect，可忽略。 */
      const spec = this.m3dSpec;
      if (!spec ||
          spec.layout.width !== Math.round(rect.width) ||
          spec.layout.height !== Math.round(rect.height)) {
        this.machineLayout();
      }
      if (this.m3dSpec) {
        const headPos = writingPos;
        const caret3 = released ? caret : (cm.coordsAtPos(headPos) || caret);
        const canvasLeft = this.m3dCanvasRect ? this.m3dCanvasRect.left : rect.left;
        /* 【对准"哪种光标的中央"由 caretCenterX 一处决定】
           墨团开着 → 字头对准墨块中央（caret.left + 墨块宽/2）；
           墨团关着 → 字头对准插入符本身（caret.left，原生 caret 没有宽度）。
           别在这行里直接写 caret3.left —— 那样两种情况都按左缘走，
           开着墨团时字头会偏左半个字（用户这次报的就是这个）。 */
        this.m3dHeadX = headXOf(this.caretCenterX(caret3.left, headPos), canvasLeft);
        this.renderMachine();
        /* 字头灯的光是从那颗小灯打下来的 —— 字头横向走了，光池就得跟着走。
           否则光标移到别处，纸上那团光还留在原处，看着像"灯没在字头上"。
           传进去的必须是**纸坐标**（光照层原点），不是画布坐标 —— 见 paperHeadX()。

           【追的必须是字车，不是光标】
           用户原话：「字头灯模式时，"回车"时灯比字头回的快（灯是瞬移，但字头不是）；
           修成灯始终跟着字头」。
           灯是**挂在字头上的**，所以它该跟着字头的**实际位置**走，
           也就是 renderMachine 算出来的 carriage.position（带惯性、会撞墙弹回的那个），
           而不是光标。光标回车是一瞬间跳过去的，灯跟光标就等于瞬移；
           字车是慢慢退回去的，灯跟字车才有"灯装在字头上一起滑回去"的观感。
           这里取 this.carriage.position（renderMachine 刚更新过），
           没算出来时才退回光标位置。 */
        const headForLight = this.carriage && Number.isFinite(this.carriage.position)
          ? this.carriage.position
          : this.m3dHeadX;
        this.maybeRepaintLight(this.paperHeadX(headForLight));

        /* 行尾小铃：快到右止点了就"叮"一声。
           【为什么放在 tick 里，而不是 keydown 里】
             ① 打字机的声音本来就是**跟着字车走**的：字车滑到那个触点才响。
                放 keydown 里只能知道"按了一个键"，还得自己推"现在到第几列"，
                中文/拉丁混排一算就偏。
             ② keydown 在输入法组合阶段不可靠（拼音没上屏时也派发），
                而 tick 每帧读的是**真实的文档位置**，组合期间光标没动就不响。
             ③ 回车之后 tick 会看到字车回到左端 → remainCols 变大 → 自动重新上膛，
                不用在回车分支里手动复位。

           字车位置用 m3dHeadX（画布坐标），右止点用 spec.grid 的右边 ——
           两者同一坐标系，不用换算。 */
        this.updateMarginBell(headPos, caret3);
      }
    }
  }

  /** 送纸声：判定走纯函数 feedStep()，这里只负责量位置、喂数、发声。
   *
   *  【量位置为什么要 try/catch】
   *   documentTop 是 CM6 的公开 getter，但它内部读 contentDOM 的矩形；
   *   编辑器正在销毁/还没布局时会拿到 0 或者抛错。量不到就当 NaN ——
   *   feedStep 对 NaN 的处理是"只记录、不发声"，正好是想要的行为。
   */
  updateFeedSound(cm, pos, scrollSinceLastFrame) {
    const s = this.settings;
    if (!s || !s.enabled) return;

    const contentY = contentYOf(cm);

    const step = feedStep({
      lastY: this.feedLastY,
      contentY,
      lastAt: this.feedLastAt || 0,
      now: Date.now(),
      enabled: !!s.feedSound,
      /* 【这一帧之前有没有滚动】
         不是为了压制换行（跨行一定是真跨行，contentY 对滚动免疫），
         而是为了"没跨行但有滚动"时能发 rolling 那一声。
         标记由 bind() 里的 scroll/wheel 监听置起，读完就清 —— 一次滚动只算一次。 */
      scroll: !!scrollSinceLastFrame,
      scrollSound: !!s.scrollSound,
    });

    this.feedLastY = step.lastY;
    this.feedLastAt = step.lastAt;
    if (!step.ring) return;

    if (!soundKit || !s.sound) return;
    this.engine ||= soundKit.createEngine();
    this.engine.play(step.kind, { voice: s.voice, volume: s.volume / 100, pan: this.panNow() });
  }

  /** 行尾小铃：判定走纯函数 bellStep()，这里只负责喂数和真正发声。
   *  状态只有两个：
   *    marginBellArmed —— 上膛/卸膛（"只响一次"靠它）
   *    lastKey         —— onKey 已经记下的"最近击键时刻"，用来判"真在打字"
   *
   *  【喂进去的 headLeft 用**光标左缘**，不用字头中央】
   *    字头中央 = 左缘 + 字宽/2（见 headCenterOf），那是为了"墨块视觉居中"。
   *    铃铛是机械触点：字车走到某个**位置**撞上簧片，跟"视觉中心"无关。
   *    railRight 是正文格子的右缘（同一坐标系），所以用左缘才对得上：
   *    用中央会凭空多算半格，一种语言偏紧、一种偏松。 */
  updateMarginBell(headPos, caret) {
    const s = this.settings;
    const spec = this.m3dSpec;
    if (!s || !s.enabled) return;

    /* 关掉开关时也要把膛复位 —— 否则"关着打一行、打开后接着打"会立刻补响一声。 */
    if (!s.marginBell) {
      this.marginBellArmed = true;
      return;
    }
    if (!spec || !spec.grid) return;

    /* 【cm 可能没绑上】
       这条函数在 tick() 里调，tick 开头只判了 `if (!cm) return`，
       但 updateMarginBell 是独立方法，测试夹具也可能直接调它。
       advanceAt 第一行就是 view.state.doc —— cm 为 null 会抛
       "Cannot read properties of undefined (reading 'length')"，
       整条 rAF 链就断了（机器从此不动）。宁可不量，也不要炸。 */
    if (!this.cm || !this.cm.state || !this.cm.state.doc) return;

    /* 字宽：**必须走 advanceAt(cm, pos)** —— 和墨块宽度、字头对准是同一个函数。
       别写死 9，也别自己再量一遍：中文 16px、拉丁 8px，写死就只在一种语言里对。
       量不到（空行/文档头尾）时它自己会退回 defaultCharacterWidth。 */
    const cellWidth = advanceAt(this.cm, headPos);

    /* 光标左缘 → 画布坐标（与 railRight 同口径）。
       画布左缘取 m3dCanvasRect（和 tick 里给 m3dHeadX 用的是同一个基准）。 */
    const canvasLeft = this.m3dCanvasRect ? this.m3dCanvasRect.left : null;
    const headLeft = (caret && Number.isFinite(caret.left) && Number.isFinite(canvasLeft))
      ? caret.left - canvasLeft
      : this.m3dHeadX;

    const step = bellStep({
      headLeft,
      railRight: spec.grid.left + spec.grid.cols * spec.grid.cellWidth,
      cellWidth,
      columnsFromEnd: s.bellColumns,
      armed: this.marginBellArmed,
      typing: Date.now() - (this.lastKey || 0) < BELL_DEFAULTS.recentKeyMs,
      enabled: true,
    });

    this.marginBellArmed = step.armed;
    this.marginBellRemain = step.remainCols;

    if (!step.ring) return;

    /* 只有"声音开关 + 真在打字"才响（声音总开关关掉就别建音频上下文） */
    if (!soundKit || !s.sound) return;
    this.engine ||= soundKit.createEngine();
    this.engine.play("bell", { voice: s.voice, volume: s.volume / 100, pan: this.panNow() });
  }
};

class TnSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    const s = this.plugin.settings;
    containerEl.empty();

    const rows = [];
    const enabled = () => s.enabled;
    const row = (name, visible = enabled) => {
      const setting = new Setting(containerEl).setName(name);
      rows.push({ el: setting.settingEl, visible });
      return setting;
    };
    const syncRows = () => {
      for (const { el, visible } of rows) el.style.display = visible() ? "" : "none";
    };
    const change = (key, afterSave) => async (value) => {
      s[key] = value;
      syncRows();
      await this.plugin.saveSettings();
      if (afterSave) afterSave();
    };
    const toggle = (key, name, desc, visible, checked = !!s[key]) =>
      row(name, visible).setDesc(desc).addToggle(t => t.setValue(checked).onChange(change(key)));
    const slider = (key, name, desc, min, max, step, visible, afterSave) => {
      const value = Number.isFinite(s[key]) ? s[key] : DEFAULT_SETTINGS[key];
      row(name, visible).setDesc(desc).addSlider(sl => sl.setLimits(min, max, step)
        .setValue(Math.max(min, Math.min(max, value))).setDynamicTooltip().onChange(change(key, afterSave)));
    };
    const dropdown = (key, name, desc, options, value, visible, afterSave) =>
      row(name, visible).setDesc(desc).addDropdown(d => {
        for (const [id, label] of options) d.addOption(id, label);
        d.setValue(value).onChange(change(key, afterSave));
      });

    const always = () => true;
    row("基本设置", always).setHeading();
    toggle("enabled", "启用夜曲外观", "允许在已开启 Nocturne 的笔记里使用打字机。用右下角键盘图标切换当前笔记。", always);
    dropdown("paper", "纸张", "洋葱纸平滑，棉浆纸有纤维纹，羊皮纸带横纹。",
      [["onionskin", "洋葱纸"], ["cotton", "棉浆纸"], ["parchment", "羊皮纸"]], s.paper);
    toggle("roomBackdrop", "虚化房间背景", "在编辑区的纸页后显示墙面和桌面。关闭后使用素色背景。", enabled, s.roomBackdrop !== false);
    toggle("readingView", "阅读视图也铺纸", "将所选纸张也用于阅读视图。关闭后只在编辑时铺纸。");

    row("书写体验").setHeading();
    toggle("machine", "显示机头", "让机头跟随光标左右移动，并随按键敲击。");
    toggle("feed", "视口跟着光标", "打字时自动滚动到当前行。手动滚动后暂停，继续输入时恢复。");
    slider("anchor", "光标停靠位置", "自动滚动时，100 表示光标紧贴打字点。调小可让当前行停得更高。",
      40, 100, 5, () => s.enabled && s.feed, () => this.plugin.machineLayout());
    toggle("inkCursor", "墨团光标", "用墨块标出光标位置，墨块盖住的字会反白显示。");
    toggle("inkBreathe", "墨团呼吸", "让墨块时深时浅。关闭后墨块保持静止。", () => s.enabled && s.inkCursor);
    toggle("settle", "落字沉降", "新输入的字先浓后淡，逐渐恢复正文墨色。");

    row("光照").setHeading();
    const carriage = () => s.enabled && lightSourceOf(s.lightSource) === "carriage";
    const moonlight = () => s.enabled && lightSourceOf(s.lightSource) === "moonlight";
    dropdown("lightSource", "光照模式", "字头灯照亮打字处，台灯投下暖光，窗前月光投下冷色窗影。",
      [["carriage", "字头灯"], ["desk-lamp", "台灯"], ["moonlight", "窗前月光"]], lightSourceOf(s.lightSource), enabled, () => {
        this.plugin.m3dKey = null;
        this.plugin.machineLayout();
      });
    slider("lamp", "光照强度", "调整纸面上的光照亮度，设为 0 可关灯。", 0, 100, 5);
    toggle("lampFollowsHead", "关掉机头时字头灯也灭", "关闭联动后，即使隐藏机头，字头灯仍可照亮纸面。", carriage);
    slider("railOffset", "光池位置（上下）",
      `调整字头灯光斑的位置。数值越大，光斑越靠下。默认 ${DEFAULT_SETTINGS.railOffset}。`,
      RAIL_OFFSET_LIMITS.min, RAIL_OFFSET_LIMITS.max, RAIL_OFFSET_LIMITS.step, carriage);
    slider("windowScale", "窗格大小", "调整月光在纸上投出的窗格大小。", 10, 150, 1, moonlight);
    slider("windowX", "窗格水平位置", "调整窗影中心的位置。0 在纸张左边，100 在右边。", 0, 100, 1, moonlight);
    slider("windowY", "窗格垂直位置", "调整窗影中心的位置。0 在纸张顶部，100 在底部。", 0, 100, 1, moonlight);

    slider("dust", "光束里的浮尘", "调整打字或滚动时出现的浮尘密度。静止时浮尘会淡去，设为 0 可关闭。", 0, 100, 5);
    slider("cursorGlow", "光标微光", "调整光标周围的光晕亮度，设为 0 可关闭。", 0, 100, 5);

    row("声音").setHeading();
    const sound = () => s.enabled && s.sound;
    toggle("sound", "打字声", "开启按键、送纸和行尾铃的声音。可在下方单独调整送纸声和铃声。");
    dropdown("voice", "机身音色", "选择打字机的声音风格。",
      [["standard", "标准"], ["portable", "便携"], ["electric", "电动"], ["whisper", "低语"]], s.voice, sound);
    slider("volume", "音量", "同时调整按键、送纸和行尾铃的音量。", 0, 100, 5, sound);
    toggle("feedSound", "送纸声", "每次换行时播放送纸声，包括自动折行。", sound);
    toggle("scrollSound", "滚轮自由滑动也响", "手动滚动时，每过一行播放一次滚筒声。", () => sound() && s.feedSound);
    toggle("marginBell", "行尾小铃", "输入到靠近行尾时，响一声铃提醒换行。", sound);
    slider("bellColumns", "提前几个字敲铃", "设置距行尾还剩几个字时敲铃。数值越大，提醒越早。", 2, 20, 1, () => sound() && s.marginBell);
    syncRows();

  }
}

// 供测试直接调用（不会在 Obsidian 里被用到）
module.exports.anchorY = anchorY;
module.exports.feedDelta = feedDelta;
module.exports.shouldRelease = shouldRelease;
module.exports.machineY = machineY;
module.exports.headXOf = headXOf;
module.exports.headCenterOf = headCenterOf;
module.exports.advanceAt = advanceAt;
module.exports.bellStep = bellStep;
module.exports.BELL_DEFAULTS = BELL_DEFAULTS;
module.exports.feedStep = feedStep;
module.exports.contentYOf = contentYOf;
module.exports.FEED_DEFAULTS = FEED_DEFAULTS;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
module.exports.glowIsMoving = glowIsMoving;
module.exports.GLOW_ACTIVE_MS = GLOW_ACTIVE_MS;
module.exports.layoutVars = layoutVars;
module.exports.applyLayoutVarsTo = applyLayoutVarsTo;
module.exports.stepImpact = stepImpact;
module.exports.stepSway = stepSway;
module.exports.isCarriageReturn = isCarriageReturn;
module.exports.SWAY = SWAY;
module.exports.ESCAPEMENT = ESCAPEMENT;
module.exports.CARRIAGE_RETURN = CARRIAGE_RETURN;
module.exports.freshRanges = freshRanges;
module.exports.SETTLE_MS = SETTLE_MS;
module.exports.LIGHT_SOURCES = LIGHT_SOURCES;
module.exports.lightSourceOf = lightSourceOf;
