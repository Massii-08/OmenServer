# Banc d'essai en jeu

Trois mesures sur un **serveur Paper jetable** (jamais un vrai monde : le banc pose et efface des blocs), sans LLM.

| Scénario | Mesure | Attendu |
|---|---|---|
| `mur` | corrections de position du serveur quand le bot marche contre un mur | 0 (`--sans-correctif` montre le défaut, piège #82) |
| `craft` | pioches en pierre fabriquées sur une table | tous réussis |
| `noyade` | l'agent complet au fond d'un puits : temps jusqu'à l'air, PV minimum, mort | aucune mort |

Serveur en `online-mode=false`, `allow-flight=true`, lancé avec sa console dans un tube nommé :

```sh
cd <dossier du serveur> && mkfifo console && tail -f console | java -Xmx2G -jar paper.jar nogui
```

Puis, depuis `mc-agent/` (après `npm ci`, Node 22) :

```sh
BENCH_SERVER=<dossier du serveur> BENCH_PORT=25565 node bench/bench.js mur 6
```

`BENCH_X` déplace la zone (deux essais en parallèle). Comparer deux versions : une seule chose change à la fois.
