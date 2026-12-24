#!/usr/bin/env python3
# aide_site.py <parties...> : que fait un bot deja equipe tant que l'equipe ne l'est pas ? (temps par but, elections, dons)
import json, sys, collections
AIDE = ('help_', 'iron_surplus', 'gift_', 'spare', 'iron_ingot', 'iron_cave', 'mountain_iron', 'iron_deep')
for a in sys.argv[1:]:
    t0 = float(open(a + '/t0').read().split()[0]); t0 = t0 * 1000 if t0 < 1e12 else t0
    pj = json.load(open(a + '/progres.json'))
    fin = {b: (pj['NethBot%d' % b]['pieces'] or {}).get('4') for b in (1, 2, 3)}
    if not all(fin.values()):
        print(a, 'pas fini', fin); continue
    last = max(fin.values()); par = collections.Counter(); elus = dons = 0
    for b in (1, 2, 3):
        ev = []
        for l in open('%s/logs/NethBot%d.jsonl' % (a, b), errors='ignore'):
            if '"goal"' not in l and 'lumberjack_elected' not in l and 'gift_confirmed' not in l: continue
            try: e = json.loads(l)
            except ValueError: continue
            m = (e.get('ts', 0) - t0) / 60000
            if e.get('type') == 'lumberjack_elected' and m < last: elus += 1
            if e.get('type') == 'gift_confirmed' and m <= last + 0.05: dons += 1
            if e.get('type') == 'goal': ev.append((m, e.get('name')))
        for i, (m, n) in enumerate(ev):
            end = min(ev[i + 1][0] if i + 1 < len(ev) else last, last); deb = max(m, fin[b])
            if end > deb: par[n] += (end - deb) * 60
    tot = sum(par.values()); aide = sum(v for k, v in par.items() if str(k).startswith(AIDE))
    print('%-8s fins %s | elections %d | dons %d | equipes en attente %d s, dont aide %d s (%d %%) | %s' % (
        a, '/'.join('%.1f' % fin[b] for b in (1, 2, 3)), elus, dons, tot, aide, 100 * aide / tot if tot else 0,
        ', '.join('%s %d' % (k, v) for k, v in par.most_common(6))))
