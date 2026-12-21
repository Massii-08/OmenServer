# Diagnostic Agent (intégré OmenServer)

Agent Python qui pousse les métriques (RAM, processus, indice de souffrance) au hub
OmenServer via WebSocket, et reçoit des commandes (suspend process, bulk suspend,
run action). C'est le pendant du `omen_agent.py` classique mais beaucoup plus riche
(le omen_agent classique fait juste un heartbeat 10s).

---

## 🪟 Installation Windows (recommandée)

**1. Cloner le repo OmenServer** (ou copier juste ce dossier) :
```cmd
git clone https://github.com/Massii-08/omenserver.git
cd omenserver\tools\diagnostic_agent
```

**2. Lancer le setup interactif** (double-clic ou cmd) :
```cmd
setup_windows.bat
```
Le script :
- Vérifie Python (3.9+ requis)
- Crée un venv local
- Installe les deps
- Demande les 4 valeurs de config (`configure.py`) et les écrit dans `.env`

**3. Lancer l'agent** :
```cmd
run.bat
```
La fenêtre reste ouverte avec les logs. Ctrl+C pour arrêter.

**4. Installer en service Windows** (optionnel, auto-start au boot) :
- Télécharger NSSM depuis https://nssm.cc/download
- Placer `nssm.exe` dans ce dossier (ou dans le PATH système)
- Clic droit sur `install_service.bat` → **Exécuter en tant qu'administrateur**

Le service `OmenDiagnosticAgent` apparaîtra dans `services.msc`, auto-start au boot,
restart auto en cas de crash. Logs dans `logs/agent.log` + `logs/agent.err.log`.

Pour arrêter / désinstaller :
```cmd
nssm stop OmenDiagnosticAgent
nssm remove OmenDiagnosticAgent confirm
```

---

## 🍎 Installation macOS (LaunchAgent — recommandé)

Le `setup_macos.sh` installe l'agent comme **LaunchAgent** macOS : auto-start
au login, redémarre tout seul si crash, tourne en arrière-plan (pas de fenêtre
Terminal qui doit rester ouverte).

```bash
cd "Projet serveur/tools/diagnostic_agent"
./setup_macos.sh
```

Le script :
- Vérifie Python 3
- Crée `venv/` local + installe deps
- Prompt interactif (`configure.py`) : username, hub, nom de la machine, jeton → `.env` (mode 600)
- Génère `~/Library/LaunchAgents/org.omenserver.diagnostic-agent.plist`
- Charge le LaunchAgent → l'agent tourne **dès maintenant** et à chaque login

**Commandes utiles ensuite** :
```bash
./setup_macos.sh status     # voir si tourne + dernières lignes log
./setup_macos.sh logs       # tail live (Ctrl+C pour quitter)
./setup_macos.sh stop       # arrêter
./setup_macos.sh start      # redémarrer
./setup_macos.sh restart    # bounce
./setup_macos.sh uninstall  # désinstaller (garde .env)
```

## 🍎 Lancement manuel (dev rapide, sans installation persistante)

```bash
cd "Projet serveur/tools/diagnostic_agent"
python3 -m venv venv
./venv/bin/pip install -r requirements.txt

# Écrit .env (mode 600) ; marche aussi sous Linux
./venv/bin/python configure.py

./venv/bin/python -u main.py
```

Dev local : créer le jeton sur le hub local et répondre `ws://localhost:8000/ws/sysdoc`
à la question « URL hub ».

---

## 🔧 Configuration

Variables lues par l'agent (environnement système d'abord, puis `.env` à côté de `main.py`) :

| Var | Description |
|---|---|
| `OMEN_AGENT_USERNAME` | Username OmenServer (ex: `Massii_08`). DOIT exister dans la DB du hub. |
| `OMEN_HUB_URL` | URL WS de base du hub. `wss://omenserver.org/ws/sysdoc` (prod) ou `ws://localhost:8000/ws/sysdoc` (dev) |
| `OMEN_AGENT_MACHINE` | Nom de ce PC, **identique** à celui du jeton (défaut : hostname) |
| `OMEN_AGENT_TOKEN` | Jeton de ce PC (`oma_…`, 47 caractères) |
| `OMEN_JWT_SECRET` | **Déprécié** : clé du hub, utilisée seulement si `OMEN_AGENT_TOKEN` est absent |

⚠️ `tools/diagnostic_agent/.env` est dans `.gitignore`. **NE LE COMMIT JAMAIS.**

---

## 🔑 Le jeton de machine

OmenServer > **Diagnostic** > **Ajouter un PC** > **Créer un jeton pour ce PC** (admin).

- Il ne permet QUE de connecter l'agent de ce compte et de cette machine : il n'ouvre ni
  le site ni l'API.
- Il est affiché une seule fois (le hub ne garde que son hachage). Perdu ? Recrées-en un :
  l'ancien cesse aussitôt de marcher.
- PC perdu ou compromis : **Révoquer** dans la même page, la connexion est coupée tout de suite.

### Migrer un PC déjà installé

1. Mettre à jour le dossier de l'agent (`git pull`, ou recopier `tools/diagnostic_agent/`).
2. Créer un jeton avec le nom de machine **déjà affiché** dans Diagnostic.
3. Relancer `./setup_macos.sh` ou `.\setup_windows.bat` : les valeurs actuelles sont
   proposées, il n'y a que le jeton à coller. L'ancienne clé du hub est retirée du `.env`.
4. Redémarrer l'agent (`setup_macos.sh` le fait ; sous Windows, relancer la tâche planifiée).

Quand le journal du hub ne montre plus « ancien JWT signé avec SECRET_KEY », mettre
`OMEN_LEGACY_AGENT_JWT=0` sur le hub, puis changer sa `SECRET_KEY`.

---

## 🔌 URL WS

L'agent se connecte à `{OMEN_HUB_URL}/agent/{username}/{machine}` et envoie en premier
message `{"type": "auth", "token": "<jeton>"}`. Refus → fermeture `1008`, nouvel essai
toutes les 30 s.

Le hub route les messages strict 1:1 par username :
- Agent → Viewer du même username : `{type: "metrics"|"command_result"|...}`
- Viewer → Agent du même username : commandes `SUSPEND_PROCESS`, `BULK_SUSPEND`, `RUN_ACTION`, etc.

---

## 🛡️ Sécurité

- **1 user OmenServer ↔ 1 diagnostic agent** strict via username dans l'URL
- **L'agent n'exécute JAMAIS les actions tier `risky`** — il renvoie une erreur même
  si la commande est valide. Les instructions risky sont uniquement affichées dans
  le dashboard pour application manuelle par l'utilisateur.
- **Safe List** côté `modules/process_manager.py` protège les binaires Windows
  système (`System32`, `SysWOW64`, 10 noms exacts). Sur macOS, les procs sous
  `/System/` `/usr/` `/Library/Frameworks/` sont groupés visuellement sous
  "Système" mais ne sont PAS protégés actuellement (à étendre).
- **Jeton limité à un compte et une machine**, révocable ; aucune clé du hub sur le PC.
  Si le hub est down longtemps, l'agent reste en boucle reconnect avec `MIN_BACKOFF=1s`.
