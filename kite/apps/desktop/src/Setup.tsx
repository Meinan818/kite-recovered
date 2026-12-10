/**
 * 模型服务设置：预设（DeepSeek/OpenAI/Anthropic/OpenRouter/自定义中转站）填 key 后
 * 拉模型列表勾选保存；已配置的服务可新增、编辑、删除、改默认模型、逐个测试连接。
 * key 由主进程 safeStorage 加密保存；拉列表也走主进程 IPC，key 不回显、不进日志。
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Icon, Rim, Sheen } from "./ui.tsx";
import { THEME } from "./theme.ts";

interface ProviderStatus {
  id: string; hasKey: boolean; models: string[]; stored: boolean;
  preset?: string; kind: string; baseUrl?: string; isDefault: boolean; defaultModel?: string;
}
interface SetupStatus {
  needsSetup: boolean;
  providers: ProviderStatus[];
  canStoreSecrets: boolean;
  default?: string;
  error?: string;
}
interface SaveKeyInput {
  provider?: string; preset?: string; kind?: string; baseUrl?: string;
  models?: string[]; key: string; makeDefault?: boolean; defaultModel?: string; reopenSetup?: boolean;
}
type MutResult = { ok: true; reloaded: boolean; warning?: string } | { ok: false; error: string };
interface KiteBridge {
  info(): Promise<{ cwd: string }>;
  pickFolder(): Promise<string | null>;
  /** 已发现的技能（主进程扫 .kite/skills）；旧版主进程没有这个方法 */
  skills?(cwd?: string): Promise<{ ok: true; skills: { name: string; description?: string; path?: string }[] } | { ok: false; error: string }>;
  window?: { minimize(): void; toggleMaximize(): void; close(): void };
  setup: {
    status(): Promise<SetupStatus>;
    saveApiKey(input: SaveKeyInput): Promise<({ ok: true; provider: string; model: string } & MutResult) | { ok: false; error: string }>;
    fetchModels(input: { provider?: string; preset?: string; kind?: string; baseUrl?: string; key?: string }):
      Promise<{ ok: true; models: string[]; elapsedMs: number; url: string } | { ok: false; error: string; code?: string }>;
    updateProvider(input: { provider: string; preset?: string; kind?: string; baseUrl?: string; models?: string[]; makeDefault?: boolean; defaultModel?: string }):
      Promise<({ ok: true; provider: string; model: string; default?: string } & MutResult) | { ok: false; error: string }>;
    removeProvider(provider: string): Promise<({ ok: true; provider: string; default?: string; warning: string } & MutResult) | { ok: false; error: string }>;
    setDefaultModel(provider: string, model: string): Promise<({ ok: true; default: string } & MutResult) | { ok: false; error: string }>;
  };
}
declare global {
  interface Window {
    kite?: KiteBridge;
  }
}

/** 预设：只自动填官方地址+接口类型，模型以拉取结果为准，不预置模型名清单冒充拉取 */
export const SETUP_PRESETS = [
  { id: "deepseek", label: "DeepSeek", kind: "openai-chat", baseUrl: "https://api.deepseek.com" },
  { id: "openai", label: "OpenAI", kind: "openai-chat", baseUrl: "https://api.openai.com/v1" },
  { id: "anthropic", label: "Anthropic (Claude)", kind: "anthropic", baseUrl: "https://api.anthropic.com" },
  { id: "openrouter", label: "OpenRouter", kind: "openai-chat", baseUrl: "https://openrouter.ai/api/v1" },
] as const;

const KIND_OPTIONS: [string, string][] = [
  ["openai-chat", "OpenAI Chat Completions"],
  ["openai-responses", "OpenAI Responses"],
  ["anthropic", "Anthropic Messages"],
];

const smallBtn: CSSProperties = {
  height: 28, padding: "0 10px", borderRadius: 7, background: "var(--s2)",
  color: "var(--t1)", fontSize: 12, flex: "none",
};
const row: CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" };

