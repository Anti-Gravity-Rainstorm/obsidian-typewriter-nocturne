/* 落字沉降 —— 用 **canvas 覆盖式**绘制，逐字移植自原项目 `lib/nocturne/typewriter/ink-layer.ts`
   ==================================================================
   原作的核心只有 20 行（ink-layer.ts 的 render 末尾）：

     const k = (1 - smooth((now - strike.at) / SETTLE_MS)) * style.impression;
     const scale = 1 + 0.07 * k;
     c.translate(cx, cy); c.scale(scale, scale); c.translate(-cx, -cy);
     c.fillStyle = color;
     c.shadowColor = color;
     c.shadowBlur = 2.4 * k * pixelRatio;
     c.globalAlpha = Math.min(1, k);
     c.fillText(strike.char, x, baseline);
     c.shadowBlur = 0;
     c.globalAlpha = 0.55 * k;
     c.fillText(strike.char, x + 0.35, baseline + 0.25);

   【为什么必须这个做法，而不是 CSS 改原字】
   原作的注释写得很清楚：这个方法画在"xterm.js 已经渲染好的字形上面"
   （"Drawn into a 2D canvas over the sheet, exactly on top of the glyph xterm.js rendered"）。
   因为是**覆盖**，所以：
     · 放大 7% 不影响任何布局（底下那个字没动，只是上面多盖了一个略大的）
     · 阴影只属于这一笔，不会改字的前进宽度
     · 叠印的错位是像素级的，不会引起重排

   我们之前用 CSS 改**原字**（text-shadow + -webkit-text-stroke），只能近似：
   任何 transform:scale / font-weight 都会改字前进宽度 → 每敲一个字整行抖一下
   （这条在七轮踩过）。所以那套本来就不是原作手法，只是"在限制下的近似"。

   现在有了独立 canvas 层，可以直接照抄原作：
     · 底下那个字原样保留（不碰 CM6 的 DOM）
     · 上面画一个 k 从 1 衰减到 0 的"重墨版"
   k=0 时什么都不画，纸上就是普通文字。
*/

const SETTLE_MS = 420;

/** smoothstep —— 照 ink-layer.ts 的 smooth() */
function settleSmooth(t) {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

/**
 * 落字层。用法：
 *   const layer = createInkLayer(canvas);
 *   layer.resize(w, h, dpr);
 *   layer.add({ char, x, baseline, cx, cy, color, bold, width }, now);
 *   layer.render(now, impression);   // 每帧；返回是否还有未落定的
 *   layer.reset();
 *
 * 坐标全部用**画布局部坐标**（相对 view-content 左上角），调用方负责换算。
 */
function createInkLayer(canvas) {
  let ctx = canvas.getContext("2d");
  let width = 0, height = 0, dpr = 1;
  /** 正在落定的字（最多 64 个，照原作的容量） */
  let strikes = [];
  let drawn = false;

  function resize(w, h, pixelRatio) {
    width = w;
    height = h;
    dpr = pixelRatio || 1;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    drawn = false;
  }

  /** 记下一笔。now 用 performance.now()（毫秒）。 */
  function add(strike, now) {
    strikes.push({ ...strike, at: now });
    /* 照原作：超过 64 个就丢最老的。防止长时间不断打字时数组无限增长。 */
    if (strikes.length > 64) strikes.shift();
  }

  function reset() {
    strikes = [];
    if (drawn) {
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      drawn = false;
    }
  }

  function active() {
    return strikes.length > 0;
  }

  /**
   * 画所有还在落定的字。照 ink-layer.ts::render，逐行对应。
   * @param {number} now          performance.now()
   * @param {number} impression   强度 0..1（0 = 关掉）
   * @returns {boolean}           是否还有未落定的（调用方据此决定要不要继续 rAF）
   */
  function render(now, impression, locate, clip) {
    const c = ctx;
    /* 先把过期的剔掉（原作同一句：filter 掉 now - at >= SETTLE_MS 的） */
    strikes = strikes.filter((s) => now - s.at < SETTLE_MS);
    if (!c || (!drawn && strikes.length === 0)) {
      return strikes.length > 0;
    }

    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, width, height);
    drawn = false;

    if (!(impression > 0)) return strikes.length > 0;

    c.save();
    if (clip) {
      c.beginPath();
      c.rect(clip.x, clip.y, clip.w, clip.h);
      c.clip();
    }
    for (const strike of strikes) {
      const s = locate ? locate(strike) : strike;
      if (!s) continue;
      /* k 从 1 线性衰减到 0，经 smoothstep 变成缓动 —— 原作同一句 */
      const k = (1 - settleSmooth((now - s.at) / SETTLE_MS)) * impression;
      if (k <= 0.001) continue;
      if (s.baseline < -40 || s.baseline > height + 40) continue;

      const scale = 1 + 0.07 * k;      // 放大 7%（覆盖式，不影响布局）
      c.save();
      c.translate(s.cx, s.cy);
      c.scale(scale, scale);
      c.translate(-s.cx, -s.cy);

      if (s.font) c.font = s.font;
      c.textBaseline = "alphabetic";
      c.fillStyle = s.color;
      c.shadowColor = s.color;
      /* shadowBlur 也要乘 dpr，否则高分屏上晕不开（原作同一句） */
      c.shadowBlur = 2.4 * k * dpr;
      c.globalAlpha = Math.min(1, k);
      c.fillText(s.char, s.x, s.baseline);

      /* 叠印：偏 +0.35/+0.25 再画一遍，透明度 0.55k —— 那一"点"错位
         就是原作里"墨还没干、微微洇开"的感觉。 */
      c.shadowBlur = 0;
      c.globalAlpha = 0.55 * k;
      c.fillText(s.char, s.x + 0.35, s.baseline + 0.25);
      c.restore();

      drawn = true;
    }
    c.restore();
    return strikes.length > 0;
  }

  function map(changes) {
    if (!strikes.length) return;
    const retained = [];
    changes.iterGaps((before, after, length) => {
      for (const s of strikes) {
        if (before <= s.from && s.to <= before + length) {
          const delta = after - before;
          retained.push({ ...s, from: s.from + delta, to: s.to + delta });
        }
      }
    });
    strikes = retained.sort((a, b) => a.at - b.at);
  }
  return { resize, add, render, reset, active, map, get count() { return strikes.length; } };
}

