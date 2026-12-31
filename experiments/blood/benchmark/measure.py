import subprocess,resource,time,sys,os,statistics as st
def run(cmd):
    r,w=os.pipe(); t=time.perf_counter(); p=subprocess.Popen(cmd,stdout=subprocess.DEVNULL)
    _,s,ru=os.wait4(p.pid,0); e=time.perf_counter()-t; os.close(r);os.close(w)
    assert s==0,cmd; return e*1000,ru.ru_maxrss/1024,(ru.ru_utime+ru.ru_stime)*1000
B={"node":["node","shop.mjs"],"blood":["./shop-blood"]}
if len(sys.argv)>1: B=eval(sys.argv[1])
for n,reps in ((1,30),(20000,5)):
    res={k:[] for k in B}
    for _ in range(reps):
        for k,c in B.items(): res[k].append(run(c+["storefront.json",str(n),"1798750000000"]))
    for k,v in res.items():
        w,m,c=zip(*v); print(f"N={n:<6}{k:6} wall median {st.median(w):8.1f} ms (min {min(w):.1f} max {max(w):.1f})  cpu {st.median(c):8.1f} ms  peak RSS {st.median(m):6.1f} MB")
