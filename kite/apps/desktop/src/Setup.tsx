/**
 * 设置 → 模型与引擎 → 模型服务（2026-12-12 起嵌在整页设置里，原来的大卡片弹窗 Setup 已并进去）：预设（DeepSeek/OpenAI/Anthropic/OpenRouter/自定义中转站）填 key 后
 * 拉模型列表勾选保存；已配置的服务可新增、编辑、删除、改默认模型、逐个测试连接。
 * key 由主进程 safeStorage 加密保存；拉列表也走主进程 IPC，key 不回显、不进日志。
 */
import { useEffect, useRef, useState } from "react";
import { Icon } from "./ui.tsx";
import { Btn, Dropdown, Seg, Toggle } from "./controls.tsx";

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
    /** 一键自检（旧版主进程没有这个方法时退回只拉模型列表） */
    checkConnection?(input: { provider: string; model: string }): Promise<{ ok: true; result: SelfCheck } | { ok: false; error: string }>;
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
  { id: "gemini", label: "Google Gemini", kind: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
  { id: "gemini-openai", label: "Google Gemini（OpenAI 兼容）", kind: "openai-chat", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
] as const;

/**
 * 预设页签的短名：页签是等宽格子（7 个），全名「Google Gemini（OpenAI 兼容）」装不下会溢出
 * 压到相邻页签上（2026-12-24 真机验收截图实测）。全名仍在 SETUP_PRESETS.label 里，
 * 页签只用短名；.kseg button 另有溢出省略号兜底。
 */
export const PRESET_TAB_LABELS: Record<string, string> = {
  anthropic: "Anthropic",
  gemini: "Gemini",
  "gemini-openai": "Gemini 兼容",
};

/** 这些预设不拉列表也能保存（主进程按 PRESET_MODELS 补默认模型） */
const HAS_DEFAULT_MODELS = new Set(["deepseek", "gemini", "gemini-openai"]);

const KIND_OPTIONS: [string, string][] = [
  ["openai-chat", "OpenAI Chat Completions"],
  ["openai-responses", "OpenAI Responses"],
  ["anthropic", "Anthropic Messages"],
  ["gemini", "Google Gemini（原生）"],
];


/** 设置 → 致谢与许可：第三方组件署名（Prism NOTICE 要求界面可见署名）。改这里要同步 NOTICE / README */
export const CREDITS: { name: string; by: string; license: string; url: string; note?: string }[] = [
  { name: "Obsidian Prism", by: "RMvdesi", license: "GPL-3.0", url: "https://github.com/RMvdesi/obsidian-prism" },
  { name: "Seasonal Touches", by: "YttriumWillow", license: "MIT", url: "https://github.com/YttriumWillow/agent-seasonal-animation" },
  { name: "OpenAI Codex", by: "OpenAI", license: "Apache-2.0", url: "https://github.com/openai/codex", note: "后续接入" },
];

/** 已配置的服务列表 + 新增 / 编辑表单（只在桌面版有：key 走主进程加密保存）。onDone：首次配置完成后（主进程会重载界面） */
export function ProviderManager({ onDone }: { onDone?: () => void }) {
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
  const [testMsg, setTestMsg] = useState<Record<string, { ok: boolean; text: string; steps?: SelfCheck["steps"] }>>({});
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      if (status?.needsSetup && onDone) setTimeout(onDone, 1200);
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
    if (!checkedModels.length && !HAS_DEFAULT_MODELS.has(presetId)) {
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
      const model = defaultPick[p.id] ?? p.defaultModel ?? p.models[0];
      if (window.kite.setup.checkConnection && model) {
        const c = await window.kite.setup.checkConnection({ provider: p.id, model });
        setTestMsg((prev) => ({ ...prev, [p.id]: c.ok ? selfCheckMsg(c.result) : { ok: false, text: c.error } }));
        return;
      }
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

  const presetItems = [...SETUP_PRESETS.map((p) => [p.id, PRESET_TAB_LABELS[p.id] ?? p.label] as const), ["custom", "中转站"] as const];
  return (
    <div className="kp">
      {status && !status.canStoreSecrets && <div className="kset-msg warn">这台电脑无法用系统加密保存 key，请改用环境变量，或检查系统凭据服务。</div>}
      {status?.error && <div className="kset-msg err">{status.error}</div>}
      {err && <div className="kset-msg err">{err}</div>}
      {ok && <div className="kset-msg ok">{ok}</div>}

      {view === "manage" ? (
        <>
          <div className="kp-list">
            {configured.map((p) => (
              <div key={p.id} className="kp-item">
                <div className="kp-hd">
                  <b>{p.id}</b>
                  {p.isDefault && <span className="kp-tag"><Icon name="checkCircle" size={12} color="currentColor" />默认</span>}
                  <span className="kp-url" title={p.baseUrl}>{p.baseUrl ?? p.kind}{p.hasKey ? "" : " · 缺 key"}</span>
                </div>
                <div className="kp-models">{p.models.join(" / ") || "还没有模型，点编辑拉取或手动补"}</div>
                {testMsg[p.id] && (
                  <div className={"kset-msg " + (testMsg[p.id]!.ok ? "ok" : "err")}>
                    {testMsg[p.id]!.text}
                    {testMsg[p.id]!.steps?.map((s) => (
                      <div key={s.id} className={"kcheck-step" + (s.ok ? "" : " bad")}><Icon name={s.ok ? (s.skipped ? "minusLine" : "checkCircle") : "warning"} size={12} color="currentColor" />{s.title}：{s.text}</div>
                    ))}
                  </div>
                )}
                <div className="kp-acts">
                  <Btn disabled={busy === `test:${p.id}`} onClick={() => void testProvider(p)}>{busy === `test:${p.id}` ? "检查中…（约半分钟）" : "检查连接"}</Btn>
                  <Btn onClick={() => openEdit(p)}>编辑</Btn>
                  {p.models.length > 0 && (
                    <>
                      <Dropdown label={`${p.id} 默认模型`} width={260} items={p.models.map((m) => ({ id: m, label: m }))}
                        value={defaultPick[p.id] ?? p.defaultModel ?? p.models[0]} onPick={(m) => setDefaultPick((prev) => ({ ...prev, [p.id]: m }))} />
                      <Btn disabled={busy === `default:${p.id}`} onClick={() => void setDefault(p)}>设为默认</Btn>
                    </>
                  )}
                  <span className="grow" />
                  {confirmDelete === p.id ? (
                    <>
                      <span className="kp-ask">{p.isDefault ? "删掉默认服务？默认会改到下一个可用服务" : "确认删除？"}</span>
                      <Btn disabled={busy === `remove:${p.id}`} onClick={() => void remove(p)}>{busy === `remove:${p.id}` ? "删除中…" : "确认删除"}</Btn>
                      <Btn onClick={() => setConfirmDelete(null)}>取消</Btn>
                    </>
                  ) : <button type="button" className="kbtn danger" onClick={() => setConfirmDelete(p.id)}>删除</button>}
                </div>
              </div>
            ))}
            {!configured.length && <div className="kset-note">还没有配置任何服务。</div>}
          </div>
          <div className="kp-foot"><Btn onClick={openNew}><Icon name="plusCircle" size={14} color="currentColor" />新增服务</Btn></div>
        </>
      ) : (
        <div className="kp-form">
          <div className="kp-ftitle">{editing ? `编辑服务 ${editing}` : "新增模型服务"}</div>
          <Seg label="预设" wide items={presetItems} value={presetId} onPick={(v) => pickPreset(v)} />
          <div className="kset-note">
            {presetId === "custom"
              ? "中转站：填它给你的接口地址（带不带 /v1 都行，拉列表时会自动试）和 key。"
              : "预设已自动填好官方地址和接口类型，你只需要填 key，再拉模型列表勾选。"}
          </div>
          <div className="kp-grid">
            <label>服务名<input className="kin" value={provider} disabled={!!editing} onChange={(e) => setProvider(e.target.value)} placeholder="my-relay" /></label>
            <label>接口类型<Dropdown label="接口类型" width={240} items={KIND_OPTIONS.map(([v, l]) => ({ id: v, label: l }))} value={kind} onPick={setKind} /></label>
            <label className="span2">接口地址（baseUrl）<input className="kin" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" /></label>
            <label className="span2">API key{editing ? "（留空 = 不改已存 key）" : ""}
              <input className="kin" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-..." autoFocus={!editing}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) void save(); }} />
            </label>
          </div>
          <div className="kp-acts">
            <Btn disabled={busy === "fetch"} onClick={() => void fetchModels()}>{busy === "fetch" ? "拉取中…" : "测试连接（拉模型列表）"}</Btn>
            <span className="kset-note">只向上面填的地址发请求</span>
          </div>

          {fetched.length > 0 && (
            <>
              <div className="kp-ftitle">模型（已选 {checkedModels.length} / {fetched.length}）</div>
              <div className="kp-acts">
                {fetched.length > 8 && <input className="kin" style={{ flex: 1 }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="输入关键字过滤模型" />}
                <Btn onClick={() => setShownChecked(true)}>全选{search.trim() ? "（筛选）" : ""}</Btn>
                <Btn onClick={() => setShownChecked(false)}>全不选{search.trim() ? "（筛选）" : ""}</Btn>
              </div>
              <div className="kp-checks">
                {shownModels.map((m) => (
                  <label key={m} className="kp-check"><input type="checkbox" checked={checked.has(m)} onChange={() => toggleModel(m)} /><span>{m}</span></label>
                ))}
                {!shownModels.length && <div className="kset-note">没有匹配的模型。</div>}
              </div>
            </>
          )}

          <div className="kp-acts">
            <input className="kin" style={{ flex: 1 }} value={manual} onChange={(e) => setManual(e.target.value)} placeholder="手动补模型名（逗号分隔，拉不到列表时用）"
              onKeyDown={(e) => { if (e.key === "Enter") addManual(); }} />
            <Btn onClick={addManual}>添加</Btn>
          </div>

          {checkedModels.length > 0 && (
            <div className="kp-acts">
              <Toggle label="保存后设为默认" on={makeDefault} onChange={setMakeDefault} /><span className="kp-lb">保存后设为默认</span>
              {makeDefault && <Dropdown label="默认模型" width={260} items={checkedModels.map((m) => ({ id: m, label: m }))}
                value={checkedModels.includes(defaultModel) ? defaultModel : checkedModels[0]} onPick={setDefaultModel} />}
            </div>
          )}

          <div className="kp-foot">
            {configured.length > 0 && !status?.needsSetup && <Btn onClick={() => { setErr(""); setOk(""); setView("manage"); }}>返回列表</Btn>}
            <span className="grow" />
            <Btn pri disabled={busy === "save"} onClick={() => void save()}>{busy === "save" ? "保存中…" : editing ? "保存修改" : "保存"}</Btn>
          </div>
          {presetId === "deepseek" && !fetched.length && (
            <div className="kset-note">DeepSeek 不拉列表也能保存，会自动使用 <code>deepseek-flash</code>（快）/ <code>deepseek-v4-pro</code>（强）。</div>
          )}
          {(presetId === "gemini" || presetId === "gemini-openai") && !fetched.length && (
            <div className="kset-note">Gemini 不拉列表也能保存，会自动使用 <code>gemini-4-hydrogen</code>（默认）/ <code>gemini-3.5-flash</code>。AI Studio 的免费 key 有每分钟/每日次数限制，用完会提示，次日重置。</div>
          )}
        </div>
      )}
    </div>
  );
}

/** 一键自检结果（主进程 runSelfCheck 返回） */
export interface SelfCheck {
  ok: boolean; model: string; summary: string;
  steps: { id: string; title: string; ok: boolean; skipped?: boolean; text: string; ms: number }[];
}

/** 自检结果 → 设置页显示：一句总结 + 每步一行（✓ 通过 / – 不影响使用 / ✗ 没通过） */
export function selfCheckMsg(r: SelfCheck): { ok: boolean; text: string; steps: SelfCheck["steps"] } {
  return { ok: r.ok, text: r.summary, steps: r.steps };
}
