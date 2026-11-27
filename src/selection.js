/* 选区墨迹层：移植原项目 lib/nocturne/typewriter/selection-layer.ts。
   CM6 仍然掌管 selection、复制和输入；这一层只在上面绘制 wash 与逐字溶解。
   坐标使用 view-content 局部像素，适配 CodeMirror 的真实换行与滚动。 */

const DISSOLVE_MS = 680;
const STAGGER_MS = 7;
const MAX_STAGGER_MS = 320;
const MAX_ANIMATED = 900;
const MAX_BLURRED = 260;

function ease(t) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

function cellKey(cell) {
  /* 几何会因滚动、字体加载和窗口缩放改变，不能进身份键。
     选区身份是文档位置 + 字符；否则每次重排都会被误判成新字，
     680ms 溶解会在滚动时重新播放。 */
  return `${cell.pos}:${cell.char}`;
}

function roundedRect(c, x, y, w, h, r) {
  if (typeof c.roundRect === "function") {
    c.roundRect(x, y, w, h, r);
    return;
  }
  const radius = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  c.moveTo(x + radius, y);
  c.arcTo(x + w, y, x + w, y + h, radius);
  c.arcTo(x + w, y + h, x, y + h, radius);
  c.arcTo(x, y + h, x, y, radius);
  c.arcTo(x, y, x + w, y, radius);
  c.closePath();
}

function createSelectionLayer(canvas) {
  const context = canvas.getContext("2d");
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let cells = [];
  let selected = new Set();
  let animated = [];
  let drawnKey = "";

  function resize(w, h, dpr) {
    width = Math.max(1, w);
    height = Math.max(1, h);
    pixelRatio = Math.max(1, dpr || 1);
    canvas.width = Math.max(1, Math.round(width * pixelRatio));
    canvas.height = Math.max(1, Math.round(height * pixelRatio));
    drawnKey = "";
  }

  function set(nextCells, now, animate) {
    const next = new Set(nextCells.map(cellKey));
    const fresh = animate && nextCells.length <= MAX_ANIMATED
      ? nextCells.filter((cell) => !selected.has(cellKey(cell)))
      : [];
    animated = animated.filter((cell) => next.has(cellKey(cell)));
    for (let i = 0; i < fresh.length; i++) {
      animated.push({ ...fresh[i], start: now + Math.min(MAX_STAGGER_MS, i * STAGGER_MS) });
    }
    cells = nextCells;
    selected = next;
    drawnKey = "";
  }

  function clear() {
    cells = [];
    selected = new Set();
    animated = [];
    if (context) {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
    }
    drawnKey = "";
  }

  function drawWash(c, style) {
    const runs = new Map();
    for (const cell of cells) {
      const row = Math.round(cell.y * 2) / 2;
      const run = runs.get(row);
      const left = cell.x;
      const right = cell.x + cell.width;
      runs.set(row, run
        ? { left: Math.min(run.left, left), right: Math.max(run.right, right), height: Math.max(run.height, cell.height) }
        : { left, right, height: cell.height });
    }
    c.save();
    c.fillStyle = style.wash;
    c.shadowColor = style.wash;
    c.shadowBlur = 6;
    for (const [top, run] of runs) {
      if (top < -run.height || top > height) continue;
      const inset = run.height * 0.12;
      c.beginPath();
      roundedRect(c, run.left - 2, top + inset, run.right - run.left + 4, run.height - inset * 2, run.height * 0.35);
      c.fill();
    }
    c.restore();
  }

  function drawDissolve(c, now, style) {
    const blur = animated.length <= MAX_BLURRED;
    for (const cell of animated) {
      const t = (now - cell.start) / DISSOLVE_MS;
      if (t < 0 || t >= 1 || cell.y < -cell.height || cell.y > height) continue;
      const spread = t < 0.5 ? ease(t / 0.5) : 1 - ease((t - 0.5) / 0.5);
      const cover = t < 0.3 ? ease(t / 0.3) : 1 - ease((t - 0.7) / 0.3);
      c.save();
      c.globalAlpha = Math.max(0, cover);
      c.fillStyle = style.paper;
      c.fillRect(cell.x - 1, cell.y, cell.width + 2, cell.height);
      c.globalAlpha = 1 - spread * 0.85;
      c.fillStyle = cell.color || style.ink;
      if (blur) {
        c.shadowColor = cell.color || style.ink;
        c.shadowBlur = spread * 5;
      }
      const cx = cell.x + cell.width / 2;
      const cy = cell.y + cell.height / 2;
      c.translate(cx, cy);
      c.scale(1 + spread * 0.18, 1 + spread * 0.18);
      c.translate(-cx, -cy);
      c.font = cell.font || style.font;
      c.textBaseline = "alphabetic";
      c.fillText(cell.char, cell.x, cell.baseline);
      c.restore();
      c.shadowBlur = 0;
      c.globalAlpha = spread * 0.55;
      c.fillStyle = cell.color || style.ink;
      for (let i = 0; i < 3; i++) {
        const angle = ((cell.pos * 7 + i * 120) % 360) * Math.PI / 180;
        const distance = spread * cell.height * (0.45 + i * 0.18);
        c.beginPath();
        c.arc(cx + Math.cos(angle) * distance, cy + Math.sin(angle) * distance, 0.9 + i * 0.25, 0, Math.PI * 2);
        c.fill();
      }
    }
    c.globalAlpha = 1;
  }

  function render(now, style) {
    animated = animated.filter((cell) => now - cell.start < DISSOLVE_MS);
    const animating = animated.length > 0;
    if (!context) return animating;
    const key = `${style.enabled}:${style.wash}:${style.paper}:${cells.length}`;
    if (!animating && key === drawnKey) return false;
    drawnKey = animating ? "" : key;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, width, height);
    if (!style.enabled || !cells.length) return animating;
    drawWash(context, style);
    if (animating) drawDissolve(context, now, style);
    return animating;
  }

  return { resize, set, clear, render, stopAnimation() { animated = []; drawnKey = ""; }, get count() { return cells.length; }, get animatedCount() { return animated.length; } };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports.createSelectionLayer = createSelectionLayer;
  module.exports.DISSOLVE_MS = DISSOLVE_MS;
  module.exports.STAGGER_MS = STAGGER_MS;
  module.exports.MAX_ANIMATED = MAX_ANIMATED;
}
