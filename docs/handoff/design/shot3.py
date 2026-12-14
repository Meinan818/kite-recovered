from playwright.sync_api import sync_playwright
import pathlib,sys
p=pathlib.Path("v4.html").resolve()
stills=[float(x) for x in sys.argv[1:]]
with sync_playwright() as s:
    b=s.chromium.launch(); pg=b.new_page(viewport={'width':1440,'height':900},device_scale_factor=1)
    errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(f'file://{p}')
    if stills:
        for t in stills:
            pg.evaluate(f'setT({t})'); pg.screenshot(path=f'/tmp/s{t}.png')
    else:
        import os;os.makedirs("f4",exist_ok=True)
        fps=30;N=int(12.5*fps)
        for i in range(N):
            pg.evaluate(f'setT({i/fps})'); pg.screenshot(path=f'f4/f{i:04d}.png')
    print(errs)
    b.close()
