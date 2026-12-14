# 录真桌面端（kite/apps/desktop 的 vite build 产物，?demo&rec 模式）。
# 时钟由这里逐帧推进（window.kiteSetT），所有操作都是真实的键盘/鼠标事件：
# Tab 打开思考强度、数字键换档、回车发送、Ctrl+B/J 收栏、点标题栏按钮、拖右栏边、双击复原。
# 用法：python3 desktop_rec.py                → 逐帧截图到 fr/ （之后 ffmpeg 合成）
#       python3 desktop_rec.py 1.0 6.5 ...    → 只截这些时刻的静帧到 /tmp/d<t>.png
from playwright.sync_api import sync_playwright
import pathlib, sys, os, mimetypes, math

DIST = pathlib.Path(__file__).resolve().parents[2] / "kite/apps/desktop/dist"
PROMPT = "登录页点了“记住我”之后会直接闪退，帮我查一下并修好"
FPS = 30
END = 22.2
RANGE = (int(sys.argv[2]), int(sys.argv[3])) if len(sys.argv) > 3 and sys.argv[1] == "--range" else None
stills = [] if RANGE else [float(x) for x in sys.argv[1:]]

# 时间表（秒）
T = dict(tab=0.3, l1=0.75, l3=1.15, l4=1.55, send=2.75, kB1=13.2, kJ1=14.2,
         curIn=15.6, clickR=16.5, kB2=17.2, toEdge=(17.5, 18.15), down=18.35, drag=(18.4, 19.2), up=19.3, dbl=19.85)
BTN = None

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
    done = set(); edge0 = None; drag_from = None
    def once(k, at, t, fn):
        if t >= at and k not in done: done.add(k); fn()
    def frame(t):
        global BTN
        pg.evaluate(f"kiteSetT({t})")
        once("tab", T["tab"], t, lambda: (pg.focus("textarea"), pg.keyboard.press("Tab")))
        once("l1", T["l1"], t, lambda: pg.keyboard.press("1"))
        once("l3", T["l3"], t, lambda: pg.keyboard.press("3"))
        once("l4", T["l4"], t, lambda: pg.keyboard.press("4"))
        once("send", T["send"], t, lambda: (pg.fill("textarea", PROMPT), pg.press("textarea", "Enter")))
        once("kB1", T["kB1"], t, lambda: pg.keyboard.press("Control+b"))
        once("kJ1", T["kJ1"], t, lambda: pg.keyboard.press("Control+j"))
        # 光标：出现 → 移到标题栏右按钮 → 点击
        if T["curIn"] <= t < T["clickR"]:
            if BTN is None:
                bb = pg.locator(".title .tbtn").nth(1).bounding_box(); BTN = (bb["x"] + bb["width"]/2 - 3, bb["y"] + bb["height"]/2 - 3)
            u = ease((t - T["curIn"]) / (T["clickR"] - .1 - T["curIn"]))
            pg.mouse.move(980 + (BTN[0]-980)*u, 560 + (BTN[1]-560)*u)
        once("clickR", T["clickR"], t, lambda: pg.mouse.click(*BTN))
        once("kB2", T["kB2"], t, lambda: pg.keyboard.press("Control+b"))
        a, z = T["toEdge"]
        if a <= t <= z + .05:
            gb = pg.locator(".grip").nth(1).bounding_box(); ex, ey = gb["x"] + 4, 480
            u = ease((t - a) / (z - a)); pg.mouse.move(BTN[0] + (ex - BTN[0])*u, BTN[1] + (ey - BTN[1])*u)
        def down():
            global drag_from
            gb = pg.locator(".grip").nth(1).bounding_box(); drag_from = (gb["x"] + 4, 480); pg.mouse.move(*drag_from); pg.mouse.down()
        once("down", T["down"], t, down)
        a, z = T["drag"]
        if a <= t <= z + .05 and drag_from:
            u = ease((t - a) / (z - a)); pg.mouse.move(drag_from[0] - 152*u, 480)
        once("up", T["up"], t, lambda: pg.mouse.up())
        def dbl():
            gb = pg.locator(".grip").nth(1).bounding_box(); pg.mouse.move(gb["x"] + 4, 480); pg.mouse.dblclick(gb["x"] + 4, 480)
        once("dbl", T["dbl"], t, dbl)
        pg.evaluate(f"kiteSetT({t})")
    if stills:
        # 静帧也要按顺序把之前的操作都走一遍
        N = int(max(stills) * FPS) + 1; want = {round(x * FPS): x for x in stills}
        for i in range(N + 1):
            frame(i / FPS)
            if i in want: pg.screenshot(path=f"/tmp/d{want[i]}.png")
    else:
        # 分段录（每段都从 0 重放操作，只在本段截图），避免单条命令超时
        out = pathlib.Path(__file__).resolve().parent / "fr"; out.mkdir(exist_ok=True)
        a, z = RANGE or (0, int(END * FPS))
        for i in range(min(z, int(END * FPS))):
            frame(i / FPS)
            if i >= a: pg.screenshot(path=str(out / f"f{i:04d}.jpg"), type="jpeg", quality=93)
    print("errors:", errs)
    b.close()
