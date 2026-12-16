/**
 * 设置 → 模型与引擎 → DeepSeek API key（最短路径；2026-12-12 起是整页设置里的一行，原来的小弹窗已并进去）：填 DeepSeek API key → 保存 → 模型列表立刻刷新。不需要用户 setx 环境变量。
 * - 桌面版（Electron）：key 交给主进程用 safeStorage 加密存本机（~/.kite/secrets.json），主进程换新配置重启内核并重载界面。
 * - 网页版（kite serve）：POST /api/config/apikey，内核把 key 存进系统密钥库（Windows DPAPI / macOS 钥匙串 / Linux 钥匙圈；
 *   都没有才单独存 ~/.kite/keystore.json），config.json 只记 apiKeyEnv，并热更新模型清单，界面原地重连。说明文字以内核报的为准。
 * 更多服务（OpenAI / Anthropic / 中转站、改默认模型）在同一分区的“模型服务”（桌面版，Setup.tsx 的 ProviderManager）。
 */
import { useState } from "react";
import { Btn } from "./controls.tsx";
import { quickKeyNote } from "./settingsModel.ts";

export interface QuickKeyProps {
  /** 网页版：内核地址与令牌（Electron 下走 IPC，不用） */
  base: string;
  token?: string | undefined;
  /** 网页版内核是否开放“存 key”接口 */
  canSaveKey: boolean;
  /** 网页版：内核报的 key 存法说明（不给就用通用说法） */
  keyStorage?: string | undefined;
  /** 现在一个可用模型都没有（第一次用） */
  empty: boolean;
  /** 网页版保存成功后：重新拉模型、建会话 */
  onSaved: () => void;
}

/** 一行：密码框 + 保存；下方一行小字说明 / 结果 */
export function QuickKey(p: QuickKeyProps) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [note, setNote] = useState<string | undefined>(undefined);
  const electron = !!window.kite?.setup;

  const save = async () => {
    setErr(""); setOk("");
    const k = key.trim();
    if (!k) { setErr("先粘贴 DeepSeek API key（sk- 开头）"); return; }
    setBusy(true);
    try {
      if (electron) {
        const r = await window.kite!.setup.saveApiKey({ provider: "deepseek", key: k, makeDefault: p.empty });
        if (!r.ok) { setErr(r.error); return; }
        // 主进程已重启内核，马上会重载界面；服务是终端起的就重载不了，明说
        if (!r.reloaded) setOk(r.warning ?? "已保存。重启 Kite 后模型列表更新。");
        else setOk("已加密保存，正在刷新模型列表…");
        setKey("");
        return;
      }
      const tq = p.token ? `?token=${encodeURIComponent(p.token)}` : "";
      const r = await fetch(`${p.base}/api/config/apikey${tq}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "deepseek", key: k }) });
      const j = await r.json().catch(() => ({})) as { ok?: boolean; error?: string; models?: unknown[]; note?: string };
      if (r.status === 404) { setErr("这个内核不支持在界面里保存 key：请更新 Kite，或用桌面版。"); return; }
      if (!r.ok || !j.ok) { setErr(j.error ?? `保存失败（内核返回 ${r.status}）`); return; }
      setKey("");
      if (typeof j.note === "string") setNote(j.note);
      setOk(`已保存，现在有 ${j.models?.length ?? 0} 个可用模型。`);
      p.onSaved();
    } catch (e) {
      setErr(`保存失败：${e instanceof Error ? e.message : e}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="kqk">
      <div className="kqk-row">
        <input className="kin" type="password" value={key} placeholder="sk-…" spellCheck={false} autoComplete="off" aria-label="DeepSeek API key"
          onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void save(); }} />
        <Btn pri disabled={busy} onClick={() => void save()}>{busy ? "保存中…" : "保存"}</Btn>
      </div>
      <div className="kset-note">
        {electron ? "用系统加密（Windows DPAPI）保存在本机，不写进明文配置。" : (p.canSaveKey ? quickKeyNote(note ?? p.keyStorage) : "这个内核没开放在界面里存 key。")}
        {" "}在 <a href="https://platform.deepseek.com/api_keys" target="_blank" rel="noreferrer">platform.deepseek.com</a> 创建 key。
      </div>
      {err && <div className="kset-msg err">{err}</div>}
      {ok && <div className="kset-msg ok">{ok}</div>}
    </div>
  );
}
