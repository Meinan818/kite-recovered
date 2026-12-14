"""
CLI v2 设计稿截图/录屏。
用法（在 design/ 目录下）：
  python3 shot_cli_v2.py still 2 6.5 9            # 截静帧到 v2-stills/s<t>.png
  python3 shot_cli_v2.py frames 0 300             # 录第 0~299 帧到 fc2/（30fps），可分段跑
  python3 shot_cli_v2.py encode                   # fc2/*.png → cli-v2-demo.mp4
"""
from playwright.sync_api import sync_playwright
import pathlib, sys, os, subprocess

HERE = pathlib.Path(__file__).resolve().parent
PAGE = HERE / "cli-v2.html"
FPS = 30
END = 25.5

def open_page(s):
    b = s.chromium.launch()
    pg = b.new_page(viewport={"width": 1600, "height": 1000}, device_scale_factor=1.2)
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(f"file://{PAGE}")
    pg.evaluate("document.fonts.ready.then(()=>1)")
    pg.wait_for_timeout(300)
    return b, pg, errs

mode = sys.argv[1] if len(sys.argv) > 1 else "still"
if mode == "encode":
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-framerate", str(FPS), "-i", str(HERE / "fc2/f%04d.jpg"),
                    "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
                    str(HERE / "cli-v2-demo.mp4")], check=True)
    print("ok")
    sys.exit()

with sync_playwright() as s:
    b, pg, errs = open_page(s)
    if mode == "still":
        out = HERE / "v2-stills"; out.mkdir(exist_ok=True)
        for a in sys.argv[2:]:
            pg.evaluate(f"setT({float(a)})")
            pg.screenshot(path=str(out / f"s{a}.png"))
    else:
        out = HERE / "fc2"; out.mkdir(exist_ok=True)
        a, n = int(sys.argv[2]), int(sys.argv[3])
        last = int(END * FPS)
        import time; t0 = time.time()
        for i in range(a, min(a + n, last)):
            f = out / f"f{i:04d}.jpg"
            if f.exists(): continue
            if time.time() - t0 > 100: break   # 沙箱单条命令有时限，分批跑，已存在的帧会跳过
            pg.evaluate(f"setT({i / FPS})")
            pg.screenshot(path=str(f), type="jpeg", quality=93)
    print("errors:", errs)
    b.close()
