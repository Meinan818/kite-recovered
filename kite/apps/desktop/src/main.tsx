import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { applyTheme, savedTheme } from "./theme.ts";
import { setVirtual } from "./clock.ts";
import "./style.css";
import { installBeat } from "./beat.ts";
import { waitEarlyOpen, type EarlyOpen } from "./early.ts";
// 录屏模式：时钟从 0 开始，由 playwright 逐帧调用 window.kiteSetT(t) 推进
if (new URLSearchParams(location.search).has("rec")) setVirtual(0);
// 主题：?theme=light|dark 优先；演示模式默认深色；平时用上次记住的
const q = new URLSearchParams(location.search), qt = q.get("theme");
applyTheme(qt === "light" || qt === "dark" ? qt : q.has("demo") ? "dark" : savedTheme());
// 所有一格一格跳的动画对齐到同一个 125ms 节拍（beat.ts）：同一帧里一起变，少画很多帧
installBeat();
// 地址栏 ?session= 打开会话：抢跑的打开请求回来前先不渲染（最多 200ms），首帧直接是会话，不先画一遍空壳
void waitEarlyOpen(window as { __kiteOpen?: EarlyOpen }, 200).then(() => createRoot(document.getElementById("root")!).render(<App />));
