import os,pty,time,select,json,pyte,sys
COLS,ROWS=110,34
KITE="/workspace/projects/c17b1c4f-04ec-4a24-9320-2fe7e0f2a3b0/kite"
pid,fd=pty.fork()
if pid==0:
    os.chdir(KITE)
    os.environ.update(TERM="xterm-256color",COLORTERM="truecolor",COLUMNS=str(COLS),LINES=str(ROWS),FORCE_COLOR="3")
    os.execvp("npx",["npx","tsx","apps/cli/src/main.tsx","--demo"])
import fcntl,termios,struct
fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack("HHHH",ROWS,COLS,0,0))
scr=pyte.Screen(COLS,ROWS);st=pyte.ByteStream(scr)
frames=[];t0=time.time();fps=15;nxt=0
def snap():
    rows=[]
    for y in range(ROWS):
        line=scr.buffer[y];row=[]
        for x in range(COLS):
            c=line[x];row.append([c.data,c.fg,c.bg,c.bold,c.reverse])
        rows.append(row)
    frames.append({"t":time.time()-t0,"rows":rows,"cur":[scr.cursor.x,scr.cursor.y]})
msg="帮我看看为什么勾选“记住我”后会闪退"
ready=None;queue=[];appr_seen=None;finish=None;end=60
while time.time()-t0<end:
    r,_,_=select.select([fd],[],[],0.02)
    if r:
        try: d=os.read(fd,65536)
        except OSError: break
        st.feed(d)
    el=time.time()-t0
    text="\n".join(scr.display)
    if ready is None and "KITE" in text:
        ready=el; queue=[(el+2.0+i*0.09,ch) for i,ch in enumerate(msg)]; queue.append((el+2.0+len(msg)*0.09+0.8,"\r"))
    while queue and el>=queue[0][0]:
        os.write(fd,queue.pop(0)[1].encode())
    if "本次会话总是允许" in text:
        if appr_seen is None: appr_seen=el
        elif el-appr_seen>1.6: os.write(fd,b"y"); appr_seen=el+5
    else: appr_seen=None
    if finish is None and "测试也都通过" in text: finish=el; end=el+4.5
    if ready is not None and el>=nxt: snap(); nxt+=1/fps
    if ready is None: nxt=el
json.dump(frames,open("frames.json","w"))
print(len(frames)); print(text)
