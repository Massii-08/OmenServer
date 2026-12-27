# Module Diagnostic / sysdoc

Extrait du CLAUDE.md racine le 2026-11-25. Pièges : #20, #21, #22, #23, #24, #25, #26, #27.

## 🩺 Module Diagnostic / sysdoc (V4 multi-machine)

Le **Diagnostic Bot** est intégré comme module SPA dans le hub. Permet de superviser le Mac et le PC Windows de l'utilisateur depuis n'importe quel browser logué.

### Architecture WS

- **Agent** (`tools/diagnostic_agent/`) tourne sur chaque PC de l'utilisateur. Connecte `/ws/sysdoc/agent/{username}/{machine}` (multi-machine par user, `machine` = hostname par défaut).
- **Viewer** (frontend SPA) connecte `/ws/sysdoc/viewer/{username}`. Reçoit les messages de TOUTES les machines (taggés `machine` par le backend), affiche un sélecteur de pills en haut quand >1 machine.
- **ConnectionManager** : `agents = Dict[str, Dict[str, WebSocket]]` (user→machine→ws). `viewers = Dict[str, Set[WebSocket]]` (broadcast à tous les onglets ouverts).

### Auto-start de l'agent

- **macOS** : LaunchAgent via `setup_macos.sh` (install/start/stop/restart/status/logs/uninstall + enable-dns-flush pour sudoers DNS).
- **Windows** : Tâche planifiée via PowerShell admin avec `pythonw.exe` (PAS `python.exe` — voir piège #19). Installable via le panel install du dashboard (bouton "+ Ajouter un PC").

### Pattern unique au sysdoc

- **Mode idle/active** : l'agent ne pousse pas de metrics au boot. Reste en idle, écoute juste `START_MONITORING` / `STOP_MONITORING` / `QUERY_STATE` / `LIST_ACTIONS` / `RUN_ACTION` / `SUSPEND_PROCESS` / `RESUME_PROCESS` / `BULK_SUSPEND`. Économie CPU/réseau quand l'utilisateur n'est pas sur la page.
- **Trousse 3 tiers** (safe/moderate/risky) : safe et moderate sont exécutées par l'agent, risky est REFUSÉE même si commandée (dead man's switch, le frontend affiche juste les instructions).
- **Persistance machines en localStorage** : `sysdoc.machines.<user>` → les pills offline restent visibles même après reload.
- **Auth de l'agent** : un jeton par machine (`oma_…`, 256 bits, seul son SHA-256 est en base : table `sysdoc_agent_tokens`, `backend/sysdoc/agent_tokens.py`), créé/révoqué par un admin (panneau « Ajouter un PC » ou `/api/sysdoc/agent-tokens`), envoyé en PREMIER MESSAGE, valable pour UN compte et UNE machine. Révoquer ou recréer coupe la connexion (1008). Les connexions ouvertes (agent et dashboard) relisent leurs droits toutes les 30 s (`ws_auth.close_when_revoked`) : compte supprimé, mot de passe changé, admin rétrogradé → 1008 ; une base qui ne répond pas ne coupe qu'après 3 lectures ratées de suite.
- **Transition** : `OMEN_LEGACY_AGENT_JWT` (activé par défaut) accepte encore les anciens agents qui signent un JWT avec la SECRET_KEY, avec un WARNING par connexion. À mettre à `0` quand tous les PC sont migrés, PUIS changer la SECRET_KEY.
- **/api/sysdoc/me** : `username`, `hub_url`, `is_admin`. Ne renvoie JAMAIS la SECRET_KEY (qui l'a fabrique un jeton admin).

## ⚠️ Pièges (numéro historique conservé)

20. **Windows Task Scheduler + `python.exe` = `STATUS_CONTROL_C_EXIT`** : si on crée une tâche planifiée qui exécute `python.exe -u main.py`, Windows attache une console à la session interactive. Quand l'utilisateur ferme la PowerShell où il a fait `Start-ScheduledTask`, Windows propage `CTRL_CLOSE_EVENT` → le python reçoit SIGINT → exit avec code `3221225786` (`0xC000013A`). **Solution** : utiliser `pythonw.exe` (sans le `e`, le `w` = no console). Le venv Windows en contient un d'office. Bloc complet dans le panel install Windows du dashboard.

21. **Collage multiple du jeton au setup** : la saisie est masquée, un Cmd+V/Ctrl+V répété concaténait la valeur 2-3× dans le `.env` → 1008 en boucle. `configure.py` (commun à macOS/Windows/Linux) retire espaces et retours et contrôle la longueur : un collage double est refusé avant d'écrire le `.env`.

22. **macOS `killall mDNSResponder` sans sudo** : Catalina+ exige sudo. L'agent LaunchAgent tourne en user → ne peut pas exécuter sans password (un service ne peut pas prompt interactif). Solution : `setup_macos.sh enable-dns-flush` qui crée `/etc/sudoers.d/omen-diagnostic-agent` avec une règle ultra-restrictive (UNIQUEMENT cette commande sans password). One-shot, demande sudo une fois pour écrire le fichier sudoers.

23. **PowerShell + `.\` prefix obligatoire** : pour exécuter un script du cwd (ex: `setup_windows.bat`), faut `.\setup_windows.bat`. Sans le `.\`, erreur "n'est pas reconnu comme nom d'applet de commande". Protection anti-PATH-hijacking. En cmd.exe le `.\` n'est pas nécessaire.

24. **PowerShell s'ouvre dans `C:\Windows\system32`** : surtout en admin. `git clone` y échoue avec "Permission denied". Faut `cd ~` avant tout pour aller dans `C:\Users\<user>` (writable).

25. **Bloc de commandes "exemples utiles" copy-pasté en bloc** : PowerShell exécute en séquence si l'utilisateur colle plusieurs commandes ensemble. Si y'a un `Unregister-ScheduledTask` ou `rm` dans le lot, la dernière commande exécute et détruit ce que les précédentes ont créé. **Toujours documenter les commandes individuelles dans des blocs SÉPARÉS** avec une note "à utiliser une par une".

26. **NSSM (`nssm.cc`) souvent down 503** : mainteneur unique. Pour Windows Service alternative : `choco install nssm` / `scoop install nssm`, OU mieux **éviter NSSM totalement** via Tâche planifiée Windows (recommandé maintenant — voir piège #20 pour la version `pythonw.exe`).

27. **Multi-machine WS path** : le sysdoc utilise `/ws/sysdoc/agent/{username}/{machine}` (pas juste `{username}`). `machine` = `socket.gethostname()` sanitized par défaut, override possible via `OMEN_AGENT_MACHINE` env var. Le ConnectionManager garde un `Dict[user, Dict[machine, WS]]`. Si 2 PCs s'installent avec le MÊME machine_id, ils se kickent (strict 1:1 par machine). Solution : machine_id unique par PC (le hostname suffit usually).
