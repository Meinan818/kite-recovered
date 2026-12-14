# 左：设计稿 v4（shot4.py 静帧）  右：真桌面端（desktop_rec.py 静帧），拼成对比图 design/compare-*.png
from PIL import Image, ImageDraw, ImageFont
import subprocess, pathlib, sys
D = pathlib.Path(__file__).resolve().parent.parent
PAIRS = [("idle", 1.6, 1.4), ("working", 7.2, 8.75), ("done", 11.5, 13.0), ("drag", 20.4, 18.9)]
subprocess.run(["python3", "shot4.py", *[str(a) for _, a, _ in PAIRS]], cwd=D, check=True)
subprocess.run(["python3", "rec/desktop_rec.py", *[str(b) for _, _, b in PAIRS]], cwd=D, check=True)
font = ImageFont.truetype("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 26) if pathlib.Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc").exists() else ImageFont.truetype(str(D/"fonts/NotoSansSC-Regular.otf"), 26)
for name, a, b in PAIRS:
    L = Image.open(f"/tmp/s{a}.png").convert("RGB"); R = Image.open(f"/tmp/d{b}.png").convert("RGB")
    W, H = L.size; out = Image.new("RGB", (W*2 + 24, H + 64), (8, 8, 10))
    out.paste(L, (0, 64)); out.paste(R, (W + 24, 64))
    d = ImageDraw.Draw(out)
    d.text((24, 16), f"设计稿 v4 · t={a}s", fill=(161, 161, 170), font=font)
    d.text((W + 48, 16), f"真桌面端 apps/desktop · t={b}s", fill=(237, 237, 240), font=font)
    out.resize((out.width // 2, out.height // 2), Image.LANCZOS).save(D / f"compare-{name}.png")
    print("compare", name)
