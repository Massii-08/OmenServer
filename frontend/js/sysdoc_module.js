/**
 * SysDocModule — Diagnostic Bot intégré dans OmenServer.
 *
 * Affiche les métriques temps réel d'un agent Windows/macOS connecté via
 * WebSocket /ws/sysdoc/viewer/{username}. Reprend le design du dashboard
 * standalone (bot problème) mais branché sur l'auth OmenServer (JWT user).
 *
 * Sections :
 *   - Indice de souffrance + RAM globale + RAM fantôme (3 stat-cards Bento)
 *   - Décomposition mémoire (Σ RSS + delta fantôme)
 *   - Trousse de premiers soins (3 tiers : safe/moderate/risky)
 *   - Processus groupés par app (collapsible, RAM cumulée par groupe)
 *   - Journal d'activité (events feed)
 *
 * Protocol :
 *   - msg.type = "metrics"          → render RAM + suffering + processes
 *   - msg.type = "agent_status"     → online/offline indicator
 *   - msg.type = "actions_catalog"  → renderActionsCatalog (la trousse)
 *   - msg.type = "action_result"    → log dans le journal
 *   - msg.type = "command_result"   → log dans le journal
 */

const SysDocModule = {
    _socket: null,
    _reconnectTimer: null,
    _echap: null,               // écouteur « Échap » de la fenêtre de confirmation
    _clic: false,               // la prochaine réponse de commande répond à un clic (sinon : demande automatique)
    _openGroups: new Set(),
    _username: null,
    // États reçus de l'agent (séparés volontairement) :
    //   _agentOnline = WS agent connecté au hub ? (info viewer ← hub)
    //   _monitoringActive = la boucle metrics 5s tourne-t-elle côté agent ?
    //                       (info viewer ← agent via msg `agent_state`)
    // État par machine — un user peut avoir N machines (Mac + Windows + ...).
    // _machines[id] = { agentOnline, monitoringActive }
    _machines: {},
    _selectedMachine: null,
    // Config récupérée depuis /api/sysdoc/me (username, hub_url, is_admin)
    _config: null,
    _showInstallPanel: false,
    // Panneau d'install. Le panneau est re-rendu à chaque évènement WS : ce qui est
    // saisi et le jeton (montré une seule fois par le serveur) vivent donc ici.
    // created = { token, username, machine } ; tokens = null tant que non chargés
    _install: { os: null, machine: '', username: '', created: null, tokens: null, erreur: '', busy: false },
    // Résultat de la dernière exécution par action_id (pour afficher
    // "Dernière exécution : ..." sous le bouton et éviter le doute UX
    // "j'ai cliqué, mais l'option est toujours là").
    _lastResults: {},

    async render(container) {
        const user = Auth.getUser();
        if (!user) {
            container.innerHTML = '<p style="padding:40px;color:var(--text-muted);">Session expirée — reconnecte-toi.</p>';
            return;
        }
        this._username = user.username;
        const t = (k) => (typeof Lang !== 'undefined' ? Lang.t(k) : k);

        container.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">
                <div>
                    <h1 style="margin:0;">${t('sysdoc.title') || 'Diagnostic système'}</h1>
                    <p style="color:var(--text-muted);font-size:13px;margin-top:4px;">
                        ${t('sysdoc.subtitle') || "RAM, processus, indice de souffrance — agent local"}
                        · <span class="mono" id="sysdoc-username">${this._escape(this._username)}</span>
                    </p>
                </div>
                <div style="display:flex;gap:8px;align-items:center;">
                    <span id="sysdoc-conn" class="conn-pill">${t('sysdoc.connecting') || 'Connexion…'}</span>
                    <button class="btn btn-secondary" onclick="App.navigateTo('hub')">${t('common.back_hub') || 'Retour'}</button>
                </div>
            </div>

            <!-- Sélecteur de machines (visible quand >1 machine connectée) -->
            <div id="sysdoc-machine-selector" class="sysdoc-machine-selector" style="display:none;"></div>

            <!-- Overlay "Démarrer le monitoring" — visible quand l'agent est idle -->
            <div id="sysdoc-start-overlay" class="sysdoc-start-overlay" style="display:none;">
                <div class="sysdoc-start-card">
                    <div class="sysdoc-start-icon">▶</div>
                    <h2 class="sysdoc-start-title">${t('sysdoc.start_title') || 'Monitoring en pause'}</h2>
                    <p class="sysdoc-start-desc">
                        ${t('sysdoc.start_desc') || "L'agent est connecté mais n'envoie pas de données pour économiser CPU/réseau. Clique pour activer le monitoring temps réel."}
                    </p>
                    <button id="sysdoc-start-btn" class="btn success" style="font-size:14px;padding:10px 24px;">
                        ▶ ${t('sysdoc.start_btn') || 'Démarrer le monitoring'}
                    </button>
                    <p class="sysdoc-start-hint">
                        ${t('sysdoc.start_hint') || "Le monitoring s'arrête automatiquement quand tu quittes cet onglet."}
                    </p>
                </div>
            </div>

            <!-- Vue d'ensemble — 4 cartes Bento -->
            <div class="bento-overview" id="sysdoc-overview">
                <div class="stat-card big">
                    <div class="label">${t('sysdoc.suffering_index') || 'Indice de souffrance'}</div>
                    <div class="suffering">
                        <span id="sysdoc-suffering-val" class="suffering-value">0</span>
                        <span class="suffering-scale">/ 100</span>
                    </div>
                    <div id="sysdoc-suffering-bar" class="suffering-bar"><span></span></div>
                    <span class="hint">0–39 ${t('sysdoc.healthy') || 'sain'} · 40–69 ${t('sysdoc.warn') || 'attention'} · 70+ ${t('sysdoc.critical') || 'critique'}</span>
                </div>
                <div class="stat-card">
                    <div class="label">${t('sysdoc.ram_global') || 'RAM globale'}</div>
                    <div class="value"><span id="sysdoc-ram-pct">—</span><span class="unit">%</span></div>
                    <div class="hint mono"><span id="sysdoc-ram-used">—</span> / <span id="sysdoc-ram-total">—</span></div>
                </div>
                <div class="stat-card">
                    <div class="label">${t('sysdoc.ram_phantom') || 'RAM fantôme'}</div>
                    <div class="value mono" id="sysdoc-ram-phantom">—</div>
                    <div class="hint">${t('sysdoc.phantom_hint') || 'Kernel / non-paged pool / drivers'}</div>
                </div>
            </div>

            <!-- Décomposition mémoire -->
            <div class="card" style="margin-top:20px;">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">
                    <h2 style="margin:0;font-size:14px;font-weight:600;">${t('sysdoc.memory_breakdown') || 'Décomposition mémoire'}</h2>
                    <span class="mono" style="color:var(--text-dim);font-size:12px;">${t('sysdoc.last_update') || 'dernière mesure'} <span id="sysdoc-last-update">—</span></span>
                </div>
                <div class="bento-overview" style="grid-template-columns:1fr 1fr;">
                    <div class="stat-card">
                        <div class="label">${t('sysdoc.sum_rss') || 'Σ processus actifs (RSS)'}</div>
                        <div class="value mono" id="sysdoc-ram-process">—</div>
                        <div class="hint">${t('sysdoc.sum_rss_hint') || 'Somme du Resident Set Size'}</div>
                    </div>
                    <div class="stat-card">
                        <div class="label">${t('sysdoc.phantom_diff') || 'Différence (fantôme)'}</div>
                        <div class="value mono" id="sysdoc-ram-phantom-2">—</div>
                        <div class="hint warn">${t('sysdoc.phantom_warn') || 'RAM utilisée mais non attribuée à un processus userland'}</div>
                    </div>
                </div>
            </div>

            <!-- Trousse de premiers soins (3 tiers) -->
            <div class="card" style="margin-top:20px;">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">
                    <h2 style="margin:0;font-size:14px;font-weight:600;">${t('sysdoc.kit_title') || 'Trousse de premiers soins'}</h2>
                    <span style="color:var(--text-muted);font-size:12px;">${t('sysdoc.kit_subtitle') || '3 niveaux de risque · safe = auto · moderate = confirmation · risky = instructions'}</span>
                </div>
                <div class="kit-grid">
                    <div class="kit-col safe">
                        <div class="kit-col-header">
                            <span class="kit-col-title">🟢 ${t('sysdoc.tier_safe') || 'Safe — auto'}</span>
                            <span class="kit-col-sub">${t('sysdoc.tier_safe_hint') || 'exécuté direct'}</span>
                        </div>
                        <div id="sysdoc-kit-safe" class="kit-empty">${t('common.loading') || 'Chargement…'}</div>
                    </div>
                    <div class="kit-col moderate">
                        <div class="kit-col-header">
                            <span class="kit-col-title">🟡 ${t('sysdoc.tier_moderate') || 'Modéré — confirmer'}</span>
                            <span class="kit-col-sub">${t('sysdoc.tier_moderate_hint') || 'interrompt une session'}</span>
                        </div>
                        <div id="sysdoc-kit-moderate" class="kit-empty">${t('common.loading') || 'Chargement…'}</div>
                    </div>
                    <div class="kit-col risky">
                        <div class="kit-col-header">
                            <span class="kit-col-title">🔴 ${t('sysdoc.tier_risky') || 'Risqué — instructions'}</span>
                            <span class="kit-col-sub">${t('sysdoc.tier_risky_hint') || "agent n'exécute pas"}</span>
                        </div>
                        <div id="sysdoc-kit-risky" class="kit-empty">${t('common.loading') || 'Chargement…'}</div>
                    </div>
                </div>
            </div>

            <!-- Processus suspensibles groupés -->
            <div class="card" style="margin-top:20px;">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">
                    <h2 style="margin:0;font-size:14px;font-weight:600;">
                        ${t('sysdoc.procs_title') || 'Processus suspensibles'}
                        <span class="badge mono" id="sysdoc-proc-count">0</span>
                        <span class="badge mono" id="sysdoc-group-count">0 groupes</span>
                    </h2>
                    <span style="color:var(--text-muted);font-size:12px;">${t('sysdoc.procs_subtitle') || "Groupés par app — click sur l'en-tête pour déplier"}</span>
                </div>
                <div class="proc-list-wrap">
                    <table class="proc-table">
                        <thead>
                            <tr>
                                <th style="width:80px;">PID</th>
                                <th>${t('sysdoc.col_app_proc') || 'Application / Processus'}</th>
                                <th style="width:90px;text-align:right;">RAM</th>
                                <th style="width:110px;">${t('sysdoc.col_status') || 'Statut'}</th>
                                <th style="width:160px;text-align:right;padding-right:12px;">${t('sysdoc.col_action') || 'Action'}</th>
                            </tr>
                        </thead>
                        <tbody id="sysdoc-proc-tbody">
                            <tr class="empty-row"><td colspan="5">${t('sysdoc.waiting_agent') || "En attente de l'agent…"}</td></tr>
                        </tbody>
                    </table>
                </div>
            </div>

            <!-- Modal Bento (réutilisable pour confirmations moderate / bulk suspend) -->
            <div id="sysdoc-modal-backdrop" class="modal-backdrop" role="dialog" aria-modal="true">
                <div class="modal">
                    <div class="modal-header">
                        <span class="badge warn">${t('sysdoc.confirmation_required') || 'Confirmation requise'}</span>
                    </div>
                    <h3 id="sysdoc-modal-title" class="modal-title">—</h3>
                    <div id="sysdoc-modal-body" class="modal-body">—</div>
                    <div class="modal-actions">
                        <button id="sysdoc-modal-cancel" class="btn">${t('common.cancel') || 'Annuler'}</button>
                        <button id="sysdoc-modal-confirm" class="btn warn">${t('common.confirm') || 'Confirmer'}</button>
                    </div>
                </div>
            </div>

            <!-- Journal -->
            <div class="card" style="margin-top:20px;">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
                    <h2 style="margin:0;font-size:14px;font-weight:600;">${t('sysdoc.journal') || 'Journal'}</h2>
                    <span style="color:var(--text-muted);font-size:12px;">${t('sysdoc.journal_sub') || 'Connexions, commandes, résultats agent'}</span>
                </div>
                <div id="sysdoc-events" class="events-feed"></div>
            </div>
        `;

        this._bindModal();
        this._bindStartButton();
        // Réhydrate les machines connues depuis localStorage AVANT de connecter
        // → la barre s'affiche avec les machines précédemment vues (offline par défaut),
        // puis les agent_status:online updateront leur état réel
        this._loadKnownMachines();
        this._renderMachineSelector();
        this._refreshOverlay();
        this._fetchConfig();
        this._connect();
    },

    async _fetchConfig() {
        try {
            const r = await Auth.apiCall('/api/sysdoc/me');
            if (r && r.ok) {
                this._config = await r.json();
                this._refreshOverlay();
                this._loadTokens();
            }
        } catch (e) {
            console.warn('[sysdoc] fetch /api/sysdoc/me failed', e);
        }
    },

    _persistKey() {
        return `sysdoc.machines.${this._username || ''}`;
    },

    _loadKnownMachines() {
        try {
            const raw = localStorage.getItem(this._persistKey());
            if (!raw) return;
            const ids = JSON.parse(raw);
            if (!Array.isArray(ids)) return;
            ids.forEach(id => {
                if (!this._machines[id]) {
                    // Réhydrate offline par défaut — l'agent_status:online des machines
                    // actuellement connectées sera reçu juste après et corrigera.
                    this._machines[id] = { agentOnline: false, monitoringActive: false };
                }
            });
        } catch (e) {
            console.warn('[sysdoc] loadKnownMachines failed', e);
        }
    },

    _persistKnownMachines() {
        try {
            const ids = Object.keys(this._machines);
            localStorage.setItem(this._persistKey(), JSON.stringify(ids));
        } catch (e) {
            // localStorage full ou disabled — pas grave
        }
    },

    _forgetMachine(id) {
        if (!this._machines[id]) return;
        delete this._machines[id];
        this._persistKnownMachines();
        if (this._selectedMachine === id) {
            const remaining = Object.keys(this._machines);
            this._selectedMachine = remaining[0] || null;
        }
        this._renderMachineSelector();
        this._refreshOverlay();
        if (typeof Toast !== 'undefined') Toast.info(`Machine '${id}' oubliée`);
    },

    // ---------- Install panel (OS-aware copy/paste commands) ----------
    _detectOS() {
        const ua = (navigator.userAgent || '').toLowerCase();
        if (ua.includes('mac')) return 'macos';
        if (ua.includes('windows') || ua.includes('win32') || ua.includes('win64')) return 'windows';
        if (ua.includes('linux')) return 'linux';
        return 'unknown';
    },

    _renderInstallHTML() {
        const os = this._install.os || this._detectOS();
        const ctx = this._installContext();
        const hasMachines = Object.keys(this._machines).length > 0;

        const headline = hasMachines
            ? "Ajouter un nouveau PC à ton diagnostic"
            : "Aucun agent connecté pour ton compte";
        const intro = hasMachines
            ? `Tu as déjà <strong>${Object.keys(this._machines).length}</strong> machine(s) connectée(s). Pour ajouter ce PC ou un autre, suis les étapes pour l'OS choisi.`
            : `Pour voir les diagnostics, installe l'agent sur le PC que tu veux superviser. Suis les étapes pour ton OS — c'est ~2 minutes.`;

        const closeBtn = hasMachines
            ? `<button class="btn" style="position:absolute;top:12px;right:12px;" onclick="SysDocModule._closeInstallPanel()">Fermer</button>`
            : '';

        return `
            ${closeBtn}
            <div class="install-header">
                <h2 class="install-title">📦 ${headline}</h2>
                <p class="install-intro">${intro}</p>
            </div>

            ${ctx.isAdmin ? this._renderTokenForm() : `<p class="install-note">${esc(Lang.t('sysdoc.token_ask_admin'))}</p>`}

            ${ctx.isAdmin && !ctx.token ? '' : `
            <div class="install-tabs">
                <button class="install-tab ${os === 'macos' ? 'active' : ''}" data-os="macos">🍎 macOS</button>
                <button class="install-tab ${os === 'windows' ? 'active' : ''}" data-os="windows">🪟 Windows</button>
                <button class="install-tab ${os === 'linux' ? 'active' : ''}" data-os="linux">🐧 Linux</button>
            </div>

            <div class="install-content">
                ${this._renderInstallContent(os, ctx)}
            </div>`}

            ${ctx.isAdmin ? this._renderTokenList() : ''}
        `;
    },

    _installContext() {
        const created = this._install.created;
        return {
            isAdmin: !!(this._config && this._config.is_admin),
            username: created ? created.username : ((this._config && this._config.username) || this._username),
            machine: created ? created.machine : '',
            token: created ? created.token : '',
            // Adresse vue du navigateur : derrière le tunnel, le serveur ignore qu'il est en https.
            hubUrl: location.origin.replace(/^http/, 'ws') + '/ws/sysdoc',
        };
    },

    // ---------- Jetons de machine (admin) ----------
    /** Même règle que l'agent : lettres sans accent, chiffres, - et _. */
    _cleanMachine(name) {
        return String(name || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 128);
    },

    _renderTokenForm() {
        const st = this._install;
        const t = (k) => esc(Lang.t('sysdoc.' + k));
        const created = st.created ? `
            <div class="install-note" role="status">
                <strong>${t('token_created')} ${esc(st.created.machine)}</strong><br>
                ${t('token_once')}
            </div>` : '';
        const names = [...new Set([
            ...Object.keys(this._machines),
            ...(st.tokens || []).map(x => x.machine),
        ])].sort();
        return `
            <div class="install-token-form">
                <label for="sysdoc-token-machine">${t('token_machine')}</label>
                <input id="sysdoc-token-machine" class="form-input" list="sysdoc-token-machines" maxlength="128"
                       autocomplete="off" spellcheck="false" placeholder="PC-Salon" value="${esc(st.machine)}">
                <datalist id="sysdoc-token-machines">${names.map(n => `<option value="${esc(n)}"></option>`).join('')}</datalist>
                <label for="sysdoc-token-username">${t('token_username')}</label>
                <input id="sysdoc-token-username" class="form-input" autocomplete="off" spellcheck="false"
                       placeholder="${esc(this._config.username)}" value="${esc(st.username)}">
                <button id="sysdoc-token-create" class="btn btn-primary" ${st.busy ? 'disabled' : ''}>${t('token_create')}</button>
                <p class="install-hint">${t('token_existing_hint')}</p>
            </div>
            ${created}
        `;
    },

    _renderTokenList() {
        const t = (k) => esc(Lang.t('sysdoc.' + k));
        const tokens = this._install.tokens;
        const when = (iso) => iso ? esc(new Date(iso).toLocaleString()) : t('token_never');
        const rows = (tokens || []).map(x => `
            <li class="install-token-row">
                <span><strong>${esc(x.machine)}</strong> · ${esc(x.username)}
                    ${x.online ? `<span class="badge online">${t('token_online')}</span>` : ''}<br>
                    <small>${t('token_last_used')} ${when(x.last_used_at)}</small></span>
                <button class="btn btn-sm btn-danger sysdoc-token-revoke" data-id="${esc(x.id)}" data-machine="${esc(x.machine)}">${t('token_revoke')}</button>
            </li>`).join('');
        return `
            <details class="install-advanced" open>
                <summary>${t('token_list')}</summary>
                ${this._install.erreur || ''}
                ${tokens && !tokens.length ? `<p>${t('token_none')}</p>` : `<ul class="install-token-list">${rows}</ul>`}
            </details>
        `;
    },

    async _loadTokens() {
        if (!(this._config && this._config.is_admin)) return;
        const r = await Auth.apiCall('/api/sysdoc/agent-tokens');
        const lu = !!(r && r.ok);
        if (lu) this._install.tokens = (await r.json()).tokens;
        this._install.erreur = lu ? '' : await Auth.echec(r, 'SysDocModule._loadTokens()');
        this._refreshOverlay();
    },

    async _createToken() {
        const st = this._install;
        const machine = this._cleanMachine(st.machine);
        const username = st.username.trim() || this._config.username;
        if (!machine) { Toast.error(Lang.t('sysdoc.token_machine_missing')); return; }
        const exists = (st.tokens || []).some(x => x.machine === machine && x.username === username);
        if (exists && !confirm(`${machine} : ${Lang.t('sysdoc.token_replace_confirm')}`)) return;
        st.busy = true;
        this._refreshOverlay();
        try {
            const r = await Auth.apiCall('/api/sysdoc/agent-tokens', {
                method: 'POST',
                body: JSON.stringify({ machine, username }),
            });
            const data = r ? await r.json() : {};
            if (r && r.ok) {
                st.created = { token: data.token, username: data.username, machine: data.machine };
                st.machine = data.machine;
            } else {
                Toast.error(typeof data.detail === 'string' ? data.detail : Lang.t('common.error'));
            }
        } catch (e) {
            Toast.error(Lang.t('common.error'));
        }
        st.busy = false;
        this._refreshOverlay();
        this._loadTokens();
    },

    async _revokeToken(id, machine) {
        if (!confirm(`${machine} : ${Lang.t('sysdoc.token_revoke_confirm')}`)) return;
        const r = await Auth.apiCall(`/api/sysdoc/agent-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (r && r.ok) Toast.success(Lang.t('sysdoc.token_revoked'));
        else Toast.error(await Auth.motif(r));
        this._loadTokens();
    },

    /** Les 4 réponses attendues par configure.py, dans l'ordre des questions. */
    _installPrompts(ctx) {
        const t = (k) => esc(Lang.t('sysdoc.' + k));
        const value = (v) => `<code class="copyable" data-copy="${esc(v)}">${esc(v)}</code> <button class="install-copy-btn" data-copy="${esc(v)}">${t('copy')}</button>`;
        const asked = `<em>${t('token_from_admin')}</em>`;
        return `
            ${t('prompts_intro')}
            <ul class="install-prompts">
                <li><strong>Username OmenServer :</strong> ${value(ctx.username)}</li>
                <li><strong>${t('prompt_hub')}</strong> ${value(ctx.hubUrl)}</li>
                <li><strong>${t('prompt_machine')}</strong> ${ctx.machine ? value(ctx.machine) : asked}</li>
                <li><strong>${t('prompt_token')}</strong> ${ctx.token ? value(ctx.token) : asked}
                    <div class="install-note">${t('token_paste_note')}</div></li>
            </ul>
        `;
    },

    _renderInstallContent(os, ctx) {
        if (os === 'macos') return this._installMacOS(ctx);
        if (os === 'windows') return this._installWindows(ctx);
        if (os === 'linux') return this._installLinux(ctx);
        return `<p>OS non détecté. Voir <code>tools/diagnostic_agent/README.md</code> du repo.</p>`;
    },

    _installMacOS(ctx) {
        const cd = `cd "/Users/$(whoami)/omenserver-diagnostic-agent"`;
        const clone = `git clone https://github.com/Massii-08/OmenServer.git "/Users/$(whoami)/omenserver-diagnostic-agent-repo" && mkdir -p "/Users/$(whoami)/omenserver-diagnostic-agent" && cp -R "/Users/$(whoami)/omenserver-diagnostic-agent-repo/tools/diagnostic_agent/"* "/Users/$(whoami)/omenserver-diagnostic-agent/"`;
        const setup = `cd "/Users/$(whoami)/omenserver-diagnostic-agent" && ./setup_macos.sh`;
        // Tout-en-un (single block) — l'utilisateur n'aura qu'à taper le mot de passe macOS et coller les 3 réponses au prompt
        const allInOne = `# === Diagnostic Agent macOS — install one-shot ===
git clone https://github.com/Massii-08/OmenServer.git /tmp/omenserver-clone 2>/dev/null || (cd /tmp/omenserver-clone && git pull)
mkdir -p ~/omenserver-diagnostic-agent
cp -R /tmp/omenserver-clone/tools/diagnostic_agent/. ~/omenserver-diagnostic-agent/
cd ~/omenserver-diagnostic-agent
chmod +x setup_macos.sh
./setup_macos.sh`;

        return `
            <ol class="install-steps">
                <li>
                    <strong>Ouvrir Terminal</strong> (Cmd+Espace, taper <code>Terminal</code>)
                </li>
                <li>
                    <strong>Copier-coller ce bloc</strong> et appuyer Entrée :
                    ${this._codeBlock(allInOne, 'install-macos-all')}
                </li>
                <li>
                    ${this._installPrompts(ctx)}
                </li>
                <li>
                    Fini ! L'agent s'installe comme <strong>LaunchAgent</strong> (auto-start au login). Cette page va se mettre à jour dans quelques secondes.
                </li>
            </ol>
            <details class="install-advanced">
                <summary>Commandes utiles ensuite</summary>
                ${this._codeBlock(`./setup_macos.sh status   # voir si l'agent tourne
./setup_macos.sh logs     # tail des logs en live
./setup_macos.sh stop     # arrêter
./setup_macos.sh restart  # bounce
./setup_macos.sh uninstall  # désinstaller`, 'install-macos-tips')}
            </details>
        `;
    },

    _installWindows(ctx) {
        // Bloc tout-en-un PowerShell (le shell par défaut sur Windows moderne).
        // - `cd ~` va dans %USERPROFILE% (= C:\Users\<toi>) où on a les droits d'écrire
        //   (par défaut PowerShell ouvre dans C:\Windows\system32 où le clone échoue)
        // - `.\setup_windows.bat` : le préfixe `.\` est OBLIGATOIRE en PowerShell pour
        //   exécuter un fichier du dossier courant (anti-PATH-hijacking)
        const cmdClone = `# === Diagnostic Agent Windows (PowerShell) ===
# Aller dans ton dossier utilisateur (writable, contrairement à system32)
cd ~

# Cloner le repo (ou le mettre à jour s'il est déjà là)
git clone https://github.com/Massii-08/OmenServer.git
git -C OmenServer pull

# Aller dans le dossier de l'agent et lancer le setup
cd OmenServer\\tools\\diagnostic_agent
.\\setup_windows.bat`;
        const cmdRun = `.\\run.bat`;

        return `
            <ol class="install-steps">
                <li>
                    Avoir <strong>Python 3.9+</strong> installé (<a href="https://www.python.org/downloads/" target="_blank">python.org</a>, coche bien "Add Python to PATH")
                </li>
                <li>
                    Avoir <strong>git</strong> installé (<a href="https://git-scm.com/download/win" target="_blank">git-scm.com</a>)
                </li>
                <li>
                    Ouvrir <strong>PowerShell</strong> (touche Windows → tape "powershell" → Entrée), puis copier-coller ce bloc :
                    ${this._codeBlock(cmdClone, 'install-win-clone')}
                    <div class="install-note">
                        ⚠ Le préfixe <code>.\\</code> devant <code>setup_windows.bat</code> est <strong>obligatoire en PowerShell</strong> — sans ça, tu auras une erreur <em>"n'est pas reconnu comme nom d'applet"</em>. C'est une protection contre le PATH hijacking, pas un bug.
                    </div>
                </li>
                <li>
                    ${this._installPrompts(ctx)}
                </li>
                <li>
                    Lancer l'agent (toujours en PowerShell, dans le même dossier) :
                    ${this._codeBlock(cmdRun, 'install-win-run')}
                    <div class="install-note">
                        Garde la fenêtre PowerShell <strong>ouverte</strong> tant que tu veux que l'agent tourne. Sinon il s'arrête. Pour qu'il survive après fermeture (auto-start au boot), voir la section "Installation en service" ci-dessous.
                    </div>
                </li>
            </ol>
            <details class="install-advanced" open>
                <summary>🚀 Auto-start au login Windows (testé en prod)</summary>
                <p><strong>Recommandé : Tâche planifiée Windows + pythonw.exe.</strong> Native, fiable, survit aux fermetures de PowerShell et aux reboots.</p>
                <p>Ouvre PowerShell <strong>en admin</strong> (touche Win → "powershell" → clic-droit → "Exécuter en tant qu'administrateur"), puis colle ce bloc :</p>
                ${this._codeBlock(`# Crée une tâche planifiée qui démarre l'agent à chaque login Windows.
# IMPORTANT : on utilise pythonw.exe (sans console) — sinon Windows tue le
# process quand tu fermes PowerShell (STATUS_CONTROL_C_EXIT / 0xC000013A).

$agentDir   = "$HOME\\OmenServer\\tools\\diagnostic_agent"
$pythonwExe = "$agentDir\\venv\\Scripts\\pythonw.exe"
$mainPy     = "$agentDir\\main.py"

$action    = New-ScheduledTaskAction -Execute $pythonwExe -Argument "\`"$mainPy\`"" -WorkingDirectory $agentDir
$trigger   = New-ScheduledTaskTrigger -AtLogOn
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive

Register-ScheduledTask -TaskName "OmenDiagnosticAgent" -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "OmenServer Diagnostic Bot"

# Démarrer immédiatement (sans attendre le prochain login)
Start-ScheduledTask -TaskName "OmenDiagnosticAgent"`, 'install-win-task')}
                <div class="install-note">
                    ⚠ <strong>pythonw.exe</strong> (avec le <code>w</code>) est <strong>obligatoire</strong> au lieu de <code>python.exe</code>. Sinon Windows attache une console au process, et quand tu fermes la PowerShell où tu as lancé la tâche, ça envoie un <code>CTRL_CLOSE_EVENT</code> qui kill l'agent. Avec <code>pythonw.exe</code> : pas de console, pas de signal, pas de kill.
                </div>
                <p style="margin-top:12px;"><strong>Gestion ensuite</strong> (n'importe quelle PowerShell, à utiliser UNE PAR UNE selon le besoin) :</p>
                <div class="install-code-block">
                    <button class="install-copy-btn" data-copy="Get-ScheduledTaskInfo -TaskName 'OmenDiagnosticAgent' | Format-List">Copier</button>
                    <pre><code># Voir l'état + dernier code de retour (0 = OK)
Get-ScheduledTaskInfo -TaskName "OmenDiagnosticAgent" | Format-List</code></pre>
                </div>
                <div class="install-code-block">
                    <button class="install-copy-btn" data-copy="Start-ScheduledTask -TaskName 'OmenDiagnosticAgent'">Copier</button>
                    <pre><code># Démarrer manuellement (si arrêtée)
Start-ScheduledTask -TaskName "OmenDiagnosticAgent"</code></pre>
                </div>
                <div class="install-code-block">
                    <button class="install-copy-btn" data-copy="Stop-ScheduledTask -TaskName 'OmenDiagnosticAgent'">Copier</button>
                    <pre><code># Arrêter temporairement (jusqu'au prochain login)
Stop-ScheduledTask -TaskName "OmenDiagnosticAgent"</code></pre>
                </div>
                <div class="install-code-block">
                    <button class="install-copy-btn" data-copy="Unregister-ScheduledTask -TaskName 'OmenDiagnosticAgent' -Confirm:$false">Copier</button>
                    <pre><code># Désinstaller complètement (à utiliser SEULE, pas en suite des autres)
Unregister-ScheduledTask -TaskName "OmenDiagnosticAgent" -Confirm:$false</code></pre>
                </div>
            </details>

            <details class="install-advanced">
                <summary>🥈 Alternative — Raccourci shell:startup (sans admin)</summary>
                <p>Si tu n'as PAS les droits admin, ou si tu préfères que ce soit visible dans Démarrage Windows :</p>
                ${this._codeBlock(`$startup  = [Environment]::GetFolderPath('Startup')
$agentDir = "$HOME\\OmenServer\\tools\\diagnostic_agent"
$shortcut = "$startup\\OmenDiagnosticAgent.lnk"

$wshell = New-Object -ComObject WScript.Shell
$lnk = $wshell.CreateShortcut($shortcut)
$lnk.TargetPath       = "$agentDir\\venv\\Scripts\\pythonw.exe"
$lnk.Arguments        = "\`"$agentDir\\main.py\`""
$lnk.WorkingDirectory = $agentDir
$lnk.WindowStyle      = 7
$lnk.Save()

Write-Host "Raccourci créé : $shortcut"`, 'install-win-startup')}
                <p>Un raccourci <code>.lnk</code> est créé dans <code>shell:startup</code>. Windows lance pythonw.exe à chaque login.</p>
                <p><strong>Désinstaller :</strong></p>
                <div class="install-code-block">
                    <button class="install-copy-btn" data-copy="Remove-Item ([Environment]::GetFolderPath('Startup') + '\\OmenDiagnosticAgent.lnk')">Copier</button>
                    <pre><code>Remove-Item ([Environment]::GetFolderPath('Startup') + "\\OmenDiagnosticAgent.lnk")</code></pre>
                </div>
            </details>

            <details class="install-advanced">
                <summary>🥉 Alternative — Service Windows via NSSM</summary>
                <p>Si nssm.cc est <strong>down</strong> (souvent le cas), utilise un package manager :</p>
                <div class="install-code-block">
                    <button class="install-copy-btn" data-copy="choco install nssm">Copier</button>
                    <pre><code># Avec Chocolatey
choco install nssm</code></pre>
                </div>
                <div class="install-code-block">
                    <button class="install-copy-btn" data-copy="scoop install nssm">Copier</button>
                    <pre><code># Avec Scoop
scoop install nssm</code></pre>
                </div>
                <ol>
                    <li>Une fois <code>nssm.exe</code> dans le PATH (ou dans le dossier <code>diagnostic_agent\\</code>)</li>
                    <li>Clic-droit sur <code>install_service.bat</code> → <strong>"Exécuter en tant qu'administrateur"</strong></li>
                </ol>
                <p>Plus lourd que la tâche planifiée, mais tourne comme vrai service Windows (indépendant du login user).</p>
            </details>

            <details class="install-advanced">
                <summary>Si tu préfères cmd.exe à PowerShell</summary>
                <p>En cmd (vieux shell Windows), le <code>.\\</code> n'est pas nécessaire :</p>
                ${this._codeBlock(`cd %USERPROFILE%
git clone https://github.com/Massii-08/OmenServer.git
cd OmenServer\\tools\\diagnostic_agent
setup_windows.bat`, 'install-win-cmd')}
                <p>Pour lancer : <code>run.bat</code> (sans <code>.\\</code>)</p>
            </details>
        `;
    },

    _installLinux(ctx) {
        const cmd = `# === Diagnostic Agent Linux — install ===
git clone https://github.com/Massii-08/OmenServer.git ~/omenserver-clone
mkdir -p ~/omenserver-diagnostic-agent
cp -R ~/omenserver-clone/tools/diagnostic_agent/. ~/omenserver-diagnostic-agent/
cd ~/omenserver-diagnostic-agent
python3 -m venv venv
./venv/bin/pip install -r requirements.txt
./venv/bin/python configure.py && ./venv/bin/python -u main.py`;

        return `
            <ol class="install-steps">
                <li>
                    Avoir Python 3.9+ et git installés (apt/yum/pacman selon ta distro)
                </li>
                <li>
                    Copier-coller ce bloc dans ton terminal :
                    ${this._codeBlock(cmd, 'install-linux')}
                </li>
                <li>
                    ${this._installPrompts(ctx)}
                </li>
                <li>
                    L'agent tourne en foreground. Pour systemd (auto-start au boot), suis le pattern du <a href="https://github.com/Massii-08/OmenServer/blob/main/tools/diagnostic_agent/README.md" target="_blank">README</a> (création de <code>omen-diagnostic.service</code>).
                </li>
            </ol>
        `;
    },

    _codeBlock(code, id) {
        const safe = this._escape(code);
        return `
            <div class="install-code-block">
                <button class="install-copy-btn" data-copy-id="${id}">Copier</button>
                <pre id="${id}"><code>${safe}</code></pre>
            </div>
        `;
    },

    _bindInstallPanel() {
        // Tabs OS
        document.querySelectorAll('.install-tab').forEach(tab => {
            tab.onclick = () => {
                document.querySelectorAll('.install-tab').forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                this._install.os = tab.dataset.os;
                document.querySelector('.install-content').innerHTML = this._renderInstallContent(tab.dataset.os, this._installContext());
                this._bindCopyButtons();
            };
        });
        const machine = document.getElementById('sysdoc-token-machine');
        const username = document.getElementById('sysdoc-token-username');
        const create = document.getElementById('sysdoc-token-create');
        if (machine) machine.oninput = () => { this._install.machine = machine.value; };
        if (username) username.oninput = () => { this._install.username = username.value; };
        if (create) create.onclick = () => this._createToken();
        document.querySelectorAll('.sysdoc-token-revoke').forEach(btn => {
            btn.onclick = () => this._revokeToken(btn.dataset.id, btn.dataset.machine);
        });
        this._bindCopyButtons();
    },

    _bindCopyButtons() {
        document.querySelectorAll('.install-copy-btn, .copyable').forEach(el => {
            el.onclick = async (e) => {
                e.stopPropagation();
                let text = el.dataset.copy;
                if (!text && el.dataset.copyId) {
                    const target = document.getElementById(el.dataset.copyId);
                    text = target ? target.textContent : '';
                }
                if (!text) return;
                try {
                    await navigator.clipboard.writeText(text);
                    const orig = el.textContent;
                    el.textContent = '✓ Copié';
                    setTimeout(() => { el.textContent = orig; }, 1500);
                    if (typeof Toast !== 'undefined') Toast.success('Copié dans le presse-papier');
                } catch (err) {
                    if (typeof Toast !== 'undefined') Toast.error('Copie échouée — copie manuellement');
                }
            };
        });
    },

    _openInstallPanel() {
        this._showInstallPanel = true;
        this._refreshOverlay();
        this._loadTokens();
    },

    _closeInstallPanel() {
        this._showInstallPanel = false;
        this._install.created = null;
        this._refreshOverlay();
    },

    _bindStartButton() {
        const btn = document.getElementById('sysdoc-start-btn');
        if (!btn) return;
        btn.onclick = () => {
            const machineId = this._selectedMachine;
            const state = machineId ? this._machines[machineId] : null;
            if (!state || !state.agentOnline) {
                this._logEvent('err', "Agent pas connecté — installe-le d'abord");
                return;
            }
            this._logEvent('info', `→ START_MONITORING demandé pour ${machineId}`);
            if (this._commander({ command: 'START_MONITORING', target_machine: machineId })) {
                btn.disabled = true;
                btn.textContent = '⏳ Démarrage…';
            }
        };
    },

    _refreshOverlay() {
        const overlay = document.getElementById('sysdoc-start-overlay');
        if (!overlay) return;
        const card = overlay.querySelector('.sysdoc-start-card');
        if (!card) return;

        // État de la machine sélectionnée
        const machineId = this._selectedMachine;
        const state = machineId ? this._machines[machineId] : null;
        const agentOnline = state ? state.agentOnline : false;
        const monitoringActive = state ? state.monitoringActive : false;

        // Cas 1 : monitoring actif → overlay caché, on affiche les données
        if (monitoringActive && !this._showInstallPanel) {
            overlay.style.display = 'none';
            return;
        }

        // Cas 2 : aucune machine OU agent hors ligne OU user demande "Ajouter un PC"
        // → afficher le panneau d'install avec commandes prêtes à copier-coller
        if (!machineId || !agentOnline || this._showInstallPanel) {
            overlay.style.display = 'flex';
            // Un évènement WS peut tomber pendant la saisie : garder focus et curseur.
            const active = document.activeElement;
            const focus = active && card.contains(active) && active.tagName === 'INPUT'
                ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
            card.innerHTML = this._renderInstallHTML();
            this._bindInstallPanel();
            const input = focus && document.getElementById(focus.id);
            if (input) { input.focus(); input.setSelectionRange(focus.start, focus.end); }
            return;
        }

        // Cas 3 : agent online mais monitoring inactif → bouton Démarrer
        const t = (k) => (typeof Lang !== 'undefined' ? Lang.t(k) : k);
        overlay.style.display = 'flex';
        card.innerHTML = `
            <div class="sysdoc-start-icon">▶</div>
            <h2 class="sysdoc-start-title">${t('sysdoc.start_title') || 'Monitoring en pause'}</h2>
            <p class="sysdoc-start-desc">
                ${t('sysdoc.start_desc') || "L'agent est connecté mais n'envoie pas de données pour économiser CPU/réseau. Clique pour activer le monitoring temps réel."}
            </p>
            <button id="sysdoc-start-btn" class="btn success" style="font-size:14px;padding:10px 24px;">
                ▶ ${t('sysdoc.start_btn') || 'Démarrer le monitoring'}
            </button>
            <p class="sysdoc-start-hint">
                ${t('sysdoc.start_hint') || "Le monitoring s'arrête automatiquement quand tu quittes cet onglet."}
            </p>
        `;
        // Re-bind le bouton (innerHTML a recréé le bouton)
        this._bindStartButton();
    },

    unload() {
        // Stop le monitoring de TOUTES les machines actives avant de fermer
        if (this._socket && this._socket.readyState === WebSocket.OPEN) {
            for (const [id, state] of Object.entries(this._machines)) {
                if (state.monitoringActive) {
                    try {
                        this._socket.send(JSON.stringify({
                            command: 'STOP_MONITORING',
                            target_machine: id,
                        }));
                    } catch (_) {}
                }
            }
        }
        if (this._reconnectTimer) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = null;
        }
        if (this._socket) {
            try { this._socket.close(1000, 'view changed'); } catch (_) {}
            this._socket = null;
        }
        document.removeEventListener('keydown', this._echap);
        this._openGroups.clear();
        this._machines = {};
        this._selectedMachine = null;
        this._lastResults = {};
        this._install = { os: null, machine: '', username: '', created: null, tokens: null, erreur: '', busy: false };
    },

    // ---------- Machine selection ----------
    _selectMachine(machineId) {
        if (this._selectedMachine === machineId) return;
        // Si on quitte une machine où le monitoring est actif, on l'arrête
        if (this._selectedMachine && this._machines[this._selectedMachine]?.monitoringActive) {
            this._send({ command: 'STOP_MONITORING', target_machine: this._selectedMachine });
        }
        this._selectedMachine = machineId;
        this._renderMachineSelector();
        this._refreshOverlay();
        // Reset les vues de données quand on change de machine
        this._resetMetricsUI();
        // Si la nouvelle machine est online, query son état + catalogue
        if (this._machines[machineId]?.agentOnline) {
            this._send({ command: 'QUERY_STATE', target_machine: machineId });
            this._send({ command: 'LIST_ACTIONS', target_machine: machineId });
        }
    },

    _renderMachineSelector() {
        const root = document.getElementById('sysdoc-machine-selector');
        if (!root) return;
        const machineIds = Object.keys(this._machines);
        if (machineIds.length === 0) {
            // 0 machine : pas de sélecteur (le panel install prend la place)
            root.style.display = 'none';
            return;
        }
        // Trier : online d'abord, puis offline alphabétique
        const sorted = machineIds.sort((a, b) => {
            const aOn = this._machines[a].agentOnline ? 0 : 1;
            const bOn = this._machines[b].agentOnline ? 0 : 1;
            return aOn - bOn || a.localeCompare(b);
        });
        root.style.display = 'flex';
        root.innerHTML = '';
        sorted.forEach(id => {
            const state = this._machines[id];
            const btn = document.createElement('button');
            btn.className = 'machine-pill' + (id === this._selectedMachine ? ' active' : '') + (state.agentOnline ? '' : ' offline');
            btn.innerHTML = `<span class="machine-pill-dot ${state.agentOnline ? 'online' : 'offline'}"></span><span class="machine-pill-name"></span>`;
            btn.querySelector('.machine-pill-name').textContent = id;
            btn.title = state.agentOnline ? `Machine ${id} en ligne` : `Machine ${id} hors ligne — lance \`.\\run.bat\` (Windows) ou \`./setup_macos.sh start\` (Mac) pour la reconnecter`;
            btn.onclick = () => this._selectMachine(id);
            if (state.agentOnline) {
                // Online : pill seule, append direct
                root.appendChild(btn);
            } else {
                // Offline : pill + bouton × dans un wrapper (radius right=0 pour la pill, right=full pour ×)
                const wrap = document.createElement('div');
                wrap.className = 'machine-pill-wrap';
                wrap.appendChild(btn);
                const forget = document.createElement('button');
                forget.className = 'machine-pill-forget';
                forget.textContent = '×';
                forget.title = `Oublier la machine '${id}' (la retire de la barre tant qu'elle ne reconnecte pas)`;
                forget.onclick = (e) => {
                    e.stopPropagation();
                    this._forgetMachine(id);
                };
                wrap.appendChild(forget);
                root.appendChild(wrap);
            }
        });
        // Bouton "+ Ajouter un PC" toujours visible
        const addBtn = document.createElement('button');
        addBtn.className = 'machine-pill machine-pill-add';
        addBtn.innerHTML = '<span>+ Ajouter un PC</span>';
        addBtn.onclick = () => this._openInstallPanel();
        root.appendChild(addBtn);
    },

    _resetMetricsUI() {
        // Quand on change de machine, repart de zéro côté UI
        const reset = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = val;
        };
        reset('sysdoc-suffering-val', '0');
        reset('sysdoc-ram-pct', '—');
        reset('sysdoc-ram-used', '—');
        reset('sysdoc-ram-total', '—');
        reset('sysdoc-ram-process', '—');
        reset('sysdoc-ram-phantom', '—');
        reset('sysdoc-ram-phantom-2', '—');
        reset('sysdoc-last-update', '—');
        reset('sysdoc-proc-count', '0');
        reset('sysdoc-group-count', '0 groupes');
        const tbody = document.getElementById('sysdoc-proc-tbody');
        if (tbody) tbody.innerHTML = '<tr class="empty-row"><td colspan="5">En attente des données…</td></tr>';
        // La trousse et ses résultats sont ceux d'UN PC : rien de l'ancien ne reste proposé
        this._lastResults = {};
        const enLigne = this._machines[this._selectedMachine]?.agentOnline;
        ['safe', 'moderate', 'risky'].forEach(tier => {
            const col = document.getElementById(`sysdoc-kit-${tier}`);
            if (col) { col.className = 'kit-empty'; col.textContent = enLigne ? Lang.t('common.loading') : '—'; }
        });
    },

    // ---------- WS lifecycle ----------
    _connect() {
        const token = Auth.getToken && Auth.getToken();
        if (!token) {
            this._setConn('offline', 'Pas de token JWT');
            return;
        }
        const wsBase = location.origin.replace(/^http/, 'ws');
        // Le JWT ne passe plus en query string (journaux d'accès) : il part dans
        // le PREMIER message, dès l'ouverture (cf. backend/auth/ws_auth.py).
        const url = `${wsBase}/ws/sysdoc/viewer/${encodeURIComponent(this._username)}`;
        this._setConn('', 'Connexion…');
        let socket;
        try {
            socket = this._socket = new WebSocket(url);
        } catch (err) {
            this._logEvent('err', `Erreur WS : ${err.message || err}`);
            this._scheduleReconnect();
            return;
        }
        socket.onopen = () => {
            // Auth AVANT toute commande (le hub lit le 1er message comme jeton).
            socket.send(JSON.stringify({ type: 'auth', token: token }));
            this._setConn('online', `Hub OK · ${this._username}`);
            this._logEvent('ok', `Connecté au hub en tant que viewer ${this._username}`);
            // Demande l'état du monitoring à l'agent (pour savoir s'il faut
            // afficher le bouton "Démarrer" ou directement les données).
            // Sans PC choisi, c'est la liste des machines qui le fera.
            if (!this._selectedMachine) return;
            this._send({ command: 'QUERY_STATE' });
            this._send({ command: 'LIST_ACTIONS' });
        };
        socket.onmessage = (e) => {
            if (this._socket !== socket) return;
            let msg;
            try { msg = JSON.parse(e.data); } catch (_) { return; }
            this._handleMessage(msg);
        };
        socket.onerror = () => {
            this._logEvent('err', 'Erreur WebSocket');
        };
        socket.onclose = (e) => {
            // Annoncée après coup pour une connexion déjà remplacée (retour rapide, langue changée)
            if (this._socket !== socket) return;
            this._logEvent('warn', `Socket fermée (code ${e.code})`);
            this._socket = null;
            // 1008 = jeton refusé : l'API tranche, une session finie ramène à la page de connexion
            if (e.code === 1008) this._fetchConfig();
            // Ne pas reconnecter si on est sorti du module (unload a tout nettoyé)
            if (App && App.currentView === 'sysdoc') this._scheduleReconnect();
        };
    },

    _scheduleReconnect() {
        if (this._reconnectTimer) return;
        this._setConn('offline', 'Reconnexion dans 3s…');
        this._reconnectTimer = setTimeout(() => {
            this._reconnectTimer = null;
            this._connect();
        }, 3000);
    },

    _send(obj) {
        if (!this._socket || this._socket.readyState !== WebSocket.OPEN) {
            this._logEvent('err', 'Pas de connexion WS active');
            return false;
        }
        // Backend requires target_machine on viewer→agent commands. If the caller
        // didn't specify, use _selectedMachine. If still null, refuse.
        if (!obj.target_machine && this._selectedMachine) {
            obj = { ...obj, target_machine: this._selectedMachine };
        }
        if (!obj.target_machine) {
            this._logEvent('err', 'Aucune machine sélectionnée');
            return false;
        }
        this._socket.send(JSON.stringify(obj));
        return true;
    },

    /** Commande lancée d'un clic : si elle n'est pas partie, on le dit au lieu de laisser attendre. */
    _commander(obj) {
        this._clic = this._send(obj);
        if (!this._clic) Toast.error(Lang.t('sysdoc.not_connected'));
        return this._clic;
    },

    // ---------- Message handlers ----------
    _handleMessage(msg) {
        if (!msg || !msg.type) return;
        // Tous les messages venant d'un agent sont enrichis avec `machine` par le backend.
        // On ignore les messages d'autres machines que celle sélectionnée pour les
        // updates UI (metrics, agent_state), mais on traite TOUJOURS agent_status et
        // machines_update (qui pilotent la liste des machines).
        const fromMachine = msg.machine || null;
        const isForSelected = !fromMachine || fromMachine === this._selectedMachine;

        switch (msg.type) {
            case 'known_machines': {
                // Liste historique persistée côté backend (data/sysdoc_known_machines.json).
                // Reçu UNE fois à l'open du viewer, AVANT le machines_update. Init les
                // machines inconnues en offline ; les agent_status:online qui suivent
                // bumpent les actually-online à true. Permet à un nouveau browser
                // (localStorage vide) de découvrir toutes les machines de l'user.
                const list = (msg.data && msg.data.machines) || [];
                list.forEach(id => {
                    if (!this._machines[id]) {
                        this._machines[id] = { agentOnline: false, monitoringActive: false };
                    }
                });
                this._persistKnownMachines();
                this._renderMachineSelector();
                break;
            }
            case 'machines_update': {
                const list = (msg.data && msg.data.machines) || [];
                const online = new Set(list);
                // MERGE plutôt que REPLACE : on garde les machines qu'on a déjà connues,
                // même si elles ne sont plus dans la liste online. Ça permet à
                // l'utilisateur de voir une pill grise "Windows offline" et savoir que
                // la machine existe (juste éteinte) plutôt que de "perdre" la machine.
                Object.keys(this._machines).forEach(id => {
                    if (!online.has(id)) {
                        this._machines[id].agentOnline = false;
                        this._machines[id].monitoringActive = false;
                    }
                });
                list.forEach(id => {
                    if (this._machines[id]) {
                        this._machines[id].agentOnline = true;
                    } else {
                        this._machines[id] = { agentOnline: true, monitoringActive: false };
                    }
                });
                this._persistKnownMachines();
                // Si pas de selection ou si la machine sélectionnée n'est plus connue, fallback
                if (!this._selectedMachine || !this._machines[this._selectedMachine]) {
                    // Préférer une machine online à une offline
                    this._selectedMachine = list[0] || Object.keys(this._machines)[0] || null;
                    if (this._selectedMachine && this._machines[this._selectedMachine].agentOnline) {
                        this._send({ command: 'QUERY_STATE', target_machine: this._selectedMachine });
                        this._send({ command: 'LIST_ACTIONS', target_machine: this._selectedMachine });
                    }
                }
                this._renderMachineSelector();
                this._refreshOverlay();
                break;
            }
            case 'metrics':
                if (!isForSelected) break;
                this._updateRam((msg.data || {}).ram);
                this._updateSuffering((msg.data || {}).suffering_index || 0);
                this._updateProcs((msg.data || {}).processes || []);
                document.getElementById('sysdoc-last-update').textContent = new Date().toTimeString().slice(0, 8);
                break;
            case 'agent_status': {
                const machineId = fromMachine || (msg.data && msg.data.machine) || this._selectedMachine;
                if (!machineId) break;
                const online = !!(msg.data && msg.data.online);
                if (!this._machines[machineId]) this._machines[machineId] = { agentOnline: false, monitoringActive: false };
                this._machines[machineId].agentOnline = online;
                if (!online) this._machines[machineId].monitoringActive = false;
                this._renderMachineSelector();
                if (machineId === this._selectedMachine) {
                    if (online) {
                        this._setConn('online', `Agent ${machineId} en ligne`);
                        this._logEvent('ok', `Agent ${machineId} connecté`);
                        this._send({ command: 'LIST_ACTIONS', target_machine: machineId });
                        this._send({ command: 'QUERY_STATE', target_machine: machineId });
                    } else {
                        this._setConn('offline', `Agent ${machineId} hors ligne`);
                        this._logEvent('warn', `Agent ${machineId} déconnecté`);
                    }
                    this._refreshOverlay();
                }
                break;
            }
            case 'agent_state': {
                const machineId = fromMachine || this._selectedMachine;
                if (!machineId) break;
                if (!this._machines[machineId]) this._machines[machineId] = { agentOnline: true, monitoringActive: false };
                this._machines[machineId].monitoringActive = !!(msg.data && msg.data.monitoring);
                if (machineId === this._selectedMachine) {
                    this._logEvent('info', `[${machineId}] Agent state: ${this._machines[machineId].monitoringActive ? 'monitoring ACTIF' : 'IDLE'}`);
                    this._refreshOverlay();
                }
                break;
            }
            case 'actions_catalog':
                if (!isForSelected) break;
                this._renderCatalog(((msg.data || {}).actions) || []);
                break;
            case 'command_result': {
                const r = msg.result || {};
                this._logEvent(r.status === 'success' ? 'ok' : 'err', r.message || JSON.stringify(r));
                // Réponse à un clic : le journal est tout en bas de la page, on ne le voit pas
                if (this._clic && r.message) Toast.show(r.message, r.status === 'success' ? 'success' : 'error');
                this._clic = false;
                break;
            }
            case 'action_result': {
                const r = msg.result || {};
                const aid = (msg.data && msg.data.action_id) || '?';
                let line = `[${aid}] ${r.message || JSON.stringify(r)}`;
                if (r.freed_bytes) line += ` (${this._fmtMb(r.freed_bytes / 1048576)})`;
                const success = r.status === 'success';
                this._logEvent(success ? 'ok' : 'err', line);
                // Toast immédiat — sinon l'utilisateur ne voit rien si le journal est hors viewport
                if (typeof Toast !== 'undefined') {
                    const toastMsg = (isForSelected ? '' : `[${fromMachine}] `) + (r.message || `Action ${aid} ${success ? 'OK' : 'KO'}`);
                    if (success) Toast.success(toastMsg); else Toast.error(toastMsg);
                }
                this._clic = false;
                if (!isForSelected) break;   // lancée sur un autre PC : elle n'a rien à faire sous l'action de celui-ci
                // Mémoriser le résultat pour affichage inline sous le bouton
                this._lastResults[aid] = {
                    when: Date.now(),
                    message: r.message || '',
                    success: success,
                };
                this._renderActionResult(aid);
                // Re-activer les boutons qui étaient en "⏳ En cours…" pour cette action
                this._restoreActionButton(aid);
                break;
            }
        }
    },

    // ---------- Rendering ----------
    _setConn(state, label) {
        const el = document.getElementById('sysdoc-conn');
        if (!el) return;
        el.className = 'conn-pill ' + state;
        el.textContent = label;
    },

    _logEvent(type, msg) {
        const root = document.getElementById('sysdoc-events');
        if (!root) return;
        const now = new Date();
        const ts = now.toTimeString().slice(0, 8);
        const row = document.createElement('div');
        row.className = 'ev';
        row.innerHTML = `<span class="ts">${ts}</span><span class="typ ${type}">${type.toUpperCase()}</span><span class="msg"></span>`;
        row.querySelector('.msg').textContent = msg;
        root.prepend(row);
        while (root.children.length > 40) root.removeChild(root.lastChild);
    },

    _severity(v) { return v < 40 ? '' : (v < 70 ? 'warn' : 'err'); },

    _updateSuffering(v) {
        const valEl = document.getElementById('sysdoc-suffering-val');
        if (!valEl) return;
        valEl.textContent = v;
        const cls = this._severity(v);
        valEl.className = 'suffering-value ' + cls;
        const bar = document.querySelector('#sysdoc-suffering-bar > span');
        if (bar) { bar.style.width = Math.min(100, v) + '%'; bar.className = cls; }
    },

    _fmtMb(mb) {
        if (mb == null || isNaN(mb)) return '—';
        if (mb >= 1024) return (mb / 1024).toFixed(2) + ' GB';
        if (mb >= 10)   return Math.round(mb) + ' MB';
        return mb.toFixed(1) + ' MB';
    },

    _updateRam(ram) {
        if (!ram) return;
        document.getElementById('sysdoc-ram-pct').textContent = (ram.percent_used || 0).toFixed(1);
        document.getElementById('sysdoc-ram-used').textContent = this._fmtMb(ram.used_ram_mb);
        document.getElementById('sysdoc-ram-total').textContent = this._fmtMb(ram.total_ram_mb);
        document.getElementById('sysdoc-ram-process').textContent = this._fmtMb(ram.sum_process_memory_mb);
        const phantom = this._fmtMb(ram.phantom_ram_mb);
        document.getElementById('sysdoc-ram-phantom').textContent = phantom;
        document.getElementById('sysdoc-ram-phantom-2').textContent = phantom;
    },

    // ---------- Process grouping & rendering ----------
    _groupProcesses(processes) {
        const map = new Map();
        processes.forEach(p => {
            const key = p.app_group || p.name || 'Inconnu';
            if (!map.has(key)) {
                map.set(key, { name: key, items: [], total_mb: 0, running: 0, suspended: 0 });
            }
            const g = map.get(key);
            g.items.push(p);
            g.total_mb += (typeof p.memory_mb === 'number') ? p.memory_mb : 0;
            if (p.status === 'running' || p.status === 'sleeping') g.running++;
            else g.suspended++;
        });
        const list = Array.from(map.values());
        list.sort((a, b) => b.total_mb - a.total_mb || b.items.length - a.items.length);
        list.forEach(g => g.items.sort((a, b) => (b.memory_mb || 0) - (a.memory_mb || 0)));
        return list;
    },

    _updateProcs(processes) {
        const tbody = document.getElementById('sysdoc-proc-tbody');
        if (!tbody) return;
        tbody.innerHTML = '';
        if (!processes || processes.length === 0) {
            tbody.innerHTML = '<tr class="empty-row"><td colspan="5">Aucun processus</td></tr>';
            document.getElementById('sysdoc-proc-count').textContent = '0';
            document.getElementById('sysdoc-group-count').textContent = '0 groupes';
            return;
        }
        const groups = this._groupProcesses(processes);
        const frag = document.createDocumentFragment();
        groups.forEach(group => {
            const isOpen = this._openGroups.has(group.name);
            frag.appendChild(this._buildGroupHeader(group, isOpen));
            group.items.forEach(p => frag.appendChild(this._buildGroupItem(p, group.name, isOpen)));
        });
        tbody.appendChild(frag);
        document.getElementById('sysdoc-proc-count').textContent = String(processes.length);
        document.getElementById('sysdoc-group-count').textContent = `${groups.length} groupes`;
    },

    _buildGroupHeader(group, isOpen) {
        const tr = document.createElement('tr');
        tr.className = 'group-header' + (isOpen ? ' open' : '');
        tr.dataset.group = group.name;

        const tdCaret = document.createElement('td');
        tdCaret.className = 'mono dim';
        tdCaret.innerHTML = '<span class="caret">›</span>';
        tr.appendChild(tdCaret);

        const tdName = document.createElement('td');
        tdName.className = 'gh-name';
        tdName.innerHTML = `<strong></strong> <span class="group-count-pill">${group.items.length}</span>`;
        tdName.querySelector('strong').textContent = group.name;
        tr.appendChild(tdName);

        const tdMem = document.createElement('td');
        tdMem.className = 'gh-mem';
        tdMem.textContent = this._fmtMb(group.total_mb);
        tr.appendChild(tdMem);

        const tdStatus = document.createElement('td');
        tdStatus.innerHTML = group.running > 0
            ? `<span class="badge online">${group.running} actifs</span>`
            : `<span class="badge stopped">${group.suspended} gelés</span>`;
        tr.appendChild(tdStatus);

        const tdAction = document.createElement('td');
        tdAction.style.textAlign = 'right';
        tdAction.style.paddingRight = '12px';
        const btn = document.createElement('button');
        if (group.running > 0) {
            btn.className = 'btn warn';
            btn.textContent = `Geler ${group.running}`;
            btn.onclick = (e) => {
                e.stopPropagation();
                const pids = group.items
                    .filter(p => p.status === 'running' || p.status === 'sleeping')
                    .map(p => p.pid);
                this._openModal({
                    title: `Geler le groupe « ${group.name} »`,
                    body: `Cette action gèle ${pids.length} processus du groupe « ${group.name} » (${this._fmtMb(group.total_mb)} de RAM cumulée). Réversible via Reprendre. Confirmer ?`,
                    confirmLabel: `Geler les ${pids.length}`,
                    onConfirm: () => this._bulkSuspend(pids, group.name),
                });
            };
        } else {
            btn.className = 'btn';
            btn.textContent = 'Tous gelés';
            btn.disabled = true;
        }
        tdAction.appendChild(btn);
        tr.appendChild(tdAction);

        tr.onclick = (e) => {
            if (e.target.closest('button')) return;
            const nowOpen = !this._openGroups.has(group.name);
            if (nowOpen) this._openGroups.add(group.name);
            else this._openGroups.delete(group.name);
            tr.classList.toggle('open', nowOpen);
            document.querySelectorAll(`tr.group-item[data-group="${CSS.escape(group.name)}"]`)
                .forEach(r => r.classList.toggle('open', nowOpen));
        };
        return tr;
    },

    _buildGroupItem(proc, groupName, isOpen) {
        const tr = document.createElement('tr');
        tr.className = 'group-item' + (isOpen ? ' open' : '');
        tr.dataset.group = groupName;
        const isRunning = proc.status === 'running' || proc.status === 'sleeping';

        const cell = (cls, content) => {
            const td = document.createElement('td');
            if (cls) td.className = cls;
            td.textContent = content;
            return td;
        };

        tr.appendChild(cell('mono dim', proc.pid));
        tr.appendChild(cell('gi-name', proc.name || '—'));
        tr.appendChild(cell('gi-mem', this._fmtMb(proc.memory_mb)));

        const tdStatus = document.createElement('td');
        tdStatus.innerHTML = `<span class="badge ${isRunning ? 'online' : 'stopped'}">${this._escape(proc.status || '?')}</span>`;
        tr.appendChild(tdStatus);

        const tdAction = document.createElement('td');
        tdAction.style.textAlign = 'right';
        tdAction.style.paddingRight = '12px';
        const btn = document.createElement('button');
        if (isRunning) {
            btn.className = 'btn warn';
            btn.textContent = 'Geler';
            btn.onclick = () => this._commander({ command: 'SUSPEND_PROCESS', payload: { pid: proc.pid } });
        } else {
            btn.className = 'btn success';
            btn.textContent = 'Reprendre';
            btn.onclick = () => this._commander({ command: 'RESUME_PROCESS', payload: { pid: proc.pid } });
        }
        tdAction.appendChild(btn);
        tr.appendChild(tdAction);
        return tr;
    },

    _runAction(actionId, btn) {
        if (!this._commander({ command: 'RUN_ACTION', payload: { action_id: actionId } })) return;
        // Feedback immédiat : spinner sur le bouton, disabled le temps du round-trip
        if (btn) {
            btn.disabled = true;
            btn.textContent = '⏳ En cours…';
        }
        // Toast d'attente pour l'utilisateur qui ne regarde pas la trousse
        if (typeof Toast !== 'undefined') {
            Toast.info(`Action ${actionId} en cours…`);
        }
        // Safety net : si l'agent ne répond pas dans 30s, on restaure le bouton
        setTimeout(() => this._restoreActionButton(actionId), 30000);
    },

    _restoreActionButton(actionId) {
        document.querySelectorAll(`button[data-action-id="${CSS.escape(actionId)}"]`).forEach(btn => {
            btn.disabled = false;
            btn.textContent = btn.dataset.originalLabel || 'Lancer';
        });
    },

    _renderActionResult(actionId) {
        const result = this._lastResults[actionId];
        if (!result) return;
        const slot = document.querySelector(`.kit-action-result[data-action-id="${CSS.escape(actionId)}"]`);
        if (!slot) return;
        const ago = this._relativeTime(result.when);
        const cls = result.success ? 'ok' : 'err';
        const icon = result.success ? '✓' : '✗';
        slot.className = 'kit-action-result ' + cls;
        slot.innerHTML = `<span class="kit-action-result-icon">${icon}</span> <span class="kit-action-result-msg"></span> <span class="kit-action-result-when">· ${ago}</span>`;
        slot.querySelector('.kit-action-result-msg').textContent = result.message;
    },

    _relativeTime(ts) {
        const elapsed = (Date.now() - ts) / 1000;
        if (elapsed < 60)   return 'à l’instant';
        if (elapsed < 3600) return `il y a ${Math.floor(elapsed / 60)} min`;
        if (elapsed < 86400) return `il y a ${Math.floor(elapsed / 3600)} h`;
        return new Date(ts).toLocaleString();
    },

    _bulkSuspend(pids, groupName) {
        if (!pids || pids.length === 0) return;
        if (this._commander({ command: 'BULK_SUSPEND', payload: { pids } })) {
            this._logEvent('info', `→ BULK_SUSPEND ${pids.length} PIDs du groupe « ${groupName} »`);
        }
    },

    _escape(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    },

    // ---------- Actions catalog (Trousse 3 tiers) ----------
    _renderCatalog(actions) {
        const buckets = { safe: [], moderate: [], risky: [] };
        actions.forEach(a => { if (buckets[a.tier]) buckets[a.tier].push(a); });
        this._renderTierCol('sysdoc-kit-safe',     buckets.safe,     'safe');
        this._renderTierCol('sysdoc-kit-moderate', buckets.moderate, 'moderate');
        this._renderTierCol('sysdoc-kit-risky',    buckets.risky,    'risky');
        this._logEvent('info', `Catalogue chargé (${actions.length} actions)`);
    },

    _renderTierCol(containerId, actions, tier) {
        const container = document.getElementById(containerId);
        if (!container) return;
        container.classList.remove('kit-empty');
        container.innerHTML = '';
        if (actions.length === 0) {
            container.className = 'kit-empty';
            container.textContent = `Aucune action ${tier} disponible sur cette plateforme.`;
            return;
        }
        actions.forEach(a => container.appendChild(this._buildActionCard(a, tier)));
    },

    _buildActionCard(action, tier) {
        const card = document.createElement('div');
        card.className = 'kit-action';

        const title = document.createElement('div');
        title.className = 'kit-action-title';
        title.textContent = action.title;
        card.appendChild(title);

        const desc = document.createElement('div');
        desc.className = 'kit-action-desc';
        desc.textContent = action.description;
        card.appendChild(desc);

        if (action.warning) {
            const w = document.createElement('div');
            w.className = 'kit-action-warning';
            w.textContent = '⚠ ' + action.warning;
            card.appendChild(w);
        }

        // Setup commands : commandes one-shot à lancer une fois pour activer/configurer
        // l'action (ex: sudoers entry pour flush_dns_macos). Rendues comme blocs
        // copy-pastable avec bouton "Copier".
        if (Array.isArray(action.setup_commands) && action.setup_commands.length > 0) {
            action.setup_commands.forEach(sc => {
                const block = document.createElement('div');
                block.className = 'kit-action-setup';
                const labelHtml = sc.label ? `<div class="kit-action-setup-label">${this._escape(sc.label)}</div>` : '';
                const noteHtml = sc.note ? `<div class="kit-action-setup-note">${this._escape(sc.note)}</div>` : '';
                const cmdId = `cmd-${this._escape(action.id)}-${Math.random().toString(36).slice(2, 8)}`;
                block.innerHTML = `
                    ${labelHtml}
                    <div class="install-code-block kit-action-setup-block">
                        <button class="install-copy-btn" data-copy-id="${cmdId}">Copier</button>
                        <pre id="${cmdId}"><code>${this._escape(sc.command || '')}</code></pre>
                    </div>
                    ${noteHtml}
                `;
                card.appendChild(block);
            });
            // Re-bind les boutons Copier (réutilise la même logique que install panel)
            setTimeout(() => this._bindCopyButtons(), 0);
        }

        const actions = document.createElement('div');
        actions.className = 'kit-action-actions';

        if (tier === 'safe') {
            const btn = document.createElement('button');
            btn.className = 'btn success';
            btn.textContent = 'Lancer';
            btn.dataset.actionId = action.id;
            btn.dataset.originalLabel = 'Lancer';
            btn.onclick = () => this._runAction(action.id, btn);
            actions.appendChild(btn);
        } else if (tier === 'moderate') {
            const btn = document.createElement('button');
            btn.className = 'btn warn';
            btn.textContent = 'Lancer (confirmation)';
            btn.dataset.actionId = action.id;
            btn.dataset.originalLabel = 'Lancer (confirmation)';
            btn.onclick = () => this._openModal({
                title: action.title,
                body: action.confirmation_text || `Cette action va exécuter : ${action.description}`,
                confirmLabel: 'Confirmer',
                onConfirm: () => this._runAction(action.id, btn),
            });
            actions.appendChild(btn);
        } else if (tier === 'risky') {
            const btn = document.createElement('button');
            btn.className = 'btn';
            btn.textContent = 'Voir les étapes';
            const panel = document.createElement('div');
            panel.className = 'kit-instructions';
            const ol = document.createElement('ol');
            (action.instructions || []).forEach(step => {
                const li = document.createElement('li');
                // XSS : `step` vient de l'agent distant → on échappe AVANT d'appliquer le
                // markdown-lite (sinon un `<img onerror>` injecté s'exécuterait). Les marqueurs
                // ` et ** ne sont pas touchés par esc() → le formatage reste fonctionnel.
                const safe = esc(step);
                li.innerHTML = safe
                    .replace(/`([^`]+)`/g, '<code>$1</code>')
                    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
                ol.appendChild(li);
            });
            panel.appendChild(ol);
            const ack = document.createElement('button');
            ack.className = 'btn success';
            ack.textContent = "J'ai fait";
            ack.style.marginTop = '12px';
            ack.onclick = () => {
                this._logEvent('ok', `[${action.id}] marqué comme fait manuellement`);
                panel.classList.remove('open');
                btn.textContent = 'Voir les étapes';
            };
            panel.appendChild(ack);
            btn.onclick = () => {
                const open = panel.classList.toggle('open');
                btn.textContent = open ? 'Masquer les étapes' : 'Voir les étapes';
            };
            actions.appendChild(btn);
            card.appendChild(actions);
            card.appendChild(panel);
            return card;
        }
        card.appendChild(actions);
        // Slot pour résultat de la dernière exécution (rempli par _renderActionResult)
        const resultSlot = document.createElement('div');
        resultSlot.className = 'kit-action-result';
        resultSlot.dataset.actionId = action.id;
        card.appendChild(resultSlot);
        // Si on a déjà un résultat (ex: re-render après reconnect), l'afficher
        if (this._lastResults[action.id]) {
            // Note : on doit attendre que le card soit dans le DOM avant de query
            setTimeout(() => this._renderActionResult(action.id), 0);
        }
        return card;
    },

    // ---------- Modal ----------
    _modalConfirmHandler: null,
    _openModal({ title, body, confirmLabel, onConfirm }) {
        const back = document.getElementById('sysdoc-modal-backdrop');
        if (!back) return;
        document.getElementById('sysdoc-modal-title').textContent = title || 'Confirmation';
        document.getElementById('sysdoc-modal-body').textContent = body || '';
        document.getElementById('sysdoc-modal-confirm').textContent = confirmLabel || 'Confirmer';
        this._modalConfirmHandler = onConfirm || null;
        back.classList.add('open');
    },
    _closeModal() {
        const back = document.getElementById('sysdoc-modal-backdrop');
        if (!back) return;
        back.classList.remove('open');
        this._modalConfirmHandler = null;
    },
    _bindModal() {
        const back = document.getElementById('sysdoc-modal-backdrop');
        if (!back || back.dataset.bound) return;
        back.dataset.bound = '1';
        document.getElementById('sysdoc-modal-cancel').onclick = () => this._closeModal();
        document.getElementById('sysdoc-modal-confirm').onclick = () => {
            const h = this._modalConfirmHandler;
            this._closeModal();
            if (typeof h === 'function') h();
        };
        back.addEventListener('click', (e) => {
            if (e.target === back) this._closeModal();
        });
        this._echap = (e) => {
            if (e.key === 'Escape' && back.classList.contains('open')) this._closeModal();
        };
        document.addEventListener('keydown', this._echap);   // retiré par unload()
    },
};
