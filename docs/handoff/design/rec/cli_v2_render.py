"""
把 cli_v2_rec.py 录下的终端帧画成图：画法与设计稿 design/cli-v2.html 的 draw() 一致
（同样的窗口外框、字体、10×22 字格、方块/盲文/框线手绘），这样真终端和设计稿能逐帧对比。
输出 1920×1200（设计稿截图同为 1600×1000 × 1.2）。

用法（在 design/ 目录下）：
  python3 rec/cli_v2_render.py still 2.0 cli-real-welcome.png   # 某一时刻的静帧
  python3 rec/cli_v2_render.py frames 0 300                       # 渲染第 0~299 帧到 /tmp/kite_rec/f/（30fps，可分段跑）
  python3 rec/cli_v2_render.py encode cli-v2-real-demo.mp4
"""
import pickle, sys, os, math, subprocess, time
from PIL import Image, ImageDraw, ImageFont, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
DESIGN = os.path.dirname(HERE)
SRC = "/tmp/kite_rec"
D = pickle.load(open(f"{SRC}/frames.pkl", "rb"))
COLS, ROWS, POOL, FRAMES = D["cols"], D["rows"], D["pool"], D["frames"]
S = 1.2
CW, CH = 10 * S, 22 * S
W, H = int(1600 * S), int(1000 * S)
FPS = 30

F = os.path.join(DESIGN, "fonts")
LAT = ImageFont.truetype(f"{F}/JetBrainsMono-Regular.ttf", round(16 * S))
LATB = ImageFont.truetype(f"{F}/JetBrainsMono-Bold.ttf", round(16 * S))
CJK = ImageFont.truetype(f"{F}/NotoSansSC-Regular.otf", round(18.5 * S))
UI = ImageFont.truetype(f"{F}/JetBrainsMono-Regular.ttf", round(12 * S))
UICJK = ImageFont.truetype(f"{F}/NotoSansSC-Regular.otf", round(12 * S))
from fontTools.ttLib import TTFont
SYM = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", round(15 * S))
CM_LAT = TTFont(f"{F}/JetBrainsMono-Regular.ttf").getBestCmap()
CM_CJK = TTFont(f"{F}/NotoSansSC-Regular.otf").getBestCmap()
CM_SYM = TTFont("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf").getBestCmap()


def pick_font(ch, wide, bold):
    """像终端一样按字形覆盖回退：等宽拉丁 → 中文 → 符号"""
    o = ord(ch)
    if (wide or o > 0x2E80) and o in CM_CJK and not (o in CM_SYM and o < 0x2E80):
        return CJK
    if o in CM_LAT:
        return LATB if bold else LAT
    if o in CM_SYM:
        return SYM
    return CJK


NAMED = {"black": "#000000", "red": "#e06c75", "green": "#7ec699", "brown": "#e5c07b", "yellow": "#e5c07b", "blue": "#61afef", "magenta": "#c678dd", "cyan": "#56b6c2", "white": "#e6e6e6"}
DEFAULT_FG = "#a6a6b0"


def col(v, bg):
    if v == "default":
        return None if bg else DEFAULT_FG
    if v in NAMED:
        return NAMED[v]
    if isinstance(v, str) and len(v) == 6:
        return "#" + v
    return None if bg else DEFAULT_FG


def background():
    """页面 + 光晕 + Windows Terminal 窗口（同设计稿的 #wall / #win）"""
    img = Image.new("RGB", (W, H), "#060607")
    glow = Image.new("RGB", (W, H), "#060607")
    g = ImageDraw.Draw(glow)
    sc = lambda *a: tuple(int(x * S) for x in a)
    g.ellipse(sc(-240, -300, 660, 320), fill="#2b2342")
    g.ellipse(sc(1060, 700, 1820, 1320), fill="#4a2619")
    g.ellipse(sc(620, 420, 1120, 820), fill="#1a1a24")
    glow = glow.filter(ImageFilter.GaussianBlur(int(140 * S)))
    img = Image.blend(img, glow, 0.55)
    # 窗口阴影
    sh = Image.new("L", (W, H), 0)
    ImageDraw.Draw(sh).rounded_rectangle(sc(38, 64, 1562, 1016), int(12 * S), fill=150)
    sh = sh.filter(ImageFilter.GaussianBlur(int(40 * S)))
    img.paste(Image.new("RGB", (W, H), "#000000"), (0, 0), sh)
    # 窗口：半透明深色（亚克力）
    win = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    wd = ImageDraw.Draw(win)
    wd.rounded_rectangle(sc(38, 24, 1562, 976), int(12 * S), fill=(14, 14, 17, 214), outline=(255, 255, 255, 18))
    img = Image.alpha_composite(img.convert("RGBA"), win).convert("RGB")
    return img


