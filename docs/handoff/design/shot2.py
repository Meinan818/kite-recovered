from playwright.sync_api import sync_playwright
import pathlib,sys
p=pathlib.Path('mock2.html').resolve()
with sync_playwright() as s:
    b=s.chromium.launch(); pg=b.new_page(viewport={'width':1440,'height':900},device_scale_factor=1.5)
    pg.goto(f'file://{p}?tab=web'); print(pg.eval_on_selector('#msel','e=>JSON.stringify(e.getBoundingClientRect())'))
    pg.screenshot(path='v2-browser.png')
    pg.goto(f'file://{p}?tab=files&menu=1'); pg.screenshot(path='v2-files-model.png')
    b.close()
