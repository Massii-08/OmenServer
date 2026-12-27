/**
 * App.js — Routeur et logique principale de l'application.
 * 
 * Gère la navigation entre les vues (hub, modules, settings)
 * sans recharger la page. C'est le chef d'orchestre du frontend.
 */

const App = {
 // Vue actuellement affichée
 currentView: 'hub',

 // Alias de l'échappement HTML global (défini dans lang.js → window.esc).
 // Permet d'écrire App.esc(...) dans les modules qui ont déjà App en scope.
 esc(s) { return window.esc(s); },

 /**
 * Initialisation au chargement de la page.
 */
 async init() {
 // Vérifier si l'utilisateur est connecté
 if (!Auth.isLoggedIn()) {
 window.location.href = '/login';
 return;
 }

 // Rafraîchir les infos utilisateur depuis l'API (rôle, admin, etc.)
 await this.refreshUserInfo();

 // Afficher les infos utilisateur dans la sidebar
 this.updateUserInfo();

 // Déterminer la vue initiale depuis le hash de l'URL.
 // Un trader n'a pas de dashboard : sa porte d'entrée EST le simulateur.
 const initialView = this._isTraderOnly(Auth.getUser())
 ? 'trading'
 : (this._getViewFromHash() || 'hub');

 // Charger la vue initiale (sans push dans l'historique). Pas d'attente : si elle
 // tarde ou échoue, le thème, la langue et la surveillance démarrent quand même.
 this._sansHistorique(initialView);

 // Remplacer l'état initial (pas push) pour que le premier back fonctionne
 history.replaceState({ view: initialView }, '', `#${initialView}`);

 // Écouter les boutons back/forward du navigateur
 window.addEventListener('popstate', (e) => this._handlePopState(e));

 // Démarrer le monitoring
 Monitoring.start();

 // Charger l'accent Bento Tech + migration depuis legacy theme
 // (système de thèmes legacy purgé en PR 12 — voir CLAUDE.md §Design System v5)
 this._loadAccent();
 this._loadMode();
 if (typeof Anim !== 'undefined') Anim.navInit();

 // Appliquer la langue sauvegardée sur la sidebar
 if (typeof Lang !== 'undefined') Lang._updateSidebar();

 // PR32 — Background jobs poller : ping /api/bots/yield|scanner/active toutes
 // les 5s pour détecter quand un job tourne (cross-page awareness). Affiche
 // un badge sur le nav-tab "Bot" + toast notif quand un job termine.
 this._startBgJobsPoller();
 },

 // ============ PR32 — Background jobs tracker (cross-page) ============
 _activeJobs: {},
 _bgJobsInterval: null,
 _sondage: false,
 _startBgJobsPoller() {
 if (this._bgJobsInterval) return;
 this._bgJobsInterval = setInterval(() => this._pollBgJobs(), 5000);
 this._pollBgJobs();
 },
 async _pollBgJobs() {
 if (this._sondage) return; // le précédent n'a pas fini : sa réponse, plus ancienne, arriverait après
 this._sondage = true;
 try {
 const titres = { yield: 'yield.title', scanner: 'scanner.title', stocks: 'stocks.title' };
 // null = l'API n'a pas répondu, on ne sait rien ; un refus (droit retiré) = plus rien à suivre
 const lire = (type) => Auth.apiCall(`/api/bots/${type}/active`)
 .then(r => !r || r.status >= 500 ? null : r.ok ? r.json() : { found: false })
 .catch(() => null);
 const lus = await Promise.all(Object.keys(titres).map(lire));
 const actifs = {};
 Object.entries(titres).forEach(([type, titre], i) => {
 const avant = this._activeJobs[type], job = lus[i];
 if (!job) { if (avant) actifs[type] = avant; return; }
 // /active rend aussi le dernier travail FINI : seul un travail en cours compte dans la pastille
 if (job.found && job.status === 'running') { actifs[type] = job; return; }
 if (!avant || !job.found || job.job_id !== avant.job_id) return;
 // Un arrêt reste un arrêt, une erreur reste une erreur (jamais « terminé »)
 const [genre, cle] = { error: ['error', 'bots.error'], stopped: ['info', 'bots.stopped'] }[job.status] || ['success', 'bots.completed'];
 Toast.show(`${Lang.t(titre)} — ${Lang.t(cle)}`, genre);
 });
 this._activeJobs = actifs;
 this._updateJobsBadge();
 } catch (e) {
 // Silent fail — pas envie de spam la console pour un poll qui foire
 } finally {
 this._sondage = false;
 }
 },
 _updateJobsBadge() {
 const count = Object.keys(this._activeJobs).length;
 // Badge sur le nav-tab "Bot"
 const botTab = document.querySelector('[data-view="bots"]');
 if (!botTab) return;
 let badge = botTab.querySelector('.tab-badge');
 if (count > 0) {
 if (!badge) {
 badge = document.createElement('span');
 badge.className = 'tab-badge';
 botTab.appendChild(badge);
 }
 badge.textContent = count;
 } else if (badge) {
 badge.remove();
 }
 // la largeur de l'onglet a pu changer → repositionner le pill nav
 if (typeof Anim !== 'undefined' && Anim._navMove) Anim._navMove();
 },

 /**
 * Extrait la vue depuis le hash de l'URL.
 * Ex: "#bots" → "bots", "#server_view/3" → null (traité séparément)
 */
 _getViewFromHash() {
 const hash = window.location.hash.replace('#', '');
 if (!hash) return null;
 // server_view/ID → retourne 'game_server' (on ne peut pas restaurer un server_view sans contexte complet)
 if (hash.startsWith('server_view')) return 'game_server';
 const validViews = ['hub', 'game_server', 'bots', 'trading', 'web', 'network', 'agentchat', 'sysdoc', 'settings', 'users'];
 return validViews.includes(hash) ? hash : null;
 },

 /**
 * Gère les boutons back/forward du navigateur.
 */
 _handlePopState(event) {
 const state = event.state;
 const view = state?.view || this._getViewFromHash() || 'hub';

 this._sansHistorique(view, state?.data);
 },

 /** Navigue sans nouvelle étape dans l'historique. navigateTo lit _skipPush avant sa première attente. */
 _sansHistorique(view, data) {
 this._skipPush = true;
 const chargement = this.navigateTo(view, data);
 this._skipPush = false;
 return chargement;
 },

 /** Redessine la vue ouverte (changement de langue), sur le même serveur. */
 redessiner() {
 return this._sansHistorique(this.currentView, history.state?.data);
 },

 // === BENTO TECH ACCENT (PR 3) ===
 // 4 accent variants applied via data-accent on <html>.
 // Legacy themes (midnight/emerald/crimson/default) are mapped to accents
 // on first load. The legacy theme system continues to work in parallel
 // until cleanup PR 6.
 _accents: ['green', 'cyan', 'violet', 'magenta', 'amber'],
 _legacyThemeToAccent: { default: 'green', emerald: 'green', midnight: 'blue', crimson: 'red' },
 // Migration v5 → v6 : anciens noms d'accent vers les néons Ion
 _legacyAccentMap: { blue: 'cyan', red: 'magenta', yellow: 'amber' },

 _loadAccent() {
 // 1. One-time migration from legacy theme to accent
 if (!localStorage.getItem('omen-accent')) {
 const legacyTheme = localStorage.getItem('omen-theme');
 const mapped = this._legacyThemeToAccent[legacyTheme];
 if (mapped) {
 localStorage.setItem('omen-accent', mapped);
 }
 }
 // 1bis. Migration v5 → v6 des noms d'accent (blue/red/yellow n'existent plus)
 const stored = localStorage.getItem('omen-accent');
 if (stored && this._legacyAccentMap[stored]) {
 localStorage.setItem('omen-accent', this._legacyAccentMap[stored]);
 }
 // 2. Apply accent to <html>
 const accent = localStorage.getItem('omen-accent') || 'green';
 if (accent === 'green') {
 // Default in :root — no attribute needed
 document.documentElement.removeAttribute('data-accent');
 } else {
 document.documentElement.setAttribute('data-accent', accent);
 }
 // 3. Update visual state of switcher dots
 this._refreshAccentSwitcher(accent);
 // 4. Wire click handlers (idempotent — DOMContentLoaded already fired)
 document.querySelectorAll('.accent-switcher-mini .accent-dot').forEach(dot => {
 if (dot.dataset.bound) return;
 dot.dataset.bound = '1';
 dot.addEventListener('click', () => this.setAccent(dot.dataset.acc));
 });
 },

 setAccent(name) {
 if (!this._accents.includes(name)) return;
 localStorage.setItem('omen-accent', name);
 if (name === 'green') {
 document.documentElement.removeAttribute('data-accent');
 } else {
 document.documentElement.setAttribute('data-accent', name);
 }
 this._refreshAccentSwitcher(name);
 if (typeof Toast !== 'undefined' && typeof Lang !== 'undefined') {
 Toast.info(`${Lang.t('toast.accent')} ${Lang.t('accent.' + name)}`);
 }
 },

 _refreshAccentSwitcher(active) {
 document.querySelectorAll('.accent-switcher-mini .accent-dot').forEach(d => {
 d.classList.toggle('active', d.dataset.acc === active);
 });
 },

 // === MODE CLAIR « Givre » (2026-08-17) ===
 // data-mode="light" sur <html> ; absence = dark (défaut). Persisté omen-mode.
 // L'anti-flash inline d'index.html a déjà posé l'attribut avant le 1er paint —
 // ici on (re)synchronise bouton + meta, source de vérité unique.
 _loadMode() {
 const light = localStorage.getItem('omen-mode') === 'light';
 this._applyMode(light);
 },

 toggleMode() {
 const light = document.documentElement.getAttribute('data-mode') !== 'light';
 if (light) {
 localStorage.setItem('omen-mode', 'light');
 } else {
 localStorage.removeItem('omen-mode');
 }
 this._applyMode(light);
 },

 _applyMode(light) {
 if (light) {
 document.documentElement.setAttribute('data-mode', 'light');
 } else {
 document.documentElement.removeAttribute('data-mode');
 }
 const meta = document.querySelector('meta[name="theme-color"]');
 if (meta) meta.setAttribute('content', light ? '#EBF0FA' : '#050810');
 const btn = document.getElementById('mode-toggle');
 if (btn) {
 btn.setAttribute('aria-pressed', String(light));
 if (typeof Lang !== 'undefined') btn.title = Lang.t('common.theme_toggle');
 }
 },

 /**
 * Rafraîchit les infos utilisateur depuis l'API.
 * Important pour synchroniser le rôle et is_admin après un changement de DB.
 */
 async refreshUserInfo() {
 const response = await Auth.apiCall('/api/auth/me');
 if (response && response.ok) {
 const user = await response.json();
 localStorage.setItem(Auth.USER_KEY, JSON.stringify(user));
 }
 },

 /**
 * Met à jour les infos utilisateur dans la sidebar.
 */
 updateUserInfo() {
 const user = Auth.getUser();
 if (!user) return;

 const nameEl = document.getElementById('user-name');
 const avatarEl = document.getElementById('user-avatar');
 const roleEl = document.getElementById('user-role');

 if (nameEl) nameEl.textContent = user.username;
 if (avatarEl) avatarEl.textContent = user.username.charAt(0).toUpperCase();
 if (roleEl) {
 const roleKey = `users.role_${user.role || 'player'}`;
 roleEl.textContent = Lang.t(roleKey) || (user.is_admin ? Lang.t('users.admin_label') : Lang.t('users.user_label'));
 }

 // PR37 — i18n labels for the user dropdown menu
 const sysdocItem = document.getElementById('user-menu-sysdoc');
 if (sysdocItem) sysdocItem.textContent = Lang.t('dashboard.diagnostic');
 const settingsItem = document.getElementById('user-menu-settings');
 if (settingsItem) settingsItem.textContent = Lang.t('settings.title');
 const logoutItem = document.getElementById('user-menu-logout');
 if (logoutItem) logoutItem.textContent = Lang.t('settings.logout');
 // PR38 — Utilisateurs dans le menu profil (admin-only)
 const usersItem = document.getElementById('user-menu-users');
 if (usersItem) {
 usersItem.textContent = Lang.t('sidebar.users');
 usersItem.hidden = !user.is_admin;
 }

 // Onglet Trading : admin, money et trader. Caché aux autres.
 const navTrading = document.getElementById('nav-trading');
 if (navTrading) navTrading.style.display = this._canTrade(user) ? '' : 'none';

 // Afficher le lien Réseau seulement pour les admins (Utilisateurs vit maintenant dans le menu profil — cf. PR38)
 const navNetwork = document.getElementById('nav-network');
 if (navNetwork) navNetwork.style.display = user.is_admin ? '' : 'none';

 // Onglet Discussion (Agent Chat) : admin + developer (l'API refuse les autres rôles)
 const navAgentChat = document.getElementById('nav-agentchat');
 if (navAgentChat) navAgentChat.style.display = this._canAgentChat(user) ? '' : 'none';

 // Masquer les modules non autorisés dans la sidebar
 const moduleIds = ['game_server', 'bots', 'web'];
 moduleIds.forEach(modId => {
 const navEl = document.getElementById(`nav-${modId}`);
 if (!navEl) return;
 if (user.is_admin || !user.allowed_modules) {
 navEl.style.display = ''; // Admin ou null = tout visible
 } else {
 navEl.style.display = user.allowed_modules.includes(modId) ? '' : 'none';
 }
 });

 // Un trader ne voit QUE Trading. Ce bloc vient APRÈS les règles par
 // module : posé avant, la boucle ci-dessus rallumait tout (elle rend
 // visible tout module quand allowed_modules est null — vu à l'écran).
 // Sinon, on rétablit explicitement le Dashboard : il n'appartient à
 // aucune liste de modules, donc personne d'autre ne le rallumerait.
 const traderOnly = this._isTraderOnly(user);
 document.querySelectorAll('#nav-tabs .nav-tab').forEach(tab => {
 if (traderOnly) {
 tab.style.display = (tab.dataset.view === 'trading') ? '' : 'none';
 } else if (tab.dataset.view === 'hub') {
 tab.style.display = '';
 }
 });
 },

 // PR37 — User dropdown menu (Paramètres + Déconnexion accessibles via le profil)
 _toggleUserMenu(ev) {
 if (ev) { ev.preventDefault(); ev.stopPropagation(); }
 const btn = document.getElementById('user-pill-btn');
 const menu = document.getElementById('user-menu');
 if (!btn || !menu) return;
 const open = !menu.hidden;
 if (open) {
 this._closeUserMenu();
 } else {
 menu.hidden = false;
 btn.setAttribute('aria-expanded', 'true');
 // Arm click-outside / Esc listeners exactly once per opening
 if (!this._userMenuListenersArmed) {
 this._userMenuListenersArmed = true;
 setTimeout(() => {
 document.addEventListener('click', this._userMenuOutsideHandler, true);
 document.addEventListener('keydown', this._userMenuKeyHandler, true);
 }, 0);
 }
 }
 },
 _closeUserMenu() {
 const btn = document.getElementById('user-pill-btn');
 const menu = document.getElementById('user-menu');
 if (menu) menu.hidden = true;
 if (btn) btn.setAttribute('aria-expanded', 'false');
 if (this._userMenuListenersArmed) {
 document.removeEventListener('click', this._userMenuOutsideHandler, true);
 document.removeEventListener('keydown', this._userMenuKeyHandler, true);
 this._userMenuListenersArmed = false;
 }
 },
 _userMenuOutsideHandler(ev) {
 const wrap = document.getElementById('user-menu-wrap');
 if (wrap && !wrap.contains(ev.target)) App._closeUserMenu();
 },
 _userMenuKeyHandler(ev) {
 if (ev.key === 'Escape') {
 App._closeUserMenu();
 document.getElementById('user-pill-btn')?.focus();
 }
 },
 _userMenuGo(view) {
 this._closeUserMenu();
 this.navigateTo(view);
 },
 _userMenuLogout() {
 this._closeUserMenu();
 if (typeof Auth !== 'undefined' && typeof Auth.logout === 'function') Auth.logout();
 },

 /**
 * Qui a le droit d'ouvrir le simulateur : les deux rôles finance et l'admin.
 * Le backend garde la même porte (require_role admin/money/trader).
 */
 _canTrade(user) {
 return !!(user && (user.is_admin || user.role === 'money' || user.role === 'trader'));
 },

 /**
 * Onglet Discussion (Agent Chat) : admin et developer.
 * Même porte que le backend (_require_chat dans backend/agentchat/router.py).
 */
 _canAgentChat(user) {
 return !!(user && (user.is_admin || user.role === 'developer'));
 },

 /**
 * Un « trader » ne voit QUE Trading : pas de dashboard, pas de serveurs,
 * pas de bots. Le menu profil (Paramètres / Déconnexion) lui reste.
 */
 _isTraderOnly(user) {
 return !!(user && !user.is_admin && user.role === 'trader');
 },

 /**
 * Navigation entre les vues.
 * C'est la fonction principale qui change le contenu affiché.
 */
 async navigateTo(view, data) {
 // Fermer le menu mobile si ouvert
 document.getElementById('sidebar')?.classList.remove('open');
 document.getElementById('sidebar-overlay')?.classList.remove('active');

 // Décharger la vue précédente
 if (this.currentView === 'game_server') {
 GameServer.unload();
 }
 if (this.currentView === 'server_view') {
 ServerView.close();
 }
 if (this.currentView === 'bots' && typeof BotsModule !== 'undefined') {
 BotsModule.unload();
 }
 if (this.currentView === 'web' && typeof WebModule !== 'undefined') {
 WebModule.unload();
 }
 if (this.currentView === 'network' && typeof NetworkModule !== 'undefined') {
 NetworkModule.unload();
 }
 if (this.currentView === 'agentchat' && typeof AgentChatModule !== 'undefined') {
 AgentChatModule.unload();
 }
 if (this.currentView === 'sysdoc' && typeof SysDocModule !== 'undefined') {
 SysDocModule.unload();
 }
 if (this.currentView === 'trading' && typeof PaperModule !== 'undefined') {
 PaperModule.unload();
 }

 this.currentView = view;

 // Enregistrer dans l'historique du navigateur (sauf si on gère un popstate)
 if (!this._skipPush) {
 const hashView = view === 'server_view' ? `server_view/${data || ''}` : view;
 history.pushState({ view, data }, '', `#${hashView}`);
 }

 // Mettre à jour la sidebar
 document.querySelectorAll('.nav-item').forEach(item => {
 item.classList.toggle('active', item.dataset.view === view || (view === 'server_view' && item.dataset.view === 'game_server'));
 });

 const content = document.getElementById('module-content');
 if (!content) return;

 // Animation d'entrée de page (anim.js — no-op si prefers-reduced-motion)
 if (typeof Anim !== 'undefined') Anim.pageEnter();

 // Supprimer le padding pour la vue serveur (sidebar doit coller au bord)
 content.classList.toggle('sv-fullscreen', view === 'server_view');

 const user = Auth.getUser();

 // Un trader qui tape le hash d'un autre module est ramené chez lui.
 // (Garde de la même famille que le contrôle admin du module Réseau.)
 if (view !== 'trading' && this._isTraderOnly(user)) {
 return this.navigateTo('trading');
 }

 // Vérifier l'accès admin pour le module Réseau
 if (view === 'network' && user && !user.is_admin) {
 content.innerHTML = `
 <div class="text-center" style="padding: 60px; color: var(--text-muted);"><div style="font-size: 48px; margin-bottom: 16px;"></div><p style="font-size:16px;font-weight:600;color:var(--text);">${Lang.t('access.denied')}</p><p style="margin-top:8px;">${Lang.t('access.denied_msg')}</p><button class="btn btn-secondary mt-4" onclick="App.navigateTo('hub')">${Lang.t('access.back')}</button></div>
 `;
 return;
 }

 if (view === 'agentchat' && !this._canAgentChat(user)) {
 content.innerHTML = `
 <div class="text-center" style="padding: 60px; color: var(--text-muted);"><p style="font-size:16px;font-weight:600;color:var(--text);">${Lang.t('access.denied')}</p><p style="margin-top:8px;">${Lang.t('access.denied_msg')}</p><button class="btn btn-secondary mt-4" onclick="App.navigateTo('hub')">${Lang.t('access.back')}</button></div>
 `;
 return;
 }

 if (view === 'trading' && !this._canTrade(user)) {
 content.innerHTML = `
 <div class="text-center" style="padding: 60px; color: var(--text-muted);"><p style="font-size:16px;font-weight:600;color:var(--text);">${Lang.t('access.denied')}</p><p style="margin-top:8px;">${Lang.t('access.denied_msg')}</p><button class="btn btn-secondary mt-4" onclick="App.navigateTo('hub')">${Lang.t('access.back')}</button></div>
 `;
 return;
 }

 // Vérifier l'accès au module (non-admin seulement)
 const moduleViews = ['game_server', 'bots', 'web'];
 if (moduleViews.includes(view) && user && !user.is_admin && user.allowed_modules) {
 if (!user.allowed_modules.includes(view)) {
 content.innerHTML = `
 <div class="text-center" style="padding: 60px; color: var(--text-muted);"><div style="font-size: 48px; margin-bottom: 16px;"></div><p style="font-size:16px;font-weight:600;color:var(--text);">${Lang.t('access.denied')}</p><p style="margin-top:8px;">${Lang.t('access.denied_msg')}</p><button class="btn btn-secondary mt-4" onclick="App.navigateTo('hub')">${Lang.t('access.back')}</button></div>
 `;
 return;
 }
 }

 switch (view) {
 case 'hub':
 this.renderHub(content);
 // PR24 — removed Modules.loadHub() (the big emoji module cards)
 // Hub is now stats + machines + game servers per MASTER mockup
 break;

 case 'game_server':
 await GameServer.load();
 break;

 case 'server_view':
 await ServerView.open(data);
 break;

 case 'settings':
 this.renderSettings(content);
 break;

 case 'users':
 this.renderUsers(content);
 break;

 case 'bots':
 await BotsModule.render(content);
 break;

 case 'trading':
 await PaperModule.render(content);
 break;

 case 'web':
 await WebModule.render(content);
 break;

 case 'network':
 await NetworkModule.render(content);
 break;

 case 'agentchat':
 AgentChatModule.render(content);
 break;

 case 'sysdoc':
 await SysDocModule.render(content);
 break;

 default:
 content.innerHTML = `
 <div class="text-center" style="padding: 60px; color: var(--text-muted);"><div style="font-size: 48px; margin-bottom: 16px;"></div><p>${Lang.t('module.unavailable')}</p><button class="btn btn-secondary mt-4" onclick="App.navigateTo('hub')">${Lang.t('access.back')}</button></div>
 `;
 }
 },

 /**
 * Affiche la vue Hub avec le monitoring + les modules.
 * PR 4 — Bento Tech overview + Diagnostic strip
 */
 renderHub(content) {
 const t = (k) => Lang.t(k);
 content.innerHTML = `
 <div class="page-header"><h1 class="page-title">${t('dashboard.title')}</h1><p class="page-subtitle">${t('dashboard.overview')}</p></div><!-- Diagnostic strip (PR 4) — system health checks via /api/diagnostic --><div class="diag-strip" id="diag-strip"><div class="d-head"><div class="d-title">${t('dashboard.diagnostic')}</div><div class="d-summary" id="diag-summary">${t('dashboard.analyzing')}</div></div><div class="diag-grid" id="diag-grid"><!-- populated by App._loadDiagnostic() --></div></div><!-- Stats monitoring — Bento overview (4-col single row).
 IDs preserved so monitoring.js continues to write here unchanged. --><div class="bento-overview" style="grid-template-columns:1.6fr 1fr 1fr 1fr;grid-template-rows:1fr;"><div class="stat-card main"><div class="label">CPU <span style="color:var(--text-dim);font-size:11px;">${t('dashboard.disk_combined')}</span><span class="blive"><span class="bdot"></span>LIVE</span></div><div class="value"><span id="stat-cpu-value">--</span><span class="unit">%</span></div><div id="stat-cpu-machines" class="stat-machines-list"></div><div class="stat-bar" id="stat-cpu-bar"></div><svg class="spark" id="hub-cpu-spark" viewBox="0 0 300 48" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="omen-agrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-opacity=".16"/><stop offset="100%" stop-opacity="0"/></linearGradient></defs><polygon class="area" points="" fill="url(#omen-agrad)"></polygon><polyline points=""></polyline><circle class="tip" r="2.5"></circle></svg></div><div class="stat-card"><div class="label">${t('dashboard.memory')} <span style="color:var(--text-dim);font-size:11px;">${t('dashboard.disk_combined')}</span></div><div class="value"><span id="stat-memory-value">--</span><span class="unit">%</span></div><div id="stat-memory-detail" class="footer">-- / -- Go</div><div id="stat-memory-machines" class="stat-machines-list"></div><div class="stat-bar" id="stat-memory-bar"></div></div><div class="stat-card"><div class="label">${t('dashboard.disk')} <span style="color:var(--text-dim);font-size:11px;">${t('dashboard.disk_combined')}</span></div><div class="value"><span id="stat-disk-value">--</span><span class="unit">%</span></div><div id="stat-disk-detail" class="footer">-- / -- Go</div><div id="stat-disk-machines" class="stat-machines-list"></div><div class="stat-bar" id="stat-disk-bar"></div></div><div class="stat-card"><div class="label">${t('dashboard.temp')} <span style="color:var(--text-dim);font-size:11px;">max</span></div><div class="value"><span id="stat-temp-value">--</span><span class="unit">°C</span></div><div id="stat-temp-machines" class="stat-machines-list"></div><div class="stat-bar" id="stat-temp-bar"></div></div></div><!-- Network of machines (PR24 — was modules-grid emoji cards before) --><div class="page-header" style="margin-top:24px;margin-bottom:12px;"><h2 style="font-size: 18px; font-weight: 700;">${t('nodes.title')} <span id="nodes-count" style="font-size:13px;font-weight:400;color:var(--text-dim);font-family:var(--font-mono);font-feature-settings:'tnum';"></span></h2></div><div id="nodes-grid" class="machines-grid"><div style="grid-column:1/-1;text-align:center;padding:24px;color:var(--text-dim);font-size:13px;">
 ${t('common.loading')}
 </div></div><!-- Game servers row-list (PR24 — Bento compact rows like MASTER §5) --><div class="page-header" style="margin-top:28px;margin-bottom:12px;"><h2 style="font-size: 18px; font-weight: 700;">${t('gs.title')}</h2></div><div id="hub-servers-list" class="row-list">${typeof Anim!=='undefined'?Anim.skeleton('row',3):`<div style="text-align:center;padding:16px;color:var(--text-dim);font-size:13px;">${t('common.loading')}</div>`}</div><!-- Planification globale --><div class="page-header" style="margin-top:28px;"><h2 style="font-size: 18px; font-weight: 700;">${t('scheduler.title')}</h2><p class="page-subtitle">${t('scheduler.subtitle')}</p></div><div id="hub-scheduler" style="background:var(--bg-elev-1);border-radius:var(--r-lg);padding:20px;border:1px solid var(--border);"><div style="text-align:center;padding:20px;color:var(--text-muted);font-size:13px;">${t('scheduler.loading')}</div></div>
 `;

 // PR 4 — Diagnostic strip (fire and forget — populates async)
 this._loadDiagnostic();

 // PR24 — Network of machines (reuses Monitoring.renderNodes which writes to #nodes-grid)
 this._loadHubNodes();

 // PR24 — Game servers compact list
 this._loadHubServers();

 // Charger les tâches planifiées de tous les serveurs
 this._loadGlobalSchedule();
 },

 /**
 * PR24 — Charge les machines (Omen + agents) dans le Dashboard.
 * Réutilise Monitoring.renderNodes qui écrit dans #nodes-grid.
 */
 async _loadHubNodes() {
 if (typeof Monitoring === 'undefined') return;
 try {
 if (!Monitoring._serverHostname) await Monitoring._fetchHostname();
 if (!Monitoring._lastServerData) {
 const r = await Auth.apiCall('/api/monitoring/stats');
 if (r && r.ok) Monitoring._lastServerData = await r.json();
 }
 const r = await Auth.apiCall('/api/nodes');
 const nodes = (r && r.ok) ? await r.json() : [];
 Monitoring.renderNodes(Array.isArray(nodes) ? nodes : []);
 } catch (e) {
 console.error('[Hub] _loadHubNodes failed:', e);
 }
 },

 /**
 * PR24 — Charge les serveurs de jeux en .row-list compacte (mockup MASTER §5).
 */
 async _loadHubServers() {
 const listEl = document.getElementById('hub-servers-list');
 if (!listEl) return;
 try {
 const r = await Auth.apiCall('/api/servers/');
 if (!r || !r.ok) { listEl.innerHTML = await Auth.echec(r, 'App._loadHubServers()'); return; }
 const servers = await r.json();
 if (!servers.length) {
 listEl.innerHTML = `<div style="text-align:center;padding:16px;color:var(--text-dim);font-size:13px;">${Lang.t('gs.no_servers')}</div>`;
 return;
 }
 // Type → 3-letter ticker for the .game-ico (text, not emoji)
 const ticker = (type) => {
 const m = { minecraft: 'MC', ark: 'ARK', cs2: 'CS2', csgo: 'CS', valheim: 'VLH', rust: 'RST', factorio: 'FAC', terraria: 'TER', palworld: 'PAL', satisfactory: 'SAT' };
 return m[type] || (type || 'GAME').slice(0, 3).toUpperCase();
 };
 listEl.innerHTML = servers.map(s => {
 const isRunning = (s.status || '').toLowerCase() === 'running';
 const badgeClass = isRunning ? 'badge online' : 'badge';
 const statusText = Lang.t(isRunning ? 'gs.online' : 'gs.offline');
 return `
 <div class="row" onclick="App.navigateTo('server_view', ${s.id})" style="cursor:pointer;"><div class="row-ico game-ico" style="background:var(--bg-elev-3);color:var(--text);font-family:var(--font-mono);font-size:11px;font-weight:600;letter-spacing:0.05em;width:42px;height:42px;display:flex;align-items:center;justify-content:center;border-radius:var(--r-sm);border:1px solid var(--border);">${esc(ticker(s.game_type || s.type))}</div><div class="row-info" style="flex:1;min-width:0;"><div class="name" style="font-weight:600;font-size:14px;">${esc(s.name)}</div><div class="meta" style="font-size:12px;color:var(--text-dim);">${esc(s.game_type || s.type || '')} ${s.version ? '· ' + esc(s.version) : ''}</div></div><span class="${badgeClass}">${statusText}</span></div>
 `;
 }).join('');
 } catch (e) {
 console.error('[Hub] _loadHubServers failed:', e);
 listEl.innerHTML = `<div style="text-align:center;padding:16px;color:var(--danger);font-size:13px;">${Lang.t('common.error')}</div>`;
 }
 },

 /**
 * PR 4 — Charge le diagnostic système et l'affiche dans la strip en haut du Dashboard.
 * Réutilise /api/diagnostic (existant — voir backend/monitoring/diagnostic_router.py).
 */
 async _loadDiagnostic() {
 const grid = document.getElementById('diag-grid');
 const summary = document.getElementById('diag-summary');
 if (!grid) return;

 try {
 const r = await Auth.apiCall('/api/diagnostic');
 if (!r || !r.ok) {
 if (summary) summary.textContent = Lang.t('dashboard.diag_error');
 grid.innerHTML = '';
 return;
 }
 const d = await r.json();
 const lvlClass = { ok: '', warning: 'warn', critical: 'err' };

 // Summary line
 if (summary) {
 const overallTxt = {
 ok: Lang.t('dashboard.all_good'),
 warning: Lang.t('dashboard.attention'),
 critical: Lang.t('dashboard.problems')
 }[d.overall] || '';
 summary.textContent = `${overallTxt} · ${d.ok} OK · ${d.warnings} ${Lang.t('dashboard.warnings')} · ${d.criticals} ${Lang.t('dashboard.criticals')}`;
 }

 // Grid items (no emoji per Bento Tech anti-AI-slop rules — color via class only)
 grid.innerHTML = (d.checks || []).map(c => `
 <div class="diag-item ${lvlClass[c.level] || ''}"><div class="d-l">${esc(c.name)}</div><div class="d-v">${esc(c.value || '')}</div></div>
 `).join('');
 } catch (e) {
 if (summary) summary.textContent = Lang.t('dashboard.diag_error');
 console.error('[Dashboard] Diagnostic failed:', e);
 }
 },

 async _loadGlobalSchedule() {
 const schedEl = document.getElementById('hub-scheduler');
 if (!schedEl) return;

 // Charger serveurs + bots en parallèle
 const [sr, br] = await Promise.all([
 Auth.apiCall('/api/servers/'),
 Auth.apiCall('/api/bots'),
 ]);
 // Un compte sans droit sur les bots (403) voit quand même les tâches de ses serveurs
 const panne = r => !r || (!r.ok && r.status !== 403);
 if (panne(sr) || panne(br)) { schedEl.innerHTML = await Auth.echec(panne(sr) ? sr : br, 'App._loadGlobalSchedule()'); return; }
 const servers = sr.ok ? await sr.json() : [];
 const bots = (br && br.ok) ? await br.json() : [];

 if (servers.length === 0 && bots.length === 0) {
 schedEl.innerHTML = `<div style="color:var(--text-muted);text-align:center;padding:20px;">${Lang.t('scheduler.no_servers')}</div>`;
 return;
 }

 // Un accès « voir » ou « démarrer » lit les tâches, sans pouvoir y toucher
 const gerables = servers.filter(s => ['owner', 'manage'].includes(s.access_level));

 // Charger toutes les tâches (serveurs + bots)
 let allTasks = [];
 for (const s of servers) {
 const tr = await Auth.apiCall(`/api/scheduler/server/${s.id}`);
 if (tr && tr.ok) {
 const data = await tr.json();
 const tasks = data.tasks || data || [];
 if (Array.isArray(tasks)) {
 tasks.forEach(t => allTasks.push({...t, targetName: s.name, targetIcon: '', targetType: 'server', gerable: gerables.includes(s)}));
 }
 }
 }
 for (const b of bots) {
 const tr = await Auth.apiCall(`/api/scheduler/bot/${b.id}`);
 if (tr && tr.ok) {
 const data = await tr.json();
 const tasks = data.tasks || data || [];
 if (Array.isArray(tasks)) {
 tasks.forEach(t => allTasks.push({...t, targetName: b.name, targetIcon: '', targetType: 'bot', gerable: true}));
 }
 }
 }

 // Options pour le formulaire
 const serverOptions = gerables.map(s => `<option value="server_${s.id}">${esc(s.name)}</option>`).join('');
 const botOptions = bots.map(b => `<option value="bot_${b.id}">${esc(b.name)}</option>`).join('');
 const targetOptions = serverOptions + botOptions;

 const formHTML = !targetOptions ? '' : `
 <div id="hub-schedule-form" style="display:none;margin-bottom:12px;padding:14px;background:var(--bg-elev-3);border-radius:8px;border:1px solid var(--border);"><div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;"><div style="flex:1;min-width:140px;"><label style="font-size:12px;color:var(--text-muted);">${Lang.t('scheduler.target')}</label><select id="hub-sched-target" class="form-input" style="margin-top:4px;" onchange="App._onScheduleTargetChange()">${targetOptions}</select></div><div style="flex:1;min-width:140px;"><label style="font-size:12px;color:var(--text-muted);">${Lang.t('scheduler.type')}</label><select id="hub-sched-type" class="form-input" style="margin-top:4px;"><option value="backup">${Lang.t('scheduler.backup')}</option><option value="restart">${Lang.t('scheduler.restart')}</option></select></div><div style="flex:1;min-width:110px;"><label style="font-size:12px;color:var(--text-muted);">${Lang.t('scheduler.mode')}</label><select id="hub-sched-mode" class="form-input" style="margin-top:4px;" onchange="App._onScheduleModeChange()"><option value="interval">${Lang.t('scheduler.mode_interval')}</option><option value="fixed">${Lang.t('scheduler.mode_fixed')}</option></select></div></div><!-- Mode intervalle --><div id="hub-sched-interval-row" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-top:8px;"><div style="flex:1;min-width:100px;"><label style="font-size:12px;color:var(--text-muted);">${Lang.t('scheduler.interval')}</label><select id="hub-sched-interval" class="form-input" style="margin-top:4px;"><option value="1">1h</option><option value="6" selected>6h</option><option value="12">12h</option><option value="24">24h</option><option value="168">${Lang.t('scheduler.week')}</option></select></div><button class="btn btn-primary" onclick="Auth.unSeulEnvoi(this, () => App._createScheduledTask())">${Lang.t('scheduler.add')}</button></div><!-- Mode heure fixe --><div id="hub-sched-fixed-row" style="display:none;margin-top:8px;"><div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;"><div><label style="font-size:12px;color:var(--text-muted);">${Lang.t('scheduler.time')}</label><input type="time" id="hub-sched-time" class="form-input" style="margin-top:4px;" value="08:00" /></div><button class="btn btn-primary" onclick="Auth.unSeulEnvoi(this, () => App._createScheduledTask())">${Lang.t('scheduler.add')}</button></div><div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;"><label style="font-size:12px;color:var(--text-muted);margin-right:4px;">${Lang.t('scheduler.days')}:</label><label style="font-size:12px;cursor:pointer;"><input type="checkbox" id="hub-day-daily" checked onchange="App._onDailyToggle(this)"> ${Lang.t('scheduler.daily')}</label><label style="font-size:12px;cursor:pointer;" class="hub-day-cb"><input type="checkbox" class="hub-day-check" value="mon" disabled> ${Lang.t('scheduler.day_mon')}</label><label style="font-size:12px;cursor:pointer;" class="hub-day-cb"><input type="checkbox" class="hub-day-check" value="tue" disabled> ${Lang.t('scheduler.day_tue')}</label><label style="font-size:12px;cursor:pointer;" class="hub-day-cb"><input type="checkbox" class="hub-day-check" value="wed" disabled> ${Lang.t('scheduler.day_wed')}</label><label style="font-size:12px;cursor:pointer;" class="hub-day-cb"><input type="checkbox" class="hub-day-check" value="thu" disabled> ${Lang.t('scheduler.day_thu')}</label><label style="font-size:12px;cursor:pointer;" class="hub-day-cb"><input type="checkbox" class="hub-day-check" value="fri" disabled> ${Lang.t('scheduler.day_fri')}</label><label style="font-size:12px;cursor:pointer;" class="hub-day-cb"><input type="checkbox" class="hub-day-check" value="sat" disabled> ${Lang.t('scheduler.day_sat')}</label><label style="font-size:12px;cursor:pointer;" class="hub-day-cb"><input type="checkbox" class="hub-day-check" value="sun" disabled> ${Lang.t('scheduler.day_sun')}</label></div></div><div id="hub-sched-msg" style="font-size:12px;margin-top:8px;"></div><div style="text-align:right;margin-top:8px;"><button class="btn btn-sm btn-secondary" onclick="App._toggleScheduleForm()">${Lang.t('common.cancel')}</button></div></div>`;

 if (allTasks.length === 0) {
 schedEl.innerHTML = `
 <div style="text-align:center;padding:20px;"><div style="font-size:32px;margin-bottom:8px;"></div><div style="color:var(--text-muted);font-size:13px;">${Lang.t('scheduler.no_tasks')}</div>${targetOptions ? `<button class="btn btn-primary btn-sm" style="margin-top:12px;" onclick="App._toggleScheduleForm()">${Lang.t('scheduler.create')}</button>` : ''}</div>
 ${formHTML}`;
 // Initialiser les options du type en fonction de la cible
 setTimeout(() => this._onScheduleTargetChange(), 50);
 return;
 }

 const taskIcons = { restart: '', backup: '', bot_start: '', bot_stop: '⏹', bot_restart: '' };
 const taskLabels = {
 restart: Lang.t('scheduler.restart'), backup: Lang.t('scheduler.backup'),
 bot_start: Lang.t('scheduler.bot_start'), bot_stop: Lang.t('scheduler.bot_stop'),
 bot_restart: Lang.t('scheduler.bot_restart'),
 };

 schedEl.innerHTML = `
 <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;"><div style="font-size:13px;color:var(--text-muted);">${allTasks.length} ${Lang.t('scheduler.tasks_count')} ${servers.length + bots.length} ${Lang.t('scheduler.servers_count')}</div>${targetOptions ? `<button class="btn btn-primary btn-sm" onclick="App._toggleScheduleForm()">${Lang.t('scheduler.new_task')}</button>` : ''}</div>
 ${formHTML}
 <div style="display:flex;flex-direction:column;gap:6px;">
 ${allTasks.map(t => `
 <div style="display:flex;align-items:center;gap:12px;padding:10px 12px;background:var(--bg-elev-3);border-radius:8px;border:1px solid var(--border);"><span style="font-size:18px;">${taskIcons[t.task_type] || ''}</span><div style="flex:1;"><div style="font-size:13px;font-weight:600;">${esc(taskLabels[t.task_type] || t.task_type)}</div><div style="font-size:11px;color:var(--text-muted);">${t.targetIcon} ${esc(t.targetName)} · ${esc(Lang.horaire(t))}</div></div><div style="display:flex;gap:6px;align-items:center;"><span style="font-size:11px;padding:2px 8px;border-radius:4px;background:${t.enabled !== false ? 'var(--accent-dim)' : 'rgba(255,255,255,0.05)'};color:${t.enabled !== false ? 'var(--accent)' : 'var(--text-muted)'};">${t.enabled !== false ? ' ' + Lang.t('scheduler.active') : ' ' + Lang.t('scheduler.inactive')}</span>${t.gerable ? `<button class="btn btn-sm btn-secondary" onclick="Auth.unSeulEnvoi(this, () => App._toggleHubTask(${t.id}))" title="${t.enabled ? 'Pause' : 'Resume'}">${t.enabled !== false ? Lang.t('common.pause') : Lang.t('common.resume')}</button><button class="btn btn-sm btn-danger" onclick="Auth.unSeulEnvoi(this, () => App._deleteHubTask(${t.id}))" title="Delete">${Lang.t('common.delete')}</button>` : ''}</div></div>
 `).join('')}
 </div>`;
 // Initialiser les options du type en fonction de la cible
 setTimeout(() => this._onScheduleTargetChange(), 50);
 },

 /**
 * Actualise la liste des types de tâches selon la cible sélectionnée (serveur ou bot).
 */
 _onScheduleTargetChange() {
 const targetEl = document.getElementById('hub-sched-target');
 const typeEl = document.getElementById('hub-sched-type');
 if (!targetEl || !typeEl) return;

 const val = targetEl.value || '';
 const isBot = val.startsWith('bot_');

 if (isBot) {
 typeEl.innerHTML = `
 <option value="bot_start">${Lang.t('scheduler.bot_start')}</option><option value="bot_stop">${Lang.t('scheduler.bot_stop')}</option><option value="bot_restart">${Lang.t('scheduler.bot_restart')}</option>`;
 } else {
 typeEl.innerHTML = `
 <option value="backup">${Lang.t('scheduler.backup')}</option><option value="restart">${Lang.t('scheduler.restart')}</option>`;
 }
 },

 _toggleScheduleForm() {
 const form = document.getElementById('hub-schedule-form');
 if (form) form.style.display = form.style.display === 'none' ? 'block' : 'none';
 },

 _onScheduleModeChange() {
 const mode = document.getElementById('hub-sched-mode')?.value || 'interval';
 const intervalRow = document.getElementById('hub-sched-interval-row');
 const fixedRow = document.getElementById('hub-sched-fixed-row');
 if (intervalRow) intervalRow.style.display = mode === 'interval' ? 'flex' : 'none';
 if (fixedRow) fixedRow.style.display = mode === 'fixed' ? 'block' : 'none';
 },

 _onDailyToggle(cb) {
 const checks = document.querySelectorAll('.hub-day-check');
 checks.forEach(c => {
 c.disabled = cb.checked;
 if (cb.checked) c.checked = false;
 });
 },

 async _createScheduledTask() {
 const targetVal = document.getElementById('hub-sched-target')?.value;
 const taskType = document.getElementById('hub-sched-type')?.value;
 const interval = parseInt(document.getElementById('hub-sched-interval')?.value) || 6;
 const msg = document.getElementById('hub-sched-msg');

 if (!targetVal) { if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = Lang.t('scheduler.select_target'); } return; }

 // Parser "server_3" ou "bot_5"
 const [targetType, targetId] = targetVal.split('_');
 const body = { task_type: taskType };
 if (targetType === 'server') body.server_id = parseInt(targetId);
 else if (targetType === 'bot') body.bot_id = parseInt(targetId);

 // Mode intervalle vs heure fixe
 const mode = document.getElementById('hub-sched-mode')?.value || 'interval';
 if (mode === 'fixed') {
 body.schedule_time = document.getElementById('hub-sched-time')?.value || '08:00';
 const dailyCb = document.getElementById('hub-day-daily');
 if (dailyCb && dailyCb.checked) {
 body.schedule_days = 'daily';
 } else {
 const checked = [...document.querySelectorAll('.hub-day-check:checked')].map(c => c.value);
 body.schedule_days = checked.length > 0 ? checked.join(',') : 'daily';
 }
 } else {
 body.interval_hours = parseInt(document.getElementById('hub-sched-interval')?.value) || 6;
 }

 const r = await Auth.apiCall('/api/scheduler/', {
 method: 'POST',
 body: JSON.stringify(body)
 });

 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('scheduler.created'); }
 setTimeout(() => this._loadGlobalSchedule(), 500);
 } else {
 const err = r ? await r.json().catch(() => ({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 },

 async _toggleHubTask(taskId) {
 const r = await Auth.apiCall(`/api/scheduler/${taskId}/toggle`, { method: 'POST' });
 if (!r || !r.ok) Toast.error(await Auth.motif(r));
 await this._loadGlobalSchedule();
 },

 async _deleteHubTask(taskId) {
 if (!confirm(Lang.t('bots.delete_task_confirm'))) return;
 const r = await Auth.apiCall(`/api/scheduler/${taskId}`, { method: 'DELETE' });
 if (!r || !r.ok) Toast.error(await Auth.motif(r));
 await this._loadGlobalSchedule();
 },

 /**
 * Diagnostic auto — analyse la santé du système.
 */
 async runDiagnostic() {
 const panel = document.getElementById('diagnostic-panel');
 if (!panel) return;

 panel.style.display = 'block';
 panel.innerHTML = `<div style="text-align:center;padding:20px;color:var(--text-muted);">${Lang.t('dashboard.analyzing')}</div>`;

 const r = await Auth.apiCall('/api/diagnostic');
 if (!r || !r.ok) {
 panel.innerHTML = `<div style="color:var(--danger);padding:12px;">${Lang.t('dashboard.diag_error')}</div>`;
 return;
 }
 const d = await r.json();

 const levelColors = { ok: 'var(--accent)', warning: 'var(--warning)', critical: 'var(--danger)' };
 const levelIcons = { ok: '', warning: '', critical: '' };
 const levelBg = { ok: 'rgba(74,222,128,0.08)', warning: 'rgba(251,191,36,0.08)', critical: 'rgba(248,113,113,0.08)' };
 const overallLabel = { ok: Lang.t('dashboard.all_good'), warning: Lang.t('dashboard.attention'), critical: Lang.t('dashboard.problems') };

 panel.innerHTML = `
 <div style="background:var(--bg-elev-1);border-radius:12px;padding:20px;border:1px solid var(--border);"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;"><div><div style="font-size:16px;font-weight:700;">${overallLabel[d.overall] || 'Diagnostic'}</div><div style="font-size:12px;color:var(--text-muted);margin-top:2px;">${d.ok} OK · ${d.warnings} ${Lang.t('dashboard.warnings')} · ${d.criticals} ${Lang.t('dashboard.criticals')}</div></div><button onclick="document.getElementById('diagnostic-panel').style.display='none'" style="background:none;border:none;color:var(--text-muted);cursor:pointer;font-size:13px;">${Lang.t('common.close')}</button></div><div style="display:flex;flex-direction:column;gap:6px;">
 ${d.checks.map(c => `
 <div style="display:flex;align-items:center;gap:12px;padding:10px 12px;background:${levelBg[c.level]};border-radius:8px;border:1px solid ${levelColors[c.level]}20;"><span style="font-size:20px;">${esc(c.icon)}</span><div style="flex:1;min-width:0;"><div style="display:flex;gap:8px;align-items:center;"><span style="font-weight:600;font-size:13px;">${esc(c.name)}</span><span style="font-size:11px;color:${levelColors[c.level]};font-weight:600;">${levelIcons[c.level]} ${esc(c.value)}</span></div><div style="font-size:12px;color:var(--text-muted);margin-top:2px;">${esc(c.message)}</div>
 ${c.suggestion ? `<div style="font-size:11px;color:${levelColors[c.level]};margin-top:4px;">${esc(c.suggestion)}</div>` : ''}
 </div></div>
 `).join('')}
 </div></div>`;
 },

 /**
 * Kill All — arrête tous les services d'urgence.
 */
 async killAllServers() {
 if (!confirm(Lang.t('dashboard.kill_confirm'))) return;

 const r = await Auth.apiCall('/api/servers/');
 if (!r || !r.ok) { Toast.error(await Auth.motif(r)); return; }
 const servers = await r.json();

 let stopped = 0;
 for (const s of servers) {
 if (s.status === 'running') {
 const sr = await Auth.apiCall(`/api/servers/${s.id}/stop`, { method: 'POST' });
 if (sr && sr.ok) stopped++;
 else Toast.error(`${s.name} — ${await Auth.motif(sr)}`, 10000); // il tourne encore : le dire
 }
 }

 Toast.show(Lang.t('dashboard.kill_done').replace('{n}', stopped), stopped ? 'success' : 'info');
 if (this.currentView === 'hub') {
 this.navigateTo('hub');
 }
 },

 /**
 * Vue Settings (paramètres basiques pour V1).
 */
 renderSettings(content) {
 const user = Auth.getUser();
 const isAdmin = user && user.is_admin;
 const t = (k) => Lang.t(k);

 content.innerHTML = `
 <div class="page-header"><h1 class="page-title">${t('settings.title')}</h1><p class="page-subtitle">${t('settings.subtitle')}</p></div><div style="display: flex; flex-direction: column; gap: 20px; max-width: 600px;"><div class="card"><h3 class="card-title">${t('settings.account')}</h3><div style="margin-top: 12px;"><p><strong>${t('settings.user_label')}</strong> ${esc(user ? user.username : '—')}</p><p><strong>${t('settings.role_label')}</strong> ${(Lang.t('users.role_' + (user?.role || 'player')))}</p></div><button class="btn btn-danger mt-4" onclick="Auth.logout()">
 ${t('settings.logout')}
 </button></div><div class="card"><h3 class="card-title">${t('settings.change_password')}</h3><div style="margin-top: 16px;"><div class="form-group"><label class="form-label">${t('settings.current_password')}</label><input type="password" class="form-input" id="current-password" placeholder="••••••••" /></div><div class="form-group"><label class="form-label">${t('settings.new_password')}</label><input type="password" class="form-input" id="new-password" placeholder="••••••••" /></div><div class="form-group"><label class="form-label">${t('settings.confirm_password')}</label><input type="password" class="form-input" id="confirm-password" placeholder="••••••••" /></div><div id="password-message" style="font-size: 13px; margin-bottom: 12px;"></div><button class="btn btn-primary" onclick="App.changePassword()">
 ${t('settings.change_btn')}
 </button></div></div><div class="card"><h3 class="card-title">${t('settings.language')}</h3><p style="font-size: 12px; color: var(--text-muted); margin-top: 4px;">${t('settings.lang_desc')}</p><div style="display: flex; gap: 8px; margin-top: 12px;"><button class="btn ${Lang.current === 'fr' ? 'btn-primary' : 'btn-secondary'}" onclick="Lang.set('fr')" style="flex:1;">Français</button><button class="btn ${Lang.current === 'en' ? 'btn-primary' : 'btn-secondary'}" onclick="Lang.set('en')" style="flex:1;">English</button><button class="btn ${Lang.current === 'it' ? 'btn-primary' : 'btn-secondary'}" onclick="Lang.set('it')" style="flex:1;">Italiano</button></div></div>

 ${isAdmin ? `
 <div class="card" id="power-schedule-card"><div style="display:flex;justify-content:space-between;align-items:center;"><div><h3 class="card-title" style="margin:0;">${t('power.title')}</h3><p style="font-size: 12px; color: var(--text-muted); margin-top: 4px;">${t('power.desc')}</p></div><label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><span id="power-status-label" style="font-size:12px;color:var(--text-muted);">--</span><input type="checkbox" id="power-enabled" disabled onchange="App._onPowerToggle()" style="width:18px;height:18px;cursor:pointer;" /></label></div><div id="power-config" style="margin-top:16px;"><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;"><div><label class="form-label">⏻ ${t('power.shutdown_time')}</label><input type="time" id="power-shutdown-hour" class="form-input" disabled /></div><div><label class="form-label">${t('power.wake_time')}</label><input type="time" id="power-wake-hour" class="form-input" disabled /></div></div><div style="margin-top:12px;padding:10px;background:var(--bg-elev-3);border-radius:8px;border:1px solid var(--border);"><div style="font-size:12px;color:var(--text-muted);">${t('power.graceful_info')}</div></div><div id="power-rtcwake-warn" style="display:none;margin-top:8px;padding:8px 12px;background:rgba(251,191,36,0.1);border:1px solid rgba(251,191,36,0.3);border-radius:8px;font-size:12px;color:var(--warning);">
 rtcwake : ${t('power.not_supported')}
 </div><div id="power-last-info" style="margin-top:12px;font-size:12px;color:var(--text-muted);"></div><div style="display:flex;gap:8px;margin-top:16px;align-items:center;"><button id="power-save" class="btn btn-primary" onclick="App._savePowerSchedule()" disabled>${t('power.save')}</button><button class="btn btn-secondary" onclick="App._testPower()" title="${t('power.test_desc')}">${t('power.test')}</button><button class="btn btn-secondary" onclick="App._cancelPowerWake()" style="font-size:12px;">${t('power.cancel')}</button><span id="power-msg" style="font-size:12px;margin-left:8px;"></span></div></div></div>
 ` : ''}

 ${isAdmin ? `
 <div class="card"><h3 class="card-title" style="margin:0;">${t('nodes.api_key')}</h3><p style="font-size: 12px; color: var(--text-muted); margin-top: 4px;">${t('nodes.api_key_desc')}</p><div style="display:flex;gap:8px;margin-top:12px;align-items:center;"><code id="nodes-api-key" style="flex:1;padding:8px 12px;background:var(--bg-elev-3);border:1px solid var(--border);border-radius:6px;font-size:12px;word-break:break-all;color:var(--text);">${t('common.loading')}</code><button id="nodes-key-toggle" class="btn btn-secondary btn-sm" onclick="App._toggleNodesKeyVisibility()" title="${t('nodes.show_key')}">${t('nodes.show')}</button><button class="btn btn-secondary btn-sm" onclick="App._copyNodesKey()" title="${t('nodes.copy')}">${t('nodes.copy')}</button><button class="btn btn-secondary btn-sm" onclick="App._resetNodesKey()" style="font-size:11px;">${t('nodes.reset_key')}</button></div></div>
 ` : ''}
 </div>
 `;



 // Charger les listes si admin
 if (isAdmin) {
 this._loadPowerSchedule();
 this._loadNodesKey();
 }
 },

 // --- Changement de mot de passe ---

 async changePassword() {
 const current = document.getElementById('current-password').value;
 const newPwd = document.getElementById('new-password').value;
 const confirm = document.getElementById('confirm-password').value;
 const msgEl = document.getElementById('password-message');

 if (!current || !newPwd || !confirm) {
 msgEl.style.color = 'var(--danger)';
 msgEl.textContent = Lang.t('settings.fill_all');
 return;
 }
 if (newPwd !== confirm) {
 msgEl.style.color = 'var(--danger)';
 msgEl.textContent = Lang.t('settings.pwd_mismatch');
 return;
 }
 if (newPwd.length < 8) {
 msgEl.style.color = 'var(--danger)';
 msgEl.textContent = Lang.t('settings.pwd_min');
 return;
 }

 msgEl.style.color = 'var(--text-muted)';
 msgEl.textContent = Lang.t('settings.pwd_changing');

 const response = await Auth.apiCall('/api/auth/change-password', {
 method: 'PUT',
 body: JSON.stringify({ current_password: current, new_password: newPwd }),
 });

 if (response && response.ok) {
 // Le changement invalide tous les anciens jetons : reprendre le nouveau.
 const data = await response.json();
 Auth.setSession(data.access_token, Auth.getUser());
 msgEl.style.color = '#2ecc71';
 msgEl.textContent = Lang.t('settings.pwd_success');
 document.getElementById('current-password').value = '';
 document.getElementById('new-password').value = '';
 document.getElementById('confirm-password').value = '';
 } else {
 msgEl.style.color = 'var(--danger)';
 msgEl.textContent = await Auth.motif(response);
 }
 },

 // --- Invitations ---

 _toggleInviteCustom() {
 const sel = document.getElementById('invite-expiry');
 const custom = document.getElementById('invite-custom-expiry');
 if (sel && custom) custom.style.display = (sel.value === 'custom') ? 'flex' : 'none';
 },

 _inviteExpiryMinutes() {
 const sel = document.getElementById('invite-expiry');
 if (!sel) return 0;
 if (sel.value === 'custom') {
 const val = parseInt(document.getElementById('invite-custom-value').value, 10);
 const unit = parseInt(document.getElementById('invite-custom-unit').value, 10) || 1;
 if (!val || val <= 0) return 0;
 return val * unit;
 }
 return parseInt(sel.value, 10) || 0;
 },

 async createInvitation() {
 const role = document.getElementById('invite-role').value;
 const resultEl = document.getElementById('invite-result');
 const minutes = this._inviteExpiryMinutes();

 const response = await Auth.apiCall('/api/auth/invitations', {
 method: 'POST',
 body: JSON.stringify({ role, expires_in_minutes: minutes > 0 ? minutes : null }),
 });

 if (response && response.ok) {
 const data = await response.json();
 const link = `${location.origin}/login?invite=${data.code}`;
 const exp = data.never_expires
 ? Lang.t('settings.invite_permanent')
 : `${Lang.t('settings.invite_expires_at')} ${data.expires_at}`;
 resultEl.innerHTML = `
 <div style="background: var(--bg-elev-2); border-radius: 8px; padding: 12px; border: 1px solid var(--accent);"><div style="font-size: 12px; color: var(--text-muted); margin-bottom: 4px;">${Lang.t('settings.invite_link')} (${data.role_name}) · ${exp}</div><div style="font-family: monospace; font-size: 14px; color: var(--accent); word-break: break-all;">${link}</div><button class="btn btn-secondary btn-sm mt-4" onclick="navigator.clipboard.writeText('${link}').then(() => this.textContent = '${Lang.t('settings.invite_copied')}')">
 ${Lang.t('settings.invite_copy')}
 </button></div>
 `;
 this.loadInvitations();
 } else if (resultEl) {
 resultEl.textContent = await Auth.motif(response);
 }
 },

 async loadInvitations() {
 const listEl = document.getElementById('invitations-list');
 if (!listEl) return;

 const response = await Auth.apiCall('/api/auth/invitations');
 if (!response || !response.ok) { listEl.innerHTML = await Auth.echec(response, 'App.loadInvitations()'); return; }
 const data = await response.json();
 const invites = data.invitations || [];

 if (invites.length === 0) {
 listEl.innerHTML = `<div style="text-align: center; padding: 16px; color: var(--text-muted); font-size: 13px;">${Lang.t('settings.invite_none')}</div>`;
 return;
 }

 listEl.innerHTML = invites.map(inv => {
 const expLabel = inv.never_expires
 ? Lang.t('settings.invite_permanent')
 : `${Lang.t('settings.invite_expires_at')} ${inv.expires_at}`;
 const usesLabel = `${inv.uses} ${Lang.t('settings.invite_uses')}`;
 return `
 <div style="display: flex; align-items: center; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid var(--border); font-size: 13px;"><div><span style="font-family: monospace; color: var(--info);">${inv.code}</span><span style="color: var(--text-muted);"> · ${inv.role_name}</span><span style="color: ${inv.never_expires ? 'var(--accent)' : 'var(--warning)'};"> · ${expLabel}</span><span style="color: var(--text-dim);"> · ${usesLabel}</span></div><button class="btn btn-danger btn-sm" onclick="App.deleteInvitation(${inv.id})" style="padding: 2px 8px; font-size: 11px;">${Lang.t('settings.invite_delete')}</button></div>
 `;
 }).join('');
 },

 async deleteInvitation(id) {
 const response = await Auth.apiCall(`/api/auth/invitations/${id}`, { method: 'DELETE' });
 if (response && response.ok) this.loadInvitations();
 else Toast.error(await Auth.motif(response));
 },

 // --- Power Schedule (extinction/réveil automatique) ---

 _power: {},   // réglages enregistrés

 /** Les champs restent grisés jusqu'à la lecture : enregistrer avant écraserait les vrais horaires. */
 async _loadPowerSchedule() {
 const r = await Auth.apiCall('/api/power/schedule');
 const msg = document.getElementById('power-msg');
 if (!msg) return;
 if (!r || !r.ok) {
 msg.style.color = 'var(--danger)';
 msg.innerHTML = `${esc(await Auth.motif(r))} <button class="btn btn-secondary btn-sm" onclick="App._loadPowerSchedule()">${Lang.t('common.retry')}</button>`;
 return;
 }
 const config = this._power = await r.json();
 msg.textContent = '';

 const [enabledCb, shutdownInput, wakeInput, save] = ['power-enabled', 'power-shutdown-hour', 'power-wake-hour', 'power-save'].map(id => document.getElementById(id));
 enabledCb.checked = config.enabled;
 shutdownInput.value = config.shutdown_hour || '01:00';
 wakeInput.value = config.wake_hour || '05:00';
 enabledCb.disabled = shutdownInput.disabled = wakeInput.disabled = save.disabled = false;
 this._onPowerToggle();
 this._powerInfos();

 // Avertissement si rtcwake non disponible
 if (config.rtcwake_available === false) {
 const warn = document.getElementById('power-rtcwake-warn');
 if (warn) warn.style.display = 'block';
 }
 },

 /** Prochaine et dernière extinction, d'après les réglages enregistrés. */
 _powerInfos() {
 const config = this._power, lastInfo = document.getElementById('power-last-info');
 if (lastInfo) {
 let html = '';
 if (config.enabled) {
 html += `<span style="color:var(--accent);"> ${Lang.t('power.next_shutdown')}: ${Lang.t('power.tonight')} ${esc(config.shutdown_hour)}</span>`;
 }
 if (config.last_shutdown) {
 const d = new Date(config.last_shutdown), locale = Lang.t('common.locale');
 html += ` · ${Lang.t('power.last_shutdown')}: ${d.toLocaleDateString(locale)} ${d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })} `;
 } else {
 html += ` · ${Lang.t('power.last_shutdown')}: ${Lang.t('power.never')}`;
 }
 lastInfo.innerHTML = html;
 }
 },

 _onPowerToggle() {
 const enabled = document.getElementById('power-enabled')?.checked;
 const statusLabel = document.getElementById('power-status-label');
 const configDiv = document.getElementById('power-config');

 if (statusLabel) {
 statusLabel.textContent = enabled ? Lang.t('power.enabled') : Lang.t('power.disabled');
 statusLabel.style.color = enabled ? 'var(--accent)' : 'var(--text-muted)';
 }
 if (configDiv) {
 configDiv.style.opacity = enabled ? '1' : '0.5';
 }
 },

 async _savePowerSchedule() {
 const msg = document.getElementById('power-msg');
 const body = {
 enabled: document.getElementById('power-enabled')?.checked || false,
 shutdown_hour: document.getElementById('power-shutdown-hour')?.value || '01:00',
 wake_hour: document.getElementById('power-wake-hour')?.value || '05:00',
 };

 const r = await Auth.apiCall('/api/power/schedule', {
 method: 'PUT',
 body: JSON.stringify(body),
 });

 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('power.saved'); }
 if (typeof Toast !== 'undefined') Toast.success(Lang.t('power.saved'));
 // Les champs ne sont pas relus : une autre heure peut déjà y être en cours de saisie
 Object.assign(this._power, body);
 this._powerInfos();
 } else {
 const err = r ? await r.json().catch(() => ({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 },

 async _testPower() {
 if (!confirm(Lang.t('power.test_desc'))) return;

 const msg = document.getElementById('power-msg');
 const r = await Auth.apiCall('/api/power/test', { method: 'POST' });

 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('power.test_launched'); }
 if (typeof Toast !== 'undefined') Toast.info(Lang.t('power.test_launched'));
 } else {
 const err = r ? await r.json().catch(() => ({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 },

 async _cancelPowerWake() {
 const msg = document.getElementById('power-msg');
 const r = await Auth.apiCall('/api/power/cancel', { method: 'POST' });

 if (r && r.ok) {
 const data = await r.json();
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = data.message; }
 } else {
 const err = r ? await r.json().catch(() => ({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 },

 // --- Nodes API Key ---

 _nodesKeyReal: null,
 _nodesKeyVisible: false,

 async _loadNodesKey() {
 const r = await Auth.apiCall('/api/nodes/key');
 const el = document.getElementById('nodes-api-key');
 if (!r || !r.ok) { if (el) el.textContent = await Auth.motif(r); return; }
 this._nouvelleCle((await r.json()).key);
 },

 /** Garde la clé et l'affiche masquée, bouton « Afficher » compris. */
 _nouvelleCle(cle) {
 this._nodesKeyReal = cle;
 this._nodesKeyVisible = true;
 this._toggleNodesKeyVisibility();
 },

 _toggleNodesKeyVisibility() {
 if (!this._nodesKeyReal) return;
 this._nodesKeyVisible = !this._nodesKeyVisible;
 const el = document.getElementById('nodes-api-key');
 const btn = document.getElementById('nodes-key-toggle');
 if (el) el.textContent = this._nodesKeyVisible ? this._nodesKeyReal : '•'.repeat(40);
 if (btn) btn.textContent = this._nodesKeyVisible ? Lang.t('nodes.hide') : Lang.t('nodes.show');
 },

 async _copyNodesKey() {
 if (!this._nodesKeyReal) return;
 try {
 await navigator.clipboard.writeText(this._nodesKeyReal);
 if (typeof Toast !== 'undefined') Toast.success(Lang.t('nodes.copied'));
 } catch (e) {
 // Fallback : temporarily show, select, copy, re-hide
 const el = document.getElementById('nodes-api-key');
 if (el) {
 const wasVisible = this._nodesKeyVisible;
 el.textContent = this._nodesKeyReal;
 const range = document.createRange();
 range.selectNode(el);
 window.getSelection().removeAllRanges();
 window.getSelection().addRange(range);
 document.execCommand('copy');
 if (!wasVisible) el.textContent = '•'.repeat(40);
 if (typeof Toast !== 'undefined') Toast.success(Lang.t('nodes.copied'));
 }
 }
 },

 async _resetNodesKey() {
 if (!confirm(Lang.t('nodes.reset_confirm'))) return;
 const r = await Auth.apiCall('/api/nodes/key/reset', { method: 'POST' });
 if (r && r.ok) {
 const data = await r.json();
 this._nouvelleCle(data.key);
 Toast.warn(data.message);
 } else {
 Toast.error(await Auth.motif(r));
 }
 },

 // --- Gestion des utilisateurs ---

 renderUsers(content) {
 const t = (k) => Lang.t(k);
 content.innerHTML = `
 <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;"><div><h1 style="margin:0;">${t('users.title')}</h1><p style="color:var(--text-muted);font-size:13px;margin-top:4px;">${t('users.subtitle')}</p></div><button class="btn btn-secondary" onclick="App.navigateTo('hub')">${t('users.back_hub')}</button></div><!-- Invitations --><div class="card" style="margin-bottom:20px;"><div class="flex justify-between items-center"><h3 class="card-title" style="margin: 0;">${t('settings.invitations')}</h3><button class="btn btn-primary btn-sm" onclick="App.createInvitation()">
 ${t('settings.invite_create')}
 </button></div><p style="font-size: 12px; color: var(--text-muted); margin-top: 8px;">
 ${t('settings.invite_desc')}
 </p><div style="display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap;"><select class="form-input" id="invite-role" style="flex: 1; min-width: 140px;"><option value="spectator">${t('settings.invite_spectator')}</option><option value="rectester">${t('settings.invite_rectester')}</option><option value="player" selected>${t('settings.invite_player')}</option><option value="money">${t('settings.invite_money')}</option><option value="trader">${t('settings.invite_trader')}</option><option value="moderator">${t('settings.invite_mod')}</option><option value="developer">${t('settings.invite_dev')}</option></select><select class="form-input" id="invite-expiry" style="flex: 1; min-width: 140px;" onchange="App._toggleInviteCustom()"><option value="0">${t('settings.invite_expiry_never')}</option><option value="60">${t('settings.invite_expiry_1h')}</option><option value="360">${t('settings.invite_expiry_6h')}</option><option value="1440">${t('settings.invite_expiry_1d')}</option><option value="10080" selected>${t('settings.invite_expiry_7d')}</option><option value="43200">${t('settings.invite_expiry_30d')}</option><option value="custom">${t('settings.invite_expiry_custom')}</option></select></div><div id="invite-custom-expiry" style="display: none; gap: 8px; margin-top: 8px;"><input type="number" min="1" id="invite-custom-value" class="form-input" placeholder="10" style="flex: 1;" /><select class="form-input" id="invite-custom-unit" style="flex: 1;"><option value="1">${t('settings.invite_unit_minutes')}</option><option value="60" selected>${t('settings.invite_unit_hours')}</option><option value="1440">${t('settings.invite_unit_days')}</option></select></div><div id="invite-result" style="margin-top: 12px;"></div><div id="invitations-list" style="margin-top: 16px;"><div style="text-align: center; padding: 16px; color: var(--text-muted); font-size: 13px;">${t('common.loading')}</div></div></div><!-- Créer un utilisateur --><div class="card" style="margin-bottom:20px;"><h3 style="margin:0 0 16px;">${t('users.create_title')}</h3><div style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:12px;align-items:end;"><div><label class="form-label">${t('users.username')}</label><input id="new-user-name" class="form-input" placeholder="${t('users.username_hint')}" /></div><div><label class="form-label">${t('users.password')}</label><input id="new-user-pass" class="form-input" type="password" placeholder="${t('users.password_hint')}" /></div><div><label class="form-label">${t('users.role')}</label><select id="new-user-role" class="form-input"><option value="spectator">${t('users.role_spectator')}</option><option value="rectester">${t('users.role_rectester')}</option><option value="player" selected>${t('users.role_player')}</option><option value="money">${t('users.role_money')}</option><option value="trader">${t('users.role_trader')}</option><option value="moderator">${t('users.role_moderator')}</option><option value="developer">${t('users.role_developer')}</option><option value="admin">${t('users.role_admin')}</option></select></div><button class="btn btn-primary" onclick="App.createUser()" style="height:38px;">${t('users.create_btn')}</button></div><div id="create-user-msg" style="font-size:13px;margin-top:8px;"></div></div><!-- Liste des utilisateurs --><div class="card"><h3 style="margin:0 0 16px;">${t('users.list_title')}</h3><div id="users-admin-list"><div style="text-align:center;padding:20px;color:var(--text-muted);">${t('users.loading')}</div></div></div>
 `;
 this.loadInvitations();
 this._loadUsersAdmin();
 },

 async createUser() {
 const name = document.getElementById('new-user-name')?.value?.trim();
 const pass = document.getElementById('new-user-pass')?.value;
 const role = document.getElementById('new-user-role')?.value || 'player';
 const msg = document.getElementById('create-user-msg');
 if (!name || !pass) { if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = Lang.t('users.fill_fields'); } return; }
 if (pass.length < 8) { if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = Lang.t('users.pass_too_short'); } return; }

 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('users.creating'); }
 const r = await Auth.apiCall('/api/auth/admin/create-user', {
 method: 'POST', body: JSON.stringify({ username: name, password: pass, is_admin: role === 'admin' })
 });
 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('users.created'); }
 document.getElementById('new-user-name').value = '';
 document.getElementById('new-user-pass').value = '';
 // Si le r\u00f4le n'est pas admin, on doit aussi changer le r\u00f4le
 if (role !== 'admin' && role !== 'player') {
 const data = await r.json();
 const r2 = await Auth.apiCall(`/api/auth/users/${data.id}/role`, {
 method: 'PUT', body: JSON.stringify({ role })
 });
 if (!r2 || !r2.ok) {
 // Le compte existe, mais reste « joueur » : le dire
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${Lang.t('users.update_error')} — ${await Auth.motif(r2)}`; }
 }
 }
 this._loadUsersAdmin();
 } else {
 const err = r ? await r.json().catch(() => ({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `\u274c ${err.detail || 'Erreur'}`; }
 }
 },

 async _loadUsersAdmin() {
 const listEl = document.getElementById('users-admin-list') || document.getElementById('users-list');
 if (!listEl) return;

 const response = await Auth.apiCall('/api/auth/admin/users');
 if (!response || !response.ok) { listEl.innerHTML = await Auth.echec(response, 'App._loadUsersAdmin()'); return; }
 const users = await response.json();
 const currentUser = Auth.getUser();

 const roleLabels = { admin: Lang.t('users.role_admin'), moderator: Lang.t('users.role_moderator'), developer: Lang.t('users.role_developer'), money: Lang.t('users.role_money'), trader: Lang.t('users.role_trader'), player: Lang.t('users.role_player'), rectester: Lang.t('users.role_rectester'), spectator: Lang.t('users.role_spectator') };
        // Le rôle arrive du backend : on ne le met dans un `class` qu'après
        // l'avoir reconnu (une valeur inattendue ne doit rien pouvoir injecter).
        const KNOWN_ROLES = ['admin', 'developer', 'moderator', 'money', 'trader', 'player', 'rectester', 'spectator'];
        const roleClass = (r) => (KNOWN_ROLES.indexOf(String(r)) >= 0 ? String(r) : '');
 const permLabels = {
 view: Lang.t('users.perm_view'), start: Lang.t('users.perm_start'), stop: Lang.t('users.perm_stop'),
 restart: Lang.t('users.perm_restart'), console: Lang.t('users.perm_console'), backup: Lang.t('users.perm_backup'),
 logs: Lang.t('users.perm_logs'), create_server: Lang.t('users.perm_create_server'), create_bot: Lang.t('users.perm_create_bot'),
 delete: Lang.t('users.perm_delete'), settings: Lang.t('users.perm_settings'), invite: Lang.t('users.perm_invite'),
 manage_users: Lang.t('users.perm_manage_users'), yield_bot: Lang.t('users.perm_yield_bot'),
 create_website: Lang.t('users.perm_create_website'), paper_trading: Lang.t('users.perm_paper_trading'),
 mc_capture: Lang.t('users.perm_mc_capture'), clipping: Lang.t('users.perm_clipping'),
 };
 // Copie de ROLE_PERMISSIONS (backend/auth/permissions.py) : un test compare les deux
 const rolePerms = {
 spectator: ['view'],
 rectester: ['view','mc_capture'],
 player: ['view','start'],
 money: ['view','start','yield_bot','paper_trading'],
 trader: ['view','paper_trading'],
 moderator: ['view','start','stop','restart','console','backup','logs','create_server','delete','invite'],
 developer: ['view','start','stop','restart','console','backup','logs','create_server','create_bot','create_website','delete','invite','clipping'],
 admin: Object.keys(permLabels)
 };

 const allModules = [
 { id: 'game_server', icon: '', label: Lang.t('users.mod_games') },
 { id: 'bots', icon: '', label: Lang.t('users.mod_bots') },
 { id: 'web', icon: '', label: Lang.t('users.mod_web') },
 { id: 'network', icon: '', label: Lang.t('users.mod_network') },
 ];

 listEl.innerHTML = users.length === 0 ? '<div style="text-align:center;padding:20px;color:var(--text-muted);">' + Lang.t('users.none') + '</div>' :
 users.map(u => {
 const userPerms = rolePerms[u.role] || [];
 const userModules = u.allowed_modules;
 const permBadges = Object.entries(permLabels).map(function([k, label]) {
 const has = userPerms.includes(k);
 return '<span style="font-size:10px;padding:2px 6px;border-radius:4px;'
 + 'background:' + (has ? 'var(--accent-dim)' : 'rgba(255,255,255,0.04)') + ';'
 + 'color:' + (has ? 'var(--accent)' : 'rgba(255,255,255,0.15)') + ';'
 + 'border:1px solid ' + (has ? 'rgba(74,222,128,0.2)' : 'rgba(255,255,255,0.05)') + ';">'
 + label + '</span>';
 }).join('');
 const moduleBadges = allModules.map(function(m) {
 const hasAccess = userModules === null || userModules.includes(m.id);
 return '<span data-module="' + m.id + '" data-user="' + u.id + '" data-active="' + (hasAccess ? '1' : '0') + '"'
 + ' onclick="event.stopPropagation();App._toggleUserModule(' + u.id + ', \'' + m.id + '\', this)"'
 + ' style="font-size:11px;padding:3px 8px;border-radius:5px;cursor:pointer;user-select:none;transition:all .15s;'
 + 'background:' + (hasAccess ? 'rgba(96,165,250,0.15)' : 'rgba(255,255,255,0.04)') + ';'
 + 'color:' + (hasAccess ? 'var(--info)' : 'rgba(255,255,255,0.2)') + ';'
 + 'border:1px solid ' + (hasAccess ? 'rgba(96,165,250,0.3)' : 'rgba(255,255,255,0.06)') + ';">'
 + (hasAccess ? '' : '') + ' ' + m.icon + ' ' + m.label + '</span>';
 }).join('');

 return '<div style="padding:12px 0;border-bottom:1px solid var(--border);">'
 + '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;cursor:pointer;" onclick="App._toggleUserDetails(' + u.id + ')">'
 + '<div style="display:flex;align-items:center;gap:12px;">'
 + '<div style="width:36px;height:36px;border-radius:50%;background:' + (u.is_admin ? 'var(--violet)' : 'var(--bg-elev-1)') + ';display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700;color:' + (u.is_admin ? 'white' : 'var(--text-muted)') + '">' + esc((u.username || '?').charAt(0).toUpperCase()) + '</div>'
 + '<div>'
 + '<div style="font-weight:600;font-size:14px;">' + esc(u.username) + '</div>'
 + '<div style="font-size:12px;color:var(--text-muted);display:flex;align-items:center;gap:6px;flex-wrap:wrap;">'
    + '<span class="role-pill ' + roleClass(u.role) + '">' + esc(roleLabels[u.role] || u.role) + '</span>'
    + (u.created_at ? '<span>' + esc(Lang.t('users.created_on') + ' ' + new Date(u.created_at).toLocaleDateString()) + '</span>' : '')
  + '</div>'
 + '</div>'
 + '</div>'
 + '<div style="display:flex;align-items:center;gap:8px;">'
 + (u.id !== currentUser?.id
 ? '<select class="form-input" style="font-size:12px;padding:4px 8px;width:auto;" onchange="event.stopPropagation();App._changeRoleAdmin(' + u.id + ', this.value)" onclick="event.stopPropagation()">'
 + '<option value="spectator"' + (u.role === 'spectator' ? ' selected' : '') + '>' + Lang.t('users.role_spectator') + '</option>'
 + '<option value="rectester"' + (u.role === 'rectester' ? ' selected' : '') + '>' + Lang.t('users.role_rectester') + '</option>'
 + '<option value="player"' + (u.role === 'player' ? ' selected' : '') + '>' + Lang.t('users.role_player') + '</option>'
 + '<option value="money"' + (u.role === 'money' ? ' selected' : '') + '>' + Lang.t('users.role_money') + '</option>'
 + '<option value="trader"' + (u.role === 'trader' ? ' selected' : '') + '>' + Lang.t('users.role_trader') + '</option>'
 + '<option value="moderator"' + (u.role === 'moderator' ? ' selected' : '') + '>' + Lang.t('users.role_moderator') + '</option>'
 + '<option value="developer"' + (u.role === 'developer' ? ' selected' : '') + '>' + Lang.t('users.role_developer') + '</option>'
 + '<option value="admin"' + (u.role === 'admin' ? ' selected' : '') + '>' + Lang.t('users.role_admin') + '</option>'
 + '</select>'
 + '<button class="btn btn-danger btn-sm" onclick="event.stopPropagation();App._confirmDeleteUser(' + u.id + ')" style="padding:4px 8px;font-size:12px;">' + Lang.t('users.delete_btn') + '</button>'
 : '<span style="font-size:12px;color:var(--accent);font-weight:600;">' + Lang.t('users.you') + '</span>')
 + '<span id="user-chevron-' + u.id + '" style="display:inline-block;font-size:12px;color:var(--text-muted);transition:transform .2s;">▾</span>'
 + '</div>'
 + '</div>'
 // Collapsible details
 + '<div id="user-details-' + u.id + '" style="display:none;">'
 + '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:10px;padding-left:48px;">' + permBadges + '</div>'
 + (u.id !== currentUser?.id && u.role !== 'admin'
 ? '<div style="margin-top:8px;padding-left:48px;">'
 + '<div style="font-size:11px;color:var(--text-muted);margin-bottom:4px;">' + Lang.t('users.modules_allowed') + '</div>'
 + '<div style="display:flex;flex-wrap:wrap;gap:4px;" id="user-modules-' + u.id + '">' + moduleBadges + '</div>'
 + '</div>'
 : (u.role === 'admin' && u.id !== currentUser?.id
 ? '<div style="margin-top:8px;padding-left:48px;"><div style="font-size:11px;color:var(--text-muted);"> Modules : <span style="color:var(--accent);">' + Lang.t('users.modules_full') + '</span></div></div>'
 : ''))
 + '</div>'
 + '</div>'
 + '<div id="del-confirm-' + u.id + '" style="display:none;background:rgba(248,113,113,0.08);border:1px solid var(--danger);border-radius:8px;padding:10px;margin:4px 0 8px;">'
 + '<span style="font-size:12px;color:var(--danger);">' + esc(Lang.t('users.delete_confirm')).replace('${name}', esc(u.username)) + '</span>'
 + '<button class="btn btn-secondary btn-sm" onclick="document.getElementById(\'del-confirm-' + u.id + '\').style.display=\'none\'" style="margin-left:8px;font-size:11px;">' + Lang.t('common.cancel') + '</button>'
 + '<button class="btn btn-sm" style="background:var(--danger);color:white;margin-left:4px;font-size:11px;" onclick="App._deleteUserAdmin(' + u.id + ')">' + Lang.t('users.delete_btn') + '</button>'
 + '</div>';
 }).join('');
 },

 _toggleUserDetails(userId) {
 const details = document.getElementById('user-details-' + userId);
 const chevron = document.getElementById('user-chevron-' + userId);
 if (!details) return;
 const isOpen = details.style.display !== 'none';
 details.style.display = isOpen ? 'none' : 'block';
 if (chevron) chevron.style.transform = isOpen ? '' : 'rotate(180deg)';
 },

 async _toggleUserModule(userId, moduleId, el) {
 // Lire l'état actuel depuis tous les badges de cet utilisateur
 const container = document.getElementById(`user-modules-${userId}`);
 if (!container) return;

 const badges = container.querySelectorAll('[data-module]');
 const currentModules = [];
 let allEnabled = true;

 badges.forEach(badge => {
 const mid = badge.dataset.module;
 const isActive = badge.dataset.active === '1';
 if (mid === moduleId) {
 // Toggle celui qu'on clique
 if (!isActive) currentModules.push(mid);
 // Si on désactive, on ne l'ajoute pas
 } else {
 if (isActive) currentModules.push(mid);
 }
 });

 // Si tous les modules sont activés, envoyer null (= tous)
 const allModuleIds = ['game_server', 'bots', 'web', 'network'];
 const payload = currentModules.length === allModuleIds.length ? null : currentModules;

 // Feedback visuel immédiat
 const isNowActive = el.dataset.active !== '1'; // était inactif, va devenir actif
 el.dataset.active = isNowActive ? '1' : '0';
 if (isNowActive) {
 el.style.background = 'rgba(96,165,250,0.15)';
 el.style.color = 'var(--info)';
 el.style.borderColor = 'rgba(96,165,250,0.3)';
 } else {
 el.style.background = 'rgba(255,255,255,0.04)';
 el.style.color = 'rgba(255,255,255,0.2)';
 el.style.borderColor = 'rgba(255,255,255,0.06)';
 }

 // Appel API
 const r = await Auth.apiCall(`/api/auth/admin/users/${userId}/modules`, {
 method: 'PUT',
 body: JSON.stringify({ allowed_modules: payload })
 });

 if (!r || !r.ok) {
 // Rollback visuel
 if (typeof Toast !== 'undefined') Toast.error(Lang.t('users.update_error'));
 this._loadUsersAdmin();
 }
 },

 /** Accès retiré, mais l'ancien mot de passe SFTP peut encore servir : le serveur le dit. */
 async _avertirSftp(reponse) {
 const { sftp_warning } = await reponse.json().catch(() => ({}));
 if (sftp_warning) Toast.warn(sftp_warning, 15000);
 },

 async _changeRoleAdmin(userId, role) {
 // Cette route-ci accepte tous les rôles du menu (celle de /admin/users en refuse deux)
 const r = await Auth.apiCall(`/api/auth/users/${userId}/role`, {
 method: 'PUT', body: JSON.stringify({ role })
 });
 if (r && r.ok) await this._avertirSftp(r);
 else Toast.error(await Auth.motif(r));
 this._loadUsersAdmin();
 },

 _confirmDeleteUser(userId) {
 document.getElementById(`del-confirm-${userId}`).style.display = 'block';
 },

 async _deleteUserAdmin(userId) {
 const r = await Auth.apiCall(`/api/auth/admin/users/${userId}`, { method: 'DELETE' });
 if (r && r.ok) { await this._avertirSftp(r); this._loadUsersAdmin(); }
 else Toast.error(await Auth.motif(r));
 },

};

// Lancer l'app quand la page est charg\u00e9e
document.addEventListener('DOMContentLoaded', () => App.init());

// 
// SharingModal — Modale de partage de ressources
// 

const SharingModal = {
 _resourceType: null,
 _resourceId: null,
 _searchTimeout: null,
 _selectedUserId: null,

 open(resourceId, resourceType) {
 this._resourceId = resourceId;
 this._resourceType = resourceType;
 this._selectedUserId = null;

 const overlay = document.createElement('div');
 overlay.id = 'sharing-overlay';
 overlay.className = 'modal-overlay';
 overlay.innerHTML = `
 <div class="modal sharing-modal"><div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;"><h3 style="margin:0;">${Lang.t('sharing.title')}</h3><button class="btn btn-secondary btn-sm" onclick="SharingModal.close()" style="padding:4px 10px;">${Lang.t('common.close')}</button></div><div class="sharing-search-wrap"><input id="sharing-search-input" class="form-input"
 placeholder="${Lang.t('sharing.search_placeholder')}"
 oninput="SharingModal._onSearch(this.value)"
 autocomplete="off" /></div><div id="sharing-search-results"></div><div id="sharing-grant-form" style="display:none;background:var(--bg-elev-3);border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:16px;"><div style="display:flex;align-items:center;justify-content:space-between;"><div class="sharing-user-info"><div class="sharing-user-avatar" id="sharing-grant-avatar"></div><span id="sharing-grant-username" style="font-weight:600;font-size:13px;"></span></div><div style="display:flex;align-items:center;gap:8px;"><select id="sharing-grant-level" class="sharing-access-select">
 ${resourceType === 'bot' ? `
 <option value="start" selected>${Lang.t('sharing.bot_use')}</option><option value="manage">${Lang.t('sharing.bot_edit')}</option>
 ` : `
 <option value="view_only">${Lang.t('sharing.view_only')}</option><option value="start" selected>${Lang.t('sharing.start')}</option><option value="manage">${Lang.t('sharing.manage')}</option>
 `}
 </select><button class="btn btn-primary btn-sm" onclick="SharingModal._grantAccess()">${Lang.t('sharing.grant')}</button></div></div></div><div style="font-size:12px;font-weight:600;color:var(--text-muted);margin-bottom:8px;">${Lang.t('sharing.access_level')}</div><div id="sharing-access-list"><div style="text-align:center;padding:12px;color:var(--text-muted);font-size:12px;">⏳</div></div></div>
 `;
 document.body.appendChild(overlay);
 requestAnimationFrame(() => overlay.classList.add('active'));
 this._loadAccessList();
 setTimeout(() => document.getElementById('sharing-search-input')?.focus(), 200);
 },

 close() {
 const overlay = document.getElementById('sharing-overlay');
 if (overlay) {
 overlay.classList.remove('active');
 setTimeout(() => overlay.remove(), 200);
 }
 },

 _onSearch(query) {
 clearTimeout(this._searchTimeout);
 if (query.length < 1) {
 document.getElementById('sharing-search-results').innerHTML = '';
 document.getElementById('sharing-grant-form').style.display = 'none';
 return;
 }
 this._searchTimeout = setTimeout(() => this._searchUsers(query), 300);
 },

 async _searchUsers(query) {
 const r = await Auth.apiCall(`/api/sharing/users/search?q=${encodeURIComponent(query)}`);
 const el = document.getElementById('sharing-search-results');
 // Recherche effacée ou changée entre-temps : cette réponse n'est plus la bonne
 if (!el || document.getElementById('sharing-search-input').value !== query) return;
 if (!r || !r.ok) { el.innerHTML = `<div style="color:var(--danger);padding:8px;font-size:12px;">${esc(await Auth.motif(r))}</div>`; return; }
 const users = await r.json();
 if (users.length === 0) {
 el.innerHTML = '<div style="text-align:center;padding:8px;color:var(--text-muted);font-size:12px;">—</div>';
 return;
 }
 el.innerHTML = users.map(u => `
 <div class="sharing-user-item" data-uid="${esc(u.id)}" data-uname="${esc(u.username)}" data-urole="${esc(u.role)}" onclick="SharingModal._selectUser(this.dataset.uid, this.dataset.uname, this.dataset.urole)" style="cursor:pointer;"><div class="sharing-user-info"><div class="sharing-user-avatar">${esc(String(u.username).charAt(0).toUpperCase())}</div><div><div style="font-weight:600;font-size:13px;">${esc(u.username)}</div><span class="role-badge ${esc(u.role)}">${esc(Lang.t('users.role_' + u.role) || u.role)}</span></div></div></div>
 `).join('');
 },

 _selectUser(userId, username) {
 this._selectedUserId = userId;
 document.getElementById('sharing-search-results').innerHTML = '';
 document.getElementById('sharing-search-input').value = username;
 const form = document.getElementById('sharing-grant-form');
 form.style.display = 'block';
 document.getElementById('sharing-grant-avatar').textContent = username.charAt(0).toUpperCase();
 document.getElementById('sharing-grant-username').textContent = username;
 },

 async _grantAccess() {
 if (!this._selectedUserId) return;
 const level = document.getElementById('sharing-grant-level').value;
 const username = document.getElementById('sharing-grant-username').textContent;
 const r = await Auth.apiCall('/api/sharing/grant', {
 method: 'POST',
 body: JSON.stringify({
 resource_type: this._resourceType,
 resource_id: this._resourceId,
 username: username,
 access_level: level,
 })
 });
 if (r && r.ok) {
 Toast.success(username + ' \u2192 ' + this._niveaux()[level]);
 await App._avertirSftp(r);
 document.getElementById('sharing-grant-form').style.display = 'none';
 document.getElementById('sharing-search-input').value = '';
 this._selectedUserId = null;
 this._loadAccessList();
 } else {
 const err = r ? await r.json().catch(() => ({})) : {};
 Toast.error(err.detail || Lang.t('common.error'));
 }
 },

 /** Noms des niveaux d'accès : un bot n'en a que deux. */
 _niveaux() {
 return this._resourceType === 'bot'
 ? { start: Lang.t('sharing.bot_use'), manage: Lang.t('sharing.bot_edit') }
 : { view_only: Lang.t('sharing.view_only'), start: Lang.t('sharing.start'), manage: Lang.t('sharing.manage') };
 },

 async _loadAccessList() {
 const el = document.getElementById('sharing-access-list');
 if (!el) return;
 const r = await Auth.apiCall(`/api/sharing/resource/${this._resourceType}/${this._resourceId}`);
 if (!r || !r.ok) { el.innerHTML = await Auth.echec(r, 'SharingModal._loadAccessList()'); return; }
 const accesses = await r.json();
 if (accesses.length === 0) {
 el.innerHTML = `<div style="text-align:center;padding:16px;color:var(--text-muted);font-size:12px;">${Lang.t('sharing.no_access')}</div>`;
 return;
 }
 const isBot = this._resourceType === 'bot';
 const ll = this._niveaux();
 el.innerHTML = accesses.map(a => `
 <div class="sharing-user-item" style="margin-bottom:6px;"><div class="sharing-user-info"><div class="sharing-user-avatar">${esc((a.username||'?').charAt(0).toUpperCase())}</div><div><div style="font-weight:600;font-size:13px;">${esc(a.username)}</div><div style="font-size:10px;color:var(--text-muted);">${Lang.t('sharing.granted_by')} ${esc(a.granted_by)}</div></div></div><div style="display:flex;align-items:center;gap:8px;"><select class="sharing-access-select" onchange="SharingModal._updateAccess(${a.id}, this.value)">
 ${isBot ? `
 <option value="start" ${a.access_level==='start'||a.access_level==='view_only'?'selected':''}>${ll.start}</option><option value="manage" ${a.access_level==='manage'?'selected':''}>${ll.manage}</option>
 ` : `
 <option value="view_only" ${a.access_level==='view_only'?'selected':''}>${ll.view_only}</option><option value="start" ${a.access_level==='start'?'selected':''}>${ll.start}</option><option value="manage" ${a.access_level==='manage'?'selected':''}>${ll.manage}</option>
 `}
 </select><button class="btn btn-sm" style="color:var(--danger);background:rgba(248,113,113,0.1);border:1px solid rgba(248,113,113,0.2);padding:4px 8px;font-size:11px;" data-access-id="${a.id}" data-username="${esc(a.username)}" onclick="SharingModal._revokeAccessFromEl(this)">${Lang.t('sharing.revoke')}</button></div></div>
 `).join('');
 },

 async _updateAccess(accessId, newLevel) {
 const r = await Auth.apiCall(`/api/sharing/${accessId}`, { method: 'PUT', body: JSON.stringify({ access_level: newLevel }) });
 if (r && r.ok) { Toast.success('OK'); await App._avertirSftp(r); }
 else { Toast.error(await Auth.motif(r)); this._loadAccessList(); }
 },

 // XSS : on lit accessId + username depuis les data-* du bouton (jamais
 // interpol\u00e9s dans une string JS) \u2192 un pseudo avec quote/chevron ne peut plus
 // casser l'attribut ni le contexte JS.
 _revokeAccessFromEl(el) {
 if (!el) return;
 this._revokeAccess(el.dataset.accessId, el.dataset.username || '');
 },

 async _revokeAccess(accessId, username) {
 const r = await Auth.apiCall(`/api/sharing/${accessId}`, { method: 'DELETE' });
 if (r && r.ok) { Toast.success(Lang.t('sharing.revoke') + ' \u2190 ' + username); await App._avertirSftp(r); this._loadAccessList(); }
 else Toast.error(await Auth.motif(r));
 },
};

