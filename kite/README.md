# Kite

自建的编码 Agent：内核（`packages/*`）+ 命令行（`apps/cli`）+ 桌面版（`apps/desktop` 界面、`apps/electron` 壳）。上手见 [GETTING_STARTED.md](GETTING_STARTED.md)，结构见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 许可证

Copyright (C) 2026 Kite contributors / Meinan818

Kite 以 **GNU General Public License v3.0（GPL-3.0-only）** 开源，全文见 [LICENSE](LICENSE)。你可以自由使用、修改和再分发；分发修改版或二进制时须以同一许可证提供完整源码。

之所以是 GPL-3.0-only 而不是 “or later”：Kite 含有从 Obsidian Prism 移植的代码，而 Prism 本身是 GPL-3.0-only。

### 第三方组件

| 组件 | 作者 | 许可证 | 说明 |
| --- | --- | --- | --- |
| [Obsidian Prism](https://github.com/RMvdesi/obsidian-prism) | RMvdesi | GPL-3.0-only | 打字雾 / 雪尘层与霜色滤镜参数，改动文件头注明“已修改 + 日期” |
| [Seasonal Touches](https://github.com/YttriumWillow/agent-seasonal-animation) | YttriumWillow | MIT | 季节感氛围（飘雪、雪脊、框内霜） |
| [OpenAI Codex](https://github.com/openai/codex) | OpenAI | Apache-2.0 | 计划后续接入，当前版本未包含 |

完整声明见 [NOTICE](NOTICE)；各组件原始许可文件在 `apps/desktop/src/vendor/`，安装包里在 `resources/licenses/`（LICENSE、NOTICE、`obsidian-prism/`、`seasonal-touches/`）。

Kite 不是 Obsidian Prism 的官方版本，也未获 Obsidian Prism 或 RMvdesi 背书。
