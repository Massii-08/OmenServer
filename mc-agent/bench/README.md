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

## Une partie par le vrai lanceur du site

`essai_site.py` copie la version installée, crée un groupe jetable et lance les bots par `mc_agent_servers` / `start_for_bot`, comme un clic sur le site (`/tpa` permis, tas de 640 Mo). Sans keepInventory, sans LLM, à lancer sur l'Omen avec le Python du venv ; `~/mc-bench-1214/modele` est le serveur Paper de départ.

```sh
python essai_site.py site9 25869 equipe 25 NethBot3@2.5      # trois mineurs, NethBot3 tué exprès à 2,5 min
MC_SRC=<dossier qui contient mc-agent/> python essai_site.py …   # des bots pas encore installés
python aide_site.py site9                                    # que font les bots déjà équipés pendant que les autres ne le sont pas ?
```

Un comportement derrière un droit (`isAllowed('/tpa …')`) ne se voit QUE par là (piège #172 et #173).

`python3 blocs.py <bras>`, lancé sur l'Omen pendant une partie d'`essai_site.py`, pose des blocs sur les trois bots par la console du serveur et dit en combien de temps ils se dégagent (piège #174). La partie n'est plus une mesure de temps.
