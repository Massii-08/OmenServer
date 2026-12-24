#!/usr/bin/env python3
# essai_site.py <bras> <port> <equipe|menu> [minutes max] [NethBot3@2.5 : mort provoquee a 2,5 min]
# Une partie lancee par le VRAI code de lancement du site (copie de la version installee), sur un serveur jetable, SANS keepInventory.
#   equipe : trois mineurs, objectif iron_armor, no_give + regroup (ce que l'API recoit pour le but final)
#   menu   : les objectifs du menu actuel du site, sans option, comme un clic
# Toutes les donnees restent dans /dev/shm/mc-bench/<bras> : rien n'est lu ni ecrit dans data/ de la production.
# MC_SRC=<dossier qui contient mc-agent/> : essayer des bots pas encore installes, toujours avec le lanceur du site.
# SUITE=1 : ne s'arrete pas a l'armure de fer, joue jusqu'aux minutes max (aide a l'equipe, puis diamants).
import json
import os
import pathlib
import shutil
import subprocess
import sys
import time

A, P, MODE = sys.argv[1], int(sys.argv[2]), sys.argv[3]
MAX = float(sys.argv[4]) if len(sys.argv) > 4 else 25
TUER = [(x.split('@')[0], float(x.split('@')[1])) for x in sys.argv[5:]]
HOME = pathlib.Path.home()
PROD = HOME / 'Projet serveur'
BOTS = pathlib.Path(os.environ.get('MC_SRC') or PROD)
B = HOME / 'mc-bench-1214'
D = pathlib.Path('/dev/shm/mc-bench') / A
S = D / 'srv'
CODE = D / 'code'
C = 'mc-bench-' + A
if D.exists() or (B / A).exists():
    sys.exit(A + ' existe deja')

# 1. copie de la version installee (sans node_modules : lien en lecture)
CODE.mkdir(parents=True)
for d in ('backend', 'mc-agent'):
    shutil.copytree((BOTS if d == 'mc-agent' else PROD) / d, CODE / d, ignore=shutil.ignore_patterns('node_modules', '__pycache__', '.claude-flow', '.swarm'))
(CODE / 'mc-agent' / 'node_modules').symlink_to(PROD / 'mc-agent' / 'node_modules')
(CODE / 'data').mkdir()
(D / 'logs').mkdir()

# 2. serveur jetable : meme modele que le banc
shutil.copytree('/dev/shm/mc-bench/modele' if os.path.isdir('/dev/shm/mc-bench/modele') else B / 'modele', S)
# siteB1, siteC1… : memes cartes que le banc ; sinon la carte habituelle du modele
GRAINE = {'siteB': 20261223, 'siteC': 8675309, 'siteD': 424242, 'siteE': 987654321}.get(A[:5])
props = S / 'server.properties'
props.write_text('\n'.join('server-port=%d' % P if l.startswith('server-port=') else 'level-seed=%d' % GRAINE if GRAINE and l.startswith('level-seed=') else l
                           for l in props.read_text().split('\n')))
(S / 'run.sh').write_text('#!/bin/sh\ncd /srv/mc; mkfifo console; chmod 666 console\ntail -f console | java -XX:+UseSerialGC -Xms1200M -Xmx1200M -jar paper-1.21.4-232.jar nogui\n')
subprocess.run(['docker', 'run', '-d', '--name', C, '--user', '1000:1000', '--network', 'host', '--memory', '4g', '--memory-swap', '4g',
                '--entrypoint', 'sh', '-v', '%s:/srv/mc' % S, 'itzg/minecraft-server:java21', '/srv/mc/run.sh'], check=True, stdout=subprocess.DEVNULL)
log = S / 'logs' / 'latest.log'
for _ in range(100):
    if log.exists() and 'Done (' in log.read_text(errors='replace'):
        break
    time.sleep(2)


def mc(cmd):
    with open(S / 'console', 'w') as f:
        f.write(cmd + '\n')


mc('minecraft:gamerule keepInventory false')
mc('minecraft:gamerule doDaylightCycle false')
mc('minecraft:time set 0')

# 3. le vrai code du site
sys.path.insert(0, str(CODE))
os.environ['MC_AGENT_LLM'] = 'off'      # aucun appel a Claude pendant l'essai
os.environ.pop('ANTHROPIC_API_KEY', None)
from backend.bots import mc_agent_manager as m, mc_agent_servers as srv  # noqa: E402
for p in (m.MC_AGENT_DIR, m.RUNS_DIR, m.LOGS_DIR, srv.SERVERS_PATH, m.world_memory.WORLD_MEMORY_DIR):
    assert str(p).startswith(str(CODE)), p

g = srv.create_server({'name': 'essai', 'host': '127.0.0.1', 'port': P, 'user': 'NethBot1', 'auth': 'offline', 'intelligence': 'intermediaire',
                       'language': 'fr', 'commands': ['tpa', 'tpaccept', 'tpdeny', 'home', 'sethome', 'spawn', 'back', 'msg', 'r', 'delhome']})
if MODE == 'equipe':
    plan = [('NethBot%d' % i, 'worker', dict(objective='iron_armor', no_give=True, regroup=True)) for i in (1, 2, 3)]
