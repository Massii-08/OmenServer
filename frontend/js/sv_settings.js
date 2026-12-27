/**
 * SvSettings — Onglet Paramètres avec 5 sous-onglets style Minestrator.
 * Sous-onglets : Serveur · Map · Protocoles · Pack de ressources · Hébergement
 */
const SvSettings = {
    _serverId: null,
    _serverData: null,
    _props: null,       // null = réglages pas lus : aucun formulaire
    _attente: '',       // ce qu'on affiche à la place du formulaire (chargement ou erreur)
    _lecture: null,     // dernière lecture demandée : une réponse plus ancienne est ignorée
    _currentSub: 'server',

    render(serverData, serverId) {
        this._serverId = serverId;
        this._serverData = serverData;
        this._currentSub = 'server';
        this._props = null;
        this._attente = `<div style="color:var(--text-muted)">${Lang.t('sv.set_loading')}</div>`;
        setTimeout(() => this._loadProperties(), 50);
        return `
        <h2>${Lang.t('sv.set_title')}</h2>
        <p style="color:var(--text-muted);font-size:13px;margin-bottom:16px;">${Lang.t('sv.set_desc')}</p>
        <div id="sv-set-tabs" style="display:flex;gap:0;margin-bottom:20px;border-bottom:2px solid var(--border);">
            ${this._subTabs()}
        </div>
        <div id="sv-set-content"><div style="color:var(--text-muted)">${Lang.t('sv.set_loading')}</div></div>`;
    },

    _subTabs() {
        const tabs = [
            {id:'server',icon:'',label:Lang.t('sv.set_server')},
            {id:'map',icon:'',label:Lang.t('sv.set_map')},
            {id:'protocols',icon:'',label:Lang.t('sv.set_protocols')},
            {id:'resourcepack',icon:'',label:Lang.t('sv.set_resourcepack')},
            {id:'jvm',icon:'',label:Lang.t('sv.set_jvm')},
            {id:'hosting',icon:'',label:Lang.t('sv.set_hosting')},
        ];
        return tabs.map(t => `
            <button onclick="SvSettings.switchSub('${t.id}')" id="sv-set-tab-${t.id}"
                style="padding:10px 18px;background:${this._currentSub===t.id?'var(--bg-elev-1)':'transparent'};
                color:${this._currentSub===t.id?'var(--info)':'var(--text-muted)'};
                border:none;border-bottom:2px solid ${this._currentSub===t.id?'var(--info)':'transparent'};
                cursor:pointer;font-size:13px;font-weight:${this._currentSub===t.id?'600':'400'};
                transition:all .15s;margin-bottom:-2px;">
                ${t.icon} ${t.label}
            </button>`).join('');
    },

    switchSub(sub) {
        this._currentSub = sub;
        document.getElementById('sv-set-tabs').innerHTML = this._subTabs();
        document.getElementById('sv-set-content').innerHTML = this._subContent();
    },

    /** « JVM » et « Hébergement » ne viennent pas de server.properties. */
    _sansProps() { return ['jvm', 'hosting'].includes(this._currentSub); },

    _subContent() {
        const p = this._props;
        if (!p && !this._sansProps()) return this._attente;
        switch(this._currentSub) {
            case 'server': return this._serverSub(p);
            case 'map': return this._mapSub(p);
            case 'protocols': return this._protocolsSub(p);
            case 'resourcepack': return this._resourcePackSub(p);
            case 'jvm': return this._jvmSub(p);
            case 'hosting': return this._hostingSub(p);
            default: return '';
        }
    },

    async _loadProperties() {
        const lecture = this._lecture = {};
        const r = await Auth.apiCall(`/api/servers/${this._serverId}/properties`);
        const data = r && r.ok ? await r.json() : null;
        const echec = data ? '' : await Auth.echec(r, 'SvSettings._loadProperties()');
        if (lecture !== this._lecture) return;   // un autre serveur a été ouvert entre-temps
        if (data) this._props = data.properties || {};
        else this._attente = echec;
        const el = document.getElementById('sv-set-content');
        if (el && !this._sansProps()) el.innerHTML = this._subContent();
    },

    _field(label, key, type='text', opts={}) {
        // Absent du fichier : on montre la valeur que le jeu applique. data-depart = valeur affichée au départ.
        const val = this._props[key] ?? opts.default ?? '';
        if (type === 'select' && opts.options) {
            const actuel = String(val).replace(/\\:/g, ':');   // Minecraft écrit « minecraft\:normal »
            // Valeur hors liste (type de monde d'un mod…) : l'ajouter, sinon l'écran en montre une autre
            const connue = opts.options.some(o => String(o.value) === actuel);
            const options = (connue ? [] : [{value: actuel, label: actuel}]).concat(opts.options).map(o => {
                const selected = String(o.value) === actuel ? 'selected' : '';
                return `<option value="${esc(o.value)}" ${selected}>${esc(o.label)}</option>`;
            }).join('');
            return `<div style="margin-bottom:16px;">
                <label class="form-label">${label}</label>
                <select class="form-input" data-prop="${key}" data-depart="${esc(actuel)}">${options}</select>
            </div>`;
        }
        if (type === 'toggle') {
            const checked = val === 'true' ? 'checked' : '';
            return `<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--border);">
                <span style="font-size:13px;">${label}</span>
                <label style="position:relative;width:44px;height:24px;cursor:pointer;">
                    <input type="checkbox" data-prop="${key}" data-depart="${val === 'true'}" ${checked} style="opacity:0;width:0;height:0;" onchange="SvSettings._bascule(this)">
                    <span style="position:absolute;top:0;left:0;right:0;bottom:0;background:${checked?'var(--info)':'var(--border)'};border-radius:12px;transition:.2s;"></span>
                    <span style="position:absolute;top:2px;left:2px;width:20px;height:20px;background:white;border-radius:50%;transition:.2s;transform:${checked?'translateX(20px)':'translateX(0)'}"></span>
                </label>
            </div>`;
        }
        return `<div style="margin-bottom:16px;">
            <label class="form-label">${label}</label>
            <input type="${type}" class="form-input" data-prop="${key}" data-depart="${esc(val)}" value="${esc(val)}" placeholder="${opts.placeholder||''}" />
        </div>`;
    },

    /** Interrupteur : la piste (1er span) prend la couleur, le bouton (2e) glisse. */
    _bascule(coche) {
        const [piste, bouton] = coche.parentElement.querySelectorAll('span');
        piste.style.background = coche.checked ? 'var(--info)' : 'var(--border)';
        bouton.style.transform = coche.checked ? 'translateX(20px)' : 'translateX(0)';
    },

    _saveBtn() {
        return `<div style="margin-top:20px;display:flex;align-items:center;gap:12px;">
            <button class="btn btn-primary" onclick="SvSettings._save()">${Lang.t('sv.set_save')}</button>
            <span id="sv-set-msg" style="font-size:13px;"></span>
            <span style="font-size:12px;color:var(--text-muted);">${Lang.t('sv.cfg.restart_maybe')}</span>
        </div>`;
    },

    async _save() {
        if (!this._props) return;
        // Seulement ce qui a changé : le reste du fichier appartient au serveur de jeu
        const valeur = el => (el.type === 'checkbox' ? String(el.checked) : el.value);
        const changes = [...document.querySelectorAll('[data-prop]')].filter(el => valeur(el) !== el.dataset.depart);
        const props = Object.fromEntries(changes.map(el => [el.dataset.prop, valeur(el)]));
        const msg = document.getElementById('sv-set-msg');
        if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.set_saving'); }
        const r = await Auth.apiCall(`/api/servers/${this._serverId}/properties`, {
            method: 'PUT', body: JSON.stringify({properties: props})
        });
        if (r && r.ok) {
            if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('sv.set_saved'); }
            this._props = {...this._props, ...props};
            changes.forEach(el => { el.dataset.depart = props[el.dataset.prop]; });
        } else {
            if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = await Auth.motif(r); }
        }
    },

    // --- Sous-onglet Serveur ---
    _serverSub(p) {
        return `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;">
            <div>${this._field(Lang.t('sv.cfg.motd'), 'motd', 'text', {default:'A Minecraft Server'})}</div>
            <div>${this._field(Lang.t('sv.cfg.max_players'), 'max-players', 'number', {default:'20'})}</div>
        </div>
        ${this._field(Lang.t('sv.cfg.difficulty'), 'difficulty', 'select', {options:[
            {value:'peaceful',label:'Peaceful'},{value:'easy',label:'Easy'},
            {value:'normal',label:'Normal'},{value:'hard',label:'Hard'}
        ], default:'easy'})}
        ${this._field(Lang.t('sv.cfg.gamemode'), 'gamemode', 'select', {options:[
            {value:'survival',label:Lang.t('sv.cfg.survival')},{value:'creative',label:Lang.t('sv.cfg.creative')},
            {value:'adventure',label:Lang.t('sv.cfg.adventure')},{value:'spectator',label:Lang.t('sv.cfg.spectator')}
        ], default:'survival'})}
        ${this._field(Lang.t('sv.cfg.pvp'), 'pvp', 'toggle', {default:'true'})}
        ${this._field(Lang.t('sv.cfg.hardcore'), 'hardcore', 'toggle')}
        ${this._field(Lang.t('sv.cfg.online_mode'), 'online-mode', 'toggle', {default:'true'})}
        ${this._field(Lang.t('sv.cfg.spawn_animals'), 'spawn-animals', 'toggle', {default:'true'})}
        ${this._field(Lang.t('sv.cfg.spawn_monsters'), 'spawn-monsters', 'toggle', {default:'true'})}
        ${this._field(Lang.t('sv.cfg.spawn_npcs'), 'spawn-npcs', 'toggle', {default:'true'})}
        ${this._field(Lang.t('sv.cfg.allow_flight'), 'allow-flight', 'toggle')}
        ${this._field(Lang.t('sv.cfg.allow_nether'), 'allow-nether', 'toggle', {default:'true'})}
        ${this._field(Lang.t('sv.cfg.command_blocks'), 'enable-command-block', 'toggle')}
        ${this._saveBtn()}`;
    },

    // --- Sous-onglet Map ---
    _mapSub(p) {
        return `
        ${this._field(Lang.t('sv.cfg.world_name'), 'level-name', 'text', {default:'world'})}
        ${this._field(Lang.t('sv.cfg.seed'), 'level-seed', 'text', {placeholder:Lang.t('sv.cfg.seed_hint')})}
        ${this._field(Lang.t('sv.cfg.world_type'), 'level-type', 'select', {options:[
            {value:'minecraft:normal',label:'Normal'},{value:'minecraft:flat',label:Lang.t('sv.cfg.flat')},
            {value:'minecraft:large_biomes',label:Lang.t('sv.cfg.large_biomes')},{value:'minecraft:amplified',label:Lang.t('sv.cfg.amplified')}
        ], default:'minecraft:normal'})}
        ${this._field(Lang.t('sv.cfg.spawn_protection'), 'spawn-protection', 'number', {default:'16'})}
        ${this._field(Lang.t('sv.cfg.view_distance'), 'view-distance', 'number', {default:'10'})}
        ${this._field(Lang.t('sv.cfg.sim_distance'), 'simulation-distance', 'number', {default:'10'})}
        ${this._field(Lang.t('sv.cfg.max_world'), 'max-world-size', 'number', {default:'29999984'})}
        ${this._field(Lang.t('sv.cfg.gen_structures'), 'generate-structures', 'toggle', {default:'true'})}
        ${this._saveBtn()}`;
    },

    // --- Sous-onglet Protocoles ---
    _protocolsSub(p) {
        return `
        <div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;margin-bottom:20px;">
            <h3 style="margin:0 0 8px;font-size:15px;">RCON (Remote Console)</h3>
            <p style="color:var(--text-muted);font-size:12px;margin-bottom:12px;">${Lang.t('sv.cfg.rcon_desc')}</p>
            ${this._field(Lang.t('sv.cfg.enable_rcon'), 'enable-rcon', 'toggle')}
            ${this._field(Lang.t('sv.cfg.rcon_port'), 'rcon.port', 'number', {default:'25575'})}
            ${this._field(Lang.t('sv.cfg.rcon_pass'), 'rcon.password', 'text', {placeholder:Lang.t('sv.cfg.rcon_pass')})}
        </div>
        <div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;">
            <h3 style="margin:0 0 8px;font-size:15px;">Query</h3>
            <p style="color:var(--text-muted);font-size:12px;margin-bottom:12px;">${Lang.t('sv.cfg.query_desc')}</p>
            ${this._field(Lang.t('sv.cfg.enable_query'), 'enable-query', 'toggle')}
            ${this._field(Lang.t('sv.cfg.query_port'), 'query.port', 'number', {default:'25565'})}
        </div>
        ${this._saveBtn()}`;
    },

    // --- Sous-onglet Pack de ressources ---
    _resourcePackSub(p) {
        return `
        <div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;margin-bottom:16px;">
            <p style="color:var(--text-muted);font-size:12px;margin-bottom:16px;">
                ${Lang.t('sv.cfg.rp_desc')}
            </p>
            ${this._field(Lang.t('sv.cfg.rp_url'), 'resource-pack', 'text', {placeholder:'https://example.com/pack.zip'})}
            ${this._field(Lang.t('sv.cfg.rp_sha1'), 'resource-pack-sha1', 'text', {placeholder:'Hash SHA-1'})}
            ${this._field(Lang.t('sv.cfg.rp_prompt'), 'resource-pack-prompt', 'text', {placeholder:''})}
            ${this._field(Lang.t('sv.cfg.rp_required'), 'require-resource-pack', 'toggle')}
        </div>
        ${this._saveBtn()}`;
    },

    // --- Sous-onglet Hébergement ---
    _hostingSub(p) {
        const s = this._serverData;
        return `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:20px;">
            <div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;">
                <div style="font-size:12px;color:var(--text-muted);">${Lang.t('sv.cfg.server_type')}</div>
                <div style="font-size:15px;margin-top:4px;font-weight:600;">${esc(s.game_type || 'minecraft')}</div>
            </div>
            <div style="background:var(--bg-elev-1);padding:16px;border-radius:10px;">
                <div style="font-size:12px;color:var(--text-muted);">Version</div>
                <div style="font-size:15px;margin-top:4px;font-weight:600;">${esc(s.version || 'LATEST')}</div>
            </div>
        </div>
        <h3 style="font-size:15px;margin-bottom:12px;">${Lang.t('sv.cfg.resources')}</h3>
        <div style="margin-bottom:20px;">
            <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
                <label class="form-label" style="margin:0;">${Lang.t('sv.cfg.memory')}</label>
                <span id="sv-ram-val" style="font-family:monospace;font-weight:700;color:var(--info);font-size:16px;">${((s.memory_mb||1024) / 1024).toFixed(1).replace(/\.0$/, '')} Go</span>
            </div>
            <input type="range" id="sv-ram-slider" min="0.5" max="16" step="0.5" value="${((s.memory_mb||1024) / 1024).toFixed(1)}"
                style="width:100%;accent-color:var(--info);cursor:pointer;"
                oninput="document.getElementById('sv-ram-val').textContent=parseFloat(this.value).toFixed(1).replace(/\\.0$/,'')+' Go'" />
            <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted);margin-top:4px;">
                <span>0.5 Go</span><span>16 Go</span>
            </div>
        </div>
        <div style="margin-bottom:20px;">
            <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
                <label class="form-label" style="margin:0;">CPU</label>
                <span id="sv-cpu-val" style="font-family:monospace;font-weight:700;color:var(--accent-orange);font-size:16px;">${s.cpu_percent||100}%</span>
            </div>
            <input type="range" id="sv-cpu-slider" min="25" max="400" step="25" value="${s.cpu_percent||100}"
                style="width:100%;accent-color:var(--accent-orange);cursor:pointer;"
                oninput="document.getElementById('sv-cpu-val').textContent=this.value+'%'" />
            <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted);margin-top:4px;">
                <span>25% (¼ core)</span><span>400% (4 cores)</span>
            </div>
        </div>
        <div style="display:flex;align-items:center;gap:12px;">
            <button class="btn btn-primary" onclick="SvSettings._saveResources()">${Lang.t('sv.cfg.apply_resources')}</button>
            <span id="sv-res-msg" style="font-size:13px;"></span>
        </div>

        ${s.access_level === 'owner' ? `<!-- Zone dangereuse : propriétaire ou admin -->
        <div style="margin-top:32px;padding:20px;border-radius:10px;border:1px solid rgba(248,113,113,0.3);background:rgba(248,113,113,0.05);">
            <h3 style="margin:0 0 8px;font-size:15px;color:var(--danger);">${Lang.t('sv.cfg.danger_zone')}</h3>
            <p style="color:var(--text-muted);font-size:12px;margin-bottom:16px;">
                ${Lang.t('sv.cfg.danger_desc')}
            </p>
            <div id="sv-del-zone">
                <button class="btn" style="background:var(--danger);color:white;" onclick="SvSettings._showDeleteConfirm()">
                    ${Lang.t('sv.delete')}
                </button>
            </div>
            <div id="sv-del-confirm" style="display:none;margin-top:12px;padding:14px;background:rgba(248,113,113,0.1);border-radius:8px;border:1px solid var(--danger);">
                <p style="font-size:13px;color:var(--danger);margin-bottom:10px;">
                    ${Lang.t('sv.delete_confirm_text')} <strong>${esc(s.name)}</strong>
                </p>
                <div style="display:flex;gap:8px;align-items:center;">
                    <input id="sv-del-input" class="form-input" placeholder="${esc(s.name)}" style="flex:1;border-color:var(--danger);" />
                    <button class="btn" style="background:var(--danger);color:white;" data-sname="${esc(s.name)}" onclick="Auth.unSeulEnvoi(this, () => SvSettings._confirmDelete(this.dataset.sname))">
                        ${Lang.t('sv.cfg.delete_btn')}
                    </button>
                    <button class="btn btn-secondary" onclick="document.getElementById('sv-del-confirm').style.display='none'">
                        ${Lang.t('common.cancel')}
                    </button>
                </div>
                <div id="sv-del-msg" style="font-size:13px;margin-top:8px;"></div>
            </div>
        </div>` : ''}`;
    },

    /** Mémoire et options Java attendent le prochain (re)démarrage ; sinon, le texte `fait`. */
    _quand(moment, fait) {
        return Lang.t({ restart: 'sv.cfg.at_restart', start: 'sv.cfg.at_start' }[moment] || fait);
    },

    async _saveResources() {
        const ramGb = parseFloat(document.getElementById('sv-ram-slider').value);
        const ram = Math.round(ramGb * 1024);
        const cpu = parseInt(document.getElementById('sv-cpu-slider').value);
        const msg = document.getElementById('sv-res-msg');
        if (msg) { msg.style.color = 'var(--info)'; msg.textContent = '⏳...'; }
        const r = await Auth.apiCall(`/api/servers/${this._serverId}/resources`, {
            method: 'PUT', body: JSON.stringify({memory_mb: ram, cpu_percent: cpu})
        });
        if (r && r.ok) {
            if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = this._quand((await r.json()).applies_at, 'sv.cfg.res_applied'); }
            Object.assign(this._serverData, {memory_mb: ram, cpu_percent: cpu});
        } else {
            if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = await Auth.motif(r); }
        }
    },

    // --- Sous-onglet JVM / Java ---
    _jvmSub(p) {
        const s = this._serverData;
        const currentFlags = s.jvm_flags || '';

        const presets = [
            {
                id: 'aikar',
                name: Lang.t('sv.cfg.jvm_aikar'),
                desc: Lang.t('sv.cfg.jvm_aikar_desc'),
                flags: '-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+AlwaysPreTouch -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M -XX:G1ReservePercent=20 -XX:G1HeapWastePercent=5 -XX:G1MixedGCCountTarget=4 -XX:InitiatingHeapOccupancyPercent=15 -XX:G1MixedGCLiveThresholdPercent=90 -XX:G1RSetUpdatingPauseTimePercent=5 -XX:SurvivorRatio=32 -XX:+PerfDisableSharedMem -XX:MaxTenuringThreshold=1'
            },
            {
                id: 'performance',
                name: Lang.t('sv.cfg.jvm_perf'),
                desc: Lang.t('sv.cfg.jvm_perf_desc'),
                flags: '-XX:+UseG1GC -XX:+OptimizeStringConcat -XX:+UseCompressedOops'
            },
            {
                id: 'lowram',
                name: Lang.t('sv.cfg.jvm_lowram'),
                desc: Lang.t('sv.cfg.jvm_lowram_desc'),
                flags: '-XX:+UseSerialGC -XX:+OptimizeStringConcat'
            },
            {
                id: 'none',
                name: Lang.t('sv.cfg.jvm_none'),
                desc: Lang.t('sv.cfg.jvm_none_desc'),
                flags: ''
            },
        ];

        return `
        <div style="background:rgba(251,146,60,0.1);padding:16px;border-radius:10px;margin-bottom:20px;border:1px solid rgba(251,146,60,0.2);">
            <div style="font-size:13px;color:var(--text-muted);">${Lang.t('sv.cfg.jvm_info')}</div>
        </div>

        <div style="font-weight:600;margin-bottom:12px;">${Lang.t('sv.cfg.jvm_presets')}</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:20px;">
            ${presets.map(pr => `
                <div style="background:var(--bg-elev-1);padding:12px;border-radius:8px;cursor:pointer;border:2px solid var(--border);transition:all .15s;"
                    onclick="document.getElementById('sv-jvm-textarea').value='${pr.flags.replace(/'/g, "\\\'")}';"                    onmouseover="this.style.borderColor='var(--info)'"
                    onmouseout="this.style.borderColor='var(--border)'">
                    <div style="font-size:13px;font-weight:600;">${esc(pr.name)}</div>
                    <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${esc(pr.desc)}</div>
                </div>
            `).join('')}
        </div>

        <div style="font-weight:600;margin-bottom:8px;">${Lang.t('sv.cfg.jvm_custom')}</div>
        <textarea id="sv-jvm-textarea" class="form-input" rows="5" style="font-family:monospace;font-size:12px;resize:vertical;">${esc(currentFlags)}</textarea>
        <div style="font-size:11px;color:var(--text-muted);margin-top:4px;">${Lang.t('sv.cfg.jvm_hint')}</div>

        <div style="margin-top:16px;display:flex;align-items:center;gap:12px;">
            <button class="btn btn-primary" onclick="SvSettings._saveJvm()">${Lang.t('sv.cfg.jvm_save')}</button>
            <span id="sv-jvm-msg" style="font-size:13px;"></span>
        </div>`;
    },

    async _saveJvm() {
        const flags = document.getElementById('sv-jvm-textarea')?.value?.trim() || '';
        const msg = document.getElementById('sv-jvm-msg');
        if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.cfg.jvm_saving'); }
        const r = await Auth.apiCall(`/api/servers/${this._serverId}/jvm-flags`, {
            method: 'PUT', body: JSON.stringify({ jvm_flags: flags })
        });
        if (r && r.ok) {
            const data = await r.json();
            if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = this._quand(data.applies_at, 'sv.cfg.jvm_saved'); }
            this._serverData.jvm_flags = data.jvm_flags;
        } else {
            const err = r ? await r.json().catch(() => ({})) : {};
            if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = err.detail || Lang.t('common.error'); }
        }
    },

    // --- Suppression du serveur ---

    _showDeleteConfirm() {
        document.getElementById('sv-del-confirm').style.display = 'block';
        document.getElementById('sv-del-input').value = '';
        document.getElementById('sv-del-input').focus();
    },

    async _confirmDelete(serverName) {
        const input = document.getElementById('sv-del-input')?.value?.trim();
        const msg = document.getElementById('sv-del-msg');

        if (input !== serverName) {
            if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = Lang.t('sv.cfg.delete_name_mismatch'); }
            return;
        }

        if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.cfg.deleting'); }

        const id = this._serverId;
        const r = await Auth.apiCall(`/api/servers/${id}`, { method: 'DELETE' });
        if (r && r.ok) {
            await ServerView._serveurSupprime(r, id);
        } else {
            const err = r ? await r.json().catch(() => ({})) : {};
            if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = `${err.detail || Lang.t('common.error')}`; }
        }
    },
};
