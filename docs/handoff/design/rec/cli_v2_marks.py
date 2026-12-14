"""列出录屏里各个关键画面第一次出现的时刻（选静帧、对齐设计稿时间轴用）"""
import pickle
D = pickle.load(open('/tmp/kite_rec/frames.pkl', 'rb'))
pool = D['pool']
txt = lambda fr: "\n".join("".join(c[0] for c in pool[k]) for k in fr[2])
marks = ["登录页勾选", "正在干活", "制定计划", "探索", "编辑 src", "新建 src", "需要你确认", "运行 npm", "通过", "修好了", "全部完成"]
seen = {}
for fr in D['frames']:
    t = txt(fr)
    for m in marks:
        if m not in seen and m in t: seen[m] = round(fr[0], 2)
print(seen, "end", round(D['frames'][-1][0], 2))
