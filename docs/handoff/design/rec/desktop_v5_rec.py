# 录真桌面端 v5（kite/apps/desktop 的 vite build 产物，?demo&rec 模式）。
# 时钟由这里逐帧推进（window.kiteSetT），所有操作都是真实的键盘/鼠标事件：
# 开场 → 点模型下拉、↑↓ 回车换模型 → Tab 思考强度、3/4 换档 → 逐字输入并回车发送 → 思考链 → 审批（回车允许）
# → 完成收拢 → Ctrl+K 命令面板（输入、↓、回车）→ Ctrl+B 收左栏 → 拖右栏边 → 双击复原 → Ctrl+B 展开。
# 用法：python3 desktop_v5_rec.py 0.4 8 ...      → 只截这些时刻的静帧到 /tmp/v5_<t>.png
#       python3 desktop_v5_rec.py --range a b    → 逐帧截第 a..b 帧到 fr5/（分段录，避免单条命令超时）
from playwright.sync_api import sync_playwright
import pathlib, sys, mimetypes

DIST = pathlib.Path(__file__).resolve().parents[2] / "kite/apps/desktop/dist"
PROMPT = "登录页点了“记住我”之后会直接闪退，帮我查一下并修好"
FPS = 30
END = 28.6
RANGE = (int(sys.argv[2]), int(sys.argv[3])) if len(sys.argv) > 3 and sys.argv[1] == "--range" else None
stills = [] if RANGE else [float(x) for x in sys.argv[1:]]

# 时间表（秒）
T = dict(curIn=0.5, clickModel=1.35, d1=1.85, d2=2.3, pick=2.85,
         tab=3.4, l3=3.85, l4=4.25, type=(5.1, 6.3), send=6.6,
         allow=14.9,
         palK=20.0, q=[(20.55, "r"), (20.72, "e"), (20.9, "m")], pdown=21.5, prun=22.25,
         kB1=23.1, toEdge=(23.5, 24.2), down=24.35, drag=(24.4, 25.25), up=25.35, dbl=26.1, kB2=27.2)

def ease(x): x = min(1, max(0, x)); return 4*x*x*x if x < .5 else 1 - (-2*x+2)**3/2

def route(r):
    url = r.request.url.split("?")[0]
    path = url.split("kite.local", 1)[1] or "/"
    f = DIST / (path.lstrip("/") or "index.html")
    if not f.exists() or f.is_dir(): f = DIST / "index.html"
    r.fulfill(body=f.read_bytes(), content_type=mimetypes.guess_type(str(f))[0] or "text/html")

