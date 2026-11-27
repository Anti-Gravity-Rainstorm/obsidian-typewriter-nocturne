# Typewriter Nocturne for Obsidian

[English](README.md) | 简体中文

Typewriter Nocturne for Obsidian 为 Markdown 编辑器加上纸张纹理、墨团光标、可调灯光，以及一台会移动、会发声的打字机。这是由 Anti-Gravity-Rainstorm 独立维护的 Obsidian 移植版，基于 [Chaosnap 的 Typewriter Nocturne](https://github.com/Chaosnap/Typewriter-Nocturne)。

插件面向 Obsidian 桌面版 1.15.1 及以上。房间背景跟随 Obsidian 的浅色或深色外观。渲染与声音合成都本地运行，插件偏好保存在库内。

## 手动安装

1. 从[最新 Release](https://github.com/Anti-Gravity-Rainstorm/obsidian-typewriter-nocturne/releases/latest) 下载 `main.js`、`manifest.json` 和 `styles.css`，或从源码自行构建。
2. 把这三个文件放进库内的 `.obsidian/plugins/typewriter-nocturne/`。
3. 重新加载 Obsidian，在 **设置 → 第三方插件** 中启用 **Typewriter Nocturne**。

## 使用

打开一篇 Markdown 笔记，点击右下角状态栏的键盘图标，即可为当前笔记开关夜曲效果。开关会把布尔属性 `nocturne` 写入笔记，设为 `true` 即启用。

右键点击键盘图标打开插件设置，可以挑选纸张与光源、调整音效、控制字头与阅读视图。设置中的全局外观开关会暂停所有笔记的夜曲效果，同时保留每篇笔记自己的设置。

## 从源码构建

在仓库根目录运行 `npm run build`。构建依赖 Node.js 以及随仓库提供的源码与资源，产物为 `dist/` 下的 `main.js`、`manifest.json` 和 `styles.css`。

## 开发说明

本项目的代码在 AI 编码辅助下完成，并由人工维护者审查、测试与维护。关于插件行为的反馈与代码来源无关，都欢迎提出。

## 致谢与许可

纸张、灯光、打字机与音效的实现来自 Chaosnap 的 Typewriter Nocturne，后者衍生自 Vercel 的 Hyper。Obsidian 移植版增加了按笔记启用、CodeMirror 编辑器集成以及状态栏控件。渲染器内置 three.js r160（含 Earcut）。[MIT 许可](LICENSE) · [第三方声明](THIRD-PARTY-NOTICES.txt)
