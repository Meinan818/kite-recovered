import json,os,sys
from PIL import Image,ImageDraw,ImageFont,ImageFilter
frames=json.load(open("frames.json"))
CW,CH,COLS,ROWS=11,22,110,34
mono=ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",17)
monob=ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",17)
braille=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',17)
cjk=ImageFont.truetype(os.path.expanduser("~/.fonts/NotoSansSC.otf"),18)
NAMED={'default':'#e6e6e6','black':'#2a2a2a','red':'#e06c75','green':'#7ec699','brown':'#e5c07b','yellow':'#e5c07b','blue':'#61afef','magenta':'#c678dd','cyan':'#56b6c2','white':'#e6e6e6'}
def col(v,bg):
    if v=='default': return None if bg else NAMED['default']
    if v in NAMED: return NAMED[v]
    if len(v)==6: return '#'+v
    return None if bg else '#e6e6e6'
W,H=1280,860
# background
bgimg=Image.new("RGB",(W,H),"#0a0a0c");d=ImageDraw.Draw(bgimg)
glow=Image.new("RGB",(W,H),"#000");gd=ImageDraw.Draw(glow);gd.ellipse((-100,-150,800,500),fill="#3a2a3e");gd.ellipse((700,450,1400,1000),fill="#3a2418")
glow=glow.filter(ImageFilter.GaussianBlur(160));bgimg=Image.blend(bgimg,glow,0.6)
tw,th=COLS*CW+28,ROWS*CH+20+34;ox,oy=(W-tw)//2,(H-th)//2
sh=Image.new("L",(W,H),0);ImageDraw.Draw(sh).rounded_rectangle((ox,oy+18,ox+tw,oy+th+18),16,fill=170);sh=sh.filter(ImageFilter.GaussianBlur(28))
bgimg.paste(Image.new("RGB",(W,H),"#000"),(0,0),sh)
d=ImageDraw.Draw(bgimg);d.rounded_rectangle((ox,oy,ox+tw,oy+th),14,fill="#101013",outline="#26262b")
d.rounded_rectangle((ox,oy,ox+tw,oy+34),14,fill="#1a1a1e");d.rectangle((ox,oy+20,ox+tw,oy+34),fill="#1a1a1e")
for i in range(3): d.ellipse((ox+14+i*20,oy+11,ox+26+i*20,oy+23),fill="#3a3a3f")
d.text((ox+90,oy+9),"Windows Terminal  ·  kite",font=ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",13),fill="#8a8a90")
def isc(ch): return ord(ch)>0x2e80 or ch in '“”‘’…'
os.makedirs("fr",exist_ok=True)
only=[int(a) for a in sys.argv[1:]] or range(len(frames))
for i in only:
    im=bgimg.copy();g=ImageDraw.Draw(im);bx,by=ox+14,oy+34+10
    for y,row in enumerate(frames[i]["rows"]):
        for x,(ch,fg,bgc,bold,rev) in enumerate(row):
            if ch=='': continue
            wide=x+1<len(row) and row[x+1][0]==''
            F,B=col(fg,False),col(bgc,True)
            if rev: F,B=(B or '#101013'),F
            px,py=bx+x*CW,by+y*CH;w=CW*(2 if wide else 1)
            if B: g.rectangle((px,py,px+w,py+CH),fill=B)
            if ch==' ': continue
            if ch in '█▀▄':
                if ch=='█': g.rectangle((px,py,px+w-1,py+CH-1),fill=F)
                elif ch=='▀': g.rectangle((px,py,px+w-1,py+CH//2-1),fill=F)
                else: g.rectangle((px,py+CH//2,px+w-1,py+CH-1),fill=F)
                continue
            if ch in '─━│┃╭╮╰╯┌┐└┘╌┄':
                cx,cy=px+w//2,py+CH//2
                if ch in '─━╌┄': g.line((px,cy,px+w,cy),fill=F,width=1)
                elif ch in '│┃': g.line((cx,py,cx,py+CH),fill=F,width=1)
                else:
                    if ch in '╭┌': g.line((cx,cy,px+w,cy),fill=F); g.line((cx,cy,cx,py+CH),fill=F)
                    if ch in '╮┐': g.line((px,cy,cx,cy),fill=F); g.line((cx,cy,cx,py+CH),fill=F)
                    if ch in '╰└': g.line((cx,cy,px+w,cy),fill=F); g.line((cx,py,cx,cy),fill=F)
                    if ch in '╯┘': g.line((px,cy,cx,cy),fill=F); g.line((cx,py,cx,cy),fill=F)
                continue
            if 0x2800<=ord(ch)<=0x28ff: g.text((px,py+CH//2+1),ch,font=braille,fill=F,anchor="lm"); continue
            f=cjk if (wide or isc(ch)) else (monob if bold else mono)
            g.text((px,py+CH//2+1),ch,font=f,fill=F,anchor="lm")
    im.save(f"fr/f{i:04d}.png")