with sync_playwright() as s:
    b = s.chromium.launch(); pg = b.new_page(viewport={'width': 1440, 'height': 900}, device_scale_factor=1)
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: m.type == 'error' and errs.append(m.text))
    pg.route("http://kite.local/**", route)
    pg.goto("http://kite.local/?demo&rec"); pg.wait_for_function("!!window.kiteSetT"); pg.evaluate("document.fonts.ready")
    done = set(); st = {"typed": 0, "btn": None, "edge": None, "drag": None, "start": (980, 600)}
    def once(k, at, t, fn):
        if t >= at and k not in done: done.add(k); fn()
    def center(sel, i=0):
        bb = pg.locator(sel).nth(i).bounding_box(); return (bb["x"] + bb["width"]/2, bb["y"] + bb["height"]/2)
    def frame(t):
        pg.evaluate(f"kiteSetT({t})")
        # 1. 光标移到模型胶囊并点开下拉
        if T["curIn"] <= t < T["clickModel"]:
            if st["btn"] is None: st["btn"] = center(".row .pill", 1)
            u = ease((t - T["curIn"]) / (T["clickModel"] - .08 - T["curIn"])); a = st["start"]; bx, by = st["btn"]
            pg.mouse.move(a[0] + (bx - a[0])*u, a[1] + (by - a[1])*u)
        once("clickModel", T["clickModel"], t, lambda: pg.mouse.click(*st["btn"]))
        once("d1", T["d1"], t, lambda: pg.keyboard.press("ArrowDown"))
        once("d2", T["d2"], t, lambda: pg.keyboard.press("ArrowDown"))
        once("pick", T["pick"], t, lambda: pg.keyboard.press("Enter"))
        # 选完把光标挪开（不然胶囊一直是悬停态）
        if T["pick"] + .1 <= t <= T["pick"] + .6:
            u = ease((t - T["pick"] - .1) / .5); bx, by = st["btn"]; pg.mouse.move(bx + (700 - bx)*u, by + (600 - by)*u)
        # 2. 思考强度
        once("tab", T["tab"], t, lambda: (pg.focus("textarea"), pg.keyboard.press("Tab")))
        once("l3", T["l3"], t, lambda: pg.keyboard.press("3"))
        once("l4", T["l4"], t, lambda: pg.keyboard.press("4"))
        # 3. 逐字输入 + 发送
        a, z = T["type"]
        if a <= t <= z + .05:
            n = int(len(PROMPT) * min(1, (t - a) / (z - a)))
            if n > st["typed"]: pg.focus("textarea"); pg.keyboard.insert_text(PROMPT[st["typed"]:n]); st["typed"] = n
        once("send", T["send"], t, lambda: pg.keyboard.press("Enter"))
        # 4. 审批：回车允许
        once("allow", T["allow"], t, lambda: pg.keyboard.press("Enter"))
        # 5. 命令面板
        once("palK", T["palK"], t, lambda: pg.keyboard.press("Control+k"))
        for i, (at, ch) in enumerate(T["q"]): once(f"q{i}", at, t, lambda ch=ch: pg.keyboard.type(ch))
        once("pdown", T["pdown"], t, lambda: pg.keyboard.press("ArrowDown"))
        once("prun", T["prun"], t, lambda: pg.keyboard.press("Enter"))
        # 6. 收左栏、拖右栏、双击复原、展开
        once("kB1", T["kB1"], t, lambda: pg.keyboard.press("Control+b"))
        a, z = T["toEdge"]
        if a <= t <= z + .05:
            gb = pg.locator(".grip").last.bounding_box(); ex, ey = gb["x"] + 4, 470
            if st["edge"] is None: st["edge"] = (700, 600)
            u = ease((t - a) / (z - a)); sx, sy = st["edge"]; pg.mouse.move(sx + (ex - sx)*u, sy + (ey - sy)*u)
        def down():
            gb = pg.locator(".grip").last.bounding_box(); st["drag"] = (gb["x"] + 4, 470); pg.mouse.move(*st["drag"]); pg.mouse.down()
        once("down", T["down"], t, down)
        a, z = T["drag"]
        if a <= t <= z + .05 and st["drag"]:
            u = ease((t - a) / (z - a)); pg.mouse.move(st["drag"][0] - 150*u, 470)
        once("up", T["up"], t, lambda: pg.mouse.up())
        def dbl():
            gb = pg.locator(".grip").last.bounding_box(); pg.mouse.move(gb["x"] + 4, 470); pg.mouse.dblclick(gb["x"] + 4, 470)
        once("dbl", T["dbl"], t, dbl)
        once("kB2", T["kB2"], t, lambda: pg.keyboard.press("Control+b"))
        pg.evaluate(f"kiteSetT({t})")
    if stills:
        N = int(max(stills) * FPS) + 1; want = {round(x * FPS): x for x in stills}
        for i in range(N + 1):
            frame(i / FPS)
            if i in want: pg.screenshot(path=f"/tmp/v5_{want[i]}.png")
    else:
        out = pathlib.Path(__file__).resolve().parent / "fr5"; out.mkdir(exist_ok=True)
        a, z = RANGE or (0, int(END * FPS))
        for i in range(min(z, int(END * FPS))):
            frame(i / FPS)
            if i >= a: pg.screenshot(path=str(out / f"f{i:04d}.jpg"), type="jpeg", quality=93)
    print("errors:", errs)
    b.close()
