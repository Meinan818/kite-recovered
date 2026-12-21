/**
 * 整页设置（2026-12-12 ui-unify 第 2 步，design/interaction.md §3）：Ctrl+, / 左栏“设置” / 命令面板打开，Esc 或“返回应用”关闭。
 * 左边分区导航（通用 / 模型与引擎 / 权限 / 外观与桌宠 / 快捷键 / 关于）+ 顶部搜索；右边是分区内容（卡片式设置行）。
 * 把原来散落的三处设置并进来：网页版“模型服务”小弹窗（ModelService → QuickKey）、桌面版 Setup 大卡片（→ ProviderManager）、
 * 桌宠浮层 .pset（→ 外观与桌宠）。改动即时生效，没有“保存”按钮。
 * 动效只动 transform / opacity：进场时设置页一下盖住（主界面 .win.under 隐藏，不再参与合成），导航左移 8px、内容上移 6px 淡入 200ms；
 * 退场时主界面先回来，设置页 120ms 淡出（整页淡入在软件光栅下太贵，见 work/ui-unify/step2/fps.md）；
 * 分区切换内容 180ms 上移淡入，导航选中块 transform 滑过去 320ms。登记到浮层栈：Esc 只关最上面一层（先关下拉，再关设置页）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MINI_PERSONA, MINI_NAME, OUTFITS, OUTFIT_NAME, type Motion } from "@kite/assets";
import { Icon, Canvas } from "./ui.tsx";
import { layers } from "./overlay.ts";
import { usePresence } from "./Menu.tsx";
import { Toggle, Seg, Dropdown, Btn, Keys } from "./controls.tsx";
import { SECTIONS, ROWS, SHORTCUTS, KITE_VERSION, searchSettings, highlight, sectionLabel, sectionLede, SEARCH_SUGGEST, engineNote, codexWhereNote, defaultModelNote, type DefaultModelTarget, type SectionId, type RowMeta, type UiPrefs, type ModelRef, type EngineStatusView } from "./settingsModel.ts";
import { ACCESS_INFO, ACCESS_ORDER, ACCESS_ICON, type Access } from "./access.ts";
import { QuickKey } from "./ModelService.tsx";
import { ProviderManager, CREDITS } from "./Setup.tsx";
import { drawMiniPreview, MINI_PREVIEW } from "./PetSettings.tsx";
import type { PetPrefs } from "./pets.ts";
import type { ThemeName } from "./theme.ts";
import { EmptyArt } from "./empty.tsx";


export interface SettingsProps {
  open: boolean;
  /** 打开时落在哪个分区（之后切分区是设置页自己的状态：只重渲染设置页，不牵动整个 App） */
  section: SectionId;
  /** 打开时滚到并闪一下这一行（桌宠右键“桌宠设置…”→ pets，提示条“打开设置”→ apiKey） */
  focus?: string | undefined;
  onSection?: (s: SectionId) => void;
  onClose: () => void;
  // 通用
  project: string; cwd: string; canPickProject: boolean; onPickProject: () => void;
  ui: UiPrefs; onUi: (p: UiPrefs) => void;
  autoVerify: boolean; onAutoVerify: (on: boolean) => void;
  // 模型与引擎
  models: { provider: string; model: string; name: string }[];
  defaultModel: ModelRef | undefined;
  base: string; token?: string | undefined; canSaveKey: boolean; onKeySaved: () => void;
  /** 网页版：内核报的 key 存法说明（GET /api/models 的 keyStorage） */
  keyStorage?: string | undefined;
  /** 默认模型写到哪（settingsModel.ts defaultModelTarget）；选了新的交给 App 去写配置 */
  defaultTarget?: DefaultModelTarget;
  onDefaultModel?: (m: ModelRef) => void;
  /** Codex 是否起得来（设置页打开时自己问服务端 /api/engine，不用 App 传） */
  engineStatus?: EngineStatusView | undefined;
  /** 设置页内部：改完 Codex 位置后刷新上面的状态 */
  onEngineStatus?: ((st: EngineStatusView) => void) | undefined;
  // 权限
  access: Access; canSetAccess: boolean; onAccess: (a: Access) => void;
  // 外观与桌宠
  theme: ThemeName; onTheme: (t: ThemeName) => void;
  pet: PetPrefs; sysReduced: boolean; onPet: (p: PetPrefs) => void;
}

