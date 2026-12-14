# 用法：python3 shot_pets.py still 3.2 10.5 ...   （静帧 -> pets-stills/tmp_<t>.png）
#       python3 shot_pets.py frames 0 300          （第 0..299 帧 -> ../work/pets_frames/f%04d.jpg，30fps）
from playwright.sync_api import sync_playwright
import pathlib,sys,os
p=pathlib.Path(__file__).with_name("pets.html").resolve()
mode=sys.argv[1]; args=sys.argv[2:]
q="?rec"+("&light" if os.environ.get("LIGHT") else "")
with sync_playwright() as s:
    b=s.chromium.launch(); pg=b.new_page(viewport={'width':1440,'height':900},device_scale_factor=2)
    errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(f'file://{p}{q}'); pg.wait_for_timeout(300)
    if mode=="still":
        os.makedirs(p.parent/"pets-stills",exist_ok=True)
        for t in args:
            pg.evaluate(f'setT({t})'); pg.screenshot(path=str(p.parent/"pets-stills"/f"tmp_{t}.png"))
    else:
        out=p.parent.parent/"work"/"pets_frames"; os.makedirs(out,exist_ok=True)
        a,z=int(args[0]),int(args[1])
        for i in range(a,z):
            pg.evaluate(f'setT({i/30})'); pg.screenshot(path=str(out/f"f{i:04d}.jpg"),type="jpeg",quality=94)
    print("errors:",errs[:5])
    b.close()
