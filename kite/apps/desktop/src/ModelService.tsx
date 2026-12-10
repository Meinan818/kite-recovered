/**
 * 设置 → 模型服务（最短路径）：填 DeepSeek API key → 保存 → 模型列表立刻刷新。不需要用户 setx 环境变量。
 * - 桌面版（Electron）：key 交给主进程用 safeStorage 加密存本机（~/.kite/secrets.json），主进程换新配置重启内核并重载界面。
 * - 网页版（kite serve）：POST /api/config/apikey，内核写进 ~/.kite/config.json（0600）并热更新模型清单，界面原地重连。
 * 更多服务（OpenAI / Anthropic / 中转站、改默认模型）在桌面版的“更多模型服务”里（Setup.tsx）。
 */
import { useState } from "react";
import { Icon } from "./ui.tsx";

export interface ModelServiceProps {
  /** 内核当前给的可用模型（null = 还没拿到） */
  models: { provider: string; model: string }[] | null;
  /** 网页版：内核地址与令牌（Electron 下走 IPC，不用） */
  base: string;
  token?: string | undefined;
  /** 网页版内核是否开放“存 key”接口 */
  canSaveKey: boolean;
  onClose: () => void;
  /** 网页版保存成功后：重新拉模型、建会话 */
  onSaved: () => void;
  /** 桌面版：打开完整的模型服务管理（多服务、改默认） */
  onMore?: (() => void) | undefined;
  /** 桌宠设置入口（原来设置按钮打开的那个） */
  onPet?: (() => void) | undefined;
}

export function ModelService(p: ModelServiceProps) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const electron = !!window.kite?.setup;
  const list = p.models ?? [];

  const save = async () => {
    setErr(""); setOk("");
    const k = key.trim();
    if (!k) { setErr("先粘贴 DeepSeek API key（sk- 开头）"); return; }
    setBusy(true);
    try {
      if (electron) {
        const r = await window.kite!.setup.saveApiKey({ provider: "deepseek", key: k, makeDefault: list.length === 0 });
        if (!r.ok) { setErr(r.error); return; }
        // 主进程已重启内核，马上会重载界面；服务是终端起的就重载不了，明说
        if (!r.reloaded) setOk(r.warning ?? "已保存。重启 Kite 后模型列表更新。");
        else setOk("已加密保存，正在刷新模型列表…");
        setKey("");
        return;
      }
      const tq = p.token ? `?token=${encodeURIComponent(p.token)}` : "";
      const r = await fetch(`${p.base}/api/config/apikey${tq}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "deepseek", key: k }) });
      const j = await r.json().catch(() => ({})) as { ok?: boolean; error?: string; models?: unknown[] };
      if (r.status === 404) { setErr("这个内核不支持在界面里保存 key：请更新 Kite，或用桌面版。"); return; }
      if (!r.ok || !j.ok) { setErr(j.error ?? `保存失败（内核返回 ${r.status}）`); return; }
      setKey("");
      setOk(`已保存，现在有 ${j.models?.length ?? 0} 个可用模型。`);
      p.onSaved();
    } catch (e) {
      setErr(`保存失败：${e instanceof Error ? e.message : e}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="msvc-bg" onClick={p.onClose}>
      <div className="msvc" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="设置 · 模型服务">
        <div className="msvc-h">
          <b>设置</b><span className="grow" />
          <button className="ib" onClick={p.onClose} title="关闭（Esc）"><Icon name="xLine" size={12} color="currentColor" /></button>
        </div>
        <section>
          <h3>模型服务</h3>
          <p className="mute">
            {list.length
              ? <>可用模型：{list.map((m) => `${m.provider}/${m.model}`).join("、")}</>
              : <>还没有可用的模型。填一个 DeepSeek API key 就能开始用。</>}
          </p>
          <label className="msvc-l">DeepSeek API key</label>
          <div className="msvc-row">
            <input type="password" value={key} placeholder="sk-…" autoFocus spellCheck={false} autoComplete="off"
              onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void save(); if (e.key === "Escape") p.onClose(); }} />
            <button className="pri" disabled={busy} onClick={() => void save()}>{busy ? "保存中…" : "保存"}</button>
          </div>
          <p className="mute small">
            {electron ? "key 用系统加密（Windows DPAPI）保存在本机，不写进明文配置。" : (p.canSaveKey ? "key 保存到本机 ~/.kite/config.json（仅当前用户可读）。" : "")}
            {" "}在 <a href="https://platform.deepseek.com/api_keys" target="_blank" rel="noreferrer">platform.deepseek.com</a> 创建 key。
          </p>
          {err && <p className="msvc-err">{err}</p>}
          {ok && <p className="msvc-ok">{ok}</p>}
          {p.onMore && <button className="link" onClick={p.onMore}>更多模型服务（OpenAI、Claude、中转站、改默认模型）…</button>}
        </section>
        {p.onPet && <section><h3>其它</h3><button className="link" onClick={p.onPet}>桌宠与外观设置…</button></section>}
      </div>
    </div>
  );
}
