# 从设计稿 v4.html 截出“浏览器”标签里的网页画面，作为桌面端演示模式的 browser.frame 截图帧
from playwright.sync_api import sync_playwright
import pathlib
p=pathlib.Path(__file__).resolve().parent.parent/"v4.html"
out=pathlib.Path(__file__).resolve().parents[2]/"kite/apps/desktop/public/demo"
with sync_playwright() as s:
    b=s.chromium.launch(); pg=b.new_page(viewport={'width':1440,'height':900},device_scale_factor=2)
    pg.goto(f'file://{p}')
    for i in range(12):
        pg.evaluate(f'setT({5.3+i*0.12})')
        pg.evaluate('document.getElementById("atag").style.display="none";document.querySelector(".page").style.borderRadius="0";document.querySelector(".page").style.border="0"')
        pg.locator('.page').screenshot(path=str(out/f'frame{i}.jpg'),type='jpeg',quality=88)
    b.close()
