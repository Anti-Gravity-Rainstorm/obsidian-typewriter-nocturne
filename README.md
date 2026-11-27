# Typewriter Nocturne for Obsidian

Typewriter Nocturne for Obsidian brings textured paper, an ink cursor, adjustable lighting, and a moving, sounding typewriter to the Markdown editor. This is an independently maintained Obsidian adaptation by Anti-Gravity-Rainstorm, based on [Typewriter Nocturne by Chaosnap](https://github.com/Chaosnap/Typewriter-Nocturne).

The plugin targets Obsidian desktop 1.15.1 or later. The room background follows Obsidian's light or dark appearance. Rendering and sound synthesis run locally, and plugin preferences are stored in the vault.

## Install manually

1. Get `main.js`, `manifest.json`, and `styles.css` from the GitHub release you want to install, or build them from source.
2. Put the three files in `.obsidian/plugins/typewriter-nocturne/` inside your vault.
3. Reload Obsidian and enable **Typewriter Nocturne** under **Settings → Community plugins**.

## Use

Open a Markdown note and click the keyboard icon in the bottom-right status bar to toggle Nocturne for that note. The toggle saves the Boolean `nocturne` property in the note. Set it to `true` to enable the effect.

Right-click the keyboard icon to open Nocturne settings. Choose a paper and light source, adjust sounds, and control the typehead and reading view there. The **启用夜曲外观** switch pauses Nocturne globally and preserves each note's preference. The settings interface is currently in Chinese.

### 中文速查

先在第三方插件中启用 Typewriter Nocturne，再打开 Markdown 笔记。左键点击右下角键盘图标可切换当前笔记的 `nocturne` 属性，右键打开插件设置。未开启属性的笔记使用原有外观。

## Build from source

Run `npm run build` from the repository root. The build uses Node.js and the bundled source and assets. It produces `main.js`, `manifest.json`, and `styles.css` in `dist/`.

## Credits and license

The paper, lighting, typewriter, and sound implementation draws on Chaosnap's Typewriter Nocturne, which derives from Hyper by Vercel. The Obsidian adaptation adds per-note activation, CodeMirror editor integration, and controls in the status bar. The renderer bundles three.js r160, including Earcut. [MIT license](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.txt)