else:
    plan = [('NethBot1', 'worker', dict(objective='iron_pickaxe')), ('NethBot2', 'worker', dict(objective='diamond')),
            ('NethBot3', 'worker', dict(objective='resource', quota={'diamond': 15, 'gold': 15, 'redstone': 64, 'lapis': 64, 'iron': 64})),
            ('MapBot1', 'mapper', dict(objective='mapper'))]
if MODE == 'menu_sg':      # le meme menu, mais sans aucun /give
    for _, _, extra in plan:
        extra['no_give'] = True
bots = {n: srv.add_bot(g['id'], role=r, username=n, auth='offline')['id'] for n, r, _ in plan}   # tout le groupe d'abord : la politique le liste
sids = {}
for n, _, extra in plan:
    sids[n] = m.start_for_bot(g['id'], bots[n], autonomous=True, **extra)
    (D / 'logs' / (n + '.jsonl')).symlink_to(m._sessions[sids[n]]['log_path'])
cmdline = open('/proc/%d/cmdline' % m._sessions[sids[plan[0][0]]]['pid']).read().replace('\0', ' ')
(D / 'commande.txt').write_text(cmdline)
print('COMMANDE', cmdline.replace(str(D), '.'), flush=True)
time.sleep(8)
for n in sids:
    mc('minecraft:clear ' + n)
mc('minecraft:time set 0')
mc('minecraft:gamerule doDaylightCycle true')
t0 = int(time.time() * 1000)
(D / 't0').write_text(str(t0))

# 4. suivi : armure portee, morts, memoire la plus haute, processus releves
SL = {'head', 'torso', 'legs', 'feet'}
memoire = {n: 0 for n in sids}
relances = []


def etat():
    o = {}
    for n in sids:
        w, morts, pieces, mauvais = {}, [], {}, []
        for l in open(D / 'logs' / (n + '.jsonl'), errors='replace'):
            if not l.startswith('{'):
                if any(x in l for x in ('Error', 'heap', 'FATAL')) and len(mauvais) < 5:
                    mauvais.append(l.strip()[:160])
                continue
            try:
                e = json.loads(l)
            except ValueError:
                continue
            if not isinstance(e, dict) or e.get('ts', 0) < t0:
                continue
            t = round((e['ts'] - t0) / 60000, 1)
            if e.get('type') == 'armor_equipped' and e.get('dest') in SL:
                w[e['dest']] = t
                pieces.setdefault(len(w), t)
            if e.get('type') == 'status' and e.get('state') == 'dead':
                morts.append(t)
        o[n] = {'pieces': pieces, 'morts': morts, 'porte': len(w)}
        if mauvais:
            o[n]['erreurs'] = mauvais
    return o


while True:
    for n, sid in list(sids.items()):
        s = m._sessions[sid]
        try:
            for l in open('/proc/%d/status' % s['pid']):
                if l.startswith('VmHWM'):
                    memoire[n] = max(memoire[n], int(l.split()[1]) // 1024)
        except OSError:
            neuf = [k for k, v in m._sessions.items() if v.get('user') == s.get('user') and k != sid and v.get('proc') and v['proc'].poll() is None]
            relances.append([n, round((time.time() * 1000 - t0) / 60000, 1), s.get('status'), s.get('last_error'), len(neuf)])
            if neuf:
                sids[n] = neuf[-1]
    for v in list(TUER):
        if (time.time() * 1000 - t0) / 60000 >= v[1]:
            mc('minecraft:kill ' + v[0])
            TUER.remove(v)
            print('MORT PROVOQUEE', v, flush=True)
    o, t = etat(), (time.time() * 1000 - t0) / 60000
    (D / 'progres.json').write_text(json.dumps({'t': round(t, 1), **o, 'memoire_mo': memoire, 'relances': relances[-10:]}))
    if t > MAX or (MODE == 'equipe' and not os.environ.get('SUITE') and all(4 in o[n]['pieces'] for n in sids)):
        break
    time.sleep(10)
print('FIN', (D / 'progres.json').read_text(), flush=True)

# 5. arret par le code du site, puis archivage des journaux
for n, sid in sids.items():
    try:
        m.stop_session(sid)
    except Exception as e:  # noqa: BLE001
        print('arret', n, repr(e), flush=True)
time.sleep(3)
print('ENCORE VIVANTS', [n for n, sid in sids.items() if m._sessions.get(sid, {}).get('proc') and m._sessions[sid]['proc'].poll() is None], flush=True)
mc('stop')
time.sleep(15)
subprocess.run(['docker', 'rm', '-f', C], stdout=subprocess.DEVNULL)
out = B / A
(out / 'logs').mkdir(parents=True)
for n in sids:
    shutil.copyfile(D / 'logs' / (n + '.jsonl'), out / 'logs' / (n + '.jsonl'))
for f in ('t0', 'progres.json', 'commande.txt'):
    shutil.copyfile(D / f, out / f)
(out / 'srv' / 'logs').mkdir(parents=True)
shutil.copyfile(log, out / 'srv' / 'logs' / 'latest.log')
shutil.rmtree(D)
os._exit(0)
