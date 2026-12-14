from playwright.sync_api import sync_playwright
import pathlib
p=pathlib.Path('mock.html').resolve()
with sync_playwright() as s:
    b=s.chromium.launch(); pg=b.new_page(viewport={'width':1440,'height':900},device_scale_factor=1.5)
    for t in ['glass','aurora','warm']:
        pg.goto(f'file://{p}?t={t}'); pg.wait_for_timeout(300); pg.screenshot(path=f'style-{t}.png')
    b.close()
