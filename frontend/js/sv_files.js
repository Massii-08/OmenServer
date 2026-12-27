/**
 * SvFiles — Explorateur de fichiers style Minestrator.
 * Navigation, édition avancée, création, suppression de fichiers.
 */
const SvFiles = {
    _serverId: null,
    _currentPath: '/',
    _editing: null,
    _lecture: null,     // dernière lecture demandée (dossier ou fichier) : les précédentes sont ignorées

    render(serverId) {
        this._serverId = serverId;
        this._currentPath = '/';
        this._editing = null;
        setTimeout(() => this._loadDir(), 50);
        return `
        <h2>${Lang.t('sv.files.title')}</h2>
        <p style="color:var(--text-muted);font-size:13px;margin-bottom:12px;">${Lang.t('sv.files.desc')}</p>
        <div id="sv-files-quickaccess" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;">
            ${['server.properties','spigot.yml','bukkit.yml','config/paper-global.yml','ops.json','whitelist.json'].map(f =>
                `<button class="btn btn-secondary btn-sm" onclick="SvFiles._openFile('/${f}')" style="font-size:11px;">${this._fileIcon(f)} ${f.split('/').pop()}</button>`
            ).join('')}
        </div>
        <div id="sv-files-toolbar" style="display:flex;gap:8px;margin-bottom:12px;align-items:center;">
            <div id="sv-files-breadcrumb" style="flex:1;font-size:13px;"></div>
            <button class="btn btn-primary btn-sm" onclick="document.getElementById('sv-file-upload').click()">${Lang.t('sv.files.upload')}</button>
            <input type="file" id="sv-file-upload" multiple style="display:none;" onchange="SvFiles._uploadFiles(this.files)" />
            <button class="btn btn-secondary btn-sm" onclick="SvFiles._promptNewFile()">${Lang.t('sv.files.new_file')}</button>
            <button class="btn btn-secondary btn-sm" onclick="SvFiles._promptMkdir()">${Lang.t('sv.files.new_folder')}</button>
        </div>
        <div id="sv-upload-progress" style="display:none;margin-bottom:10px;"></div>
        <div id="sv-files-content"><div style="color:var(--text-muted)">⏳ ${Lang.t('common.loading')}</div></div>`;
    },

    _breadcrumb() {
        const parts = this._currentPath.split('/').filter(Boolean);
        let html = `<span style="cursor:pointer;color:var(--info);" onclick="SvFiles._navigate('/')">Home</span>`;
        let path = '';
        for (const part of parts) {
            path += '/' + part;
            // un nom de dossier est libre : il voyage dans data-chemin, jamais dans le code du onclick
            html += ` <span style="color:var(--text-muted);">/</span> <span style="cursor:pointer;color:var(--info);" data-chemin="${esc(path)}" onclick="SvFiles._navigate(this.dataset.chemin)">${esc(part)}</span>`;
        }
        return html;
    },

    async _loadDir() {
        const el = document.getElementById('sv-files-content');
        const bc = document.getElementById('sv-files-breadcrumb');
        if (!el || this._editing) return;   // un fichier est ouvert : ne pas jeter ce qu'on y écrit
        if (bc) bc.innerHTML = this._breadcrumb();
        el.innerHTML = `<div style="color:var(--text-muted)">⏳ ${Lang.t('common.loading')}</div>`;

        const lecture = this._lecture = {};
        const r = await Auth.apiCall(`/api/servers/${this._serverId}/files?path=${encodeURIComponent(this._currentPath)}`);
        const data = r && r.ok ? await r.json() : { error: await Auth.motif(r) };
        if (lecture !== this._lecture) return;
        if (data.error) { el.innerHTML = `<div style="color:var(--danger)">${esc(data.error)}</div>`; return; }
        const files = data.files || [];

        if (files.length === 0) {
            el.innerHTML = `<div style="text-align:center;padding:30px;color:var(--text-muted);">${Lang.t('sv.files.empty')}</div>`;
            return;
        }

        let html = `<table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead><tr style="border-bottom:2px solid var(--border);text-align:left;">
                <th style="padding:8px;">${Lang.t('sv.files.name')}</th>
                <th style="padding:8px;width:100px;">${Lang.t('sv.files.size')}</th>
                <th style="padding:8px;width:150px;">${Lang.t('sv.files.modified')}</th>
                <th style="padding:8px;width:80px;"></th>
            </tr></thead><tbody>`;

        if (this._currentPath !== '/') {
            const parent = this._currentPath.split('/').slice(0, -1).join('/') || '/';
            html += `<tr style="cursor:pointer;border-bottom:1px solid var(--border);" data-chemin="${esc(parent)}" onclick="SvFiles._navigate(this.dataset.chemin)">
                <td style="padding:8px;">⬆<strong>..</strong></td><td></td><td></td><td></td></tr>`;
        }

        for (const f of files) {
            const fullPath = (this._currentPath === '/' ? '' : this._currentPath) + '/' + f.name;
            const size = f.is_dir ? '—' : this._formatSize(f.size);
            const icon = f.is_dir ? '' : this._fileIcon(f.name);
            // safePath/safeName : escape JS-string (\, ') PUIS HTML-attr (esc couvre " < > & ')
            // → ni le contexte JS ni l'attribut double-quote ne peuvent être cassés par un nom hostile.
            const safePath = esc(fullPath.replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
            const safeName = esc(f.name.replace(/\\/g, "\\\\").replace(/'/g, "\\'"));

            if (f.is_dir) {
                html += `<tr style="cursor:pointer;border-bottom:1px solid var(--border);" onmouseover="this.style.background='rgba(96,165,250,0.05)'" onmouseout="this.style.background='transparent'" onclick="SvFiles._navigate('${safePath}')">
                    <td style="padding:8px;">${icon} <strong>${esc(f.name)}</strong></td>
                    <td style="padding:8px;color:var(--text-muted);">${size}</td>
                    <td style="padding:8px;color:var(--text-muted);font-size:11px;">${esc(f.modified)}</td>
                    <td style="padding:8px;text-align:right;">
                        <button class="btn btn-sm btn-secondary" onclick="event.stopPropagation();SvFiles._rename('${safePath}','${safeName}')" title="${Lang.t('sv.files.rename')}">${Lang.t('sv.files.rename')}</button>
                        <button class="btn btn-sm btn-danger" onclick="event.stopPropagation();SvFiles._delete('${safePath}')" title="${Lang.t('common.delete')}">${Lang.t('common.delete')}</button>
                    </td>
                </tr>`;
            } else {
                const editable = this._isEditable(f.name);
                html += `<tr style="cursor:pointer;border-bottom:1px solid var(--border);" onmouseover="this.style.background='rgba(96,165,250,0.05)'" onmouseout="this.style.background='transparent'" onclick="${editable ? `SvFiles._openFile('${safePath}')` : ''}">
                    <td style="padding:8px;">${icon} ${esc(f.name)}</td>
                    <td style="padding:8px;color:var(--text-muted);">${size}</td>
                    <td style="padding:8px;color:var(--text-muted);font-size:11px;">${esc(f.modified)}</td>
                    <td style="padding:8px;text-align:right;">
                        <button class="btn btn-sm btn-secondary" onclick="event.stopPropagation();SvFiles._rename('${safePath}','${safeName}')" title="${Lang.t('sv.files.rename')}">${Lang.t('sv.files.rename')}</button>
                        <button class="btn btn-sm btn-danger" onclick="event.stopPropagation();SvFiles._delete('${safePath}')" title="${Lang.t('common.delete')}">${Lang.t('common.delete')}</button>
                    </td>
                </tr>`;
            }
        }
        html += '</tbody></table>';
        el.innerHTML = html;
    },

    _navigate(path) {
        this._currentPath = path;
        this._editing = null;
        this._loadDir();
    },

    _isEditable(name) {
        const ext = name.split('.').pop().toLowerCase();
        return ['yml','yaml','properties','json','txt','log','cfg','conf','ini','toml','xml','sh','bat','md','csv','env'].includes(ext);
    },

    async _openFile(path) {
        const el = document.getElementById('sv-files-content');
        const bc = document.getElementById('sv-files-breadcrumb');
        if (!el) return;
        this._editing = path;
        const fileName = path.split('/').pop();
        if (bc) bc.innerHTML = this._breadcrumb() + ` <span style="color:var(--text-muted);">/</span> <span style="color:var(--accent);">${esc(fileName)}</span>`;
        el.innerHTML = `<div style="color:var(--text-muted)">${Lang.t('sv.files.loading_file')}</div>`;

        const lecture = this._lecture = {};
        const r = await Auth.apiCall(`/api/servers/${this._serverId}/files/content?path=${encodeURIComponent(path)}`);
        if (lecture !== this._lecture) return;
        if (!r || !r.ok) {
            el.innerHTML = `<div style="color:var(--danger)">${Lang.t('sv.files.cant_read')}</div><br><button class="btn btn-secondary btn-sm" onclick="SvFiles._navigate(SvFiles._currentPath)">${Lang.t('sv.files.back')}</button>`;
            return;
        }
        const data = await r.json();
        if (lecture !== this._lecture) return;
        const lineCount = (data.content || '').split('\n').length;

        el.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <div style="display:flex;align-items:center;gap:8px;">
                <button class="btn btn-secondary btn-sm" onclick="SvFiles._navigate(SvFiles._currentPath)">${Lang.t('sv.files.back')}</button>
                <span style="font-weight:600;font-size:14px;">${this._fileIcon(fileName)} ${esc(data.filename)}</span>
                <span style="font-size:11px;color:var(--text-muted);">${lineCount} ${Lang.t('sv.files.lines')}</span>
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
                <span id="sv-file-msg" style="font-size:12px;"></span>
                <span style="font-size:11px;color:var(--text-muted);">${Lang.t('sv.files.save_hint')}</span>
                <button class="btn btn-primary btn-sm" data-chemin="${esc(path)}" onclick="SvFiles._saveFile(this.dataset.chemin)">${Lang.t('sv.files.save')}</button>
            </div>
        </div>
        <div style="position:relative;border:1px solid var(--border);border-radius:8px;overflow:hidden;">
            <div style="display:flex;">
                <div id="sv-file-lines" style="width:45px;background:rgba(0,0,0,0.2);padding:12px 8px;text-align:right;font-family:'Fira Code',monospace;font-size:12px;line-height:1.6;color:var(--text-muted);user-select:none;overflow:hidden;">
                    ${Array.from({length: lineCount}, (_, i) => i + 1).join('<br>')}
                </div>
                <textarea id="sv-file-editor" spellcheck="false" style="flex:1;height:calc(100vh - 320px);min-height:400px;font-family:'Fira Code','Courier New',monospace;font-size:12px;background:var(--bg-elev-1);color:var(--text);border:none;padding:12px;resize:none;line-height:1.6;tab-size:4;outline:none;white-space:pre;overflow-wrap:normal;overflow-x:auto;"></textarea>
            </div>
        </div>`;

        const editor = document.getElementById('sv-file-editor');
        if (editor) {
            // .value garde le fichier à l'identique (dans le HTML, une 1re ligne vide se perd)
            editor.value = data.content || '';
            editor.addEventListener('keydown', (e) => {
                if (e.key === 'Tab') {
                    e.preventDefault();
                    const start = editor.selectionStart;
                    const end = editor.selectionEnd;
                    editor.value = editor.value.substring(0, start) + '    ' + editor.value.substring(end);
                    editor.selectionStart = editor.selectionEnd = start + 4;
                }
                if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                    e.preventDefault();
                    SvFiles._saveFile(path);
                }
            });
            editor.addEventListener('scroll', () => {
                const lines = document.getElementById('sv-file-lines');
                if (lines) lines.scrollTop = editor.scrollTop;
            });
            editor.addEventListener('input', () => {
                const lines = document.getElementById('sv-file-lines');
                if (lines) {
                    const count = editor.value.split('\n').length;
                    lines.innerHTML = Array.from({length: count}, (_, i) => i + 1).join('<br>');
                }
            });
        }
    },

    async _saveFile(path) {
        const textarea = document.getElementById('sv-file-editor');
        const msg = document.getElementById('sv-file-msg');
        if (!textarea) return;
        if (msg) { msg.style.color = 'var(--info)'; msg.textContent = Lang.t('sv.files.saving'); }

        const r = await Auth.apiCall(`/api/servers/${this._serverId}/files/content`, {
            method: 'PUT', body: JSON.stringify({path, content: textarea.value})
        });
        if (r && r.ok) {
            if (msg) { msg.style.color = 'var(--accent)'; msg.textContent = Lang.t('sv.files.saved'); }
            setTimeout(() => { if (msg) msg.textContent = ''; }, 2000);
        } else {
            if (msg) { msg.style.color = 'var(--danger)'; msg.textContent = await Auth.motif(r); }
        }
    },

    async _delete(path) {
        if (!confirm(`${Lang.t('sv.files.delete_confirm')} ${path.split('/').pop()} ?`)) return;
        await this._changer(this._serverId, `?path=${encodeURIComponent(path)}`, 'DELETE');
    },

    /** Modifie un fichier ou un dossier, montre un éventuel refus, puis relit le dossier. Vrai si c'est fait. */
    async _changer(serveur, suite, method, corps) {
        const r = await Auth.apiCall(`/api/servers/${serveur}/files${suite}`, {
            method, ...(corps ? {body: JSON.stringify(corps)} : {})
        });
        const fait = !!r && r.ok;
        if (!fait) Toast.error(await Auth.motif(r));
        this._loadDir();
        return fait;
    },

    /**
     * Le serveur écrase sans prévenir : un nom déjà pris est refusé ici.
     * On relit le dossier visé : la liste à l'écran peut manquer encore, ou être celle d'un autre dossier.
     */
    async _nomLibre(serveur, path) {
        const coupe = path.lastIndexOf('/'), name = path.slice(coupe + 1);
        const r = await Auth.apiCall(`/api/servers/${serveur}/files?path=${encodeURIComponent(path.slice(0, coupe) || '/')}`);
        if (!r || !r.ok) { Toast.error(await Auth.motif(r)); return false; }
        if (!((await r.json()).files || []).some(f => f.name === name)) return true;
        Toast.error(Lang.t('sv.files.exists').replace('{name}', () => name));
        return false;
    },

    async _rename(path, oldName) {
        const newName = prompt(Lang.t('sv.files.rename_prompt'), oldName);
        if (!newName || newName === oldName) return;
        const serveur = this._serverId, new_path = path.slice(0, path.lastIndexOf('/') + 1) + newName;
        if (await this._nomLibre(serveur, new_path)) await this._changer(serveur, '/rename', 'POST', {old_path: path, new_path});
    },

    /** Crée un fichier ou un dossier, et le dit : un fichier ouvert cache la liste. */
    async _creer(name, suite, method, corps) {
        const serveur = this._serverId, path = (this._currentPath === '/' ? '' : this._currentPath) + '/' + name;
        if (await this._nomLibre(serveur, path) && await this._changer(serveur, suite, method, {path, ...corps})) {
            Toast.success(Lang.t('sv.files.created').replace('{name}', () => name));
        }
    },

    async _promptMkdir() {
        const name = prompt(Lang.t('sv.files.new_folder_prompt'));
        if (name) await this._creer(name, '/mkdir', 'POST');
    },

    async _promptNewFile() {
        const name = prompt(Lang.t('sv.files.new_file_prompt'));
        if (name) await this._creer(name, '/content', 'PUT', {content: ''});
    },

    _formatSize(bytes) {
        if (bytes < 1024) return bytes + ' o';
        if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' Ko';
        return (bytes / 1048576).toFixed(1) + ' Mo';
    },

    _fileIcon(name) {
        const ext = name.split('.').pop().toLowerCase();
        const icons = {yml:'',yaml:'',properties:'',json:'',txt:'',log:'',jar:'',zip:'',gz:'',tar:'',sh:'',bat:'',xml:'',toml:'',cfg:'',conf:'',ini:'',md:'',csv:'',png:'',jpg:'',gif:''};
        return icons[ext] || '';
    },

    async _uploadFiles(fileList) {
        if (!fileList || fileList.length === 0) return;
        const prog = document.getElementById('sv-upload-progress');
        if (prog) { prog.style.display = 'block'; }

        // Figés au départ : on peut changer de dossier (ou de serveur) pendant l'envoi
        const url = `/api/servers/${this._serverId}/files/upload`, dossier = this._currentPath;
        let success = 0, fail = 0, motif = '';
        for (let i = 0; i < fileList.length; i++) {
            const f = fileList[i];
            if (prog) {
                prog.innerHTML = `<div style="padding:8px 12px;background:var(--bg-elev-1);border-radius:6px;font-size:12px;">
                    ⏳ Upload ${i+1}/${fileList.length} : <strong>${esc(f.name)}</strong> (${(f.size/1024/1024).toFixed(2)} Mo)...
                </div>`;
            }

            const formData = new FormData();
            formData.append('file', f);
            formData.append('path', dossier);

            const r = await Auth.apiCall(url, { method: 'POST', body: formData });
            if (r && r.ok) success++;
            else { fail++; motif = `${f.name} : ${await Auth.motif(r)}`; }
        }

        const inp = document.getElementById('sv-file-upload');
        if (inp) inp.value = '';

        if (prog) {
            const color = fail === 0 ? 'var(--accent)' : 'var(--danger)';
            prog.innerHTML = `<div style="padding:8px 12px;background:var(--bg-elev-1);border-radius:6px;font-size:12px;color:${color};">
                ${success} ${Lang.t('sv.files.uploaded')}${fail > 0 ? `, ${fail} ${Lang.t('sv.files.upload_errors')} — ${esc(motif)}` : ''}
            </div>`;
            if (fail === 0) setTimeout(() => { prog.style.display = 'none'; }, 4000);
        }

        this._loadDir();
    },
};
