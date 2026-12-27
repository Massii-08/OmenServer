const ServerView = {
 serverId: null,
 serverData: null,
 currentTab: 'dashboard',
 _ws: null,

 // XSS : une URL scrapée (icône/lien de mod CurseForge/Modrinth/Steam) peut être
 // `javascript:alert(...)` → dans un href c'est exécutable. On n'autorise que
 // http(s) ; toute autre valeur (javascript:, data:, vbscript:, relatif douteux)
 // est neutralisée en chaîne vide. À combiner avec esc() pour le contexte attribut.
 _safeHttpUrl(u) {
 const s = String(u == null ? '' : u).trim();
 return /^https?:\/\//i.test(s) ? s : '';
 },

 async open(id) {
 this.close(); // rien du serveur précédent ne doit rester à l'écran, ni partir avec celui-ci
 this.serverId = id;
 const content = document.getElementById('module-content');
 content.innerHTML = `<div style="text-align:center;padding:60px;color:var(--text-muted)">${Lang.t('common.loading')}</div>`;
 const [r] = await Promise.all([
 this.refreshServer(),
 GameServer._serverIP || GameServer.loadConnectionInfo(), // pas encore lues si on vient du tableau de bord
 GameServer._games.length || GameServer.loadGames(),
 ]);
 const echec = this.serverData ? '' : await Auth.echec(r, `ServerView.open(${Number(id)})`);
 if (this.serverId !== id) return; // une autre page a été ouverte entre-temps
 if (echec) { content.innerHTML = echec; return; }
 this.render();
 },

 /** Relit la fiche du serveur affiché. Rend la réponse, pour dire pourquoi elle manque. */
 async refreshServer() {
 const id = this.serverId;
 const r = await Auth.apiCall(`/api/servers/${id}`);
 const data = r && r.ok ? await r.json() : null;
 if (data && id === this.serverId) this.serverData = data;
 return r;
 },

 render() {
 const content = document.getElementById('module-content');
 content.innerHTML = `
 <div class="sv-layout"><div id="sv-sidebar" class="sv-sidebar">${this._carte()}
 ${this._sidebarItems()}
 </div><div id="sv-content" class="sv-main">
 ${this._tabContent()}
 </div></div>`;
 this._bindEvents();
 },

 /** Haut de la colonne : nom, état et boutons du serveur. */
 _carte() {
 const s = this.serverData;
 const al = s.access_level || 'view_only';
 const canManage = al === 'owner' || al === 'manage';
 const canStart = canManage || al === 'start';

 let statusColor, statusText, actionBtns;
 if (this._pendingAction) {
 const labels = { start: Lang.t('sv.starting'), stop: Lang.t('sv.stopping'), restart: Lang.t('sv.restarting') };
 statusColor = 'var(--warning)';
 statusText = ` ${labels[this._pendingAction] || '…'}`;
 actionBtns = `<button class="btn btn-sm btn-secondary" disabled style="opacity:0.5;width:100%;">${Lang.t('sv.wait')}</button>`;
 } else if (s.status === 'running') {
 statusColor = 'var(--accent)';
 statusText = ' ' + Lang.t('sv.running');
 actionBtns = canManage ? `
 <button class="btn btn-sm btn-secondary" onclick="ServerView.action('stop')">${Lang.t('common.stop')}</button><button class="btn btn-sm btn-secondary" onclick="ServerView.action('restart')">${Lang.t('common.restart')}</button>` : '';
 } else {
 statusColor = 'var(--text-muted)';
 statusText = ' ' + Lang.t('sv.stopped');
 actionBtns = canStart ? `<button class="btn btn-sm btn-primary" onclick="ServerView.action('start')">${Lang.t('common.start')}</button>` : '';
 }
 return `<div class="sv-server-card"><div class="sv-server-name">${esc(s.name || 'Serveur')}</div><div class="sv-status-text" style="color:${statusColor};">${statusText}</div><div class="sv-action-btns">${actionBtns}</div></div>`;
 },

 _sidebarItems() {
 const st = (this.serverData?.server_type || 'VANILLA').toUpperCase();
 const isPlugin = ['PAPER','SPIGOT','BUKKIT','PURPUR','FOLIA'].includes(st);
 const isMod = ['FORGE','FABRIC','NEOFORGE','QUILT'].includes(st);
 const isSteam = !!(this.serverData?.steam_app_id); // Jeu Steam (ARK, Valheim, GMod...)

 const u = Auth.getUser();
 const al = this.serverData?.access_level || 'view_only';
 const canManage = al === 'owner' || al === 'manage';

 const tabs = [
 {id:'dashboard',label:Lang.t('sv.dashboard')},
 ];

 // Tabs accessibles uniquement aux managers/owners
 if (canManage) {
 tabs.push({id:'console',label:Lang.t('sv.console')});
 tabs.push({id:'settings',label:Lang.t('sv.settings')});
 tabs.push({id:'files',label:Lang.t('sv.files')});
 }

 tabs.push({id:'access',label:Lang.t('sv.access')});

 if (canManage) {
 tabs.push({id:'backups',label:Lang.t('sv.backups')});
 tabs.push({id:'scheduler',label:Lang.t('sv.scheduler')});
 }

 tabs.push({id:'monitoring',label:Lang.t('sv.monitoring')});
 tabs.push({id:'history',label:Lang.t('sv.history')});
 // Players tab only for managers
 if (canManage) {
 tabs.push({id:'players',label:Lang.t('sv.players')});
 }

 // Afficher Plugins seulement pour Paper/Spigot/Bukkit/Purpur
 if (isPlugin && canManage) {
 tabs.push({id:'mods',label:Lang.t('sv.plugins')});
 }
 // Afficher Mods seulement pour Forge/Fabric/NeoForge/Quilt
 if (isMod && canManage) {
 tabs.push({id:'mods',label:Lang.t('sv.mods')});
 }
 // Steam Workshop pour les jeux Steam (ARK, Valheim, GMod, CS2, Terraria, Palworld)
 if (isSteam && canManage) {
 tabs.push({id:'workshop',label:Lang.t('sv.workshop')});
 }
 // Datapacks, worlds, database, version pour les owners/admins
 if (canManage) {
 tabs.push({id:'datapacks',label:Lang.t('sv.datapacks')});
 tabs.push({id:'worlds',label:Lang.t('sv.worlds')});
 tabs.push({id:'database',label:Lang.t('sv.database')});
 tabs.push({id:'version',label:Lang.t('sv.version')});
 }
 if (u && u.is_admin) tabs.push({id:'notifications',label:Lang.t('sv.notifications')}); // réglages de tout OmenServer

 let deleteBtn = '';
 if (al === 'owner') { // propriétaire ou admin : le serveur refuse les autres
 deleteBtn = `
 <div class="sv-nav-divider"></div><a class="sv-tab danger" onclick="ServerView._deleteServerPrompt()">
 ${Lang.t('sv.delete')}
 </a>`;
 }

 // Share button for owners
 let shareBtn = '';
 if (u && (u.is_admin || this.serverData?.owner_id === u?.id)) {
 shareBtn = `
 <a class="sv-tab share" onclick="SharingModal.open(${this.serverId},'server')">
 ${Lang.t('sharing.title')}
 </a>`;
 }

 return tabs.map(t => `
 <a class="sv-tab ${this.currentTab===t.id?'active':''}" onclick="ServerView.switchTab('${t.id}')">
 ${t.label}
 </a>
 `).join('') + shareBtn + deleteBtn;
 },

 switchTab(tab) {
 this._arreterSuiviOperation();
 if (this._ws) { this._ws.close(); this._ws = null; }
 if (typeof SvMonitoring !== 'undefined') SvMonitoring.stop();
 // position de l'onglet actif AVANT le re-render (le pill .sv-ind animera depuis là)
 const _prevTab = document.querySelector('#sv-sidebar .sv-tab.active');
 const _prevPos = _prevTab ? { top: _prevTab.offsetTop, h: _prevTab.offsetHeight } : null;
 this.currentTab = tab;

 document.getElementById('sv-sidebar').innerHTML = `${this._carte()}
 ${this._sidebarItems()}`;
 document.getElementById('sv-content').innerHTML = this._tabContent();
 this._bindEvents();
 if (typeof Anim !== 'undefined' && Anim.svNav) {
 Anim.svNav(document.getElementById('sv-sidebar'), _prevPos && _prevPos.top, _prevPos && _prevPos.h);
 }
 },

 _tabContent() {
 switch(this.currentTab) {
 case 'dashboard': return this._dashboardTab();
 case 'console': return this._consoleTab();
 case 'backups': return this._backupsTab();
 case 'scheduler': return this._schedulerTab();
 case 'mods': return this._modsTab();
 case 'workshop': return this._workshopTab();
 case 'datapacks': return this._datapacksTab();
 case 'settings': return SvSettings.render(this.serverData, this.serverId);
 case 'files': return SvFiles.render(this.serverId);
 case 'monitoring': return SvMonitoring.render(this.serverId);
 case 'access': return SvAccess.render(this.serverData, this.serverId);
 case 'players': return SvPlayers.render(this.serverId);
 case 'history': return SvHistory.render(this.serverId);
 case 'notifications': return this._notificationsTab();
 case 'version': return this._versionTab();
 case 'worlds': return this._worldsTab();
 case 'database': return this._databaseTab();
 default: return '<p>Section en cours de développement</p>';
 }
 },

 _dashboardTab() {
 const s = this.serverData;
 const isPending = !!this._pendingAction;
 const isRunning = !isPending && s.status === 'running';
 const addr = `${GameServer._serverIP || 'localhost'}:${s.port||25565}`;
 const displayAlias = s.connect_alias || null;
 const game = GameServer._games?.find(g => g.id === s.game_type);
 const gameIcon = game ? game.icon : '';
 const gameName = game ? game.name : (s.game_type || 'minecraft');
 
 // Statut avec gestion du pending
 let uptimeHtml;
 if (isPending) {
 const labels = { start: Lang.t('sv.starting'), stop: Lang.t('sv.stopping'), restart: Lang.t('sv.restarting') };
 uptimeHtml = `<span style="color:var(--warning);font-weight:600;"> ${labels[this._pendingAction]}</span>`;
 } else if (isRunning) {
 uptimeHtml = '<span style="color:var(--accent);font-weight:600;"> ' + Lang.t('gs.online') + '</span>';
 } else {
 uptimeHtml = '<span style="color:var(--text-muted);"> ' + Lang.t('gs.offline') + '</span>';
 }
 
 // Boutons avec gestion du pending
 const u2 = Auth.getUser();
 const al2 = s.access_level || 'view_only';
 const canManage = al2 === 'owner' || al2 === 'manage';
 const canStart = canManage || al2 === 'start';
 const isOwnerOrAdmin = u2 && (u2.is_admin || s.owner_id === u2?.id);
 let controlBtns;
 if (isPending) {
 const pendingLabels = { start: Lang.t('sv.starting'), stop: Lang.t('sv.stopping'), restart: Lang.t('sv.restarting') };
 controlBtns = `<button class="btn btn-secondary" disabled style="flex:1;opacity:0.6;"> ${pendingLabels[this._pendingAction]}</button>`;
 } else if (isRunning) {
 controlBtns = canManage ? `
 <button class="btn btn-danger" onclick="ServerView.action('stop')" style="flex:1;">${Lang.t('common.stop')}</button><button class="btn btn-secondary" onclick="ServerView.action('restart')" style="flex:1;">${Lang.t('common.restart')}</button>` : '';
 } else {
 controlBtns = canStart ? `<button class="btn btn-primary" onclick="ServerView.action('start')" style="flex:1;">${Lang.t('common.start')}</button>` : '';
 }
 
 setTimeout(() => this._loadDashboardStats(), 100);
 
 return `
 <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;"><h2 style="margin:0;">${Lang.t('sv.dashboard')}</h2><button class="btn btn-secondary btn-sm" onclick="App.navigateTo('game_server')">${Lang.t('sv.back')}</button></div><!-- Boutons de contrôle --><div style="display:flex;gap:8px;margin-bottom:20px;">
 ${controlBtns}
 </div><!-- Stats principales --><div style="display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin-bottom:20px;"><div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;text-align:center;"><div style="font-size:24px;margin-bottom:4px;">${gameIcon}</div><div style="font-size:12px;color:var(--text-muted);">${Lang.t('sv.game')}</div><div style="font-size:14px;font-weight:600;margin-top:2px;">${esc(gameName)}</div></div><div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;text-align:center;"><div style="font-size:24px;margin-bottom:4px;"></div><div style="font-size:12px;color:var(--text-muted);">${Lang.t('sv.status')}</div><div style="font-size:14px;margin-top:2px;">${uptimeHtml}</div></div><div style="background:${isRunning ? 'rgba(96,165,250,0.1)' : 'var(--bg-elev-1)'};padding:16px;border-radius:10px;text-align:center;border:${isRunning ? '1px solid rgba(96,165,250,0.2)' : 'none'};"><div style="font-size:24px;margin-bottom:4px;"></div><div style="font-size:12px;color:var(--text-muted);">${Lang.t('sv.players')}</div><div style="font-size:14px;font-weight:600;margin-top:2px;color:${isRunning ? 'var(--info)' : 'var(--text-muted)'};" id="sv-dash-players">${isRunning ? `${s.player_count || 0}/${s.player_max || 20}` : '—'}</div></div><div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;text-align:center;"><div style="font-size:24px;margin-bottom:4px;"></div><div style="font-size:12px;color:var(--text-muted);">RAM</div><div style="font-size:14px;font-weight:600;margin-top:2px;" id="sv-dash-ram">${((s.memory_mb||1024) / 1024).toFixed(1).replace(/\.0$/, '')} Go</div></div><div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;text-align:center;"><div style="font-size:24px;margin-bottom:4px;"></div><div style="font-size:12px;color:var(--text-muted);">CPU</div><div style="font-size:14px;font-weight:600;margin-top:2px;" id="sv-dash-cpu">${s.cpu_percent||100}%</div></div></div><!-- Infos connexion (style Minestrator) --><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:20px;"><div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;display:flex;align-items:center;gap:14px;"><div style="width:44px;height:44px;border-radius:50%;background:rgba(74,222,128,0.1);display:flex;align-items:center;justify-content:center;flex-shrink:0;"></div><div style="flex:1;min-width:0;"><div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;"><button class="btn btn-secondary btn-sm" onclick="navigator.clipboard.writeText('${addr}');this.textContent=Lang.t('common.copied');setTimeout(()=>this.textContent=Lang.t('common.copy'),1200)" style="padding:2px 6px;font-size:11px;">${Lang.t('common.copy')}</button><span style="font-family:monospace;font-size:15px;font-weight:700;color:var(--accent);">${addr}</span></div><div style="display:flex;align-items:center;gap:8px;">
 ${displayAlias ? `
 <button class="btn btn-secondary btn-sm" data-alias="${esc(displayAlias)}" onclick="navigator.clipboard.writeText(this.dataset.alias);this.textContent=Lang.t('common.copied');setTimeout(()=>this.textContent=Lang.t('common.copy'),1200)" style="padding:2px 6px;font-size:11px;">${Lang.t('common.copy')}</button><span style="font-family:monospace;font-size:14px;color:var(--text);">${esc(displayAlias)}</span>
 ` : `
 <span style="font-size:12px;color:var(--text-muted);font-style:italic;">${Lang.t('sv.no_alias')}</span>
 `}
 ${isOwnerOrAdmin ? `<button class="btn btn-secondary btn-sm" onclick="ServerView._editAlias()" style="padding:3px 10px;font-size:11px;color:var(--accent);border-color:var(--accent);">${Lang.t('sv.edit_alias')}</button>` : ''}
 </div></div></div><div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;"><div style="font-size:12px;color:var(--text-muted);margin-bottom:4px;">Version</div><div style="font-size:16px;font-weight:600;" data-version-display>${esc(s.server_type||'VANILLA')} · v${esc(s.version === 'LATEST' ? (this._resolvedVersion || 'latest') : (s.version||'?'))}</div></div></div><!-- Raccourcis rapides -->
 ${canManage ? `
 <div style="margin-bottom:20px;"><div style="font-size:13px;font-weight:600;margin-bottom:10px;color:var(--text-muted);">${Lang.t('sv.quick_actions')}</div><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;"><button class="btn btn-secondary" onclick="ServerView.switchTab('console')" style="padding:12px 8px;font-size:12px;">${Lang.t('sv.console')}</button><button class="btn btn-secondary" onclick="ServerView.switchTab('files')" style="padding:12px 8px;font-size:12px;"> ${Lang.t('sv.files')}</button><button class="btn btn-secondary" onclick="ServerView.switchTab('backups')" style="padding:12px 8px;font-size:12px;">${Lang.t('sv.backups')}</button><button class="btn btn-secondary" onclick="ServerView.switchTab('players')" style="padding:12px 8px;font-size:12px;">${Lang.t('sv.players')}</button></div></div>` : ''}

 <!-- Stats Docker live --><div id="sv-dash-docker" style="background:var(--bg-elev-1);padding:16px;border-radius:10px;"><div style="font-size:13px;font-weight:600;margin-bottom:8px;"> ${Lang.t('sv.dash.docker')}</div><div style="color:var(--text-muted);font-size:12px;">${Lang.t('common.loading')}</div></div>

 ${canManage ? `<!-- Mini-logs (manage only) --><div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;margin-top:16px;"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;"><span style="font-size:13px;font-weight:600;">${Lang.t('sv.last_logs')}</span><div style="display:flex;gap:6px;align-items:center;"><span id="sv-dash-logs-time" style="font-size:10px;color:var(--text-muted);"></span><button class="btn btn-secondary btn-sm" onclick="ServerView._refreshDashLogs()" style="font-size:11px;padding:3px 8px;">${Lang.t('common.refresh')}</button><button class="btn btn-secondary btn-sm" onclick="ServerView.switchTab('console')" style="font-size:11px;padding:3px 8px;">${Lang.t('sv.open_console')}</button></div></div><div id="sv-dash-logs" style="background:#0d1117;color:#c9d1d9;font-family:'Courier New',monospace;font-size:11px;padding:10px;border-radius:6px;height:180px;overflow-y:auto;white-space:pre-wrap;line-height:1.5;">${Lang.t('common.loading')}</div></div>` : ''}`;
 },

 _consoleTab() {
 setTimeout(() => this._startConsoleWS(), 100);
 return `
 <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;"><h2 style="margin:0;">Console</h2><div style="display:flex;gap:8px;"><span id="sv-console-status" style="font-size:11px;padding:4px 8px;border-radius:4px;background:var(--bg-elev-1);color:var(--text-muted);">⏳ ${Lang.t('gs.connecting')}</span><button class="btn btn-secondary btn-sm" onclick="document.getElementById('sv-console-logs').innerHTML=''">${Lang.t('sv.console_clear')}</button></div></div><div id="sv-console-logs" style="background:#0d1117;color:#c9d1d9;font-family:'Courier New',monospace;font-size:12px;padding:12px;border-radius:8px;height:400px;overflow-y:auto;white-space:pre-wrap;line-height:1.5;"></div><div style="display:flex;gap:8px;margin-top:8px;"><input id="sv-console-input" class="form-input" placeholder="${Lang.t('gs.send_cmd')}" style="flex:1;font-family:monospace;" onkeydown="if(event.key==='Enter')ServerView.sendCommand()"/><button class="btn btn-primary" onclick="ServerView.sendCommand()">${Lang.t('gs.send')}</button></div><p style="font-size:11px;color:var(--text-muted);margin-top:8px;">${Lang.t('sv.console_hint')} <code>say Bonjour</code>, <code>list</code>, <code>op Massii_08</code></p>`;
 },

 async _editAlias() {
 const s = this.serverData;
 const currentAlias = s?.connect_alias || '';
 const newAlias = prompt(
 Lang.t('sv.alias_prompt') || 'Alias de connexion (ex: monserveur.omen)\nLaisse vide pour l\'alias par défaut.',
 currentAlias
 );
 if (newAlias === null) return; // Cancel

 const r = await Auth.apiCall(`/api/servers/${s.id}/alias`, {
 method: 'PUT',
 body: JSON.stringify({ alias: newAlias.trim() })
 });

 if (r && r.ok) {
 const data = await r.json();
 this.serverData.connect_alias = data.alias;
 Toast.success(Lang.t('sv.alias_updated') || 'Alias mis à jour');
 this.switchTab(this._currentTab || 'dashboard');
 } else {
 const err = r ? await r.json().catch(() => ({})) : {};
 Toast.error(err.detail || Lang.t('common.error'));
 }
 },

 _appendLog(text, color) {
 const logs = document.getElementById('sv-console-logs');
 if (!logs) return;
 const span = document.createElement('span');

 // Auto-coloration si pas de couleur explicite
 if (!color) {
 const t = text.toLowerCase();
 if (t.includes('error') || t.includes('exception') || t.includes('severe') || t.includes('failed')) {
 color = 'var(--danger)'; // Rouge — erreurs
 } else if (t.includes('warn')) {
 color = 'var(--warning)'; // Orange — warnings
 } else if (t.includes('joined the game') || t.includes('left the game') || t.includes('logged in') || t.includes('lost connection')) {
 color = 'var(--accent)'; // Vert — joueurs
 } else if (t.includes('starting minecraft') || t.includes('done (') || t.includes('server started') || t.includes('preparing') || t.includes('loading')) {
 color = 'var(--violet)'; // Violet — démarrage
 } else if (t.includes('info') && t.includes(']: ')) {
 // Format [HH:MM:SS INFO]: ... — extraire le contenu
 color = '#8b949e'; // Gris clair — info standard
 } else if (t.startsWith('[') && t.includes('/')) {
 color = '#8b949e'; // Gris — logs horodatés standards
 } else {
 color = '#c9d1d9'; // Défaut
 }
 }

 span.style.color = color;
 span.textContent = text + '\n';
 logs.appendChild(span);
 logs.scrollTop = logs.scrollHeight;
 },

 _startConsoleWS() {
 if (!document.getElementById('sv-console-logs')) return; // onglet déjà quitté
 if (this._ws) this._ws.close();
 const proto = location.protocol === 'https:' ? 'wss' : 'ws';
 const token = Auth.getToken();
 // Le JWT ne passe plus en query string (journaux d'accès) : il part dans
 // le PREMIER message, dès l'ouverture (cf. backend/auth/ws_auth.py).
 this._ws = new WebSocket(`${proto}://${location.host}/ws/servers/${this.serverId}/console`);

 const statusEl = document.getElementById('sv-console-status');

 this._ws.onopen = () => {
 this._ws.send(JSON.stringify({ type: 'auth', token: token || '' }));
 if (statusEl) { statusEl.textContent = Lang.t('common.connected'); statusEl.style.color = 'var(--accent)'; }
 this._appendLog(`--- ${Lang.t('sv.console_on')} ---`, 'var(--accent)');
 };

 this._ws.onmessage = (e) => {
 try {
 const msg = JSON.parse(e.data);
 if (msg.type === 'ping') return; // signal de présence, toutes les 30 s
 if (msg.type === 'log') {
 this._appendLog(msg.data);
 } else if (msg.type === 'info') {
 this._appendLog(msg.data, 'var(--info)');
 } else if (msg.type === 'error') {
 this._appendLog('' + (msg.message || msg.data), 'var(--danger)');
 } else {
 this._appendLog(JSON.stringify(msg));
 }
 } catch {
 // Message texte brut
 this._appendLog(e.data);
 }
 };

 this._ws.onclose = () => {
 if (statusEl) { statusEl.textContent = Lang.t('gs.disconnected'); statusEl.style.color = 'var(--danger)'; }
 this._appendLog(`--- ${Lang.t('sv.console_off')} ---`, 'var(--danger)');
 };

 this._ws.onerror = () => {
 this._appendLog(`--- ${Lang.t('sv.console_error')} ---`, 'var(--danger)');
 };
 },

 sendCommand() {
 const input = document.getElementById('sv-console-input');
 if (input && input.value.trim() && this._ws && this._ws.readyState === WebSocket.OPEN) {
 const cmd = input.value.trim();
 // Afficher la commande localement
 this._appendLog('> ' + cmd, 'var(--warning)');
 // Envoyer au format attendu par le backend
 this._ws.send(JSON.stringify({type: 'command', data: cmd}));
 input.value = '';
 }
 },

 _backupsTab() {
 setTimeout(() => { this._loadBackups(); this._suivreOperation(); }, 50);
 return `<h2>${Lang.t('sv.bk.title')}</h2><p style="color:var(--text-muted);font-size:13px;margin-bottom:12px;">${Lang.t('sv.bk.desc')}</p><!-- Formulaire de création manuelle --><div style="background:var(--bg-elev-1);padding:14px;border-radius:10px;margin-bottom:16px;"><div style="font-size:13px;font-weight:600;margin-bottom:8px;">${Lang.t('sv.bk.new')}</div><div style="display:flex;gap:8px;align-items:center;"><input id="sv-backup-name" class="form-input" placeholder="${Lang.t('sv.bk.name_hint')}" style="flex:1;" /><button class="btn btn-primary btn-sm" id="sv-backup-btn" onclick="ServerView._createBackup()">${Lang.t('sv.bk.create')}</button></div><span id="sv-backup-msg" style="font-size:12px;display:block;margin-top:6px;"></span></div><!-- Tabs Auto / Manuel --><div style="display:flex;gap:4px;margin-bottom:12px;"><button class="btn btn-sm" id="sv-bk-tab-manual" onclick="ServerView._switchBackupTab('manual')" style="font-weight:600;">${Lang.t('sv.bk.tab_manual')}</button><button class="btn btn-sm btn-secondary" id="sv-bk-tab-auto" onclick="ServerView._switchBackupTab('auto')">${Lang.t('sv.bk.tab_auto')}</button></div><div id="sv-backups-list"><div style="color:var(--text-muted)">${Lang.t('common.loading')}</div></div>`;
 },

 _backupTab: 'manual',

 _switchBackupTab(tab) {
 this._backupTab = tab;
 // Highlight active tab
 const manBtn = document.getElementById('sv-bk-tab-manual');
 const autoBtn = document.getElementById('sv-bk-tab-auto');
 if (manBtn && autoBtn) {
 if (tab === 'manual') {
 manBtn.className = 'btn btn-sm btn-primary';
 autoBtn.className = 'btn btn-sm btn-secondary';
 } else {
 manBtn.className = 'btn btn-sm btn-secondary';
 autoBtn.className = 'btn btn-sm btn-primary';
 }
 }
 this._loadBackups();
 },

 async _loadBackups() {
 const el = document.getElementById('sv-backups-list'); // avant l'attente : celle de CE serveur
 const r = await Auth.apiCall(`/api/servers/${this.serverId}/backups`);
 if (!el) return;
 if (!r || !r.ok) { el.innerHTML=`<p style="color:var(--danger)">${Lang.t('common.error')}</p>`; return; }
 const data = await r.json();

 const tab = this._backupTab || 'manual';
 const backups = tab === 'auto' ? (data.auto || []) : (data.manual || []);
 const isAuto = tab === 'auto';

 // Info banner
 let banner = '';
 if (isAuto) {
 banner = `<div style="font-size:12px;color:var(--text-muted);padding:8px 12px;background:var(--bg-elev-1);border-radius:6px;margin-bottom:8px;">
 ${Lang.t('sv.bk.auto_desc')}
 <span style="float:right;color:var(--accent);font-weight:600;">${backups.length}/10</span></div>`;
 } else {
 const atLimit = backups.length >= 10;
 banner = `<div style="font-size:12px;color:var(--text-muted);padding:8px 12px;background:var(--bg-elev-1);border-radius:6px;margin-bottom:8px;">
 ${Lang.t('sv.bk.manual_desc')}
 <span style="float:right;color:${atLimit ? 'var(--danger)' : 'var(--accent)'};font-weight:600;">${backups.length}/10</span></div>`;
 if (atLimit) {
 banner += `<div style="font-size:12px;color:var(--danger);padding:6px 12px;margin-bottom:8px;">${Lang.t('sv.bk.limit_reached')}</div>`;
 }
 }

 if (backups.length === 0) {
 el.innerHTML = banner + `<p style="color:var(--text-muted)">${isAuto ? Lang.t('sv.bk.none_auto') : Lang.t('sv.bk.none_manual')}</p>`;
 return;
 }
 
 el.innerHTML = banner + backups.map(b => {
 // Extraire le nom lisible (avant le timestamp)
 const parts = (b.id||'').split('_');
 const displayName = parts.length >= 3 ? parts.slice(0, -2).join('_') : (b.id || b.filename);
 const btype = b.backup_type || tab;
 
 // XSS : displayName/b.id dérivent du nom de fichier de backup → escape JS-string puis HTML-attr.
 const safeId = esc(String(b.id == null ? '' : b.id).replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
 const safeDisplay = esc(String(displayName == null ? '' : displayName).replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
 return `
 <div style="display:flex;justify-content:space-between;align-items:center;padding:12px;background:var(--bg-elev-1);border-radius:8px;margin-bottom:6px;" id="sv-bk-${esc(b.id)}"><div style="flex:1;min-width:0;"><div style="font-weight:600;font-size:14px;">${isAuto ? '' : ''} ${esc(displayName)}</div><div style="font-size:11px;color:var(--text-muted);">${esc(b.size_mb||'?')} Mo · ${esc(b.created_at||'')}</div></div><div style="display:flex;gap:6px;flex-shrink:0;">
 ${!isAuto ? `<button class="btn btn-sm btn-secondary" onclick="ServerView._renameBackup('${safeId}','${safeDisplay}','${esc(btype)}')" >${Lang.t('sv.files.rename')}</button>` : ''}
 <button class="btn btn-sm btn-secondary sv-bk-restore" onclick="Auth.unSeulEnvoi(this, () => ServerView._restoreBackup('${safeId}','${esc(btype)}'))" >${Lang.t('common.restore')}</button><button class="btn btn-sm btn-danger" onclick="ServerView._confirmDeleteBackup('${safeId}','${esc(btype)}')" >${Lang.t('common.delete')}</button></div></div>`;
 }).join('');
 this._bloquerSauvegardes();
 },

 /** Sauvegarde ou restauration en cours sur ce serveur : 'sauvegarde', 'restauration' ou null. */
 _operation: null,
 _suiviOperation: null,

 _bloquerSauvegardes() {
 document.querySelectorAll('#sv-backup-btn, .sv-bk-restore').forEach(b => { b.disabled = !!this._operation; });
 },

 _arreterSuiviOperation() {
 clearTimeout(this._suiviOperation?.minuterie);
 this._suiviOperation = this._operation = null;
 },

 /** Suit une opération longue toutes les 5 s, jusqu'à sa fin. Sans `operation` : regarde d'abord s'il y en a une. */
 _suivreOperation(operation) {
 const msg = document.getElementById('sv-backup-msg'); // celui de CE serveur
 if (!msg) return;
 this._arreterSuiviOperation();
 const suivi = this._suiviOperation = {};
 const id = this.serverId;
 const dire = (couleur, texte) => { msg.style.color = couleur; msg.textContent = texte; };
 const enCours = nom => {
 if (this._operation === nom) return;
 this._operation = nom;
 dire('var(--info)', Lang.t(nom === 'restauration' ? 'sv.bk.long_restore' : 'sv.bk.long_backup'));
 this._bloquerSauvegardes();
 };
 const demander = async () => {
 if (!msg.isConnected) return;
 const r = await Auth.apiCall(`/api/servers/${id}/backup-status`);
 const etat = r && r.ok ? await r.json().catch(() => null) : null;
 const refus = r && (r.status === 403 || r.status === 404) ? await Auth.motif(r) : '';
 if (suivi !== this._suiviOperation || !msg.isConnected) return; // onglet, page ou serveur quitté
 if (refus || (etat && !etat.operation)) {
 const suivie = this._operation;
 this._arreterSuiviOperation();
 if (!suivie) return; // rien en cours à l'ouverture de l'onglet
 this._bloquerSauvegardes();
 // Une opération planifiée ne laisse pas de résultat : celui d'avant n'est pas le sien
 const last = etat && etat.last?.finished_at !== suivi.ancien ? etat.last : null;
 if (refus) dire('var(--danger)', refus);
 else if (!last) dire('var(--warning)', Lang.t('sv.bk.unknown_end')); // site redémarré entre-temps
 else {
 const titre = Lang.t(!last.ok ? 'common.error' : last.operation === 'restauration' ? 'sv.bk.restored' : 'sv.bk.created');
 dire(last.ok ? 'var(--accent)' : 'var(--danger)', last.message ? `${titre} ${last.message}` : titre);
 }
 this._loadBackups();
 return;
 }
 if (etat) { enCours(etat.operation); suivi.ancien = etat.last?.finished_at; }
 suivi.minuterie = setTimeout(demander, 5000); // panne passagère : on redemande
 };
 if (operation) { enCours(operation); suivi.minuterie = setTimeout(demander, 5000); }
 else demander();
 },

 async _createBackup() {
 const btn = document.getElementById('sv-backup-btn');
 const msg = document.getElementById('sv-backup-msg');
 const nameInput = document.getElementById('sv-backup-name');
 const backupName = nameInput ? nameInput.value.trim() : '';
 
 if (btn) btn.disabled = true;
 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.bk.creating'); }
 
 const body = backupName ? JSON.stringify({backup_name: backupName}) : null;
 const opts = {method: 'POST'};
 if (body) opts.body = body;
 
 const r = await Auth.apiCall(`/api/servers/${this.serverId}/backup`, opts);
 if (msg && !msg.isConnected) return; // onglet ou page quittés
 if (btn) btn.disabled = false;
 if (r && r.status === 202) {
 if (nameInput) nameInput.value = '';
 this._suivreOperation('sauvegarde');
 } else if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('sv.bk.created'); }
 if (nameInput) nameInput.value = '';
 } else {
 const err = r ? await r.json().catch(()=>({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 this._loadBackups();
 },

 async _renameBackup(id, currentName, backupType) {
 const newName = prompt(Lang.t('sv.bk.rename_prompt'), currentName);
 if (!newName || newName.trim() === '' || newName.trim() === currentName) return;
 
 const msg = document.getElementById('sv-backup-msg');
 const r = await Auth.apiCall(`/api/servers/${this.serverId}/backups/${encodeURIComponent(id)}?backup_type=${backupType || 'manual'}`, {
 method: 'PUT',
 body: JSON.stringify({new_name: newName.trim()})
 });
 
 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('sv.bk.renamed'); }
 } else {
 const err = r ? await r.json().catch(()=>({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 this._loadBackups();
 },

 async _restoreBackup(id, backupType) {
 if (!confirm(Lang.t('sv.bk.restore_confirm'))) return;
 const msg = document.getElementById('sv-backup-msg');
 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.bk.restoring'); }
 const r = await Auth.apiCall(`/api/servers/${this.serverId}/restore/${encodeURIComponent(id)}?backup_type=${backupType || 'manual'}`,{method:'POST'});
 if (msg && !msg.isConnected) return; // onglet ou page quittés
 if (r && r.status === 202) {
 this._suivreOperation('restauration');
 } else if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('sv.bk.restored'); }
 } else {
 const err = r ? await r.json().catch(()=>({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 await this._loadBackups(); // une restauration coupée laisse une copie de l'état d'avant dans la liste
 },

 _confirmDeleteBackup(id, backupType) {
 // Inline confirm — remplace le contenu de la carte par une confirmation
 const row = document.getElementById(`sv-bk-${id}`);
 if (!row) return;
 row.style.background = 'rgba(248,113,113,0.15)';
 row.style.border = '1px solid rgba(248,113,113,0.3)';
 row.innerHTML = `
 <div style="flex:1;"><div style="font-weight:600;color:var(--danger);">${Lang.t('sv.bk.delete_title')}</div><div style="font-size:12px;color:var(--text-muted);">${Lang.t('sv.bk.delete_warn')}</div></div><div style="display:flex;gap:6px;"><button class="btn btn-sm btn-danger" data-id="${esc(id)}" data-type="${esc(backupType)}" onclick="Auth.unSeulEnvoi(this, () => ServerView._deleteBackup(this.dataset.id,this.dataset.type))">${Lang.t('common.confirm')}</button><button class="btn btn-sm btn-secondary" onclick="ServerView._loadBackups()">${Lang.t('common.cancel')}</button></div>`;
 },

 async _deleteBackup(id, backupType) {
 const msg = document.getElementById('sv-backup-msg');
 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.bk.deleting'); }
 const r = await Auth.apiCall(`/api/servers/${this.serverId}/backups/${encodeURIComponent(id)}?backup_type=${backupType || 'manual'}`,{method:'DELETE'});
 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('sv.bk.deleted'); }
 } else {
 const err = r ? await r.json().catch(()=>({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 await this._loadBackups();
 },

 _schedulerTab() {
 setTimeout(() => this._loadTasks(), 50);
 return `<h2>${Lang.t('sv.sched.title')}</h2><div style="background:var(--bg-elev-1);padding:14px;border-radius:8px;margin-bottom:14px;"><div class="flex gap-2" style="align-items:flex-end;flex-wrap:wrap;"><div style="flex:1"><label style="font-size:12px;color:var(--text-muted)">${Lang.t('sv.sched.type')}</label><select id="sv-task-type" class="form-input" style="margin-top:4px;"><option value="backup">Backup</option><option value="restart">Restart</option></select></div><div style="flex:1"><label style="font-size:12px;color:var(--text-muted)">${Lang.t('scheduler.mode')}</label><select id="sv-task-mode" class="form-input" style="margin-top:4px;" onchange="ServerView._onTaskModeChange()"><option value="interval">${Lang.t('scheduler.mode_interval')}</option><option value="fixed">${Lang.t('scheduler.mode_fixed')}</option></select></div></div><!-- Mode intervalle --><div id="sv-task-interval-row" style="display:flex;gap:8px;align-items:flex-end;margin-top:8px;"><div style="flex:1"><label style="font-size:12px;color:var(--text-muted)">${Lang.t('sv.sched.interval')}</label><select id="sv-task-interval" class="form-input" style="margin-top:4px;"><option value="1">1h</option><option value="6" selected>6h</option><option value="12">12h</option><option value="24">24h</option></select></div><button class="btn btn-primary" onclick="Auth.unSeulEnvoi(this, () => ServerView._createTask())">${Lang.t('scheduler.add')}</button></div><!-- Mode heure fixe --><div id="sv-task-fixed-row" style="display:none;margin-top:8px;"><div style="display:flex;gap:8px;align-items:flex-end;"><div><label style="font-size:12px;color:var(--text-muted)">${Lang.t('scheduler.time')}</label><input type="time" id="sv-task-time" class="form-input" style="margin-top:4px;" value="08:00" /></div><button class="btn btn-primary" onclick="Auth.unSeulEnvoi(this, () => ServerView._createTask())">${Lang.t('scheduler.add')}</button></div><div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;"><label style="font-size:12px;color:var(--text-muted);margin-right:4px;">${Lang.t('scheduler.days')}:</label><label style="font-size:12px;cursor:pointer;"><input type="checkbox" id="sv-day-daily" checked onchange="ServerView._onSvDailyToggle(this)"> ${Lang.t('scheduler.daily')}</label><label style="font-size:12px;cursor:pointer;"><input type="checkbox" class="sv-day-check" value="mon" disabled> ${Lang.t('scheduler.day_mon')}</label><label style="font-size:12px;cursor:pointer;"><input type="checkbox" class="sv-day-check" value="tue" disabled> ${Lang.t('scheduler.day_tue')}</label><label style="font-size:12px;cursor:pointer;"><input type="checkbox" class="sv-day-check" value="wed" disabled> ${Lang.t('scheduler.day_wed')}</label><label style="font-size:12px;cursor:pointer;"><input type="checkbox" class="sv-day-check" value="thu" disabled> ${Lang.t('scheduler.day_thu')}</label><label style="font-size:12px;cursor:pointer;"><input type="checkbox" class="sv-day-check" value="fri" disabled> ${Lang.t('scheduler.day_fri')}</label><label style="font-size:12px;cursor:pointer;"><input type="checkbox" class="sv-day-check" value="sat" disabled> ${Lang.t('scheduler.day_sat')}</label><label style="font-size:12px;cursor:pointer;"><input type="checkbox" class="sv-day-check" value="sun" disabled> ${Lang.t('scheduler.day_sun')}</label></div></div></div><div id="sv-tasks-list"><div style="color:var(--text-muted)">⏳</div></div>`;
 },

 _onTaskModeChange() {
 const mode = document.getElementById('sv-task-mode')?.value || 'interval';
 const intRow = document.getElementById('sv-task-interval-row');
 const fixRow = document.getElementById('sv-task-fixed-row');
 if (intRow) intRow.style.display = mode === 'interval' ? 'flex' : 'none';
 if (fixRow) fixRow.style.display = mode === 'fixed' ? 'block' : 'none';
 },

 _onSvDailyToggle(cb) {
 document.querySelectorAll('.sv-day-check').forEach(c => { c.disabled = cb.checked; if (cb.checked) c.checked = false; });
 },

 async _loadTasks() {
 const el = document.getElementById('sv-tasks-list'); // avant l'attente : celle de CE serveur
 if (!el) return;
 const r = await Auth.apiCall(`/api/scheduler/server/${this.serverId}`);
 if (!r||!r.ok) { el.innerHTML = await Auth.echec(r, 'ServerView._loadTasks()'); return; }
 const tasks = await r.json();
 if (tasks.length===0) { el.innerHTML=`<p style="color:var(--text-muted)">${Lang.t('sv.sched.none')}</p>`; return; }
 el.innerHTML = tasks.map(t => {
 const schedInfo = esc(Lang.horaire(t));
 return `
 <div style="display:flex;justify-content:space-between;align-items:center;padding:10px;background:var(--bg-elev-1);border-radius:8px;margin-bottom:6px;"><div><span style="font-weight:600;">${Lang.t(t.task_type==='backup'?'scheduler.backup':'scheduler.restart')}</span> · ${schedInfo} <span style="color:${t.enabled?'var(--accent)':'var(--text-muted)'};">${t.enabled?Lang.t('sv.sched.active'):Lang.t('sv.sched.inactive')}</span></div><div class="flex gap-2"><button class="btn btn-sm btn-secondary" onclick="Auth.unSeulEnvoi(this, () => ServerView._toggleTask(${t.id}))">${t.enabled?Lang.t('common.pause'):Lang.t('common.resume')}</button><button class="btn btn-sm btn-danger" onclick="Auth.unSeulEnvoi(this, () => ServerView._deleteTask(${t.id}))">${Lang.t('common.delete')}</button></div></div>`;
 }).join('');
 },

 async _createTask() {
 const type = document.getElementById('sv-task-type').value;
 const mode = document.getElementById('sv-task-mode')?.value || 'interval';
 const body = { server_id: this.serverId, task_type: type };

 if (mode === 'fixed') {
 body.schedule_time = document.getElementById('sv-task-time')?.value || '08:00';
 const dailyCb = document.getElementById('sv-day-daily');
 if (dailyCb && dailyCb.checked) {
 body.schedule_days = 'daily';
 } else {
 const checked = [...document.querySelectorAll('.sv-day-check:checked')].map(c => c.value);
 body.schedule_days = checked.length > 0 ? checked.join(',') : 'daily';
 }
 } else {
 body.interval_hours = parseInt(document.getElementById('sv-task-interval').value);
 }

 await this._demander('/api/scheduler/',{method:'POST',body:JSON.stringify(body)});
 await this._loadTasks();
 },

 async _toggleTask(id) { await this._demander(`/api/scheduler/${id}/toggle`,{method:'POST'}); await this._loadTasks(); },
 async _deleteTask(id) { await this._demander(`/api/scheduler/${id}`,{method:'DELETE'}); await this._loadTasks(); },

 /** Demande une modification ; un refus s'affiche, une réussite se voit dans la liste relue ensuite. */
 async _demander(url, options) {
 const r = await Auth.apiCall(url, options);
 if (!r || !r.ok) Toast.error(await Auth.motif(r));
 },

 // ============================================================
 // STEAM WORKSHOP
 // ============================================================

 _workshopTab() {
 const appId = this.serverData?.steam_app_id;
 const gameName = this.serverData?.name || this.serverData?.game_type || '';

 // Onglets internes : Rechercher / Installés
 if (!this._workshopMode) this._workshopMode = 'search';

 const btnSearch = `btn btn-sm ${this._workshopMode==='search'?'btn-primary':'btn-secondary'}`;
 const btnInstalled = `btn btn-sm ${this._workshopMode==='installed'?'btn-primary':'btn-secondary'}`;

 return `
 <h2>${Lang.t('sv.workshop.title')}</h2><p style="color:var(--text-muted);font-size:13px;margin-bottom:12px;">
 ${Lang.t('sv.workshop.desc')} — <strong>${esc(gameName)}</strong><span style="font-size:11px;padding:2px 8px;background:rgba(96,165,250,0.15);color:#60a5fa;border-radius:20px;margin-left:8px;">App ID ${appId}</span></p><div style="display:flex;gap:4px;margin-bottom:16px;background:var(--bg-elev-1);padding:4px;border-radius:8px;width:fit-content;"><button class="${btnSearch}" onclick="ServerView._workshopMode='search';ServerView.switchTab('workshop')">
 ${Lang.t('sv.mod.search')}
 </button><button class="${btnInstalled}" onclick="ServerView._workshopMode='installed';ServerView.switchTab('workshop')">
 ${Lang.t('sv.workshop.installed_tab')}
 </button></div><div id="sv-workshop-content">
 ${this._workshopModeContent()}
 </div>`;
 },

 _workshopModeContent() {
 if (this._workshopMode === 'installed') {
 setTimeout(() => this._loadWorkshopMods(), 50);
 return `<div id="sv-workshop-installed"><div style="color:var(--text-muted)">${Lang.t('common.loading')}</div></div>`;
 }
 return this._workshopSearchUI();
 },

 _workshopSearchUI() {
 return `
 <div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;margin-bottom:14px;"><div style="font-size:13px;font-weight:600;margin-bottom:10px;color:var(--text);">
 ${Lang.t('sv.workshop.desc')}
 </div><div style="display:flex;gap:8px;"><input id="sv-workshop-url" class="form-input"
 placeholder="${Lang.t('sv.workshop.input_hint')}"
 style="flex:1;"
 onkeydown="if(event.key==='Enter') ServerView._fetchWorkshopItem()" /><button class="btn btn-primary" onclick="ServerView._fetchWorkshopItem()">
 ${Lang.t('sv.workshop.search_btn')}
 </button></div><div style="font-size:11px;color:var(--text-muted);margin-top:6px;">
 ${Lang.t('sv.workshop.steam_hint')}
 </div></div><div id="sv-workshop-result"></div>`;
 },

 async _fetchWorkshopItem() {
 const input = document.getElementById('sv-workshop-url')?.value?.trim();
 if (!input) return;

 const el = document.getElementById('sv-workshop-result');
 if (!el) return;
 el.innerHTML = `<div style="color:var(--text-muted)">${Lang.t('sv.workshop.searching')}</div>`;

 const encoded = encodeURIComponent(input);
 const r = await Auth.apiCall(`/api/mods/steam/item/${encoded}`);
 if (!r || !r.ok) {
 const err = r ? await r.json().catch(()=>({})) : {};
 el.innerHTML = `<div style="color:var(--danger)">${esc(err.detail || Lang.t('sv.workshop.invalid_id'))}</div>`;
 return;
 }

 const item = await r.json();
 const subs = item.subscriptions > 1000000
 ? `${(item.subscriptions/1000000).toFixed(1)}M`
 : item.subscriptions > 1000
 ? `${Math.round(item.subscriptions/1000)}k`
 : item.subscriptions;

 const tags = (item.tags || []).slice(0,5)
 .map(t => `<span style="font-size:10px;padding:1px 6px;background:var(--bg-elev-3);border-radius:4px;margin-right:3px;">${esc(t)}</span>`)
 .join('');

 el.innerHTML = `
 <div style="background:var(--bg-elev-1);border-radius:10px;overflow:hidden;border:1px solid rgba(255,255,255,0.06);"><div style="display:flex;gap:14px;padding:16px;align-items:flex-start;">
 ${item.preview_url
 ? `<img src="${esc(ServerView._safeHttpUrl(item.preview_url))}" style="width:80px;height:80px;border-radius:8px;object-fit:cover;flex-shrink:0;" onerror="this.style.display='none'" />`
 : `<div style="width:80px;height:80px;border-radius:8px;background:var(--bg-elev-3);display:flex;align-items:center;justify-content:center;font-size:32px;flex-shrink:0;"></div>`
 }
 <div style="flex:1;min-width:0;"><div style="font-size:16px;font-weight:700;margin-bottom:4px;">${esc(item.title || 'Mod Workshop')}</div><div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;">${esc(item.description || '')}</div><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;margin-bottom:6px;">
 ${item.file_size_mb ? `<span style="color:var(--text-muted);">${esc(item.file_size_mb)} Mo</span>` : ''}
 <span style="color:var(--text-muted);">⭐ ${esc(subs)} ${Lang.t('sv.workshop.subscriptions')}</span><a href="${esc(ServerView._safeHttpUrl(item.url))}" target="_blank" rel="noopener noreferrer" style="color:var(--info);font-size:11px;">${Lang.t('sv.workshop.view')}</a></div><div style="margin-bottom:8px;">${tags}</div><div style="font-size:11px;color:var(--text-muted);">ID: <code style="background:var(--bg-elev-3);padding:1px 5px;border-radius:3px;">${esc(item.id)}</code></div></div></div><div style="padding:12px 16px;border-top:1px solid rgba(255,255,255,0.05);display:flex;align-items:center;gap:12px;"><button class="btn btn-primary" id="sv-workshop-install-btn"
 onclick="ServerView._installWorkshopMod('${esc(String(item.id == null ? '' : item.id).replace(/\\/g, "\\\\").replace(/'/g, "\\'"))}', '${esc(String(item.title || '').replace(/\\/g, "\\\\").replace(/'/g, "\\'"))}')"
 style="min-width:130px;">
 ${Lang.t('sv.workshop.install_btn')}
 </button><span id="sv-workshop-install-msg" style="font-size:13px;"></span></div></div>`;
 },

 async _installWorkshopMod(workshopId, name) {
 const btn = document.getElementById('sv-workshop-install-btn');
 const msg = document.getElementById('sv-workshop-install-msg');
 if (btn) btn.disabled = true;
 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.workshop.installing'); }

 const r = await Auth.apiCall('/api/mods/steam/install', {
 method: 'POST',
 body: JSON.stringify({ server_id: this.serverId, workshop_id: workshopId })
 });

 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = `${name} — ${Lang.t('sv.workshop.installed')}`; }
 if (typeof Toast !== 'undefined') Toast.success(`${name} — ${Lang.t('sv.workshop.installed')}`);
 } else {
 const err = r ? await r.json().catch(()=>({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 if (btn) btn.disabled = false;
 },

 async _loadWorkshopMods() {
 const el = document.getElementById('sv-workshop-installed');
 if (!el) return;

 const r = await Auth.apiCall(`/api/mods/steam/server/${this.serverId}`);
 if (!r || !r.ok) {
 el.innerHTML = `<div style="color:var(--danger)">${Lang.t('common.error')}</div>`;
 return;
 }

 const data = await r.json();
 const mods = data.mods || [];

 if (mods.length === 0) {
 el.innerHTML = `
 <div style="text-align:center;padding:40px;color:var(--text-muted);"><div style="font-size:40px;margin-bottom:12px;"></div><div style="font-size:14px;">${Lang.t('sv.workshop.no_mods')}</div><div style="font-size:12px;margin-top:6px;">${Lang.t('sv.workshop.no_mods_hint')}</div></div>`;
 return;
 }

 el.innerHTML = `<p style="color:var(--text-muted);font-size:12px;margin-bottom:10px;">${mods.length} ${Lang.t('sv.workshop.installed_list')}</p>` +
 mods.map(m => `
 <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;background:var(--bg-elev-1);border-radius:8px;margin-bottom:6px;"><div style="display:flex;align-items:center;gap:10px;"><div><div style="font-weight:600;font-size:13px;">Workshop ID: ${esc(m.workshop_id)}</div><div style="font-size:11px;color:var(--text-muted);">${esc(m.size_mb)} Mo</div></div></div><div style="display:flex;gap:6px;"><a href="https://steamcommunity.com/sharedfiles/filedetails/?id=${encodeURIComponent(m.workshop_id)}" target="_blank"
 class="btn btn-sm btn-secondary">${Lang.t('sv.workshop.view')}</a><button class="btn btn-sm btn-danger"
 data-id="${esc(m.workshop_id)}" onclick="ServerView._removeWorkshopMod(this.dataset.id)">
 ${Lang.t('sv.mod.remove')}
 </button></div></div>`).join('');
 },

 async _removeWorkshopMod(workshopId) {
 if (!confirm(`${Lang.t('sv.workshop.remove_confirm')} (ID: ${workshopId}) ?`)) return;
 const r = await Auth.apiCall(`/api/mods/steam/server/${this.serverId}/${workshopId}`, { method: 'DELETE' });
 if (r && r.ok) {
 if (typeof Toast !== 'undefined') Toast.success(`${workshopId} — ${Lang.t('sv.workshop.removed')}`);
 } else {
 const err = r ? await r.json().catch(()=>({})) : {};
 if (typeof Toast !== 'undefined') Toast.error(err.detail || Lang.t('common.error'));
 }
 this._loadWorkshopMods();
 },

 // ============================================================
 // FIN STEAM WORKSHOP
 // ============================================================

 _modsTab() {
 const st = (this.serverData?.server_type || 'VANILLA').toUpperCase();
 const isPlugin = ['PAPER','SPIGOT','BUKKIT','PURPUR','FOLIA'].includes(st);
 const isMod = ['FORGE','FABRIC','NEOFORGE','QUILT'].includes(st);
 const ver = this.serverData?.version || '';

 // Default mode based on server type
 if (!this._modMode) this._modMode = isPlugin ? 'plugins' : 'mods';

 const title = isPlugin ? 'Plugins' : ' Mods';
 const desc = isPlugin
 ? `${Lang.t('sv.mod.install_for')} ${st}${ver && ver !== 'LATEST' ? ` (MC ${ver})` : ''}`
 : `${Lang.t('sv.mod.install_mods')} ${st}${ver && ver !== 'LATEST' ? ` (MC ${ver})` : ''}`;

 let buttons = '';
 if (isPlugin) {
 buttons = `
 <button class="btn btn-sm ${this._modMode==='plugins'?'btn-primary':'btn-secondary'}" onclick="ServerView._modMode='plugins';ServerView.switchTab('mods')">${Lang.t('sv.mod.search')}</button><button class="btn btn-sm ${this._modMode==='installed'?'btn-primary':'btn-secondary'}" onclick="ServerView._modMode='installed';ServerView.switchTab('mods')">${Lang.t('sv.mod.installed')}</button>`;
 } else {
 buttons = `
 <button class="btn btn-sm ${this._modMode==='mods'?'btn-primary':'btn-secondary'}" onclick="ServerView._modMode='mods';ServerView.switchTab('mods')"> ${Lang.t('sv.mod.search')}</button><button class="btn btn-sm ${this._modMode==='installed'?'btn-primary':'btn-secondary'}" onclick="ServerView._modMode='installed';ServerView.switchTab('mods')">${Lang.t('sv.mod.installed')}</button>`;
 }

 return `<h2>${title}</h2><p style="color:var(--text-muted);font-size:13px;margin-bottom:12px;">${esc(desc)}</p><div style="display:flex;gap:4px;margin-bottom:16px;background:var(--bg-elev-1);padding:4px;border-radius:8px;width:fit-content;">
 ${buttons}
 </div><div id="sv-mods-content">${this._modModeContent()}</div>`;
 },

 _modModeContent() {
 if (this._modMode === 'plugins') return this._pluginsSearch();
 if (this._modMode === 'installed') { setTimeout(() => this._loadInstalledPlugins(), 50); return `<div id="sv-installed-list"><div style="color:var(--text-muted)">${Lang.t('common.loading')}</div></div>`; }
 if (this._modMode === 'mods') return this._modsSearch();
 return '';
 },

 // ============ PLUGINS (Modrinth) ============

 _pluginsSearch() {
 return `
 <div style="display:flex;gap:8px;margin-bottom:12px;"><input id="sv-plugin-q" class="form-input" placeholder="${Lang.t('sv.mod.search_plugin_hint')}" style="flex:1;" onkeydown="if(event.key==='Enter')ServerView._searchPlugins()" /><button class="btn btn-primary" onclick="ServerView._searchPlugins()">${Lang.t('sv.mod.search')}</button></div><div id="sv-plugin-results"><div style="color:var(--text-muted)">${Lang.t('sv.mod.search_plugin_desc')}</div></div>`;
 },

 async _searchPlugins() {
 const q = document.getElementById('sv-plugin-q')?.value?.trim();
 if (!q) return;
 const el = document.getElementById('sv-plugin-results');
 if (!el) return;
 el.innerHTML = `<div style="color:var(--text-muted)">${Lang.t('sv.mod.searching_modrinth')}</div>`;

 const ver = this.serverData?.version || '';
 const verParam = ver && ver !== 'LATEST' ? `&game_version=${encodeURIComponent(ver)}` : '';
 const r = await Auth.apiCall(`/api/plugins/search?q=${encodeURIComponent(q)}${verParam}`);
 if (!r || !r.ok) { el.innerHTML = `<div style="color:var(--danger)">${Lang.t('common.error')}</div>`; return; }
 const data = await r.json();
 const plugins = data.plugins || [];

 if (plugins.length === 0) { el.innerHTML = `<div style="color:var(--text-muted)">${Lang.t('sv.mod.no_results')}</div>`; return; }

 el.innerHTML = plugins.map(p => {
 const dl = p.downloads > 1000 ? `${Math.round(p.downloads/1000)}k` : p.downloads;
 const cats = (p.categories||[]).slice(0,3).map(c => `<span style="font-size:10px;padding:1px 5px;background:var(--bg-elev-3);border-radius:3px;margin-right:3px;">${esc(c)}</span>`).join('');
 return `
 <div style="display:flex;align-items:center;gap:12px;padding:12px;background:var(--bg-elev-1);border-radius:8px;margin-bottom:6px;"><img src="${esc(ServerView._safeHttpUrl(p.icon_url))}" style="width:40px;height:40px;border-radius:8px;object-fit:cover;" onerror="this.style.display='none'" /><div style="flex:1;min-width:0;"><div style="font-weight:600;font-size:14px;">${esc(p.name)}</div><div style="font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.description||'')}</div><div style="margin-top:4px;">${cats} <span style="font-size:10px;color:var(--text-muted);">${esc(dl)} ${Lang.t('sv.mod.downloads')}</span></div></div><button class="btn btn-primary btn-sm" onclick="ServerView._showPluginVersions('${esc(String(p.id == null ? '' : p.id).replace(/\\/g, "\\\\").replace(/'/g, "\\'"))}','${esc(String(p.name || '').replace(/\\/g, "\\\\").replace(/'/g, "\\'"))}')">${Lang.t('sv.mod.install')}</button></div>`;
 }).join('');
 },

 async _showPluginVersions(projectId, name) {
 const el = document.getElementById('sv-plugin-results');
 if (!el) return;
 el.innerHTML = `<div style="color:var(--text-muted)">${Lang.t('common.loading')}</div>`;

 const r = await Auth.apiCall(`/api/plugins/${projectId}/versions`);
 if (!r || !r.ok) { el.innerHTML = `<div style="color:var(--danger)">${Lang.t('common.error')}</div>`; return; }
 const data = await r.json();
 const versions = data.versions || [];

 el.innerHTML = `
 <button class="btn btn-secondary btn-sm" onclick="ServerView._searchPlugins()">${Lang.t('sv.mod.back')}</button><span style="font-weight:600;margin-left:8px;font-size:15px;">${esc(name)}</span><span id="sv-plugin-install-msg" style="font-size:12px;margin-left:8px;"></span><div style="margin-top:12px;">
 ${versions.map(v => {
 const loaders = (v.loaders||[]).map(l => `<span style="font-size:10px;padding:1px 5px;background:var(--info);color:#fff;border-radius:3px;margin-right:3px;">${esc(l)}</span>`).join('');
 const gameVers = (v.game_versions||[]).slice(-3).join(', ');
 return `
 <div style="display:flex;justify-content:space-between;align-items:center;padding:10px;background:var(--bg-elev-1);border-radius:6px;margin-bottom:4px;"><div><span style="font-weight:600;font-size:13px;">${esc(v.name || v.version_number)}</span><span style="font-size:11px;color:var(--text-muted);margin-left:6px;">(${esc(v.size_mb)} Mo)</span><div style="margin-top:3px;">${loaders} <span style="font-size:10px;color:var(--text-muted);">MC ${esc(gameVers)}</span></div></div><button class="btn btn-primary btn-sm" data-pname="${esc(name)}" data-dlurl="${esc(v.download_url)}" data-fname="${esc(v.filename)}" onclick="ServerView._installPlugin(this.dataset.pname,this.dataset.dlurl,this.dataset.fname)">${Lang.t('sv.mod.install')}</button></div>`;
 }).join('')}
 </div>`;
 },

 _installPlugin(name, url, filename) {
 return this._installer('/api/plugins/install', 'sv-plugin-install-msg', name, {plugin_name: name, download_url: url, filename});
 },

 /** Installe un plugin, un mod ou un datapack, et dit à l'écran où on en est. */
 async _installer(route, idMsg, name, contenu) {
 const msg = document.getElementById(idMsg);
 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.mod.installing'); }

 const r = await Auth.apiCall(route, {
 method: 'POST',
 body: JSON.stringify({server_id: this.serverId, ...contenu})
 });

 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = `${name} ${Lang.t('sv.mod.installed_restart')}`; }
 } else {
 const err = r ? await r.json().catch(()=>({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 },

 // ============ INSTALLÉS (liste combinée) ============

 async _loadInstalledPlugins() {
 const el = document.getElementById('sv-installed-list');
 if (!el) return;

 // Charger depuis le conteneur : plugins (Paper…) ou mods (Fabric, Forge…)
 const r = await Auth.apiCall(this._routeInstalles());
 if (!r || !r.ok) { el.innerHTML = await Auth.echec(r, 'ServerView._loadInstalledPlugins()'); return; }
 const data = await r.json();
 const plugins = data.plugins || data.mods || [];

 if (plugins.length === 0) {
 el.innerHTML = `<div style="text-align:center;padding:30px;color:var(--text-muted);">${Lang.t('sv.mod.no_plugins')}<br><span style="font-size:12px;">${Lang.t('sv.mod.no_plugins_hint')}</span></div>`;
 return;
 }

 el.innerHTML = `<p style="color:var(--text-muted);font-size:12px;margin-bottom:8px;">${plugins.length} ${Lang.t('sv.mod.plugin_count')}</p>` +
 plugins.map(p => `
 <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:var(--bg-elev-1);border-radius:8px;margin-bottom:4px;"><div style="display:flex;align-items:center;gap:8px;"><div><div style="font-weight:600;font-size:13px;">${esc(p.filename)}</div><div style="font-size:11px;color:var(--text-muted);">${esc(p.size_mb)} Mo</div></div></div><button class="btn btn-sm btn-danger" onclick="ServerView._removePlugin('${esc(String(p.filename == null ? '' : p.filename).replace(/\\/g, "\\\\").replace(/'/g, "\\'"))}')">${Lang.t('sv.mod.remove')}</button></div>`).join('');
 },

 async _removePlugin(filename) {
 if (!confirm(`${Lang.t('sv.mod.remove_confirm')} "${filename}" ?`)) return;
 await this._demander(`${this._routeInstalles()}/${encodeURIComponent(filename)}`, {method: 'DELETE'});
 this._loadInstalledPlugins();
 },

 _routeInstalles() {
 const mods = ['FORGE','FABRIC','NEOFORGE','QUILT'].includes((this.serverData?.server_type || '').toUpperCase());
 return `/api/${mods ? 'mods' : 'plugins'}/server/${this.serverId}`;
 },

 // ============ MODS (CurseForge) ============

 _modsSearch() {
 const ver = this.serverData?.version || '';
 const verHint = ver && ver !== 'LATEST' ? ` MC ${ver}` : '';
 return `
 <div style="display:flex;gap:8px;margin-bottom:12px;"><input id="sv-mods-q" class="form-input" placeholder="${Lang.t('sv.mod.search_mod_hint')}${esc(verHint)}" style="flex:1;" onkeydown="if(event.key==='Enter')ServerView._searchMods()" /><button class="btn btn-primary" onclick="ServerView._searchMods()">${Lang.t('sv.mod.search')}</button></div><div id="sv-mods-results"><div style="color:var(--text-muted)">${Lang.t('sv.mod.search_mod_desc')}</div></div>`;
 },

 async _searchMods() {
 const q = document.getElementById('sv-mods-q')?.value?.trim();
 const cat = 'mods';
 if (!q) return;
 const el = document.getElementById('sv-mods-results');
 if (!el) return;
 el.innerHTML = `<div style="color:var(--text-muted)">${Lang.t('sv.mod.searching_curseforge')}</div>`;
 const ver = this.serverData?.version || '';
 const verParam = ver && ver !== 'LATEST' ? `&game_version=${encodeURIComponent(ver)}` : '';
 const r = await Auth.apiCall(`/api/mods/search?q=${encodeURIComponent(q)}&category=${cat}${verParam}`);
 if (!r||!r.ok) { el.innerHTML=`<div style="color:var(--danger)">${Lang.t('common.error')}</div>`; return; }
 const data = await r.json();
 const mods = data.mods||[];
 if (mods.length===0) { el.innerHTML=`<div style="color:var(--text-muted)">${Lang.t('sv.mod.no_results')}</div>`; return; }
 el.innerHTML = mods.map(m => `
 <div style="display:flex;align-items:center;gap:10px;padding:10px;background:var(--bg-elev-1);border-radius:8px;margin-bottom:6px;"><img src="${esc(ServerView._safeHttpUrl(m.icon_url))}" style="width:36px;height:36px;border-radius:6px;" onerror="this.style.display='none'"/><div style="flex:1;min-width:0;"><div style="font-weight:600;font-size:13px;">${esc(m.name)}</div><div style="font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.summary||'')}</div></div><button class="btn btn-primary btn-sm" onclick="ServerView._showModFiles(${Number(m.id) || 0},'${esc(String(m.name || '').replace(/\\/g, "\\\\").replace(/'/g, "\\'"))}')">${Lang.t('sv.mod.install')}</button></div>`).join('');
 },

 async _showModFiles(modId, name) {
 const el = document.getElementById('sv-mods-results');
 if (!el) return;
 const r = await Auth.apiCall(`/api/mods/${modId}/files`);
 if (!r||!r.ok) { el.innerHTML = await Auth.echec(r, 'ServerView._searchMods()'); return; }
 const files = (await r.json()).files||[];
 const safeNameJs = esc(String(name == null ? '' : name).replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
 el.innerHTML = `<button class="btn btn-secondary btn-sm" onclick="ServerView._searchMods()">${Lang.t('sv.mod.back')}</button><span style="font-weight:600;margin-left:8px;">${esc(name)}</span><span id="sv-mod-install-msg" style="font-size:12px;margin-left:8px;"></span><br><br>` +
 files.slice(0,8).map(f => {
 const safeFnameJs = esc(String(f.name == null ? '' : f.name).replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
 const safeDlJs = esc(String(ServerView._safeHttpUrl(f.download_url)).replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
 return `
 <div style="display:flex;justify-content:space-between;align-items:center;padding:8px;background:var(--bg-elev-1);border-radius:6px;margin-bottom:4px;"><div><span style="font-size:13px;">${esc(f.name)}</span><span style="color:var(--text-muted);font-size:11px;">(${esc(f.size_mb)}Mo)</span></div>
 ${f.download_url?`<button class="btn btn-primary btn-sm" onclick="ServerView._installMod('${safeNameJs}','${safeDlJs}','${safeFnameJs}')">${Lang.t('sv.mod.install')}</button>`:''}
 </div>`;
 }).join('');
 },

 // ============ DATAPACKS (CurseForge) ============

 _datapacksTab() {
 this._dpMode = this._dpMode || 'search';
 return `<h2>${Lang.t('sv.dp.title')}</h2><p style="color:var(--text-muted);font-size:13px;margin-bottom:12px;">${Lang.t('sv.dp.desc')}</p><div style="display:flex;gap:4px;margin-bottom:16px;background:var(--bg-elev-1);padding:4px;border-radius:8px;width:fit-content;"><button class="btn btn-sm ${this._dpMode==='search'?'btn-primary':'btn-secondary'}" onclick="ServerView._dpMode='search';ServerView.switchTab('datapacks')">${Lang.t('sv.mod.search')}</button><button class="btn btn-sm ${this._dpMode==='installed'?'btn-primary':'btn-secondary'}" onclick="ServerView._dpMode='installed';ServerView.switchTab('datapacks')">${Lang.t('sv.mod.installed')}</button></div><div id="sv-dp-content">${this._dpModeContent()}</div>`;
 },

 _dpModeContent() {
 if (this._dpMode === 'installed') {
 setTimeout(() => this._loadInstalledDatapacks(), 50);
 return `<div id="sv-dp-installed"><div style="color:var(--text-muted)">${Lang.t('common.loading')}</div></div>`;
 }
 return this._dpSearchUI();
 },

 _dpSearchUI() {
 return `
 <div style="display:flex;gap:8px;margin-bottom:12px;"><input id="sv-dp-q" class="form-input" placeholder="${Lang.t('sv.dp.search_hint')}" style="flex:1;" onkeydown="if(event.key==='Enter')ServerView._searchDatapacks()" /><button class="btn btn-primary" onclick="ServerView._searchDatapacks()">${Lang.t('sv.mod.search')}</button></div><div id="sv-dp-results"><div style="color:var(--text-muted)">${Lang.t('sv.dp.search_desc')}</div></div>`;
 },

 async _searchDatapacks() {
 const q = document.getElementById('sv-dp-q')?.value?.trim();
 if (!q) return;
 const el = document.getElementById('sv-dp-results');
 if (!el) return;
 el.innerHTML = `<div style="color:var(--text-muted)">${Lang.t('sv.mod.searching_curseforge')}</div>`;

 const ver = this.serverData?.version || '';
 const verParam = ver && ver !== 'LATEST' ? `&game_version=${encodeURIComponent(ver)}` : '';
 const r = await Auth.apiCall(`/api/mods/search?q=${encodeURIComponent(q)}&category=datapacks${verParam}`);
 if (!r || !r.ok) { el.innerHTML = `<div style="color:var(--danger)">${Lang.t('common.error')}</div>`; return; }
 const data = await r.json();
 const mods = data.mods || [];
 if (mods.length === 0) { el.innerHTML = `<div style="color:var(--text-muted)">${Lang.t('sv.mod.no_results')}</div>`; return; }

 el.innerHTML = mods.map(m => {
 const dl = m.downloads > 1000000 ? `${(m.downloads/1000000).toFixed(1)}M` : m.downloads > 1000 ? `${Math.round(m.downloads/1000)}k` : m.downloads;
 return `
 <div style="display:flex;align-items:center;gap:10px;padding:10px;background:var(--bg-elev-1);border-radius:8px;margin-bottom:6px;"><img src="${esc(ServerView._safeHttpUrl(m.icon_url))}" style="width:36px;height:36px;border-radius:6px;" onerror="this.style.display='none'"/><div style="flex:1;min-width:0;"><div style="font-weight:600;font-size:13px;">${esc(m.name)}</div><div style="font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.summary||'')}</div><div style="font-size:10px;color:var(--text-muted);margin-top:2px;">${esc(dl)} ${Lang.t('sv.mod.downloads')}</div></div><button class="btn btn-primary btn-sm" onclick="ServerView._showDpFiles(${Number(m.id) || 0},'${esc(String(m.name || '').replace(/\\/g, "\\\\").replace(/'/g, "\\'"))}')">${Lang.t('sv.dp.versions')}</button></div>`;
 }).join('');
 },

 async _showDpFiles(modId, name) {
 const el = document.getElementById('sv-dp-results');
 if (!el) return;
 el.innerHTML = `<div style="color:var(--text-muted)">${Lang.t('common.loading')}</div>`;

 const r = await Auth.apiCall(`/api/mods/${modId}/files`);
 if (!r||!r.ok) { el.innerHTML = `<div style="color:var(--danger)">${Lang.t('common.error')}</div>`; return; }
 const files = (await r.json()).files || [];

 const safeNameJs = esc(String(name == null ? '' : name).replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
 el.innerHTML = `
 <button class="btn btn-secondary btn-sm" onclick="ServerView._searchDatapacks()">${Lang.t('sv.mod.back')}</button><span style="font-weight:600;margin-left:8px;font-size:15px;">${esc(name)}</span><span id="sv-dp-install-msg" style="font-size:12px;margin-left:8px;"></span><div style="margin-top:12px;">
 ${files.slice(0,10).map(f => {
 const mcVers = (f.game_versions||[]).filter(v => /^\d/.test(v)).join(', ') || '?';
 const type = f.release_type || '';
 const typeColor = type === 'Release' ? 'var(--accent)' : type === 'Beta' ? 'var(--warning)' : 'var(--text-muted)';
 const safeFnameJs = esc(String(f.name == null ? '' : f.name).replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
 const safeDlJs = esc(String(ServerView._safeHttpUrl(f.download_url)).replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
 return `
 <div style="display:flex;justify-content:space-between;align-items:center;padding:10px;background:var(--bg-elev-1);border-radius:6px;margin-bottom:4px;"><div><span style="font-size:13px;font-weight:600;">${esc(f.name)}</span><span style="color:var(--text-muted);font-size:11px;"> (${esc(f.size_mb)} Mo)</span><div style="font-size:10px;color:var(--text-muted);margin-top:2px;">MC ${esc(mcVers)} · <span style="color:${typeColor};">${esc(type)}</span></div></div>
 ${f.download_url ? `<button class="btn btn-primary btn-sm" onclick="ServerView._installDatapack('${safeNameJs}','${safeDlJs}','${safeFnameJs}')">${Lang.t('sv.mod.install')}</button>` : ''}
 </div>`;
 }).join('')}
 </div>`;
 },

 _installDatapack(name, url, filename) {
 return this._installer('/api/mods/datapacks/install', 'sv-dp-install-msg', name, {mod_name: name, download_url: url, filename});
 },

 async _loadInstalledDatapacks() {
 const el = document.getElementById('sv-dp-installed');
 if (!el) return;

 const r = await Auth.apiCall(`/api/mods/datapacks/${this.serverId}`);
 if (!r || !r.ok) { el.innerHTML = await Auth.echec(r, 'ServerView._loadInstalledDatapacks()'); return; }
 const datapacks = (await r.json()).datapacks || [];

 if (datapacks.length === 0) {
 el.innerHTML = `<div style="text-align:center;padding:30px;color:var(--text-muted);">${Lang.t('sv.dp.no_installed')}<br><span style="font-size:12px;">${Lang.t('sv.dp.no_installed_hint')}</span></div>`;
 return;
 }

 el.innerHTML = `<p style="color:var(--text-muted);font-size:12px;margin-bottom:8px;">${datapacks.length} ${Lang.t('sv.dp.count')}</p>` +
 datapacks.map(p => `
 <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:var(--bg-elev-1);border-radius:8px;margin-bottom:4px;"><div style="display:flex;align-items:center;gap:8px;"><span>${p.is_dir ? '' : ''}</span><div><div style="font-weight:600;font-size:13px;">${esc(p.filename)}</div><div style="font-size:11px;color:var(--text-muted);">${p.is_dir ? Lang.t('sv.dp.folder') : esc(p.size_mb) + ' Mo'}</div></div></div><button class="btn btn-sm btn-danger" onclick="ServerView._removeDatapack('${esc(String(p.filename == null ? '' : p.filename).replace(/\\/g, "\\\\").replace(/'/g, "\\'"))}')">${Lang.t('sv.mod.remove')}</button></div>`).join('');
 },

 async _removeDatapack(filename) {
 if (!confirm(`${Lang.t('sv.dp.remove_confirm')} "${filename}" ?`)) return;
 await this._demander(`/api/mods/datapacks/${this.serverId}/${encodeURIComponent(filename)}`, {method: 'DELETE'});
 this._loadInstalledDatapacks();
 },

 _installMod(name, url, filename) {
 return this._installer('/api/mods/install', 'sv-mod-install-msg', name, {mod_name: name, download_url: url, filename});
 },

 _pendingAction: null,

 async action(act) {
 const suivi = this._suivi = {}; // remplacé dès qu'on quitte ce serveur : le suivi s'arrête
 this._pendingAction = act;
 this._updateHeaderStatus();

 const r = await Auth.apiCall(`/api/servers/${this.serverId}/${act}`, { method: 'POST' });
 const refus = !r || !r.ok; // sans réponse non plus, rien ne dit que c'est fait
 if (refus) Toast.error(await Auth.motif(r));
 if (suivi !== this._suivi) return;
 if (refus) {
 await this.refreshServer();
 if (suivi === this._suivi) this._finAction();
 return;
 }
 const { warning } = await r.json().catch(() => ({}));
 if (warning) Toast.warn(warning, 15000);

 // Poll jusqu'au vrai statut (ready=true pour start/restart)
 const initialDelay = (act === 'start' || act === 'restart') ? 5000 : 2000;
 let attempts = 0;
 setTimeout(() => {
 const poll = setInterval(async () => {
 if (suivi === this._suivi) { attempts++; await this.refreshServer(); }
 if (suivi !== this._suivi) { clearInterval(poll); return; }
 const s = this.serverData;
 const isReady = act === 'stop' ? s?.status !== 'running' : s?.status === 'running' && s?.ready === true;
 if (isReady || attempts >= 40) {
 clearInterval(poll);
 this._finAction();
 if (isReady) {
 const labels = { start: Lang.t('sv.dash.started'), stop: Lang.t('sv.dash.stopped'), restart: Lang.t('sv.dash.restarted') };
 Toast.success(labels[act] || 'OK');
 } else {
 Toast.error(Lang.t('sv.dash.timeout'));
 }
 } else {
 this._updateHeaderStatus();
 }
 }, 3000);
 }, initialDelay);
 },

 _finAction() {
 this._pendingAction = null;
 this._suivi = null;
 // Le flux de la console s'arrête avec le conteneur : on la rouvre
 if (this.currentTab === 'console') this.switchTab('console');
 else this._updateHeaderStatus();
 },

 /** Redessine l'état : la carte, et le tableau de bord s'il est ouvert. Jamais les autres onglets : une saisie peut y être en cours. */
 _updateHeaderStatus() {
 const carte = document.querySelector('#sv-sidebar .sv-server-card');
 if (carte) carte.outerHTML = this._carte();
 const dashContent = this.currentTab === 'dashboard' && document.getElementById('sv-content');
 if (dashContent) dashContent.innerHTML = this._dashboardTab();
 },

 _deleteServerPrompt() {
 const s = this.serverData;
 if (!s) return;
 const content = document.getElementById('sv-content');
 if (!content) return;
 this._arreterSuiviOperation();
 this.currentTab = 'delete'; // la fin d'une action ne redessine que le tableau de bord

 content.innerHTML = `
 <div style="max-width:500px;margin:40px auto;"><div style="text-align:center;margin-bottom:24px;"><div style="font-size:48px;margin-bottom:12px;"></div><h2 style="color:var(--danger);margin:0;">${Lang.t('sv.delete_title')}</h2><p style="color:var(--text-muted);margin-top:8px;font-size:13px;">
 ${Lang.t('sv.delete_warning')}
 </p></div><div style="background:rgba(248,113,113,0.05);border:1px solid rgba(248,113,113,0.3);border-radius:10px;padding:20px;"><p style="font-size:13px;color:var(--text);margin-bottom:12px;">
 ${Lang.t('sv.delete_confirm_text')} <strong style="color:var(--danger);">${esc(s.name)}</strong></p><input id="sv-delete-input" class="form-input" placeholder="${Lang.t('gs.server_name')}" style="border-color:rgba(248,113,113,0.3);margin-bottom:12px;" autocomplete="off" /><div style="display:flex;gap:8px;"><button class="btn" style="background:var(--danger);color:white;flex:1;" onclick="Auth.unSeulEnvoi(this, () => ServerView._confirmDeleteServer())">
 ${Lang.t('sv.delete_btn')}
 </button><button class="btn btn-secondary" onclick="ServerView.switchTab('dashboard')">
 ${Lang.t('gs.cancel')}
 </button></div><div id="sv-delete-msg" style="font-size:13px;margin-top:10px;"></div></div></div>`;

 setTimeout(() => document.getElementById('sv-delete-input')?.focus(), 100);
 },

 async _confirmDeleteServer() {
 const s = this.serverData;
 if (!s) return;
 const input = document.getElementById('sv-delete-input')?.value?.trim();
 const msg = document.getElementById('sv-delete-msg');

 if (input !== s.name) {
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = Lang.t('sv.delete_name_mismatch'); }
 return;
 }

 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.deleting'); }

 const id = this.serverId;
 const r = await Auth.apiCall(`/api/servers/${id}`, { method: 'DELETE' });
 if (r && r.ok) {
 await this._serveurSupprime(r, id);
 } else {
 const err = r ? await r.json().catch(() => ({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 },

 /** Le message de l'API dit où sont gardées les sauvegardes : il reste affiché le temps d'être lu. */
 async _serveurSupprime(response, id) {
 const { message } = await response.json().catch(() => ({}));
 Toast.success(message || Lang.t('sv.deleted'), 15000);
 if (this.serverId === id) App.navigateTo('game_server'); // parti ailleurs entre-temps : on l'y laisse
 },

 _bindEvents() {
 if (this.currentTab === 'version') this._initVersionListeners();
 },

 close() {
 this._arreterSuiviOperation();
 if (this._ws) { this._ws.close(); this._ws = null; }
 SvMonitoring.stop();
 this.serverId = null;
 this.serverData = null;
 this.currentTab = 'dashboard';
 this._pendingAction = this._suivi = this._resolvedVersion = null;
 this._modMode = this._workshopMode = this._dpMode = null;
 this._backupTab = 'manual';
 },

 // --- Base de données MySQL ---
 _databaseTab() {
 setTimeout(() => this._loadDatabase(), 50);
 return `
 <h2>${Lang.t('sv.db.title')}</h2><p style="color:var(--text-muted);font-size:13px;margin-bottom:16px;">${Lang.t('sv.db.desc')}</p><div id="sv-db-content"><div style="text-align:center;padding:30px;color:var(--text-muted);">${Lang.t('common.loading')}</div></div>`;
 },

 async _loadDatabase() {
 const el = document.getElementById('sv-db-content');
 if (!el) return;

 const r = await Auth.apiCall(`/api/servers/${this.serverId}/database`);
 if (!r || !r.ok) { el.innerHTML = await Auth.echec(r, 'ServerView._loadDatabase()'); return; }
 const data = await r.json();

 if (!data.exists) {
 // Formulaire de création
 el.innerHTML = `
 <div style="background:rgba(192,132,252,0.1);padding:20px;border-radius:10px;margin-bottom:16px;border:1px solid rgba(192,132,252,0.2);"><div style="font-size:14px;font-weight:600;margin-bottom:8px;">${Lang.t('sv.db.no_db')}</div><div style="font-size:13px;color:var(--text-muted);">${Lang.t('sv.db.no_db_desc')}</div></div><div class="card"><h3 style="margin:0 0 16px;">${Lang.t('sv.db.create')}</h3><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;"><div><label class="form-label">${Lang.t('sv.db.name')}</label><input id="sv-db-name" class="form-input" value="minecraft" /></div><div><label class="form-label">${Lang.t('sv.db.user')}</label><input id="sv-db-user" class="form-input" value="mc_user" /></div><div><label class="form-label">${Lang.t('sv.db.password')}</label><input id="sv-db-pass" class="form-input" type="password" value="mc_pass" /></div><div><label class="form-label">${Lang.t('sv.db.root_pass')}</label><input id="sv-db-root" class="form-input" type="password" value="root_pass" /></div></div><div style="margin-top:16px;display:flex;align-items:center;gap:12px;"><button class="btn btn-primary" onclick="ServerView._createDB()">${Lang.t('sv.db.create_btn')}</button><span id="sv-db-msg" style="font-size:13px;"></span></div></div>`;
 } else {
 // Affichage statut
 const isRunning = data.status === 'running';
 el.innerHTML = `
 <div style="background:var(--bg-elev-1);padding:20px;border-radius:10px;margin-bottom:16px;"><div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;"><div><div style="font-size:16px;font-weight:700;">MariaDB</div><div style="font-size:12px;color:var(--text-muted);margin-top:2px;">${esc(data.container_name)}</div></div><span class="status-badge ${isRunning ? 'online' : 'offline'}">
 ${isRunning ? Lang.t('gs.online') : Lang.t('gs.offline')}
 </span></div><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;"><div style="background:var(--bg-elev-1);padding:12px;border-radius:8px;"><div style="font-size:11px;color:var(--text-muted);">${Lang.t('sv.db.host')}</div><div style="font-family:monospace;font-size:14px;font-weight:600;margin-top:4px;">${esc(data.host)}</div></div><div style="background:var(--bg-elev-1);padding:12px;border-radius:8px;"><div style="font-size:11px;color:var(--text-muted);">${Lang.t('sv.db.port')}</div><div style="font-family:monospace;font-size:14px;font-weight:600;margin-top:4px;">${esc(data.port)}</div></div></div><div style="margin-top:16px;display:flex;gap:8px;align-items:center;"><button class="btn btn-danger btn-sm" onclick="ServerView._confirmDeleteDB()">${Lang.t('sv.db.delete')}</button><span id="sv-db-msg" style="font-size:13px;"></span></div><div id="sv-db-del-confirm" style="display:none;background:rgba(248,113,113,0.1);border:2px solid var(--danger);border-radius:8px;padding:12px;margin-top:8px;"><div style="font-size:13px;color:var(--danger);font-weight:600;margin-bottom:8px;">${Lang.t('sv.db.delete_confirm')}</div><div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">${Lang.t('sv.db.delete_warn')}</div><div style="display:flex;gap:8px;"><button class="btn btn-secondary btn-sm" onclick="document.getElementById('sv-db-del-confirm').style.display='none'">${Lang.t('common.cancel')}</button><button class="btn btn-sm" style="background:var(--danger);color:white;" onclick="ServerView._deleteDB()">${Lang.t('sv.db.delete_yes')}</button></div></div></div><div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;"><div style="font-size:13px;color:var(--text-muted);"><strong>${Lang.t('sv.db.plugin_hint')}</strong><br><code style="font-size:12px;color:var(--info);">address: ${esc(data.host)}:${esc(data.port)}</code></div></div>`;
 }
 },

 async _createDB() {
 const msg = document.getElementById('sv-db-msg');
 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.db.creating'); }
 const r = await Auth.apiCall(`/api/servers/${this.serverId}/database`, {
 method: 'POST',
 body: JSON.stringify({
 db_name: document.getElementById('sv-db-name')?.value || 'minecraft',
 db_user: document.getElementById('sv-db-user')?.value || 'mc_user',
 db_password: document.getElementById('sv-db-pass')?.value || 'mc_pass',
 root_password: document.getElementById('sv-db-root')?.value || 'root_pass',
 })
 });
 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('sv.db.created'); }
 setTimeout(() => this._loadDatabase(), 1500);
 } else {
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = await Auth.motif(r); }
 }
 },

 _confirmDeleteDB() {
 document.getElementById('sv-db-del-confirm').style.display = 'block';
 },

 async _deleteDB() {
 const msg = document.getElementById('sv-db-msg');
 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.db.deleting'); }
 const r = await Auth.apiCall(`/api/servers/${this.serverId}/database`, { method: 'DELETE' });
 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('sv.db.deleted'); }
 setTimeout(() => this._loadDatabase(), 1500);
 } else {
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = await Auth.motif(r); }
 }
 },

 // --- Gestion des mondes ---
 _worldsTab() {
 setTimeout(() => this._loadWorlds(), 50);
 return `
 <h2>${Lang.t('sv.worlds.title')}</h2><p style="color:var(--text-muted);font-size:13px;margin-bottom:16px;">${Lang.t('sv.worlds.desc')}</p><div id="sv-worlds-content"><div style="text-align:center;padding:30px;color:var(--text-muted);">${Lang.t('common.loading')}</div></div>`;
 },

 async _loadWorlds() {
 const el = document.getElementById('sv-worlds-content');
 if (!el) return;

 const r = await Auth.apiCall(`/api/servers/${this.serverId}/worlds`);
 if (!r || !r.ok) { el.innerHTML = await Auth.echec(r, 'ServerView._loadWorlds()'); return; }

 const data = await r.json();
 const worlds = data.worlds || [];
 const seed = data.seed || `(${Lang.t('sv.worlds.random')})`;

 const worldIcons = {
 'world': 'Overworld',
 'world_nether': 'Nether',
 'world_the_end': ' End',
 };

 el.innerHTML = `
 <!-- Seed --><div style="background:var(--accent-dim);padding:16px;border-radius:10px;margin-bottom:16px;border:1px solid rgba(74,222,128,0.2);"><div style="font-size:12px;color:var(--text-muted);margin-bottom:4px;">${Lang.t('sv.worlds.seed')}</div><div style="font-family:monospace;font-size:16px;font-weight:600;color:var(--accent);">${esc(seed || Lang.t('sv.worlds.random'))}</div></div><!-- Liste des mondes --><div style="font-weight:600;margin-bottom:12px;">${Lang.t('sv.worlds.count')} (${worlds.length})</div>
 ${worlds.length === 0 ? `
 <div style="background:var(--bg-elev-1);padding:20px;border-radius:10px;color:var(--text-muted);text-align:center;">
 ${Lang.t('sv.worlds.none')}
 </div>
 ` : worlds.map((w, wi) => {
 const label = worldIcons[w.name] || ` ${esc(w.name)}`;
 return `
 <div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;"><div><div style="font-size:14px;font-weight:600;">${label}</div><div style="font-size:12px;color:var(--text-muted);margin-top:2px;">${Lang.t('sv.worlds.folder')}: ${esc(w.name)}/ · ${Lang.t('sv.worlds.size')}: ${esc(w.size)}</div></div><div style="display:flex;gap:6px;align-items:center;"><span id="sv-w-msg-${wi}" style="font-size:12px;"></span><button class="btn btn-secondary btn-sm" data-world="${esc(w.name)}" data-wi="${wi}" onclick="ServerView._confirmResetWorld(this.dataset.world, this.dataset.wi)" style="font-size:12px;">${Lang.t('sv.worlds.reset')}</button></div></div><div id="sv-w-confirm-${wi}" style="display:none;background:rgba(248,113,113,0.1);border:2px solid var(--danger);border-radius:10px;padding:12px;margin-bottom:8px;"><div style="font-size:13px;color:var(--danger);font-weight:600;margin-bottom:8px;">${Lang.t('sv.worlds.reset_confirm')} "${label}" ?</div><div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">${Lang.t('sv.worlds.reset_warn')}</div><div style="display:flex;gap:8px;"><button class="btn btn-secondary btn-sm" onclick="document.getElementById('sv-w-confirm-${wi}').style.display='none'">${Lang.t('common.cancel')}</button><button class="btn btn-sm" style="background:var(--danger);color:white;" data-world="${esc(w.name)}" data-wi="${wi}" onclick="ServerView._resetWorld(this.dataset.world, this.dataset.wi)">${Lang.t('sv.worlds.reset_yes')}</button></div></div>`;
 }).join('')}

 <div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;margin-top:16px;"><div style="font-size:13px;color:var(--text-muted);"><strong>${Lang.t('sv.worlds.tip')}</strong></div></div>`;
 },

 _confirmResetWorld(name, wi) {
 document.getElementById(`sv-w-confirm-${wi}`).style.display = 'block';
 },

 async _resetWorld(name, wi) {
 document.getElementById(`sv-w-confirm-${wi}`).style.display = 'none';
 const msg = document.getElementById(`sv-w-msg-${wi}`);
 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = '…'; }

 const r = await Auth.apiCall(`/api/servers/${this.serverId}/worlds/${encodeURIComponent(name)}`, { method: 'DELETE' });
 if (r && r.ok) {
 const data = await r.json();
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = `${Lang.t('sv.db.deleted')}`; }
 setTimeout(() => this._loadWorlds(), 1500);
 } else {
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = await Auth.motif(r); }
 }
 },

 // --- Version / Type de serveur ---
 _versionTab() {
 const s = this.serverData;
 const currentType = (s.server_type || 'VANILLA').toUpperCase();
 const isMinecraft = s.game_type === 'minecraft';

 const types = [
 {id:'VANILLA', name:'Vanilla', desc:Lang.t('sv.type.vanilla')},
 {id:'PAPER', name:'Paper', desc:Lang.t('sv.type.paper')},
 {id:'SPIGOT', name:'Spigot', desc:Lang.t('sv.type.spigot')},
 {id:'BUKKIT', name:'Bukkit', desc:Lang.t('sv.type.bukkit')},
 {id:'PURPUR', name:'Purpur', desc:Lang.t('sv.type.purpur')},
 {id:'FORGE', name:'Forge', desc:Lang.t('sv.type.forge')},
 {id:'NEOFORGE', name:'NeoForge', desc:Lang.t('sv.type.neoforge')},
 {id:'FABRIC', name:'Fabric', desc:Lang.t('sv.type.fabric')},
 {id:'QUILT', name:'Quilt', desc:Lang.t('sv.type.quilt')},
 {id:'MOHIST', name:'Mohist', desc:Lang.t('sv.type.mohist')},
 {id:'CATSERVER', name:'CatServer', desc:Lang.t('sv.type.catserver')},
 {id:'PUFFERFISH', name:'Pufferfish', desc:Lang.t('sv.type.pufferfish')},
 ];

 if (!isMinecraft) {
 return `
 <h2>${Lang.t('sv.ver.version')}</h2><p style="color:var(--text-muted);font-size:13px;">${Lang.t('sv.ver.only_mc')}</p><div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;margin-top:16px;"><div style="font-size:14px;">${Lang.t('sv.ver.game')} : <strong>${esc(s.game_type)}</strong></div><div style="font-size:14px;margin-top:4px;">${Lang.t('sv.ver.version')} : <strong>${esc(s.version || 'LATEST')}</strong></div></div>`;
 }

 // L'onglet s'ouvre sur « Vierge » : un modpack choisi plus tôt ne doit pas partir avec la demande
 this._verPageUrl = this._verFileId = this._verModpack = this._changeVersionPending = null;
 const current = types.find(t => t.id === currentType) || types[0];

 const versionOptions = [
 'LATEST','1.21.4','1.21.3','1.21.2','1.21.1','1.21',
 '1.20.6','1.20.4','1.20.2','1.20.1',
 '1.19.4','1.19.2','1.18.2','1.17.1','1.16.5',
 '1.15.2','1.14.4','1.13.2','1.12.2','1.12',
 '1.11.2','1.10.2','1.9.4','1.8.9','1.8.8','1.7.10'
 ];

 const currentVer = s.version || 'LATEST';
 const isKnownVersion = versionOptions.includes(currentVer);

 return `
 <h2>${Lang.t('sv.ver.title')}</h2><p style="color:var(--text-muted);font-size:13px;margin-bottom:16px;">${Lang.t('sv.ver.desc')}</p><!-- Version actuelle --><div style="background:rgba(96,165,250,0.15);padding:20px;border-radius:12px;margin-bottom:20px;border:1px solid rgba(96,165,250,0.3);"><div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;">${Lang.t('sv.ver.current')}</div><div style="display:flex;align-items:center;gap:14px;"><span class="b-ticker">${(current.id||'?').slice(0,3).toUpperCase()}</span><div><div style="font-size:20px;font-weight:700;">${esc(current.name)}</div><div style="font-size:14px;color:var(--text-muted);">Minecraft ${esc(currentVer)}</div></div></div></div><!-- Sélection du type --><div style="background:var(--bg-elev-1);padding:20px;border-radius:10px;margin-bottom:16px;"><div style="font-weight:600;margin-bottom:10px;">${Lang.t('sv.ver.server_type')}</div><select id="sv-ver-type" class="form-input" style="font-size:14px;">
 ${types.map(t => `<option value="${esc(t.id)}" ${t.id === currentType ? 'selected' : ''}>${esc(t.name)} — ${esc(t.desc)}</option>`).join('')}
 </select></div><!-- Version Minecraft --><div id="sv-ver-version-group" style="background:var(--bg-elev-1);padding:20px;border-radius:10px;margin-bottom:16px;"><div style="font-weight:600;margin-bottom:10px;">${Lang.t('sv.ver.mc_version')}</div><select id="sv-ver-version" class="form-input" style="font-size:14px;" onchange="document.getElementById('sv-ver-version-custom').style.display=this.value==='CUSTOM'?'block':'none'"><option value="LATEST" ${currentVer === 'LATEST' ? 'selected' : ''}>${Lang.t('sv.ver.latest')}</option>
 ${versionOptions.filter(v => v !== 'LATEST').map(v => `<option value="${v}" ${v === currentVer ? 'selected' : ''}>${v}</option>`).join('')}
 <option value="CUSTOM" ${!isKnownVersion && currentVer !== 'LATEST' ? 'selected' : ''}>${Lang.t('sv.ver.custom')}</option></select><input id="sv-ver-version-custom" class="form-input" value="${!isKnownVersion && currentVer !== 'LATEST' ? esc(currentVer) : ''}" placeholder="Ex: 1.12.2, 23w13a (snapshot)..." style="display:${!isKnownVersion && currentVer !== 'LATEST' ? 'block' : 'none'};margin-top:8px;" /></div><!-- Modpack CurseForge (affiché pour Forge/Fabric/NeoForge/Quilt) --><div id="sv-ver-modpack-group" style="display:${['FORGE','NEOFORGE','FABRIC','QUILT'].includes(currentType) ? 'block' : 'none'};"><div style="background:var(--bg-elev-1);padding:20px;border-radius:10px;margin-bottom:16px;"><div style="font-weight:600;margin-bottom:10px;">${Lang.t('sv.ver.content_mode')}</div><div style="display:flex;gap:8px;margin-bottom:12px;"><button type="button" id="sv-ver-mp-blank" class="btn btn-primary btn-sm" onclick="ServerView._setVerModpackMode('blank')" style="flex:1;padding:10px;">
 ${Lang.t('sv.ver.blank')}<br><span style="font-size:10px;font-weight:400;opacity:0.8;">${Lang.t('sv.ver.blank_desc')}</span></button><button type="button" id="sv-ver-mp-modpack" class="btn btn-secondary btn-sm" onclick="ServerView._setVerModpackMode('modpack')" style="flex:1;padding:10px;">
 Modpack CurseForge<br><span style="font-size:10px;font-weight:400;opacity:0.8;">${Lang.t('sv.ver.modpack_desc')}</span></button></div><div id="sv-ver-mp-search" style="display:none;"><div style="display:flex;gap:6px;margin-bottom:8px;"><input id="sv-ver-mp-q" class="form-input" placeholder="${Lang.t('sv.ver.search_modpack')}" style="flex:1;" onkeydown="if(event.key==='Enter')ServerView._searchVerModpacks()" /><button class="btn btn-primary btn-sm" onclick="ServerView._searchVerModpacks()">${Lang.t('sv.mod.search')}</button></div><div id="sv-ver-mp-results" style="max-height:180px;overflow-y:auto;"></div><div id="sv-ver-mp-selected" style="display:none;background:var(--accent-dim);border:1px solid rgba(74,222,128,0.3);border-radius:8px;padding:10px;margin-top:8px;"></div></div></div></div><!-- Option réinstallation --><div style="background:var(--bg-elev-1);padding:20px;border-radius:10px;margin-bottom:16px;"><div style="font-weight:600;margin-bottom:10px;">${Lang.t('sv.ver.install_mode')}</div><label style="display:flex;align-items:center;gap:10px;cursor:pointer;padding:10px;border-radius:8px;border:2px solid var(--accent);background:rgba(74,222,128,0.08);margin-bottom:8px;"><input type="radio" name="sv-ver-mode" value="keep" checked /><div><div style="font-size:13px;font-weight:600;">${Lang.t('sv.ver.keep_files')}</div><div style="font-size:11px;color:var(--text-muted);">${Lang.t('sv.ver.keep_desc')}</div></div></label><label style="display:flex;align-items:center;gap:10px;cursor:pointer;padding:10px;border-radius:8px;border:2px solid var(--border);"><input type="radio" name="sv-ver-mode" value="reset" /><div><div style="font-size:13px;font-weight:600;color:var(--danger);">${Lang.t('sv.ver.reset_all')}</div><div style="font-size:11px;color:var(--text-muted);">${Lang.t('sv.ver.reset_desc')}</div></div></label></div><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;"><button id="sv-ver-apply-btn" class="btn btn-primary" onclick="ServerView._changeVersion()" style="padding:10px 24px;font-size:14px;">${Lang.t('sv.ver.apply')}</button><span id="sv-ver-msg" style="font-size:13px;"></span></div><div id="sv-ver-confirm" style="display:none;margin-top:12px;background:rgba(248,113,113,0.1);border:2px solid var(--danger);border-radius:10px;padding:16px;"><div style="font-weight:600;color:var(--danger);margin-bottom:8px;">${Lang.t('sv.ver.confirm_reset')}</div><div style="font-size:13px;color:var(--text-muted);margin-bottom:12px;">${Lang.t('sv.ver.confirm_reset_desc')}</div><div style="display:flex;gap:8px;"><button class="btn btn-secondary" onclick="document.getElementById('sv-ver-confirm').style.display='none';document.getElementById('sv-ver-apply-btn').style.display='';">${Lang.t('common.cancel')}</button><button class="btn" style="background:var(--danger);color:white;" onclick="ServerView._changeVersionConfirmed()">${Lang.t('sv.ver.confirm_reset_yes')}</button></div></div>`;
 },

 _changeVersionPending: null,
 _verPageUrl: null,
 _verFileId: null,
 _verModpack: null,

 _initVersionListeners() {
 const typeSelect = document.getElementById('sv-ver-type');
 if (typeSelect) {
 typeSelect.addEventListener('change', () => {
 const moddable = ['FORGE','NEOFORGE','FABRIC','QUILT'];
 const group = document.getElementById('sv-ver-modpack-group');
 if (group) group.style.display = moddable.includes(typeSelect.value) ? 'block' : 'none';
 if (!moddable.includes(typeSelect.value)) {
 this._verPageUrl = null;
 this._verFileId = null;
 }
 });
 }
 },

 _setVerModpackMode(mode) {
 const blankBtn = document.getElementById('sv-ver-mp-blank');
 const modpackBtn = document.getElementById('sv-ver-mp-modpack');
 const searchArea = document.getElementById('sv-ver-mp-search');
 const selectedArea = document.getElementById('sv-ver-mp-selected');

 if (blankBtn) blankBtn.className = mode === 'blank' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
 if (modpackBtn) modpackBtn.className = mode === 'modpack' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
 if (searchArea) searchArea.style.display = mode === 'modpack' ? 'block' : 'none';
 if (selectedArea && mode === 'blank') {
 selectedArea.style.display = 'none';
 this._verPageUrl = null;
 this._verFileId = null;
 }
 // Réafficher le dropdown de version normal si on revient en vierge
 const vg = document.getElementById('sv-ver-version-group');
 if (vg) vg.style.display = mode === 'blank' ? 'block' : (this._verPageUrl ? 'none' : 'block');
 },

 async _searchVerModpacks() {
 const q = document.getElementById('sv-ver-mp-q')?.value?.trim();
 if (!q) return;
 const el = document.getElementById('sv-ver-mp-results');
 if (!el) return;
 el.innerHTML = `<div style="color:var(--text-muted);font-size:12px;padding:8px;">${Lang.t('common.loading')}</div>`;

 const r = await Auth.apiCall(`/api/mods/search?q=${encodeURIComponent(q)}&category=modpacks`);
 if (!r || !r.ok) { el.innerHTML = `<div style="color:var(--danger);font-size:12px;">${Lang.t('common.error')}</div>`; return; }
 const data = await r.json();
 const mods = data.mods || [];
 if (mods.length === 0) { el.innerHTML = `<div style="color:var(--text-muted);font-size:12px;">${Lang.t('sv.mod.no_results')}</div>`; return; }

 el.innerHTML = mods.map(m => {
 const dl = m.downloads > 1000000 ? `${(m.downloads/1000000).toFixed(1)}M` : m.downloads > 1000 ? `${Math.round(m.downloads/1000)}k` : m.downloads;
 const safeIconUrl = ServerView._safeHttpUrl(m.icon_url);
 const safeUrl = esc(String(ServerView._safeHttpUrl(m.url)).replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
 const safeName = esc(String(m.name || '').replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
 const safeIconJs = esc(String(safeIconUrl).replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
 return `
 <div style="display:flex;align-items:center;gap:8px;padding:8px;background:var(--bg-elev-1);border-radius:6px;margin-bottom:4px;cursor:pointer;transition:all .15s;" onmouseover="this.style.background='var(--bg-elev-2)'" onmouseout="this.style.background='var(--bg-elev-1)'" onclick="ServerView._selectVerModpack(${Number(m.id) || 0}, '${safeName}', '${safeIconJs}', '${safeUrl}')"><img src="${esc(safeIconUrl)}" style="width:32px;height:32px;border-radius:6px;object-fit:cover;" onerror="this.style.display='none'" /><div style="flex:1;min-width:0;"><div style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.name)}</div><div style="font-size:10px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.summary||'')}</div></div><span style="font-size:10px;color:var(--text-muted);white-space:nowrap;">${esc(dl)}</span></div>`;
 }).join('');
 },

 async _selectVerModpack(id, name, iconUrl, pageUrl) {
 this._verModpack = [id, name, iconUrl, pageUrl];
 this._verPageUrl = pageUrl;
 this._verFileId = null;
 const el = document.getElementById('sv-ver-mp-selected');
 const results = document.getElementById('sv-ver-mp-results');
 if (results) results.innerHTML = '';
 if (!el) return;

 // Cacher le dropdown de version normal (le modpack dicte la version)
 const vg = document.getElementById('sv-ver-version-group');
 if (vg) vg.style.display = 'none';

 el.style.display = 'block';
 el.innerHTML = `
 <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;"><img src="${esc(ServerView._safeHttpUrl(iconUrl))}" style="width:36px;height:36px;border-radius:8px;" onerror="this.style.display='none'" /><div style="flex:1;"><div style="font-size:14px;font-weight:700;">${esc(name)}</div><div style="font-size:10px;color:var(--text-muted);">${Lang.t('common.loading')}</div></div><button class="btn btn-secondary btn-sm" onclick="ServerView._clearVerModpack()" style="font-size:10px;">${Lang.t('nodes.remove')}</button></div><div id="sv-ver-mp-versions"><div style="color:var(--text-muted);font-size:12px;">${Lang.t('common.loading')}</div></div>`;

 // Charger les fichiers du modpack
 const versEl = document.getElementById('sv-ver-mp-versions');
 const r = await Auth.apiCall(`/api/mods/${id}/files`);
 if (!r || !r.ok) {
 versEl.innerHTML = `<div style="color:var(--danger);">${esc(await Auth.motif(r))}</div>`;
 return;
 }
 const files = (await r.json()).files || [];
 if (files.length === 0) {
 versEl.innerHTML = `<div style="color:var(--text-muted);">${Lang.t('sv.ver.no_versions')}</div>`;
 return;
 }

 versEl.innerHTML = `<div style="font-size:11px;color:var(--text-muted);margin-bottom:6px;">${files.length} ${Lang.t('sv.ver.versions_available')}</div>` +
 files.map(f => {
 const mcVers = (f.game_versions||[]).filter(v => /^\d/.test(v)).join(', ') || '?';
 const type = f.release_type || '';
 const typeColor = type === 'Release' ? 'var(--accent)' : type === 'Beta' ? 'var(--warning)' : 'var(--text-muted)';
 return `
 <div style="display:flex;align-items:center;gap:8px;padding:8px;background:var(--bg-elev-3);border-radius:6px;margin-bottom:3px;cursor:pointer;transition:all .15s;" onmouseover="this.style.background='var(--bg-elev-2)'" onmouseout="this.style.background='var(--bg-elev-3)'" data-fid="${esc(f.id)}" data-fname="${esc(f.name||'')}" data-fmc="${esc(mcVers)}" onclick="ServerView._pickVerModpackFile(this.dataset.fid, this.dataset.fname, this.dataset.fmc)"><div style="flex:1;"><div style="font-size:12px;font-weight:600;">${esc(f.name)}</div><div style="font-size:10px;color:var(--text-muted);">MC ${esc(mcVers)} · ${esc(f.size_mb)} Mo · <span style="color:${typeColor};">${esc(type)}</span></div></div></div>`;
 }).join('');
 },

 _pickVerModpackFile(fileId, fileName, mcVersion) {
 this._verFileId = fileId;
 // Mettre à jour le dropdown de version MC (caché) avec la bonne version
 const verSelect = document.getElementById('sv-ver-version');
 if (verSelect) verSelect.value = mcVersion.split(',')[0]?.trim() || 'LATEST';

 const versEl = document.getElementById('sv-ver-mp-versions');
 if (versEl) {
 versEl.innerHTML = `
 <div style="background:rgba(74,222,128,0.1);border:1px solid rgba(74,222,128,0.3);border-radius:6px;padding:10px;display:flex;align-items:center;gap:8px;"><div><div style="font-size:13px;font-weight:600;color:var(--accent);">${esc(fileName)}</div><div style="font-size:10px;color:var(--text-muted);">Minecraft ${esc(mcVersion)} — ${Lang.t('sv.ver.will_install')}</div></div><button class="btn btn-secondary btn-sm" onclick="ServerView._selectVerModpack(...ServerView._verModpack)" style="font-size:9px;margin-left:auto;">${Lang.t('sv.ver.change')}</button></div>`;
 }
 },

 _clearVerModpack() {
 this._verPageUrl = null;
 this._verFileId = null;
 const el = document.getElementById('sv-ver-mp-selected');
 if (el) el.style.display = 'none';
 const vg = document.getElementById('sv-ver-version-group');
 if (vg) vg.style.display = 'block';
 },

 async _changeVersion() {
 const msg = document.getElementById('sv-ver-msg');
 const selectedType = document.getElementById('sv-ver-type')?.value || 'VANILLA';
 let version = document.getElementById('sv-ver-version')?.value || 'LATEST';
 if (version === 'CUSTOM') {
 version = document.getElementById('sv-ver-version-custom')?.value?.trim() || '';
 if (!version) {
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = Lang.t('sv.ver.enter_custom'); }
 return;
 }
 }
 const resetData = document.querySelector('[name=sv-ver-mode]:checked')?.value === 'reset';

 if (resetData) {
 this._changeVersionPending = { selectedType, version, resetData: true };
 document.getElementById('sv-ver-confirm').style.display = 'block';
 document.getElementById('sv-ver-apply-btn').style.display = 'none';
 return;
 }
 await this._doChangeVersion(selectedType, version, false);
 },

 async _changeVersionConfirmed() {
 if (!this._changeVersionPending) return;
 const { selectedType, version } = this._changeVersionPending;
 this._changeVersionPending = null;
 document.getElementById('sv-ver-confirm').style.display = 'none';
 document.getElementById('sv-ver-apply-btn').style.display = '';
 await this._doChangeVersion(selectedType, version, true);
 },

 async _doChangeVersion(selectedType, version, resetData) {
 const msg = document.getElementById('sv-ver-msg');
 const hasModpack = !!this._verPageUrl;
 if (msg) {
 msg.style.color = 'var(--info)';
 msg.textContent = hasModpack
 ? Lang.t('sv.ver.applying_modpack')
 : Lang.t('sv.ver.applying');
 }

 const body = { server_type: selectedType, version, reset_data: resetData };
 if (this._verPageUrl) body.cf_page_url = this._verPageUrl;
 if (this._verFileId) body.cf_file_id = this._verFileId;

 // Recréer le serveur peut prendre des minutes : pas de seconde demande pendant ce temps
 const btn = document.getElementById('sv-ver-apply-btn');
 if (btn) btn.disabled = true;
 const id = this.serverId;
 const r = await Auth.apiCall(`/api/servers/${id}/version`, {
 method: 'PUT',
 body: JSON.stringify(body)
 });
 if (btn) btn.disabled = false;

 if (r && r.ok) {
 const data = await r.json();
 if (msg) {
 const kept = data.kept_volumes || [];
 msg.style.color = 'var(--accent)';
 msg.textContent = data.message + (kept.length ? ` — ${Lang.t('sv.ver.kept_volumes')} ${kept.join(', ')}` : '');
 }
 if (id !== this.serverId) return;
 this._verPageUrl = null;
 this._verFileId = null;
 await this.refreshServer();
 setTimeout(() => { if (id === this.serverId && this.currentTab === 'version') this.switchTab('version'); }, 1000);
 } else {
 const err = r ? await r.json().catch(() => ({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 },

 // --- Dashboard live stats ---
 async _loadDashboardStats() {
 const el = document.getElementById('sv-dash-docker');
 if (!el) return;
 
 // Load mini-logs too (only if canManage)
 const al = this.serverData?.access_level || 'view_only';
 const canManage = al === 'owner' || al === 'manage';
 if (canManage) this._refreshDashLogs();

 // Resolve actual version if "LATEST"
 if (this.serverData?.version === 'LATEST' && !this._resolvedVersion) {
 this._resolveLatestVersion();
 }
 
 try {
 const r = await Auth.apiCall(`/api/servers/${this.serverId}/stats`);
 const stats = r && r.ok ? await r.json() : {};
 if (stats.status === 'running') {
 el.innerHTML = `
 <div style="font-size:13px;font-weight:600;margin-bottom:10px;">${Lang.t('sv.dash.docker')}</div><div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;"><div><div style="font-size:11px;color:var(--text-muted);">${Lang.t('sv.dash.cpu_used')}</div><div style="font-size:18px;font-weight:700;color:var(--info);">${(stats.cpu_percent||0).toFixed(1)}%</div><div style="background:var(--bg-elev-3);height:4px;border-radius:2px;margin-top:4px;"><div style="background:var(--info);height:100%;border-radius:2px;width:${Math.min(stats.cpu_percent||0,100)}%;"></div></div></div><div><div style="font-size:11px;color:var(--text-muted);">${Lang.t('sv.dash.ram_used')}</div><div style="font-size:18px;font-weight:700;color:var(--accent);">${stats.ram_used_mb ? stats.ram_used_mb.toFixed(0) : '?'} Mo</div><div style="background:var(--bg-elev-3);height:4px;border-radius:2px;margin-top:4px;"><div style="background:var(--accent);height:100%;border-radius:2px;width:${stats.ram_percent ? Math.min(stats.ram_percent,100) : 0}%;"></div></div></div><div><div style="font-size:11px;color:var(--text-muted);">${Lang.t('sv.dash.network')}</div><div style="font-size:14px;font-weight:600;">↑ ${stats.net_tx_mb ? stats.net_tx_mb.toFixed(1) : '0'} Mo</div><div style="font-size:14px;font-weight:600;">↓ ${stats.net_rx_mb ? stats.net_rx_mb.toFixed(1) : '0'} Mo</div></div></div>`;
 } else {
 el.innerHTML = `
 <div style="font-size:13px;font-weight:600;margin-bottom:8px;"> Docker</div><div style="color:var(--text-muted);font-size:12px;">${Lang.t('sv.dash.docker_offline')}</div>`;
 }
 } catch (e) {
 el.innerHTML = `
 <div style="font-size:13px;font-weight:600;margin-bottom:8px;"> Docker</div><div style="color:var(--text-muted);font-size:12px;">${Lang.t('sv.dash.docker_offline')}</div>`;
 }
 },

 async _resolveLatestVersion() {
 const id = this.serverId;
 try {
 // Try to get version from server logs or properties
 const r = await Auth.apiCall(`/api/servers/${id}/logs?tail=50`);
 if (r && r.ok) {
 const data = await r.json();
 if (id !== this.serverId) return; // journal d'un autre serveur
 const logs = data.logs || '';
 // Look for version pattern in Minecraft logs: "Starting minecraft server version X.Y.Z"
 const match = logs.match(/version\s+(\d+\.\d+(?:\.\d+)?)/i);
 if (match) {
 this._resolvedVersion = match[1];
 // Update the version display
 const verEl = document.querySelector('[data-version-display]');
 if (verEl) verEl.textContent = `${this.serverData?.server_type || 'VANILLA'} · v${this._resolvedVersion}`;
 return;
 }
 }
 } catch(e) { /* silent */ }
 },

 async _refreshDashLogs() {
 const el = document.getElementById('sv-dash-logs');
 const timeEl = document.getElementById('sv-dash-logs-time');
 if (!el) return;
 
 try {
 const r = await Auth.apiCall(`/api/servers/${this.serverId}/logs?tail=15`);
 if (!r || !r.ok) {
 el.textContent = Lang.t('sv.dash.docker_offline');
 el.style.color = 'var(--text-muted)';
 return;
 }
 const data = await r.json();
 const logs = data.logs || '';
 
 if (!logs.trim()) {
 el.textContent = Lang.t('sv.dash.docker_offline');
 el.style.color = 'var(--text-muted)';
 return;
 }
 
 // Color-code each line
 el.innerHTML = '';
 logs.split('\n').forEach(line => {
 if (!line.trim()) return;
 const span = document.createElement('span');
 const t = line.toLowerCase();
 let color = '#c9d1d9';
 if (t.includes('error') || t.includes('exception') || t.includes('severe')) color = 'var(--danger)';
 else if (t.includes('warn')) color = 'var(--warning)';
 else if (t.includes('joined') || t.includes('logged in')) color = 'var(--accent)';
 else if (t.includes('starting') || t.includes('done (') || t.includes('preparing')) color = 'var(--violet)';
 else if (t.includes('info')) color = '#8b949e';
 span.style.color = color;
 span.textContent = line + '\n';
 el.appendChild(span);
 });
 el.scrollTop = el.scrollHeight;
 
 if (timeEl) timeEl.textContent = new Date().toLocaleTimeString(Lang.t('common.locale') || 'fr-FR');
 } catch (e) {
 el.textContent = Lang.t('sv.dash.docker_offline');
 el.style.color = 'var(--text-muted)';
 }
 },

 // --- Notifications Discord ---
 _notificationsTab() {
 setTimeout(() => this._loadNotifSettings(), 50);
 return `
 <h2>${Lang.t('sv.notif.title')}</h2><p style="color:var(--text-muted);font-size:13px;margin-bottom:16px;">${Lang.t('sv.notif.desc')}</p><div id="sv-notif-form"><p style="color:var(--text-muted)">${Lang.t('common.loading')}</p></div>`;
 },

 _notifForm(s) {
 const coche = oui => (oui ? 'checked' : '');
 return `
 <div style="background:var(--bg-elev-1);padding:20px;border-radius:10px;margin-bottom:16px;"><div style="font-weight:600;margin-bottom:12px;">${Lang.t('sv.notif.webhook')}</div><div style="display:flex;gap:8px;align-items:center;"><input id="sv-notif-webhook" class="form-input" value="${esc(s.discord_webhook_url || '')}" placeholder="https://discord.com/api/webhooks/..." style="flex:1;font-family:monospace;font-size:12px;" /></div><div style="font-size:11px;color:var(--text-muted);margin-top:6px;">
 ${Lang.t('sv.notif.webhook_hint')}
 </div></div><div style="background:var(--bg-elev-1);padding:20px;border-radius:10px;margin-bottom:16px;"><div style="font-weight:600;margin-bottom:12px;">${Lang.t('sv.notif.events')}</div><div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;"><label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;"><input type="checkbox" id="sv-notif-start" ${coche(s.notify_server_start !== false)} /> ${Lang.t('sv.notif.start')}
 </label><label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;"><input type="checkbox" id="sv-notif-stop" ${coche(s.notify_server_stop !== false)} /> ${Lang.t('sv.notif.stop')}
 </label><label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;"><input type="checkbox" id="sv-notif-crash" ${coche(s.notify_server_crash !== false)} /> ${Lang.t('sv.notif.crash')}
 </label><label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;"><input type="checkbox" id="sv-notif-backup" ${coche(s.notify_backup_created !== false)} /> ${Lang.t('sv.notif.backup')}
 </label><label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;"><input type="checkbox" id="sv-notif-join" ${coche(s.notify_player_join === true)} /> ${Lang.t('sv.notif.join')}
 </label><label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;"><input type="checkbox" id="sv-notif-leave" ${coche(s.notify_player_leave === true)} /> ${Lang.t('sv.notif.leave')}
 </label></div></div><div style="display:flex;gap:8px;align-items:center;"><button class="btn btn-primary" onclick="ServerView._saveNotifSettings()">${Lang.t('sv.notif.save')}</button><button class="btn btn-secondary" onclick="ServerView._testNotif()">${Lang.t('sv.notif.test')}</button><span id="sv-notif-msg" style="font-size:12px;"></span></div>`;
 },

 /** Le formulaire n'apparaît qu'une fois les réglages lus : l'enregistrer avant les effacerait. */
 async _loadNotifSettings() {
 const el = document.getElementById('sv-notif-form');
 if (!el) return;
 const r = await Auth.apiCall('/api/notifications/settings');
 el.innerHTML = r && r.ok ? this._notifForm(await r.json()) : await Auth.echec(r, 'ServerView._loadNotifSettings()');
 },

 async _saveNotifSettings() {
 const msg = document.getElementById('sv-notif-msg'), coche = id => document.getElementById(id).checked;
 const body = {
 discord_webhook_url: document.getElementById('sv-notif-webhook').value,
 notify_server_start: coche('sv-notif-start'),
 notify_server_stop: coche('sv-notif-stop'),
 notify_server_crash: coche('sv-notif-crash'),
 notify_backup_created: coche('sv-notif-backup'),
 notify_player_join: coche('sv-notif-join'),
 notify_player_leave: coche('sv-notif-leave'),
 };

 const r = await Auth.apiCall('/api/notifications/settings', {
 method: 'PUT', body: JSON.stringify(body)
 });

 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('sv.notif.saved'); }
 } else {
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = await Auth.motif(r); }
 }
 },

 async _testNotif() {
 const msg = document.getElementById('sv-notif-msg');
 if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.notif.testing'); }

 const r = await Auth.apiCall('/api/notifications/test', { method: 'POST' });
 if (r && r.ok) {
 if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('sv.notif.tested'); }
 } else {
 const err = r ? await r.json().catch(()=>({})) : {};
 if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
 }
 },
};
