/**
 * 临时适配：桌面端（apps/desktop）还是“网页里画一个窗口”的样子——窗口外留边、标题栏不能拖、
 * 窗口按钮只是外观。在桌面端按 README“待桌面端配合”改好之前，壳在加载后注入这段样式兜底，
 * 并在 preload 里把那三个外观按钮接到真窗口上。桌面端改好后删掉本文件和 preload 里的 wireFakeButtons。
 * KITE_NO_SHIM=1 可关掉，方便桌面端自测。
 */
export function shimCss(platform: string, perf = false): string {
  const mac = platform === "darwin";
  return `
/* —— Kite Electron 壳临时注入（见 apps/electron/README.md）—— */
html.kite-electron .win { inset: 0 !important; border-radius: 0 !important; }
html.kite-electron .title { -webkit-app-region: drag; }
html.kite-electron .title button, html.kite-electron .title .ib, html.kite-electron .title input,
html.kite-electron .title a, html.kite-electron .title .crumb, html.kite-electron .title .status { -webkit-app-region: no-drag; }
html.kite-electron .side .brand { -webkit-app-region: drag; }
html.kite-electron .side .brand button { -webkit-app-region: no-drag; }
/* 毛玻璃生效时让系统材质透出来 */
html.kite-mat-acrylic, html.kite-mat-acrylic body, html.kite-mat-acrylic #root,
html.kite-mat-mica, html.kite-mat-mica body, html.kite-mat-mica #root { background: transparent !important; }
html.kite-mat-acrylic .aura, html.kite-mat-acrylic .grain, html.kite-mat-mica .aura, html.kite-mat-mica .grain { display: none !important; }
${perf ? `
/* —— 流畅模式：去掉最贵的透明/模糊合成，保留布局与配色 —— */
html.kite-perf .aura, html.kite-perf .grain, html.kite-perf #bandw { display: none !important; }
html.kite-perf *, html.kite-perf *::before, html.kite-perf *::after {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
html.kite-perf .win, html.kite-perf .side, html.kite-perf .dock, html.kite-perf .pop,
html.kite-perf .mpop, html.kite-perf .setup, html.kite-perf .palette, html.kite-perf .menu {
  box-shadow: none !important;
}
` : ""}
${mac ? `
/* mac：用系统红绿灯，藏掉外观按钮，左栏顶部给红绿灯让位 */
html.kite-electron .title > span.ib { display: none !important; }
html.kite-electron .side .brand { padding-left: 72px !important; }
` : ""}`;
}
