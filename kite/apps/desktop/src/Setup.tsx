/** 首次启动引导：配置一个模型服务（默认 DeepSeek），key 由主进程 safeStorage 加密保存。 */
import { useEffect, useState } from "react";
import { Icon, Rim, Sheen } from "./ui.tsx";
import { THEME } from "./theme.ts";

interface SetupStatus {
  needsSetup: boolean;
  providers: { id: string; hasKey: boolean; models: string[]; stored: boolean }[];
  canStoreSecrets: boolean;
  error?: string;
}
interface SaveKeyInput {
  provider?: string;
  preset?: string;
  kind?: string;
  baseUrl?: string;
  models?: string[];
  key: string;
}
interface KiteBridge {
  info(): Promise<{ cwd: string }>;
  pickFolder(): Promise<string | null>;
  window?: { minimize(): void; toggleMaximize(): void; close(): void };
  setup: {
    status(): Promise<SetupStatus>;
    saveApiKey(input: SaveKeyInput): Promise<{ ok: true; provider: string; model: string; reloaded: boolean } | { ok: false; error: string }>;
  };
}
declare global {
  interface Window {
    kite?: KiteBridge;
  }
}

const KIND_OPTIONS: [string, string][] = [
  ["openai-chat", "OpenAI Chat Completions"],
  ["openai-responses", "OpenAI Responses"],
  ["anthropic", "Anthropic Messages"],
];

export function Setup({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [mode, setMode] = useState<"deepseek" | "custom">("deepseek");
  const [provider, setProvider] = useState("custom");
  const [baseUrl, setBaseUrl] = useState("");
  const [kind, setKind] = useState("openai-chat");
  const [models, setModels] = useState("");
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [cwd, setCwd] = useState("");

  useEffect(() => {
    if (!window.kite) return;
    window.kite.setup.status().then(setStatus).catch((e) => setErr(String(e)));
    window.kite.info().then((i) => setCwd(i.cwd)).catch(() => {});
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

  const configured = status?.providers.filter((p) => p.hasKey) ?? [];
  const ready = !!status && !status.needsSetup && configured.length > 0;

  const save = async () => {
    setErr("");
    setOk("");
    if (!window.kite) { setErr("请从桌面版 Kite 里配置模型。"); return; }
    if (!key.trim()) { setErr("请先填入 API key。"); return; }
    if (mode === "custom") {
      if (!baseUrl.trim()) { setErr("自定义服务需要填接口地址（baseUrl）。"); return; }
      if (!models.trim()) { setErr("请至少填一个模型名。"); return; }
    }
    setSaving(true);
    try {
      const input: SaveKeyInput = mode === "deepseek"
        ? { provider: "deepseek", preset: "deepseek", key: key.trim() }
        : {
            provider: provider.trim() || "custom",
            baseUrl: baseUrl.trim(),
            kind,
            models: models.split(/[,，\n]/).map((x) => x.trim()).filter(Boolean),
            key: key.trim(),
          };
      const r = await window.kite.setup.saveApiKey(input);
      if (!r.ok) { setErr(r.error); return; }
      setOk(`已保存 ${r.provider} / ${r.model}`);
      if (r.reloaded) {
        setOk("已保存，正在重新加载界面…");
        setTimeout(onClose, 1200);
      } else {
        setOk("已保存。共享服务由终端启动，重启它后生效。");
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="setup">
      <div className="setup-card">
        <Rim a={120} />
        <Sheen />
        <div className="setup-hd">
          <div>
            <h2>接上一个模型</h2>
            <p>Kite 需要一个模型服务才能开始。API key 只会用系统加密保存在这台电脑上，不会写进项目。</p>
          </div>
          <button className="setup-close" onClick={onClose} title="先看看界面">
            <Icon name="xLine" size={14} color={THEME.t3} />
          </button>
        </div>

        {ready ? (
          <div className="setup-ready">
            <div className="setup-okline"><Icon name="checkCircle" size={14} color={THEME.t2} />已经配置好模型服务</div>
            <div className="setup-list">
              {configured.map((p) => (
                <div key={p.id} className="setup-item"><b>{p.id}</b><span>{p.models.join(" / ") || "已保存 key"}</span></div>
              ))}
            </div>
            <div className="setup-actions">
              <span className="grow" />
              <button className="setup-primary" onClick={onClose}>开始使用</button>
            </div>
          </div>
        ) : (
          <>
            <div className="setup-section">项目</div>
            <label>项目文件夹
              <div className="setup-folder">
                <span title={cwd}>{cwd || "默认（用户目录）"}</span>
                <button onClick={() => void pickFolder()}>选择</button>
              </div>
            </label>
            <div className="setup-note" style={{ marginTop: 8 }}>Kite 会在这个文件夹里读写文件、跑命令。</div>

            <div className="setup-section">模型服务</div>
            <div className="setup-presets">
              <button className={"setup-preset" + (mode === "deepseek" ? " on" : "")} onClick={() => setMode("deepseek")}>DeepSeek</button>
              <button className={"setup-preset" + (mode === "custom" ? " on" : "")} onClick={() => setMode("custom")}>自定义服务</button>
            </div>

            {mode === "custom" && (
              <>
                <label>服务名<input value={provider} onChange={(e) => setProvider(e.target.value)} placeholder="my-relay" /></label>
                <label>接口地址<input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" /></label>
                <label>接口类型
                  <select value={kind} onChange={(e) => setKind(e.target.value)}>
                    {KIND_OPTIONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  </select>
                </label>
                <label>模型（逗号分隔）<input value={models} onChange={(e) => setModels(e.target.value)} placeholder="model-a, model-b" /></label>
              </>
            )}

            <label>API key
              <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-..." autoFocus onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) void save(); }} />
            </label>

            {status && !status.canStoreSecrets && (
              <div className="setup-warn">这台电脑无法用系统加密保存 key，请改用环境变量，或检查系统凭据服务。</div>
            )}
            {status?.error && <div className="setup-err">{status.error}</div>}
            {err && <div className="setup-err">{err}</div>}
            {ok && <div className="setup-ok">{ok}</div>}

            <div className="setup-actions">
              <button className="setup-ghost" onClick={onClose}>先看看界面</button>
              <span className="grow" />
              <button className="setup-primary" onClick={() => void save()} disabled={saving || !key.trim()}>
                {saving ? "保存中…" : "保存并开始"}
              </button>
            </div>
            <div className="setup-note">
              DeepSeek 会自动使用 <code>deepseek-flash</code>（快）/ <code>deepseek-v4-pro</code>（强）；自定义服务需要填接口地址和模型名。
            </div>
          </>
        )}
      </div>
    </div>
  );
}