const desktop = () => !!window.kite?.setup;

export function Settings(p: SettingsProps) {
  const [shown, closing] = usePresence(p.open ? true : undefined, 120);
  const [q, setQ] = useState("");
  const [sec, setSecState] = useState<SectionId>(p.section);
  const [openSeen, setOpenSeen] = useState({ open: p.open, section: p.section, focus: p.focus });
  if (openSeen.open !== p.open || openSeen.section !== p.section || openSeen.focus !== p.focus) {
    setOpenSeen({ open: p.open, section: p.section, focus: p.focus });
    if (p.open) setSecState(p.section);
  }
  const setSec = (x: SectionId) => { setSecState(x); p.onSection?.(x); };
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const close = useRef(p.onClose); close.current = p.onClose;
  // 引擎状态：打开设置页 / 切引擎时问一次服务端（演示模式没有服务，失败就当不知道）
  const [engSt, setEngSt] = useState<EngineStatusView>();
  useEffect(() => {
    if (!p.open) return;
    let live = true;
    fetch(`${p.base}/api/engine${p.token ? `?token=${encodeURIComponent(p.token)}` : ""}`)
      .then((r) => (r.ok ? r.json() as Promise<EngineStatusView> : undefined)).then((j) => { if (live && j) setEngSt(j); }).catch(() => {});
    return () => { live = false; };
  }, [p.open, p.ui.engine, p.base, p.token]);
  const pe: SettingsProps = { ...p, ...(engSt ? { engineStatus: engSt } : {}), onEngineStatus: setEngSt };
  // 浮层栈：Esc 只关最上层（设置里的下拉菜单在它上面）
  useEffect(() => {
    if (!p.open) return;
    const back = document.activeElement as HTMLElement | null;
    const off = layers.open({ id: "settings-page", kind: "page", close: () => close.current() });
    // 打开后直接可打字搜索（推迟两帧，不挤进进场首帧）
    const id = requestAnimationFrame(() => requestAnimationFrame(() => { if (!p.focus) search.current?.focus({ preventScroll: true }); }));
    return () => { off(); cancelAnimationFrame(id); if (back?.isConnected) setTimeout(() => back.focus?.({ preventScroll: true }), 0); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.open]);
  useEffect(() => { if (!p.open) setQ(""); }, [p.open]);
  // 跳到某一行：滚进视野 + 一次 600ms 的底色提示（只动 opacity 的伪元素）
  useLayoutEffect(() => {
    if (!p.open || !p.focus) return;
    const el = body.current?.querySelector<HTMLElement>(`[data-row="${p.focus}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
  }, [p.open, p.focus]);

  const hits = useMemo(() => searchSettings(q), [q]);
  if (!shown) return null;
  const secIx = SECTIONS.findIndex((x) => x.id === sec);
  const rowsOf = (sec: SectionId) => ROWS.filter((r) => r.section === sec && (!hits || hits.rows.has(r.id)));

  return (
    <div className={"kset" + (closing ? " out" : "")} role="dialog" aria-modal="true" aria-label="设置">
      <nav className="kset-nav">
        <button type="button" className="kset-back" onClick={p.onClose}><Icon name="arrowLeft" size={16} color="currentColor" />返回应用<span className="kset-kbd">Esc</span></button>
        <label className="kset-search">
          <Icon name="search" size={14} color="currentColor" />
          <input ref={search} value={q} placeholder="搜索设置" aria-label="搜索设置" spellCheck={false}
            onChange={(e) => { setQ(e.target.value); body.current?.scrollTo({ top: 0 }); }}
            onKeyDown={(e) => { if (e.key === "Escape" && q) { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); setQ(""); } }} />
          {q && <button type="button" className="kset-clr" aria-label="清空搜索" onClick={() => { setQ(""); search.current?.focus(); }}><Icon name="xLine" size={12} color="currentColor" /></button>}
        </label>
        <div className="kset-navlist" role="tablist" aria-orientation="vertical">
          {!hits && secIx >= 0 && <b className="kset-pill" style={{ transform: `translateY(${secIx * 36}px)` }} />}
          {SECTIONS.map((s) => {
            const dim = !!hits && !hits.sections.has(s.id);
            return (
              <button type="button" key={s.id} role="tab" aria-selected={!hits && s.id === sec} className={"kset-nv" + (!hits && s.id === sec ? " on" : "") + (dim ? " dim" : "")}
                onClick={() => { setQ(""); setSec(s.id); body.current?.scrollTo({ top: 0 }); }}>
                <Icon name={s.icon} size={16} color="currentColor" />{s.label}
                {hits && hits.sections.has(s.id) && <span className="kset-cnt">{ROWS.filter((r) => r.section === s.id && hits.rows.has(r.id)).length}</span>}
              </button>
            );
          })}
        </div>
      </nav>
      {/* 顶部 46px：桌面壳里是拖窗口的区域 + 窗口按钮（设置页盖住了主界面的标题栏） */}
      <div className="kset-top">
        {window.kite?.window && <>
          <button type="button" className="ib" data-kite-window onClick={() => window.kite!.window!.minimize()} title="最小化"><Icon name="minusLine" size={12} color="currentColor" /></button>
          <button type="button" className="ib" data-kite-window onClick={() => window.kite!.window!.toggleMaximize()} title="最大化 / 还原"><Icon name="squareLine" size={12} color="currentColor" /></button>
          <button type="button" className="ib" data-kite-window onClick={() => window.kite!.window!.close()} title="关闭"><Icon name="xLine" size={12} color="currentColor" /></button>
        </>}
      </div>
      <main className="kset-main" ref={body}>
        {hits ? (
          <div className="kset-body" key={"q"}>
            <h1>搜索“{q.trim()}”</h1>
            {!hits.rows.size && (
              <div className="kset-empty">
                <EmptyArt className="kset-empty-art" />
                <div className="kset-empty-t">没找到“{q.trim()}”相关的设置</div>
                <div className="kset-empty-d">换个说法试试，或者点一个常用的：</div>
                <div className="kset-sugs">
                  {SEARCH_SUGGEST.map((w) => <button type="button" key={w} className="kset-sug" onClick={() => { setQ(w); search.current?.focus(); }}>{w}</button>)}
                </div>
              </div>
            )}
            {SECTIONS.filter((s) => hits.sections.has(s.id)).map((s) => (
              <Section key={s.id} p={pe} rows={rowsOf(s.id)} q={q} title={s.label} onGo={() => { setQ(""); setSec(s.id); }} />
            ))}
          </div>
        ) : (
          <div className="kset-body" key={sec}>
            <h1>{sectionLabel(sec)}</h1>
            <p className="kset-lede">{sectionLede(sec)}</p>
            <Section p={pe} rows={rowsOf(sec)} q="" />
          </div>
        )}
      </main>
    </div>
  );
}

/** 一个分区（或搜索结果里的一段）：按 group 分卡片 */
function Section({ p, rows, q, title, onGo }: { p: SettingsProps; rows: RowMeta[]; q: string; title?: string; onGo?: () => void }) {
  const groups: [string, RowMeta[]][] = [];
  for (const r of rows) { const g = groups.find(([n]) => n === r.group); if (g) g[1].push(r); else groups.push([r.group, [r]]); }
  return (
    <>
      {title && <button type="button" className="kset-sechd" onClick={onGo}>{title}<Icon name="caretR" size={12} color="currentColor" /></button>}
      {groups.map(([g, rs]) => (
        <section key={g} className="kset-grp">
          <div className="kset-gt">{g}</div>
          {rs[0]!.section === "keys" ? <KeysCard rows={rs} q={q} /> : (
            <div className="kset-card">{rs.map((r) => <Row key={r.id} r={r} q={q} p={p} />)}</div>
          )}
        </section>
      ))}
    </>
  );
}

const Hl = ({ text, q }: { text: string; q: string }) => <>{highlight(text, q).map((s, i) => (i % 2 ? <mark key={i}>{s}</mark> : s))}</>;

function Row({ r, q, p }: { r: RowMeta; q: string; p: SettingsProps }) {
  const c = control(r.id, p);
  return (
    <div className={"kset-row" + (c.below ? " below" : "") + (r.desc ? "" : " one")} data-row={r.id}>
      <div className="kset-rt">
        <div className="kset-title"><Hl text={r.title} q={q} /></div>
        {(c.desc ?? r.desc) && <div className={"kset-desc" + (c.warn ? " warn" : "")}><Hl text={c.desc ?? r.desc!} q={q} /></div>}
        {c.note && <div className="kset-note">{c.note}</div>}
      </div>
      {c.ctl && <div className="kset-ctl">{c.ctl}</div>}
      {c.below && <div className="kset-below">{c.below}</div>}
    </div>
  );
}

function KeysCard({ rows, q }: { rows: RowMeta[]; q: string }) {
  return (
    <div className="kset-card keys">
      {rows.map((r) => {
        const k = SHORTCUTS.find((x) => x.id === r.id)!;
        return <div key={r.id} className="kset-krow" data-row={r.id}><span><Hl text={r.title} q={q} /></span><Keys keys={k.keys} /></div>;
      })}
    </div>
  );
}

/** 每一行的控件（以及按状态变的说明） */
function control(id: string, p: SettingsProps): { ctl?: ReactNode; below?: ReactNode; desc?: string; note?: string; warn?: boolean } {
  const ui = p.ui, pet = p.pet, setUi = (k: Partial<UiPrefs>) => p.onUi({ ...ui, ...k }), setPet = (k: Partial<PetPrefs>) => p.onPet({ ...pet, ...k });
  switch (id) {
    case "project":
      return {
        desc: p.cwd ? p.cwd : "还没选项目文件夹",
        ctl: p.canPickProject ? <Btn onClick={p.onPickProject}>选择…</Btn> : undefined,
        note: p.canPickProject ? undefined : "网页版不能选文件夹：用桌面版，或在地址栏加 ?cwd=项目路径",
      };
    case "sendKey":
      return { ctl: <Seg label="发送键" items={[["enter", "Enter"], ["ctrl-enter", "Ctrl+Enter"]] as const} value={ui.sendKey} onPick={(v) => setUi({ sendKey: v })} /> };
    case "busySend":
      return { ctl: <Seg label="运行中继续发消息" items={[["steer", "插话"], ["queue", "排队"]] as const} value={ui.busySend} onPick={(v) => setUi({ busySend: v })} /> };
    case "autoVerify":
      return { ctl: <Toggle label="改完自动验证" on={p.autoVerify} onChange={p.onAutoVerify} /> };
    case "engine":
      return {
        ctl: <Seg label="智能体引擎" items={[["codex", "Codex"], ["kite", "Kite 自研"]] as const} value={ui.engine} onPick={(v) => setUi({ engine: v })} />,
        note: engineNote(ui.engine, p.engineStatus),
      };
    case "codexPath":
      return { below: <CodexPathField base={p.base} token={p.token} st={p.engineStatus} onStatus={p.onEngineStatus} /> };
    case "defaultModel": {
      const items = p.models.map((m) => ({ id: m.provider + "/" + m.model, label: m.name, sub: m.provider + " · " + m.model }));
      const cur = p.defaultModel ? p.defaultModel.provider + "/" + p.defaultModel.model : undefined;
      return {
        ctl: items.length
          ? <Dropdown label="默认模型" width={280} items={items} value={cur} placeholder="跟随配置" onPick={(v) => { const m = p.models.find((x) => x.provider + "/" + x.model === v); if (!m) return; if (p.onDefaultModel) p.onDefaultModel({ provider: m.provider, model: m.model }); else setUi({ defaultModel: { provider: m.provider, model: m.model } }); }} />
          : undefined,
        note: items.length ? defaultModelNote(p.defaultTarget ?? "local") : "还没有可用模型：先在下面填一个 API key。",
      };
    }
    case "apiKey":
      return { below: <QuickKey base={p.base} token={p.token} canSaveKey={p.canSaveKey} keyStorage={p.keyStorage} empty={!p.models.length} onSaved={p.onKeySaved} /> };
    case "providers":
      return desktop()
        ? { below: <ProviderManager onDone={p.onClose} /> }
        : { note: "网页版只能填 DeepSeek key（上一行）；其它服务、中转站、改默认请用桌面版。" };
    case "access":
      return {
        desc: p.canSetAccess ? ACCESS_INFO[p.access].desc : "还没连上会话，连上后在这里改",
        warn: p.access === "full",
        below: (
          <div className="kacc" role="radiogroup" aria-label="权限">
            {ACCESS_ORDER.map((a) => (
              <button type="button" key={a} role="radio" aria-checked={a === p.access} disabled={!p.canSetAccess} className={"kacc-o" + (a === p.access ? " on" : "") + (a === "full" ? " risky" : "")} onClick={() => p.onAccess(a)}>
                <span className="kacc-ic"><Icon name={ACCESS_ICON[a]} size={16} color="currentColor" /></span>
                <span className="kacc-tx"><b>{ACCESS_INFO[a].label}{a === "auto" ? "（默认）" : ""}</b><small>{ACCESS_INFO[a].desc}</small></span>
                <span className="kacc-ck">{a === p.access && <Icon name="checkLine" size={14} color="currentColor" />}</span>
              </button>
            ))}
          </div>
        ),
      };
    case "commandRules":
      return { below: <CommandRulesEditor base={p.base} token={p.token} /> };
    case "hooks":
      return { below: <HooksEditor base={p.base} token={p.token} cwd={p.cwd} /> };
    case "theme":
      return { ctl: <Seg label="主题" items={[["dark", "深色"], ["light", "浅色"]] as const} value={p.theme} onPick={p.onTheme} /> };
    case "seasonal":
      return { ctl: <Toggle label="季节感氛围" on={pet.weather} onChange={(on) => setPet({ weather: on })} /> };
    case "season":
      return { ctl: <Seg label="季节" items={[["auto", "自动"], ["winter", "冬"], ["spring", "春"], ["summer", "夏"], ["autumn", "秋"]] as const} value={ui.season} onPick={(v) => setUi({ season: v })} />, note: pet.weather ? undefined : "季节感氛围关着时不生效" };
    case "homeGlow":
      return { ctl: <Toggle label="首页光晕" on={ui.homeGlow} onChange={(on) => setUi({ homeGlow: on })} /> };
    case "pets":
      return { ctl: <Toggle label="显示桌宠" on={pet.pets} onChange={(on) => setPet({ pets: on })} />, note: "单击摸头、双击投喂小鱼干、按住拖动能拎起来；干活时会自己安静下来。" };
    case "minis":
      return { ctl: <Seg label="迷你蟹数量" items={[[0, "0"], [1, "1"], [2, "2"], [3, "3"]] as const} value={pet.minis} onPick={(v) => setPet({ minis: v })} /> };
    case "outfits":
      return {
        below: (
          <div className="kout">
            {MINI_PERSONA.map((m, i) => (
              <div key={m} className={"kout-r" + (i >= pet.minis ? " off" : "")}>
                <Canvas w={MINI_PREVIEW.w} h={MINI_PREVIEW.h} className="kout-pv" style={{ width: MINI_PREVIEW.w * MINI_PREVIEW.scale, height: MINI_PREVIEW.h * MINI_PREVIEW.scale }} draw={(x) => drawMiniPreview(x, m, pet.outfits[m])} deps={[m, pet.outfits[m]]} />
                <span className="kout-n">{MINI_NAME[m]}{i >= pet.minis && <small>没出场</small>}</span>
                <Seg label={`${MINI_NAME[m]}换装`} items={OUTFITS.map((o) => [o, OUTFIT_NAME[o]] as const)} value={pet.outfits[m]} onPick={(o) => setPet({ outfits: { ...pet.outfits, [m]: o } })} />
              </div>
            ))}
          </div>
        ),
      };
    case "motion":
      return {
        ctl: <Seg<Motion | "auto"> label="动效" items={[["auto", "跟随系统"], ["full", "完整"], ["reduced", "减少"], ["off", "静止"]]} value={pet.motion} onPick={(v) => setPet({ motion: v })} />,
        note: pet.motion === "auto" ? `系统“减少动态效果”${p.sysReduced ? "已开启 → 减少" : "未开启 → 完整"}` : undefined,
      };
    case "props":
      return { ctl: <Toggle label="摆件与昼夜" on={pet.props} onChange={(on) => setPet({ props: on })} /> };
    case "version":
      return { desc: `Kite 桌面端 ${KITE_VERSION}${desktop() ? "" : "（网页版）"}` };
    case "license":
      return { desc: "Kite © 2026 Kite contributors / Meinan818，以 GPL-3.0-only 开源。完整声明见安装目录 resources/licenses（LICENSE、NOTICE）。" };
    case "credits":
      return {
        below: (
          <div className="kcred">
            {CREDITS.map((c) => (
              <div key={c.name} className="kcred-r"><a href={c.url} target="_blank" rel="noreferrer">{c.name}</a><span>{c.by} · {c.license}{c.note ? ` · ${c.note}` : ""}</span></div>
            ))}
            <div className="kset-note">界面的过程链与部分视觉来自 Obsidian Prism（RMvdesi，GPL-3.0），按其 NOTICE 保留署名。Kite 不是 Obsidian Prism 官方版本，也未获其作者背书。</div>
          </div>
        ),
      };
  }
  return {};
}

/** 设置 → 权限 → 命令允许规则：读 config.json 的 commandRules，可逐条删除（“本会话都允许”写回的那些） */
function CommandRulesEditor(p: { base: string; token?: string | undefined }) {
  const [rules, setRules] = useState<Record<string, string> | null>(null);
  const [err, setErr] = useState("");
  const q = p.token ? `?token=${encodeURIComponent(p.token)}` : "";
  useEffect(() => {
    let live = true;
    fetch(`${p.base}/api/config/rules${q}`).then((r) => (r.ok ? r.json() as Promise<{ rules?: Record<string, string> }> : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j) => { if (live) setRules(j.rules ?? {}); })
      .catch((e) => { if (live) setErr(`读不到规则：${e instanceof Error ? e.message : e}`); });
    return () => { live = false; };
  }, [p.base, q]);
  const del = async (key: string) => {
    setErr("");
    try {
      const r = await fetch(`${p.base}/api/config/rules${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, decision: null }) });
      const j = await r.json().catch(() => ({})) as { rules?: Record<string, string>; error?: string };
      if (!r.ok) { setErr(j.error ?? `删除失败（${r.status}）`); return; }
      setRules(j.rules ?? {});
    } catch (e) { setErr(`删除失败：${e instanceof Error ? e.message : e}`); }
  };
  const label = (d: string) => d === "allow" ? "允许" : d === "deny" ? "禁止" : "先问";
  return (
    <div className="kqk">
      {rules === null && !err && <div className="kset-note">正在读…</div>}
      {err && <div className="kset-msg err">{err}</div>}
      {rules && Object.keys(rules).length === 0 && <div className="kset-note">还没有记住的规则。审批卡点“本会话都允许”的命令会写到这里。</div>}
      {rules && Object.entries(rules).map(([key, d]) => (
        <div className="kqk-row" key={key}>
          <span className="kin">{key} 开头 · {label(d)}</span>
          <Btn onClick={() => void del(key)}>删除</Btn>
        </div>
      ))}
    </div>
  );
}