/** 设置 → 致谢与许可：第三方组件署名（Prism NOTICE 要求界面可见署名）。改这里要同步 NOTICE / README */
export const CREDITS: { name: string; by: string; license: string; url: string; note?: string }[] = [
  { name: "Obsidian Prism", by: "RMvdesi", license: "GPL-3.0", url: "https://github.com/RMvdesi/obsidian-prism" },
  { name: "Seasonal Touches", by: "YttriumWillow", license: "MIT", url: "https://github.com/YttriumWillow/agent-seasonal-animation" },
  { name: "OpenAI Codex", by: "OpenAI", license: "Apache-2.0", url: "https://github.com/openai/codex", note: "后续接入" },
];

/** 设置 → 外观：季节感氛围（输入框上方飘雪 / 雪脊 / 框内霜，vendor/seasonal-touches）。不传就不显示这一组 */
export interface AppearanceProps { seasonal: boolean; onSeasonal: (on: boolean) => void }
export function Setup({ onClose, appearance }: { onClose: () => void; appearance?: AppearanceProps }) {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [view, setView] = useState<"manage" | "form">("form");
  const [editing, setEditing] = useState<string | null>(null);
  const [presetId, setPresetId] = useState<string>("deepseek");
  const [provider, setProvider] = useState("deepseek");
  const [baseUrl, setBaseUrl] = useState<string>(SETUP_PRESETS[0].baseUrl);
  const [kind, setKind] = useState<string>(SETUP_PRESETS[0].kind);
  const [key, setKey] = useState("");
  const [fetched, setFetched] = useState<string[]>([]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [manual, setManual] = useState("");
  const [makeDefault, setMakeDefault] = useState(true);
  const [defaultModel, setDefaultModel] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [cwd, setCwd] = useState("");
  const [testMsg, setTestMsg] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [defaultPick, setDefaultPick] = useState<Record<string, string>>({});
  const firstLoad = useRef(true);

  const refresh = async () => {
    if (!window.kite) return null;
    const st = await window.kite.setup.status();
    setStatus(st);
    if (firstLoad.current) {
      firstLoad.current = false;
      if (!st.needsSetup && st.providers.length) setView("manage");
    }
    return st;
  };

  useEffect(() => {
    if (!window.kite) return;
    refresh().catch((e) => setErr(String(e)));
    window.kite.info().then((i) => setCwd(i.cwd)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickFolder = async () => {
    if (!window.kite) return;
    try {
      const dir = await window.kite.pickFolder();
      if (dir) setCwd(dir);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const configured = status?.providers ?? [];
  const checkedModels = fetched.filter((m) => checked.has(m));
  const shownModels = search.trim()
    ? fetched.filter((m) => m.toLowerCase().includes(search.trim().toLowerCase()))
    : fetched;

  const pickPreset = (id: string, force = false) => {
    setPresetId(id);
    const preset = SETUP_PRESETS.find((x) => x.id === id);
    if (preset) {
      setBaseUrl(preset.baseUrl);
      setKind(preset.kind);
      if (!editing || force) setProvider(preset.id);
    } else if (!editing && SETUP_PRESETS.some((x) => x.id === provider)) {
      setProvider("custom");
    }
  };

  const openNew = () => {
    setEditing(null); setErr(""); setOk(""); setKey(""); setFetched([]); setChecked(new Set());
    setSearch(""); setManual(""); setDefaultModel("");
    setMakeDefault(!status?.default);
    pickPreset("deepseek", true);
    setView("form");
  };

  const openEdit = (p: ProviderStatus) => {
    setEditing(p.id); setErr(""); setOk(""); setKey("");
    setPresetId(SETUP_PRESETS.some((x) => x.id === p.preset) ? p.preset! : "custom");
    setProvider(p.id);
    setBaseUrl(p.baseUrl ?? "");
    setKind(p.kind || "openai-chat");
    setFetched(p.models);
    setChecked(new Set(p.models));
    setSearch(""); setManual("");
    setMakeDefault(p.isDefault);
    setDefaultModel(p.defaultModel ?? p.models[0] ?? "");
    setView("form");
  };

  /** 测试连接 = 拉模型列表；拉到就填进勾选列表（默认全选） */
  const fetchModels = async () => {
    setErr(""); setOk("");
    if (!window.kite?.setup.fetchModels) { setErr("请从桌面版 Kite 里配置模型。"); return; }
    if (!baseUrl.trim()) { setErr("请先填接口地址（baseUrl），或选一个预设。"); return; }
    const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/.test(baseUrl.trim());
    if (!key.trim() && !editing && !local) { setErr("请先填 API key，再测试连接。"); return; }
    setBusy("fetch");
    try {
      const r = await window.kite.setup.fetchModels({
        ...(editing ? { provider: editing } : {}),
        ...(presetId !== "custom" ? { preset: presetId } : {}),
        kind, baseUrl: baseUrl.trim(),
        ...(key.trim() ? { key: key.trim() } : {}),
      });
      if (!r.ok) { setErr(r.error); return; }
      setFetched(r.models);
      setChecked(new Set(r.models));
      if (!r.models.includes(defaultModel)) setDefaultModel(r.models[0] ?? "");
      setOk(r.models.length
        ? `连通：拉到 ${r.models.length} 个模型，耗时 ${r.elapsedMs} ms，已默认全选，可取消不需要的。`
        : `连通（耗时 ${r.elapsedMs} ms），但服务没有返回模型，请手动补模型名。`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const addManual = () => {
    const names = manual.split(/[,，\n]/).map((x) => x.trim()).filter(Boolean);
    if (!names.length) return;
    setFetched((prev) => [...prev, ...names.filter((n) => !prev.includes(n))]);
    setChecked((prev) => new Set([...prev, ...names]));
    if (!defaultModel) setDefaultModel(names[0]!);
    setManual("");
  };

  const afterMutation = async (r: MutResult, doneText: string) => {
    if (!r.ok) { setErr(r.error); return false; }
    if (r.reloaded) {
      // 主进程已重启内核并重载界面（管理页会重新打开设置），模型选择器随之更新
      setOk(`${doneText}，正在重新加载界面…`);
      if (status?.needsSetup) setTimeout(onClose, 1200);
    } else {
      setOk(r.warning ?? doneText);
      await refresh().catch(() => {});
      setView("manage");
    }
    return true;
  };

  const save = async () => {
    setErr(""); setOk("");
    if (!window.kite) { setErr("请从桌面版 Kite 里配置模型。"); return; }
    if (!provider.trim()) { setErr("请填服务名。"); return; }
    if (!baseUrl.trim()) { setErr("请填接口地址（baseUrl），或选一个预设。"); return; }
    if (!checkedModels.length && presetId !== "deepseek") {
      setErr("请先点「测试连接」拉取模型列表并勾选，或手动补一个模型名。");
      return;
    }
    if (makeDefault && checkedModels.length && !checkedModels.includes(defaultModel)) {
      setErr("默认模型要在勾选的模型里选一个。");
      return;
    }
    const common = {
      ...(presetId !== "custom" ? { preset: presetId } : {}),
      kind, baseUrl: baseUrl.trim(),
      models: checkedModels,
      makeDefault, ...(makeDefault && defaultModel ? { defaultModel } : {}),
    };
    setBusy("save");
    try {
      if (editing && !key.trim()) {
        // 不填 key = 只改模型/地址/默认，已存 key 不动
        const r = await window.kite.setup.updateProvider({ provider: editing, ...common });
        await afterMutation(r, `已保存 ${editing}`);
      } else {
        if (!key.trim()) { setErr("请先填入 API key。"); return; }
        const r = await window.kite.setup.saveApiKey({
          provider: provider.trim(), ...common,
          ...(checkedModels.length ? {} : { models: undefined }),
          key: key.trim(),
          reopenSetup: !!status && !status.needsSetup,
        });
        if (await afterMutation(r, r.ok ? `已保存 ${r.provider} / ${r.model}` : "")) setKey("");
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const testProvider = async (p: ProviderStatus) => {
    if (!window.kite?.setup.fetchModels) return;
    setBusy(`test:${p.id}`);
    try {
      const r = await window.kite.setup.fetchModels({ provider: p.id });
      setTestMsg((prev) => ({
        ...prev,
        [p.id]: r.ok
          ? { ok: true, text: `连通：${r.models.length} 个模型，耗时 ${r.elapsedMs} ms` }
          : { ok: false, text: r.error },
      }));
    } catch (e) {
      setTestMsg((prev) => ({ ...prev, [p.id]: { ok: false, text: e instanceof Error ? e.message : String(e) } }));
    } finally {
      setBusy("");
    }
  };

  const remove = async (p: ProviderStatus) => {
    if (!window.kite) return;
    setBusy(`remove:${p.id}`); setErr(""); setOk("");
    try {
      const r = await window.kite.setup.removeProvider(p.id);
      setConfirmDelete(null);
      await afterMutation(r, r.ok ? r.warning : "");
      if (r.ok && !r.reloaded) setOk(r.warning);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const setDefault = async (p: ProviderStatus) => {
    if (!window.kite) return;
    const model = defaultPick[p.id] ?? p.defaultModel ?? p.models[0];
    if (!model) return;
    setBusy(`default:${p.id}`); setErr(""); setOk("");
    try {
      const r = await window.kite.setup.setDefaultModel(p.id, model);
      await afterMutation(r, r.ok ? `默认模型已改为 ${r.default}` : "");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };

  const toggleModel = (m: string) =>
    setChecked((prev) => { const next = new Set(prev); if (next.has(m)) next.delete(m); else next.add(m); return next; });
  const setShownChecked = (on: boolean) =>
    setChecked((prev) => {
      const next = new Set(prev);
      for (const m of shownModels) { if (on) next.add(m); else next.delete(m); }
      return next;
    });

  return (
    <div className="setup">
      <div className="setup-card" style={{ maxHeight: "calc(100vh - 48px)", overflowY: "auto" }}>
        <Rim a={120} />
        <Sheen />
        <div className="setup-hd">
          <div>
            <h2>{status?.needsSetup ? "接上一个模型" : "模型服务"}</h2>
            <p>选预设或填中转站地址，填 key 后点「测试连接」拉模型列表勾选。API key 只会用系统加密保存在这台电脑上，不会写进项目。</p>
          </div>
          <button className="setup-close" onClick={onClose} title="先看看界面">
            <Icon name="xLine" size={14} color={THEME.t3} />
          </button>
        </div>

        <div className="setup-section">项目</div>
        <label>项目文件夹
          <div className="setup-folder">
            <span title={cwd}>{cwd || "默认（用户目录）"}</span>
            <button onClick={() => void pickFolder()}>选择</button>
          </div>
        </label>
        <div className="setup-note" style={{ marginTop: 8 }}>Kite 会在这个文件夹里读写文件、跑命令。</div>

        {appearance && (
          <>
            <div className="setup-section">外观</div>
            <div className="setup-prow">季节感氛围
              <button className={"tog" + (appearance.seasonal ? " on" : "")} onClick={() => appearance.onSeasonal(!appearance.seasonal)} aria-pressed={appearance.seasonal} title="季节感氛围"><i /></button>
            </div>
            <div className="setup-note" style={{ marginTop: 4 }}>输入框上方飘雪、框内结霜，打字融霜、清空吹雪。悬停雪区可“隐藏飘雪”，在这里重新打开。</div>
          </>
        )}

        {status && !status.canStoreSecrets && (
          <div className="setup-warn">这台电脑无法用系统加密保存 key，请改用环境变量，或检查系统凭据服务。</div>
        )}
        {status?.error && <div className="setup-err">{status.error}</div>}
        {err && <div className="setup-err">{err}</div>}
        {ok && <div className="setup-ok">{ok}</div>}

        {view === "manage" ? (
          <>
            <div className="setup-section">已配置的服务{status?.default ? `（默认：${status.default}）` : ""}</div>
            <div className="setup-list">
              {configured.map((p) => (
                <div key={p.id} className="setup-item" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
                  <div style={row}>
                    <b>{p.id}</b>
                    {p.isDefault && <span><Icon name="checkCircle" size={12} color={THEME.t2} /> 默认</span>}
                    <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={p.baseUrl}>
                      {p.baseUrl ?? p.kind}{p.hasKey ? "" : " · 缺 key"}
                    </span>
                  </div>
                  <div style={{ wordBreak: "break-all" }}>{p.models.join(" / ") || "还没有模型，点编辑拉取或手动补"}</div>
                  {testMsg[p.id] && (
                    <div className={testMsg[p.id]!.ok ? "setup-ok" : "setup-err"} style={{ marginTop: 0 }}>{testMsg[p.id]!.text}</div>
                  )}
                  <div style={row}>
                    <button style={smallBtn} disabled={busy === `test:${p.id}`} onClick={() => void testProvider(p)}>
                      {busy === `test:${p.id}` ? "测试中…" : "测试连接"}
                    </button>
                    <button style={smallBtn} onClick={() => openEdit(p)}>编辑</button>
                    {p.models.length > 0 && (
                      <>
                        <select
                          aria-label={`${p.id} 默认模型`}
                          value={defaultPick[p.id] ?? p.defaultModel ?? p.models[0]}
                          onChange={(e) => setDefaultPick((prev) => ({ ...prev, [p.id]: e.target.value }))}
                          style={{ width: "auto", maxWidth: 200, height: 28, marginTop: 0, padding: "0 8px", fontSize: 12 }}
                        >
                          {p.models.map((m) => <option key={m} value={m}>{m}</option>)}
                        </select>
                        <button style={smallBtn} disabled={busy === `default:${p.id}`} onClick={() => void setDefault(p)}>设为默认</button>
                      </>
                    )}
                    <span style={{ flex: 1 }} />
                    {confirmDelete === p.id ? (
                      <>
                        <span>{p.isDefault ? "删掉默认服务？默认会自动改到下一个可用服务。" : "确认删除？"}</span>
                        <button style={smallBtn} disabled={busy === `remove:${p.id}`} onClick={() => void remove(p)}>
                          {busy === `remove:${p.id}` ? "删除中…" : "确认删除"}
                        </button>
                        <button style={smallBtn} onClick={() => setConfirmDelete(null)}>取消</button>
                      </>
                    ) : (
                      <button style={smallBtn} onClick={() => setConfirmDelete(p.id)}>删除</button>
                    )}
                  </div>
                </div>
              ))}
              {!configured.length && <div className="setup-note">还没有配置任何服务。</div>}
            </div>
            <div className="setup-actions">
              <button className="setup-ghost" onClick={openNew}>+ 新增服务商</button>
              <span className="grow" />
              <button className="setup-primary" onClick={onClose}>开始使用</button>
            </div>
          </>
        ) : (
          <>
            <div className="setup-section">{editing ? `编辑服务 ${editing}` : "新增模型服务"}</div>
            <div className="setup-presets" style={{ flexWrap: "wrap" }}>
              {SETUP_PRESETS.map((p) => (
                <button key={p.id} className={"setup-preset" + (presetId === p.id ? " on" : "")}
                  style={{ flex: "1 1 30%" }} onClick={() => pickPreset(p.id)}>{p.label}</button>
              ))}
              <button className={"setup-preset" + (presetId === "custom" ? " on" : "")}
                style={{ flex: "1 1 30%" }} onClick={() => pickPreset("custom")}>自定义中转站</button>
            </div>
            <div className="setup-note">
              {presetId === "custom"
                ? "中转站：填它给你的接口地址（带不带 /v1 都行，拉列表时会自动试）和 key。"
                : "预设已自动填好官方地址和接口类型，你只需要填 key，再拉模型列表勾选。"}
            </div>

            <label>服务名
              <input value={provider} disabled={!!editing} onChange={(e) => setProvider(e.target.value)} placeholder="my-relay" />
            </label>
            <label>接口地址（baseUrl）
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" />
            </label>
            <label>接口类型
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                {KIND_OPTIONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
            </label>
            <label>API key{editing ? "（留空 = 不改已存 key）" : ""}
              <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-..." autoFocus={!editing}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) void save(); }} />
            </label>

            <div className="setup-actions" style={{ marginTop: 14 }}>
              <button className="setup-ghost" style={{ background: "var(--s1)" }} disabled={busy === "fetch"} onClick={() => void fetchModels()}>
                {busy === "fetch" ? "拉取中…" : "测试连接（拉模型列表）"}
              </button>
              <span className="setup-note" style={{ marginTop: 0 }}>只向上面填的地址发请求</span>
            </div>

            {fetched.length > 0 && (
              <>
                <div className="setup-section">模型（已选 {checkedModels.length} / {fetched.length}）</div>
                {fetched.length > 8 && (
                  <label>搜索模型
                    <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="输入关键字过滤" />
                  </label>
                )}
                <div style={{ ...row, marginTop: 10 }}>
                  <button style={smallBtn} onClick={() => setShownChecked(true)}>全选{search.trim() ? "（当前筛选）" : ""}</button>
                  <button style={smallBtn} onClick={() => setShownChecked(false)}>全不选{search.trim() ? "（当前筛选）" : ""}</button>
                </div>
                <div style={{ maxHeight: 180, overflowY: "auto", marginTop: 8, display: "flex", flexDirection: "column", gap: 2 }}>
                  {shownModels.map((m) => (
                    <label key={m} style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 0, padding: "6px 8px", borderRadius: 8, background: "var(--s1)", cursor: "pointer" }}>
                      <input type="checkbox" checked={checked.has(m)} onChange={() => toggleModel(m)}
                        style={{ width: 16, height: 16, marginTop: 0, flex: "none" }} />
                      <span style={{ wordBreak: "break-all" }}>{m}</span>
                    </label>
                  ))}
                  {!shownModels.length && <div className="setup-note">没有匹配的模型。</div>}
                </div>
              </>
            )}

            <label>手动补模型名（逗号分隔，拉不到列表时用）
              <div style={{ ...row, marginTop: 6 }}>
                <input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="model-a, model-b"
                  style={{ flex: 1, marginTop: 0 }} onKeyDown={(e) => { if (e.key === "Enter") addManual(); }} />
                <button style={{ ...smallBtn, height: 40, padding: "0 14px" }} onClick={addManual}>添加</button>
              </div>
            </label>

            {checkedModels.length > 0 && (
              <div style={{ ...row, marginTop: 14 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 0 }}>
                  <input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)}
                    style={{ width: 16, height: 16, marginTop: 0 }} />
                  保存后设为默认
                </label>
                {makeDefault && (
                  <select aria-label="默认模型" value={checkedModels.includes(defaultModel) ? defaultModel : checkedModels[0]}
                    onChange={(e) => setDefaultModel(e.target.value)}
                    style={{ width: "auto", maxWidth: 240, height: 32, marginTop: 0, padding: "0 8px", fontSize: 12.5 }}>
                    {checkedModels.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                )}
              </div>
            )}

            <div className="setup-actions">
              {configured.length > 0 && !status?.needsSetup
                ? <button className="setup-ghost" onClick={() => { setErr(""); setOk(""); setView("manage"); }}>返回列表</button>
                : <button className="setup-ghost" onClick={onClose}>先看看界面</button>}
              <span className="grow" />
              <button className="setup-primary" onClick={() => void save()} disabled={busy === "save"}>
                {busy === "save" ? "保存中…" : editing ? "保存修改" : "保存并开始"}
              </button>
            </div>
            {presetId === "deepseek" && !fetched.length && (
              <div className="setup-note">DeepSeek 不拉列表也能保存，会自动使用 <code>deepseek-flash</code>（快）/ <code>deepseek-v4-pro</code>（强）。</div>
            )}
          </>
        )}

        <div className="setup-section">致谢与许可</div>
        <div className="setup-credits">
          {CREDITS.map((c) => (
            <div key={c.name} className="setup-credit">
              <a href={c.url} target="_blank" rel="noreferrer">{c.name}</a>
              <span>{c.by} · {c.license}{c.note ? ` · ${c.note}` : ""}</span>
            </div>
          ))}
        </div>
        <div className="setup-note">Kite © 2026 Kite contributors / Meinan818，以 GPL-3.0-only 开源。完整声明见安装目录 resources/licenses（LICENSE、NOTICE）。Kite 不是 Obsidian Prism 官方版本，也未获其作者背书。</div>
      </div>
    </div>
  );
}
