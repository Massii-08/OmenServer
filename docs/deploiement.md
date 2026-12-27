# Déploiement d'OmenServer

## Comment ça marche

1. On pousse sur `main`, comme avant.
2. GitHub lance la CI (`.github/workflows/ci.yml`) : tests Python et Node, import réel de l'application, avec les versions de `requirements-prod.txt`.
3. Sur l'Omen, cron lance chaque minute une copie de `tools/auto-deploy.sh`. S'il y a un nouveau commit et que **sa CI est verte**, le script :
   - installe les dépendances si `requirements-prod.txt` a changé ;
   - met les fichiers à jour et redémarre `omenserver` ;
   - attend jusqu'à 60 s que `/api/health` réponde `healthy` avec le bon commit (`degraded` = le site tourne, mais pas son planificateur).
4. Si le contrôle échoue, il remet le commit précédent et ses dépendances, puis n'essaie plus jamais le commit fautif. Pousser un correctif suffit pour repartir.

`data/`, `.env`, `venv/` et tout fichier non suivi par git ne sont jamais touchés. Un commit ou une modification faits directement sur l'Omen sont mis de côté avant d'être écrasés : `git for-each-ref refs/sauvegarde-deploy`.

La base de données n'est pas ramenée en arrière : une migration doit rester lisible par la version précédente (ajouter une colonne, oui ; en supprimer une, non).

Tout est écrit dans `~/deploy.log`. L'état du script est dans `~/.local/state/omen-deploy/`.

## Installation sur l'Omen

Le script tourne depuis une copie hors du dépôt, pour ne pas changer pendant qu'il s'exécute. Repérer d'abord le script actuel avec `crontab -l` ; on suppose ici `~/auto-deploy.sh`.

```bash
cp ~/auto-deploy.sh ~/auto-deploy.sh.ancien
```

```bash
install -m 755 "$HOME/Projet serveur/tools/auto-deploy.sh" ~/auto-deploy.sh
```

La ligne cron ne change pas :

```
* * * * * /bin/bash $HOME/auto-deploy.sh
```

Ensuite, le script se met à jour seul : après chaque déploiement réussi, si `tools/auto-deploy.sh` a changé et que sa syntaxe est valide, il remplace la copie (l'ancienne reste dans `~/auto-deploy.sh.precedent`).

## Commandes utiles

Chaque commande s'utilise seule.

Suivre les déploiements :

```bash
tail -f ~/deploy.log
```

Suspendre (supprimer le fichier pour reprendre) :

```bash
touch ~/.local/state/omen-deploy/pause
```

**Revenir à un ancien commit**, ou **déployer sans attendre la CI** (urgence, GitHub en panne) :

```bash
echo SHA_DU_COMMIT > ~/.local/state/omen-deploy/forcer
```

La demande sert une fois, à la minute suivante. Le contrôle de santé et le retour arrière restent actifs. Après un retour à un ancien commit, le `main` du moment est écarté ; le prochain commit poussé se déploiera normalement.

Si le script lui-même est en panne, à la main :

```bash
touch ~/.local/state/omen-deploy/pause
cd "$HOME/Projet serveur"
git reset --hard SHA_DU_COMMIT
venv/bin/python -m pip install -r requirements-prod.txt
sudo systemctl restart omenserver
curl -i http://127.0.0.1:8000/api/health
```

## Dépendances

- `requirements.txt` : ce que le projet demande. C'est lui qu'on modifie.
- `requirements-prod.txt` : toutes les versions figées, avec empreintes. Il se régénère avec `bash tools/figer-dependances.sh` (demande `uv`). La CI échoue s'il est en retard.
- `requirements-dev.txt` : outils de test.

Les paquets propres aux bots (Playwright, patchright…) ne sont pas dans ces fichiers et restent à installer à la main.

FastAPI et Starlette demandent maintenant Python 3.11 ou plus : le venv 3.9 du Mac ne peut plus recevoir ces versions. Refaire un venv avec le Python de la prod :

```bash
uv venv --python 3.14 venv
uv pip install --python venv/bin/python -r requirements-prod.txt -r requirements-dev.txt
```

## Protéger `main` sur GitHub

*Settings → Rules → Rulesets → New branch ruleset* :

- *Enforcement status* : **Active** ; *Target branches* : **Include default branch** ;
- cocher **Restrict deletions** et **Block force pushes** ;
- laisser décochés **Require a pull request before merging** et **Require status checks to pass**, qui bloqueraient les push directs ;
- *Bypass list* : vide.

Le dépôt est public et l'Omen exécute tout ce qui arrive sur `main` : la double authentification du compte GitHub est la vraie serrure. La CI évite les commits cassés, pas les commits malveillants.
