# blocs.py <bras> : pose des blocs sur les bots par la console du serveur (essai du reflexe wall_escape), puis lit leur reaction
import sys,time,json,pathlib
a=sys.argv[1]; D=pathlib.Path('/dev/shm/mc-bench')/a
S=next(p.parent for p in D.rglob('console'))
def mc(c):
    with open(S/'console','w') as f: f.write(c+'\n')
poses=[(1,'fill ~ ~ ~ ~ ~1 ~ minecraft:gravel'),(2,'setblock ~ ~1 ~ minecraft:stone'),(3,'fill ~ ~ ~ ~ ~1 ~ minecraft:stone'),(1,'setblock ~ ~1 ~ minecraft:dirt'),(2,'fill ~ ~ ~ ~ ~4 ~ minecraft:sand'),(3,'setblock ~ ~1 ~ minecraft:gravel')]
faits=[]
for b,c in poses:
    faits.append((time.time()*1000,b,c)); mc('execute at NethBot%d align xyz run %s'%(b,c)); time.sleep(6)
time.sleep(3)
for t,b,c in faits:
    ev=[]
    for l in open(D/'logs'/('NethBot%d.jsonl'%b),errors='ignore'):
        try:e=json.loads(l)
        except ValueError: continue
        if isinstance(e,dict) and t<=e.get('ts',0)<=t+9000 and (e.get('type')=='wall_escape' or (e.get('type')=='hurt' and e.get('why')=='in_wall') or e.get('type') in ('death','reflex')): ev.append('%.1fs %s'%((e['ts']-t)/1000,' '.join(str(e.get(k)) for k in ('type','why','act','block','hp0','hp','ok','took_ms','action') if e.get(k) is not None)))
    print('NB%d %-40s | %s'%(b,c,' ; '.join(ev) or 'aucun coup'))