BG = background()
ORIGIN = (int((38 + 12) * S), int((24 + 40) * S))


def titlebar(img, title):
    d = ImageDraw.Draw(img)
    sc = lambda v: int(v * S)
    x0, y0 = sc(38 + 12), sc(24 + 4)
    tw = int(d.textlength(title, font=UICJK)) + sc(50)
    d.rounded_rectangle((x0, y0, x0 + tw, y0 + sc(28) + 6), sc(8), fill="#1b1b1f")
    d.rectangle((x0 + sc(14), y0 + sc(10), x0 + sc(22), y0 + sc(18)), fill="#e0825f")
    d.text((x0 + sc(30), y0 + sc(14)), title, font=UICJK, fill="#d6d6dc", anchor="lm")
    d.text((x0 + tw + sc(16), y0 + sc(14)), "＋", font=UICJK, fill="#8a8a94", anchor="lm")
    for i, ch in enumerate(["─", "▢", "✕"]):
        d.text((sc(1562 - 150 + i * 44 + 22), y0 + sc(14)), ch, font=SYM, fill="#77777f", anchor="mm")


QUAD = {"▘": 1, "▝": 2, "▀": 3, "▖": 4, "▌": 5, "▞": 6, "▛": 7, "▗": 8, "▚": 9, "▐": 10, "▜": 11, "▄": 12, "▙": 13, "▟": 14, "█": 15}
ROWCACHE = {}


def draw_row(k):
    """一行画成透明底的条带（同一行内容只画一次）"""
    if k in ROWCACHE:
        return ROWCACHE[k]
    row = POOL[k]
    hh = math.ceil(CH) + 1
    im = Image.new("RGBA", (int(COLS * CW) + 2, hh), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for x, (ch, fg, bg, bold, strike, rev) in enumerate(row):
        if ch == "":
            continue
        wide = x + 1 < COLS and row[x + 1][0] == ""
        F_, B_ = col(fg, False), col(bg, True)
        if rev:
            F_, B_ = (B_ or "#0e0e11"), F_
        px, w = x * CW, CW * (2 if wide else 1)
        if B_:
            d.rectangle((round(px), 0, round(px + w) - 1, hh - 1), fill=B_)
    d = ImageDraw.Draw(im)
    for x, (ch, fg, bg, bold, strike, rev) in enumerate(row):
        if ch in ("", " "):
            continue
        wide = x + 1 < COLS and row[x + 1][0] == ""
        F_ = col(fg, False)
        if rev:
            F_ = col(bg, True) or "#0e0e11"
        px = x * CW
        w = CW * (2 if wide else 1)
        H2, W2 = CH / 2, CW / 2
        R = lambda a, b, ww, h: d.rectangle((round(px + a), round(b), round(px + a + ww) - 1, round(b + h) - 1), fill=F_)
        if ch == "█": R(0, 0, CW, CH); continue
        if ch == "▀": R(0, 0, CW, H2); continue
        if ch == "▄": R(0, H2, CW, CH - H2); continue
        if ch in "▁▂▃▅▆▇":
            hgt = {"▁": 3, "▂": 6, "▃": 9, "▅": 14, "▆": 17, "▇": 20}[ch] * S
            R(0, CH - hgt, CW, hgt); continue
        if ch == "▍": R(0, 0, 3 * S, CH); continue
        if ch == "▎": R(0, 0, 2 * S, CH); continue
        if ch == "─": R(0, H2, CW, max(1, S)); continue
        if ch == "│": R(W2, 0, max(1, S), CH); continue
        if ch == "━": R(0, H2 - 2 * S, CW, 4 * S); continue
        if ch == "┃": R(W2 - 1 * S, 0, 2 * S, CH); continue
        if ch in "■▰":
            d.rounded_rectangle((round(px + 1 * S), round(6 * S), round(px + CW - 1 * S), round(CH - 6 * S)), radius=2 * S, fill=F_); continue
        if ch == "⎿": R(3 * S, 0, max(1, S), H2 + 1); R(3 * S, H2, CW - 3 * S, max(1, S)); continue
        if ch in "○◔◑◕●":
            kq = "○◔◑◕●".index(ch); cx, cy, r = px + W2, H2, 4.6 * S
            d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=F_, width=max(1, round(1.4 * S)))
            if kq:
                d.pieslice((cx - r, cy - r, cx + r, cy + r), -90, -90 + 360 * kq / 4, fill=F_)
            continue
        if ch in QUAD:
            q = QUAD[ch]
            if q & 1: R(0, 0, W2, H2)
            if q & 2: R(W2, 0, W2, H2)
            if q & 4: R(0, H2, W2, CH - H2)
            if q & 8: R(W2, H2, W2, CH - H2)
            continue
        o = ord(ch)
        if 0x2800 <= o <= 0x28FF:
            bits = o - 0x2800
            for i, (dx, dy) in enumerate([(0, 0), (0, 1), (0, 2), (1, 0), (1, 1), (1, 2), (0, 3), (1, 3)]):
                if bits & (1 << i):
                    cx, cy, r = px + (2.8 + dx * 4.4) * S, (3.4 + dy * 5) * S, 1.25 * S
                    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=F_)
            continue
        if ch == "⏵":  # 多数字体没有，手画小三角
            d.polygon([(px + 2 * S, H2 - 4.5 * S), (px + 2 * S, H2 + 4.5 * S), (px + 8 * S, H2)], fill=F_); continue
        f = pick_font(ch, wide, bold)
        if f is SYM:
            d.text((px + w / 2, H2 + 1 * S), ch, font=f, fill=F_, anchor="mm")
        else:
            d.text((px + (0.5 * S if wide else 0), H2 + 1 * S), ch, font=f, fill=F_, anchor="lm")
        if strike:
            R(0, H2, w, max(1, S))
    ROWCACHE[k] = im
    return im


