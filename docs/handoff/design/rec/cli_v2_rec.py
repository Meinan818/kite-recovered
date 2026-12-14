"""
真终端录屏（CLI v2）：在伪终端（pty，150×40，真彩色）里跑 `kite --demo`，用 pyte 当终端模拟器逐帧抓屏，
按剧本打字、遇到审批按回车确认、完成后再录几秒。帧存成 /tmp/kite_rec/frames.pkl（行内容去重），
再由 cli_v2_render.py 画成 PNG / MP4。

用法（在 design/ 目录下）：
  python3 rec/cli_v2_rec.py            # 录（约 25 秒）
  python3 rec/cli_v2_rec.py --keys     # 录完再演示 ctrl+b 收侧栏 / ctrl+o 展开详情
"""
import os, pty, time, select, pickle, sys, fcntl, termios, struct
import pyte

COLS, ROWS = 150, 40
KITE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../kite")
OUT = "/tmp/kite_rec"
os.makedirs(OUT, exist_ok=True)
PROMPT = "登录页勾选“记住我”后会闪退，帮我修好，顺便补个测试"
KEYS = "--keys" in sys.argv

pid, fd = pty.fork()
if pid == 0:
    os.chdir(KITE)
    os.environ.update(TERM="xterm-256color", COLORTERM="truecolor", FORCE_COLOR="3", COLUMNS=str(COLS), LINES=str(ROWS))
    os.execvp("npx", ["npx", "tsx", "apps/cli/src/main.tsx", "--demo"])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))

scr = pyte.Screen(COLS, ROWS)
stream = pyte.ByteStream(scr)
rowpool = {}      # 行内容 → 编号（去重）
frames = []       # (时刻, 标题, [行编号...])
t0 = time.time()
FPS = 30


def snap(el):
    keys = []
    for y in range(ROWS):
        line = scr.buffer[y]
        row = tuple((line[x].data, line[x].fg, line[x].bg, line[x].bold, line[x].strikethrough, line[x].reverse) for x in range(COLS))
        k = rowpool.get(row)
        if k is None:
            k = len(rowpool); rowpool[row] = k
        keys.append(k)
    frames.append((el, scr.title or "", keys))


def text():
    # 不用 scr.display：宽字被半个覆盖时 pyte 自带的 display 会崩
    return "\n".join("".join(scr.buffer[y][x].data for x in range(COLS)) for y in range(ROWS))


ready = None; queue = []; appr = None; finish = None; end = 90; nxt = 0; started = None
while time.time() - t0 < end:
    r, _, _ = select.select([fd], [], [], 0.005)
    if r:
        try:
            d = os.read(fd, 1 << 16)
        except OSError:
            break
        stream.feed(d)
    el = time.time() - t0
    tx = text()
    # 欢迎页（含热力图）出来后开始计时
    if ready is None and "你的终端编程搭档" in tx and "次提交" in tx:
        ready = el
        base = el + 1.3
        queue = [(base + i * 0.08, ch) for i, ch in enumerate(PROMPT)]
        queue.append((base + len(PROMPT) * 0.08 + 0.5, "\r"))
    while queue and el >= queue[0][0]:
        os.write(fd, queue.pop(0)[1].encode())
    if "需要你确认" in tx:
        if appr is None:
            appr = el
        elif appr > 0 and el - appr > 2.0:
            os.write(fd, b"\r"); appr = -1
    if finish is None and "全部完成" in tx:
        finish = el
        if KEYS:
            # 完成后演示快捷键：收侧栏 → 放回 → 展开详情 → 计划面板
            for dt, k in [(2.0, b"\x02"), (3.4, b"\x02"), (4.3, b"\x0f"), (5.8, b"\x0f")]:
                queue.append((el + dt, k.decode()))
            end = el + 6.8
        else:
            end = el + 4.6
    if ready is not None and el >= nxt:
        snap(el - ready)
        nxt = el + 1 / FPS
    if ready is None:
        nxt = el

os.write(fd, b"\x03")
time.sleep(0.3)
pool = [None] * len(rowpool)
for row, k in rowpool.items():
    pool[k] = row
pickle.dump({"cols": COLS, "rows": ROWS, "pool": pool, "frames": frames, "finish": (finish - ready) if finish and ready else None}, open(f"{OUT}/frames.pkl", "wb"))
print("frames", len(frames), "unique rows", len(pool), "finish at", (finish - ready) if finish and ready else None)
print(tx)
