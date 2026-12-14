# 融合版设计稿：静帧 / 逐帧录制。用法：
#   python3 fusion_shot.py stills 1.0 2.5 ...      -> /tmp/fu_<t>.png（2x）
#   python3 fusion_shot.py frames START END         -> ../work/fu_frames/f%04d.jpg（30fps，1x）
from playwright.sync_api import sync_playwright
import pathlib,sys,os
p=pathlib.Path(__file__).with_name("fusion.html").resolve()
mode=sys.argv[1]
with sync_playwright() as s:
    b=s.chromium.launch()
    dpr=2 if mode=="stills" else 1
    pg=b.new_page(viewport={'width':1440,'height':900},device_scale_factor=dpr)
    errs=[];pg.on('pageerror',lambda e:errs.append(str(e)));pg.on('console',lambda m:errs.append(m.text) if m.type=='error' else None)
    pg.goto(f'file://{p}');pg.wait_for_timeout(400)
    if mode=="stills":
        for t in sys.argv[2:]:
            pg.evaluate(f'setT({t})');pg.screenshot(path=f'/tmp/fu_{t}.png')
    else:
        out=pathlib.Path(__file__).parent.parent/"work"/"fu_frames";os.makedirs(out,exist_ok=True)
        a,bb=int(sys.argv[2]),int(sys.argv[3])
        for i in range(a,bb):
            pg.evaluate(f'setT({i/30})');pg.screenshot(path=str(out/f'f{i:04d}.jpg'),type='jpeg',quality=93)
    print(errs[:5])
    b.close()
