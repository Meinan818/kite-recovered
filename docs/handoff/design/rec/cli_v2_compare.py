"""左：设计稿 cli-v2.html 静帧（v2-stills/）  右：真终端录屏静帧（cli-real-*.png），拼成 design/compare-cli-*.png 用于逐项自审"""
from PIL import Image, ImageDraw, ImageFont
import os
D = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
font = ImageFont.truetype(os.path.join(D, "fonts/NotoSansSC-Regular.otf"), 30)
PAIRS = [("welcome", "v2-stills/s3.png", "cli-real-welcome.png"), ("working", "v2-stills/s17.png", "cli-real-working.png"), ("done", "v2-stills/s22.5.png", "cli-real-done.png")]
for name, a, b in PAIRS:
    L = Image.open(os.path.join(D, a)).convert("RGB"); R = Image.open(os.path.join(D, b)).convert("RGB").resize(L.size)
    W, H = L.size
    out = Image.new("RGB", (W * 2 + 24, H + 70), (8, 8, 10)); out.paste(L, (0, 70)); out.paste(R, (W + 24, 70))
    d = ImageDraw.Draw(out)
    d.text((24, 18), f"设计稿 cli-v2.html · {a.split('/')[-1]}", fill=(161, 161, 170), font=font)
    d.text((W + 48, 18), f"真终端 kite --demo（pty 录制）· {b}", fill=(237, 237, 240), font=font)
    out.resize((out.width // 2, out.height // 2), Image.LANCZOS).save(os.path.join(D, f"compare-cli-{name}.png"))
    print("compare", name)
