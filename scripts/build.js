// 将插件模块内联到 main.js，并把房间背景写入 styles.css。
// 为什么：Obsidian 的插件加载器不保证能解析相对路径的 require('./x.js')，
// 那样会让模块静默缺失（声音没了、纸纹退回纯色），所以打包成单文件最稳。
//
// 用法：npm run build（产物写入 dist/）
const fs = require("fs");
const path = require("path");
const { Script } = require("node:vm");

const root = path.resolve(__dirname, "..");
const sourceDir = path.join(root, "src");
const outputDir = path.join(root, "dist");
const readText = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const read = (name) => readText(path.join(sourceDir, name));
const manifest = JSON.parse(readText(path.join(root, "manifest.json")));
const packageVersion = JSON.parse(readText(path.join(root, "package.json"))).version;
if (!/^\d+\.\d+\.\d+$/.test(manifest.version) || manifest.version !== packageVersion) {
  throw new Error("manifest.json 和 package.json 必须使用相同的 x.y.z 版本");
}

const src = read("main.src.js");
const paper = read("paper.js");
const sound = read("sound.js");
const glow = read("glow.js");
const ink = read("ink.js");
const selection = read("selection.js");
const machine = read("machine.js");
const three = read("three.cjs");

/** 只生成 IIFE 表达式（用于 a = <iife> 这种赋值位置） */
function iife(code) {
  // 注意：不能缩进被内联的源码 —— three.cjs 里有多行字符串，加缩进会改内容
  return "(() => {\nconst module = { exports: {} };\nconst exports = module.exports;\n"
    + code + "\nreturn module.exports;\n})()";
}

/** 把一个 CommonJS 模块包成 const NAME = <iife> */
function inline(name, code) {
  return `const ${name} = ` + iife(code) + ";";
}

let out = src;

/** 用标记定位，比正则稳（源码里有中文注释和换行差异） */
function replaceBlock(code, marker, replacement) {
  const start = code.indexOf(marker);
  if (start < 0) throw new Error("找不到标记：" + marker);
  const tryIndex = code.indexOf("} catch (e) {", start);
  if (tryIndex < 0) throw new Error("找不到 catch：" + marker);
  const end = code.indexOf("\n}", tryIndex) + 2; // 到 catch 块的收尾
  return code.slice(0, start) + replacement + code.slice(end + 1);
}

out = replaceBlock(out, "let paperKit = null;", inline("paperKit", paper) + "\n");
out = replaceBlock(out, "let soundKit = null;", inline("soundKit", sound) + "\n");
out = replaceBlock(out, "let glowKit = null;", inline("glowKit", glow) + "\n");
out = replaceBlock(out, "let inkKit = null;", inline("inkKit", ink) + "\n");
out = replaceBlock(out, "let selectionKit = null;", inline("selectionKit", selection) + "\n");

// three.js 与 3D 机头：直接替换占位标识符
// 必须用函数形式：字符串替换里 $&、$' 等会被当作模式展开，
// three.cjs 里正好有 + '$' 这种代码，会被吃成 + '
out = out.replace("THREE_INLINE", () => iife(three));
out = out.replace("MACHINE_INLINE", () => iife(machine));

const hostModules = new Set(["obsidian", "@codemirror/state", "@codemirror/view"]);
for (const [, , moduleName] of out.matchAll(/\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g)) {
  if (!hostModules.has(moduleName)) throw new Error("运行包仍依赖外部模块：" + moduleName);
}

// Embed the offline room plates so the installed stylesheet needs no resource paths.
const css = read("styles.css");
const roomStart = "/* ROOM_PLATES_BEGIN */";
const roomEnd = "/* ROOM_PLATES_END */";
const start = css.indexOf(roomStart);
const end = css.indexOf(roomEnd);
if (start < 0 || end <= start) throw new Error("房间样式标记缺失");
const roomRule = (mode) => `.tn-room[data-tn-room-light="${mode}"] .markdown-source-view.mod-cm6`;
const paletteRules = (prefix) => ["carriage", "desk-lamp", "moonlight"].map((mode) => {
  const image = fs.readFileSync(path.join(root, "assets", `room-${prefix}${mode}.webp`));
  if (image.toString("ascii", 0, 4) !== "RIFF" || image.toString("ascii", 8, 12) !== "WEBP") {
    throw new Error(`无效的房间图像：${mode}`);
  }
  const selectors = mode === "carriage" ? roomRule("off") + ",\n" + roomRule(mode) : roomRule(mode);
  return `${selectors} { --tn-room-${prefix ? "light" : "dark"}-image: url("data:image/webp;base64,${image.toString("base64")}"); }`;
});
// Store each image only once; theme selection lives alongside the other room styles.
const plates = [...paletteRules(""), ...paletteRules("light-")].join("\n");
const roomCSS = css.slice(0, start + roomStart.length) + "\n" + plates + "\n" + css.slice(end);
const notices = ["LICENSE", "THIRD-PARTY-NOTICES.txt"]
  .map((name) => readText(path.join(root, name)).trim())
  .join("\n\n");
const bundle = "/*!\n" + notices + "\n*/\n" + out;
new Script(bundle, { filename: "main.js" });

fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(path.join(outputDir, "main.js"), bundle, "utf8");
fs.writeFileSync(path.join(outputDir, "styles.css"), roomCSS, "utf8");
fs.writeFileSync(path.join(outputDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log("Built " + manifest.id + " " + manifest.version + " in dist/");
