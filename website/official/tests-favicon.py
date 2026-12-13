from PIL import Image
import os
def comps(p):
 im=Image.open(p).convert("RGBA");w,h=im.size;px=im.load()
 dark={(x,y) for y in range(h) for x in range(w) if px[x,y][3]>128 and sum(px[x,y][:3])<384}
 seen=set();n=0
 for q0 in dark:
  if q0 in seen:continue
  n+=1;q=[q0];seen.add(q0)
  while q:
   x,y=q.pop()
   for dx in(-1,0,1):
    for dy in(-1,0,1):
     nb=(x+dx,y+dy)
     if nb in dark and nb not in seen:seen.add(nb);q.append(nb)
 assert px[0,0][3]==0 and px[w-1,h-1][3]==0,p
 return n
base=os.path.join(os.path.dirname(__file__),"assets")
assert comps(os.path.join(base,"favicon-16x16.png"))==2
assert comps(os.path.join(base,"favicon-32x32.png"))==2
print("favicon components: 2/2")
