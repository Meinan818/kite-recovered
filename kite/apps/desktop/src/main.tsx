import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { applyTheme, savedTheme } from "./theme.ts";
import { setVirtual } from "./clock.ts";
import "./style.css";
// 录屏模式：时钟从 0 开始，由 playwright 逐帧调用 window.kiteSetT(t) 推进
if (new URLSearchParams(location.search).has("rec")) setVirtual(0);
// 主题：?theme=light|dark 优先；演示模式默认深色；平时用上次记住的
const q = new URLSearchParams(location.search), qt = q.get("theme");
applyTheme(qt === "light" || qt === "dark" ? qt : q.has("demo") ? "dark" : savedTheme());
createRoot(document.getElementById("root")!).render(<App />);