interface HookView { hash: string; event: string; matcher?: string; command: string; source: string; scope: string }
interface HooksState { active: HookView[]; untrusted: HookView[]; errors: string[] }

/** 设置 → 权限 → 项目钩子：列当前项目的钩子，待信任的审阅后点「信任」才运行 */
function HooksEditor(p: { base: string; token?: string | undefined; cwd: string }) {
  const [st, setSt] = useState<HooksState | null>(null);
  const [err, setErr] = useState("");
  const q = p.token ? `?token=${encodeURIComponent(p.token)}` : "";
  useEffect(() => {
    if (!p.cwd) return;
    let live = true;
    fetch(`${p.base}/api/config/hooks${q}${q ? "&" : "?"}cwd=${encodeURIComponent(p.cwd)}`)
      .then((r) => (r.ok ? r.json() as Promise<HooksState> : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j) => { if (live) setSt(j); })
      .catch((e) => { if (live) setErr(`读不到钩子：${e instanceof Error ? e.message : e}`); });
    return () => { live = false; };
  }, [p.base, q, p.cwd]);
  const trust = async (hash: string) => {
    setErr("");
    try {
      const r = await fetch(`${p.base}/api/config/hooks${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd: p.cwd, hash }) });
      const j = await r.json().catch(() => ({})) as HooksState & { error?: string };
      if (!r.ok) { setErr(j.error ?? `信任失败（${r.status}）`); return; }
      setSt(j);
    } catch (e) { setErr(`信任失败：${e instanceof Error ? e.message : e}`); }
  };
  if (!p.cwd) return <div className="kqk"><div className="kset-note">还没选项目文件夹，选了项目再看它的钩子。</div></div>;
  const row = (h: HookView, trusted: boolean) => (
    <div className="kqk-row" key={h.hash + h.source}>
      <span className="kin">{h.event}{h.matcher ? ` · ${h.matcher}` : ""} · {h.command}</span>
      {trusted ? <span className="kset-note">生效中</span> : <Btn onClick={() => void trust(h.hash)}>信任并启用</Btn>}
    </div>
  );
  return (
    <div className="kqk">
      {st === null && !err && <div className="kset-note">正在读…</div>}
      {err && <div className="kset-msg err">{err}</div>}
      {st && st.active.length === 0 && st.untrusted.length === 0 && <div className="kset-note">这个项目没有钩子（.kite/hooks.json 或 .codex/hooks.json）。</div>}
      {st?.untrusted.map((h) => row(h, false))}
      {st?.active.map((h) => row(h, true))}
      {st?.errors.map((e) => <div className="kset-msg err" key={e}>{e}</div>)}
    </div>
  );
}

/** 设置 → 模型与引擎 → Codex 位置：留空 = 自动（安装包自带 → 用户目录 → PATH）；填了就只用它，指错了新对话会回退并说明 */
function CodexPathField(p: { base: string; token?: string | undefined; st?: EngineStatusView | undefined; onStatus?: ((st: EngineStatusView) => void) | undefined }) {
  const [val, setVal] = useState(p.st?.codexPath ?? "");
  const [seen, setSeen] = useState(p.st?.codexPath);
  if (seen !== p.st?.codexPath) { setSeen(p.st?.codexPath); setVal(p.st?.codexPath ?? ""); }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async (path: string | null) => {
    setErr(""); setBusy(true);
    try {
      const r = await fetch(`${p.base}/api/config/engine${p.token ? `?token=${encodeURIComponent(p.token)}` : ""}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ codexPath: path }) });
      const j = await r.json().catch(() => ({})) as EngineStatusView & { error?: string };
      if (!r.ok) { setErr(j.error ?? `保存失败（内核返回 ${r.status}）`); return; }
      p.onStatus?.(j);
      if (path === null) setVal("");
    } catch (e) { setErr(`保存失败：${e instanceof Error ? e.message : e}`); }
    finally { setBusy(false); }
  };
  const dirty = val.trim() !== (p.st?.codexPath ?? "");
  const note = codexWhereNote(p.st);
  return (
    <div className="kqk">
      <div className="kqk-row">
        <input className="kin" value={val} placeholder="自动（安装包自带）" spellCheck={false} autoComplete="off" aria-label="Codex 位置"
          onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void save(val.trim() || null); }} />
        <Btn pri disabled={busy || !dirty} onClick={() => void save(val.trim() || null)}>保存</Btn>
        {p.st?.codexPath && <Btn disabled={busy} onClick={() => void save(null)}>恢复自动</Btn>}
      </div>
      {note && <div className="kset-note">{note}</div>}
      {err && <div className="kset-msg err">{err}</div>}
    </div>
  );
}