/* 每个 EditorView 独占画布。update 只处理文档位置；rAF 在 CM 写完 DOM 后
   读取这个字符的实际文本节点，不在折行处拼接两个光标的坐标。 */
function createSettleView(view, plugin) {
  const win = view.dom.ownerDocument.defaultView;
  let canvas, layer, raf = 0, w = 0, h = 0, dpr = 0;
  const enabled = () => plugin.settings?.enabled && plugin.settings.settle;
  function step() {
    raf = 0;
    if (!enabled() || !view.dom.isConnected) { layer.reset(); return; }
    const box = canvas.getBoundingClientRect(), sc = view.scrollDOM.getBoundingClientRect();
    const ratio = Math.min(2, win.devicePixelRatio || 1);
    if (w !== box.width || h !== box.height || dpr !== ratio) {
      w = box.width; h = box.height; dpr = ratio;
      layer.resize(w, h, dpr);
    }
    const left = Math.max(sc.left, box.left, 0), top = Math.max(sc.top, box.top, 0);
    const right = Math.min(sc.right, box.right, win.innerWidth), bottom = Math.min(sc.bottom, box.bottom, win.innerHeight);
    const clip = { x: left - box.left, y: top - box.top, w: Math.max(0,right-left), h: Math.max(0,bottom-top) };
    const visible = view.visibleRanges, styles = new Map();
    const locate = s => {
      if (!visible.some(r => r.from <= s.from && s.to <= r.to)) return null;
      const {node, offset} = view.domAtPos(s.from, 1);
      if (node.nodeType !== 3 || node.data.slice(offset, offset + s.char.length) !== s.char) return null;
      const range = node.ownerDocument.createRange();
      range.setStart(node, offset); range.setEnd(node, offset + s.char.length);
      const r = range.getBoundingClientRect();
      if (!r.width || !r.height || r.right <= left || r.left >= right || r.bottom <= top || r.top >= bottom) return null;
      const el = node.parentElement;
      if (!styles.has(el)) styles.set(el, win.getComputedStyle(el));
      const fs = styles.get(el);
      if (fs.visibility !== 'visible' || fs.opacity === '0') return null;
      const baseline = r.bottom - box.top - r.height * 0.18;
      return { ...s, x: r.left-box.left, baseline, cx: (r.left+r.right)/2-box.left,
        cy: baseline-r.height*0.35, color: fs.color, font: `${fs.fontStyle} ${fs.fontWeight} ${fs.fontSize} ${fs.fontFamily}` };
    };
    try {
      if (layer.render(win.performance.now(), 1, locate, clip)) raf = win.requestAnimationFrame(step);
    } catch (e) { plugin._settleError = e.message; layer.reset(); }
  }
  return {
    get layer() { return layer; },
    update(u) {
      if (!u.docChanged) return;
      if (!enabled()) { layer?.reset(); return; }
      layer?.map(u.changes);
      const now = win.performance.now();
      u.changes.iterChanges((_a, _b, from, to, inserted) => {
        if (to - from > 40) return;
        for (const char of inserted.toString()) {
          const start = from; from += char.length;
          if (/\s/u.test(char)) continue;
          if (!canvas) {
            canvas = view.dom.ownerDocument.createElement('canvas');
            canvas.className = 'tn-settle-layer';
            canvas.setAttribute('aria-hidden', 'true');
            view.dom.appendChild(canvas);
            layer = createInkLayer(canvas);
          }
          layer.add({ char, from: start, to: from }, now);
        }
      });
      if (layer && !raf && layer.active()) raf = win.requestAnimationFrame(step);
    },
    destroy() {
      win.cancelAnimationFrame(raf);
      canvas?.remove();
    },
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports.createSettleView = createSettleView;
  module.exports.createInkLayer = createInkLayer;
  module.exports.SETTLE_MS = SETTLE_MS;
  module.exports.settleSmooth = settleSmooth;
}