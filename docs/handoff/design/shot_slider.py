from playwright.sync_api import sync_playwright
import pathlib
p=pathlib.Path('slider.html').resolve()
with sync_playwright() as s:
    b=s.chromium.launch(); pg=b.new_page(viewport={'width':900,'height':520},device_scale_factor=2)
    pg.goto(f'file://{p}')
    fps=30; N=int(6.0*fps)
    for i in range(N):
        pg.evaluate(f'setT({i/fps})'); pg.screenshot(path=f'frames/f{i:04d}.png')
    b.close()