def frame_at(t):
    best = FRAMES[0]
    for fr in FRAMES:
        if fr[0] <= t:
            best = fr
        else:
            break
    return best


def render(fr):
    img = BG.copy()
    titlebar(img, fr[1] or "kite")
    ox, oy = ORIGIN
    for y, k in enumerate(fr[2]):
        strip = draw_row(k)
        img.paste(strip, (ox, oy + round(y * CH)), strip)
    return img


mode = sys.argv[1] if len(sys.argv) > 1 else "still"
END = FRAMES[-1][0]
if mode == "still":
    for i in range(2, len(sys.argv), 2):
        t, name = float(sys.argv[i]), sys.argv[i + 1]
        render(frame_at(t)).save(os.path.join(DESIGN, name) if not name.startswith("/") else name)
        print("still", t, name)
elif mode == "frames":
    os.makedirs(f"{SRC}/f", exist_ok=True)
    a, n = int(sys.argv[2]), int(sys.argv[3])
    t0 = time.time(); last_key = None; last_path = None
    for i in range(a, min(a + n, int(END * FPS) + 1)):
        p = f"{SRC}/f/f{i:04d}.jpg"
        if os.path.exists(p):
            continue
        if time.time() - t0 > 100:
            break
        fr = frame_at(i / FPS)
        key = (fr[1], tuple(fr[2]))
        if key == last_key and last_path:
            os.link(last_path, p) if not os.path.exists(p) else None
            continue
        render(fr).save(p, quality=92)
        last_key, last_path = key, p
    print("done up to", i, "of", int(END * FPS))
elif mode == "encode":
    out = os.path.join(DESIGN, sys.argv[2] if len(sys.argv) > 2 else "cli-v2-real-demo.mp4")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-framerate", str(FPS), "-i", f"{SRC}/f/f%04d.jpg", "-c:v", "libx264", "-preset", "medium", "-crf", "18",
                    "-pix_fmt", "yuv420p", "-movflags", "+faststart", out], check=True)
    print("ok", out)
elif mode == "info":
    print("frames", len(FRAMES), "end", END, "finish", D.get("finish"))
