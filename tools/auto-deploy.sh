#!/usr/bin/env bash
# Déploiement automatique d'OmenServer, lancé chaque minute par cron.
# Mode d'emploi, installation et retour arrière : docs/deploiement.md
#
# Un commit de main n'est mis en service que si sa CI est verte. Si le site ne
# répond pas bien ensuite, on revient au commit précédent (et à ses dépendances)
# et le commit fautif n'est plus jamais repris tout seul.
#
# Ce fichier s'exécute depuis une COPIE hors du dépôt : il remplace cette copie
# lui-même après chaque déploiement réussi.
#
# Ne supprime jamais un fichier non suivi par git (data/, .env, venv/…) : aucun
# « git clean » ici, exprès.
set -u
export PATH="${PATH:-}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export GIT_TERMINAL_PROMPT=0

DEPOT="${OMEN_DEPOT:-$HOME/Projet serveur}"
ETAT="${OMEN_ETAT:-$HOME/.local/state/omen-deploy}"
JOURNAL="${OMEN_JOURNAL:-$HOME/deploy.log}"
GITHUB="${OMEN_GITHUB:-Massii-08/OmenServer}"
SANTE_URL="${OMEN_SANTE_URL:-http://127.0.0.1:8000/api/health}"
SANTE_MAX="${OMEN_SANTE_MAX:-60}"          # secondes accordées au démarrage
CI_ATTENTE="${OMEN_CI_ATTENTE:-120}"       # délai entre 2 questions à GitHub
CI_ROUGE="${OMEN_CI_ROUGE:-900}"           # idem quand la CI est rouge (relance ?)
CI_PANNE="${OMEN_CI_PANNE:-300}"           # idem quand GitHub ne répond pas
PYTHON_VENV="$DEPOT/venv/bin/python"

# ── Outils ──────────────────────────────────────────────────────────────────

log() {
    printf '%s | %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$JOURNAL"
    printf '%s' "$1" > "$ETAT/dernier-message"
    if [ -t 1 ]; then printf '%s\n' "$1"; fi
}

# Pour les états qui durent : une ligne au changement, pas une par minute.
log_une_fois() {
    [ "$(cat "$ETAT/dernier-message" 2>/dev/null)" = "$1" ] || log "$1"
}

# 9>&- : un « git gc » laissé en fond par git ne doit pas hériter du verrou.
git_() { git -C "$DEPOT" "$@" 9>&-; }

borne() {   # borne <secondes> commande… (sans effet si `timeout` manque)
    local duree="$1"; shift
    if command -v timeout >/dev/null 2>&1; then timeout "$duree" "$@"; else "$@"; fi
}

court() { printf '%.8s' "$1"; }

est_refuse() { grep -q "^$1" "$ETAT/refuses" 2>/dev/null; }
refuser() { est_refuse "$1" || printf '%s %s\n' "$1" "$2" >> "$ETAT/refuses"; }

# ── CI GitHub ───────────────────────────────────────────────────────────────

# Rend : vert | rouge | attente | absent | injoignable | patience
# « patience » = question déjà posée il y a peu (60 requêtes/h par IP sans jeton).
etat_ci() {
    local sha="$1" maintenant vu_sha="" suivante=0 verdict="" code delai
    maintenant="$(date +%s)"
    if [ -f "$ETAT/ci" ]; then read -r vu_sha suivante verdict < "$ETAT/ci"; fi
    if [ "$vu_sha" = "$sha" ]; then
        if [ "$verdict" = vert ]; then echo vert; return; fi
        if [ "$maintenant" -lt "$suivante" ]; then echo patience; return; fi
    fi
    code="$(curl -sS -m 20 -o "$ETAT/ci.json" -w '%{http_code}' \
        -H 'Accept: application/vnd.github+json' \
        "https://api.github.com/repos/$GITHUB/actions/workflows/ci.yml/runs?head_sha=$sha&event=push&branch=main&per_page=10" \
        2>/dev/null)"
    verdict=injoignable
    if [ "$code" = 200 ]; then
        verdict="$(python3 -I - "$sha" "$ETAT/ci.json" 2>/dev/null <<'PY'
import json, sys
sha, chemin = sys.argv[1:]
with open(chemin, encoding="utf-8") as f:
    runs = json.load(f)["workflow_runs"]
runs = [r for r in runs if r["head_sha"] == sha and r["event"] == "push"
        and r["head_branch"] == "main"]
if not runs:
    print("absent")
else:
    run = max(runs, key=lambda r: r["id"])
    if run["status"] != "completed":
        print("attente")
    else:
        print("vert" if run["conclusion"] == "success" else "rouge")
PY
)" || verdict=injoignable
        verdict="${verdict:-injoignable}"
    fi
    case "$verdict" in
        rouge) delai="$CI_ROUGE" ;;
        injoignable) delai="$CI_PANNE" ;;
        *) delai="$CI_ATTENTE" ;;
    esac
    printf '%s %s %s\n' "$sha" "$((maintenant + delai))" "$verdict" > "$ETAT/ci"
    echo "$verdict"
}

# ── Service ─────────────────────────────────────────────────────────────────

# shellcheck disable=SC2024  # le journal appartient à l'utilisateur, pas à root
redemarrer() { sudo -n systemctl restart omenserver >> "$JOURNAL" 2>&1 9>&-; }

# Bon = HTTP 200, status « healthy » ET c'est bien le commit attendu qui tourne.
# Un commit d'avant le champ « commit » est accepté sans cette dernière preuve.
sante_ok() {
    local sha="$1" fin code
    fin=$((SECONDS + SANTE_MAX))
    while :; do
        code="$(curl -s -m 5 -o "$ETAT/sante.json" -w '%{http_code}' "$SANTE_URL" 2>/dev/null)"
        if [ "$code" = 200 ] && python3 -I - "$sha" "$ETAT/sante.json" 2>/dev/null <<'PY'
import json, sys
sha, chemin = sys.argv[1:]
with open(chemin, encoding="utf-8") as f:
    corps = json.load(f)
commit = corps.get("commit") or "unknown"
sys.exit(0 if corps.get("status") == "healthy"
         and (commit == "unknown" or sha.startswith(commit)) else 1)
PY
        then return 0; fi
        [ "$SECONDS" -lt "$fin" ] || return 1
        sleep 2
    done
}

# ── Dépendances ─────────────────────────────────────────────────────────────

fichier_deps() {
    if git_ cat-file -e "$1:requirements-prod.txt" 2>/dev/null
    then echo requirements-prod.txt; else echo requirements.txt; fi
}
empreinte_deps() { git_ rev-parse -q --verify "$1:$(fichier_deps "$1")"; }

pip_() {
    borne 900 "$PYTHON_VENV" -m pip --disable-pip-version-check --no-input "$@" 9>&-
}

# Installe les versions du commit AVANT de changer le code : si pip échoue, le
# code en service n'a pas bougé.
installer_deps() {
    local sha="$1"
    # Déjà présent = reprise après coupure : la photo d'origine est la bonne.
    if [ ! -f "$ETAT/deps-avant.txt" ]; then
        pip_ freeze > "$ETAT/deps-avant.tmp" 2>> "$JOURNAL" || return 1
        grep -E '^[A-Za-z0-9._-]+==' "$ETAT/deps-avant.tmp" > "$ETAT/deps-avant.txt" \
            || { rm -f "$ETAT/deps-avant.txt"; return 1; }
    fi
    git_ show "$sha:$(fichier_deps "$sha")" > "$ETAT/deps-cible.txt" || return 1
    pip_ install -q -r "$ETAT/deps-cible.txt" >> "$JOURNAL" 2>&1
}

restaurer_deps() {
    [ -f "$ETAT/deps-avant.txt" ] || return 0
    if ! pip_ install -q --no-deps -r "$ETAT/deps-avant.txt" >> "$JOURNAL" 2>&1; then
        log "CRITIQUE : anciennes dépendances non restaurées ; liste gardée dans $ETAT/deps-a-restaurer.txt"
        cp "$ETAT/deps-avant.txt" "$ETAT/deps-a-restaurer.txt"
        return 1
    fi
}

# ── Déploiement ─────────────────────────────────────────────────────────────

terminer() { rm -f "$ETAT/en-cours" "$ETAT/deps-avant.txt" "$ETAT/deps-avant.tmp"; }

# Un commit ou une modification faits directement sur le serveur restent
# récupérables : git for-each-ref refs/sauvegarde-deploy
sauver_travail_local() {
    local cible="$1" quand marque
    quand="$(date +%Y%m%d-%H%M%S)"
    if ! git_ merge-base --is-ancestor HEAD "$cible" \
        && ! git_ merge-base --is-ancestor HEAD origin/main; then
        git_ update-ref "refs/sauvegarde-deploy/$quand-commits" HEAD
        log "Commits locaux non poussés sauvés : refs/sauvegarde-deploy/$quand-commits"
    fi
    marque="$(git_ stash create 2>/dev/null)"
    if [ -n "$marque" ]; then
        git_ update-ref "refs/sauvegarde-deploy/$quand-modifs" "$marque"
        log "Modifications locales sauvées : refs/sauvegarde-deploy/$quand-modifs"
    fi
}

basculer() {   # met les fichiers suivis au commit voulu, rien d'autre
    # Verrou git oublié par une coupure de courant : bloquerait tout à jamais.
    find "$DEPOT/.git" -maxdepth 1 -name index.lock -mmin +10 -exec rm -f {} + 2>/dev/null
    git_ reset -q --hard "$1" >> "$JOURNAL" 2>&1
}

revenir() {
    local avant="$1" cible="$2" raison="$3"
    refuser "$cible" "$raison"
    log "ÉCHEC $(court "$cible") : $raison. Retour à $(court "$avant")…"
    restaurer_deps
    if basculer "$avant" && redemarrer && sante_ok "$avant"; then
        log "RETOUR ARRIÈRE réussi : $(court "$avant") en service. $(court "$cible") ne sera plus repris."
    else
        log "CRITIQUE : $(court "$avant") ne répond pas non plus, intervention manuelle (journalctl -u omenserver -n 100)"
    fi
    terminer
}

deployer() {
    local avant="$1" cible="$2" essais=0 vu=""
    printf '%s %s\n' "$avant" "$cible" > "$ETAT/en-cours"
    log "Déploiement $(court "$avant") -> $(court "$cible")"

    if [ "$(empreinte_deps "$avant")" != "$(empreinte_deps "$cible")" ]; then
        log "Dépendances changées : installation"
        if ! installer_deps "$cible"; then
            restaurer_deps
            if [ -f "$ETAT/essais-pip" ]; then read -r vu essais < "$ETAT/essais-pip"; fi
            [ "$vu" = "$cible" ] || essais=0
            essais=$((essais + 1))
            printf '%s %s\n' "$cible" "$essais" > "$ETAT/essais-pip"
            log "ÉCHEC pip pour $(court "$cible") (essai $essais/3) ; code en service inchangé"
            [ "$essais" -lt 3 ] || refuser "$cible" "dépendances impossibles à installer"
            # Coupé en plein déploiement ? Les fichiers peuvent déjà être ceux de la cible.
            [ "$(git_ rev-parse HEAD)" = "$avant" ] || { basculer "$avant" && redemarrer; }
            terminer
            return 1
        fi
    fi

    sauver_travail_local "$cible"
    if ! basculer "$cible"; then revenir "$avant" "$cible" "git reset impossible"; return 1; fi
    if ! redemarrer; then revenir "$avant" "$cible" "redémarrage refusé"; return 1; fi
    if ! sante_ok "$cible"; then
        revenir "$avant" "$cible" "santé KO après ${SANTE_MAX} s"; return 1
    fi
    printf '%s\n' "$cible" > "$ETAT/deploye"
    terminer
    log "OK : $(court "$cible") en service"
}

se_mettre_a_jour() {
    local source="$DEPOT/tools/auto-deploy.sh" soi
    soi="$(cd "$(dirname "$0")" && pwd -P)/$(basename "$0")"
    [ -f "$source" ] && ! cmp -s "$source" "$soi" || return 0
    case "$soi" in "$(cd "$DEPOT" && pwd -P)"/*)
        log "Le script tourne depuis le dépôt : à copier ailleurs (docs/deploiement.md)"; return 0 ;;
    esac
    # mv = remplacement d'un bloc ; le bash en cours garde l'ancien fichier ouvert.
    if bash -n "$source" && cp "$soi" "$soi.precedent" \
        && cp "$source" "$soi.nouveau" && chmod 755 "$soi.nouveau" && mv -f "$soi.nouveau" "$soi"; then
        log "Script de déploiement mis à jour (ancien : $soi.precedent)"
    else
        log "Script de déploiement NON mis à jour (syntaxe ou copie en échec)"
    fi
}

# ── Déroulé ─────────────────────────────────────────────────────────────────

main() {
    local avant cible force="" fetch_ok=1 principal depuis
    mkdir -p "$ETAT" || exit 1
    chmod 700 "$ETAT"
    exec 9> "$ETAT/verrou"
    flock -n 9 || exit 0

    if [ -f "$ETAT/pause" ]; then
        log_une_fois "En pause (supprimer $ETAT/pause pour reprendre)"; return 0
    fi

    # Coupé en plein déploiement (courant, extinction de nuit) : on le termine.
    if [ -f "$ETAT/en-cours" ]; then
        avant=""; cible=""
        read -r avant cible < "$ETAT/en-cours"
        if ! git_ cat-file -e "$avant^{commit}" 2>/dev/null \
            || ! git_ cat-file -e "$cible^{commit}" 2>/dev/null; then
            log "Trace de déploiement illisible, ignorée"; terminer
        else
            log "Déploiement interrompu, reprise"
            if est_refuse "$cible"; then revenir "$avant" "$cible" "retour arrière interrompu"
            elif deployer "$avant" "$cible" \
                && [ "$cible" = "$(git_ rev-parse -q --verify refs/remotes/origin/main)" ]; then
                se_mettre_a_jour
            fi
            return
        fi
    fi

    borne 60 git -C "$DEPOT" fetch -q origin main 2>/dev/null 9>&- || fetch_ok=0
    avant="$(git_ rev-parse HEAD)" || { log_une_fois "Dépôt illisible : $DEPOT"; return 1; }
    principal="$(git_ rev-parse -q --verify refs/remotes/origin/main)"

    # Échappatoire : un fichier « forcer » contenant le SHA voulu. Il saute la CI
    # (pas le contrôle de santé), ne sert qu'une fois et accepte un ancien commit.
    if [ -f "$ETAT/forcer" ]; then
        force="$(tr -d '[:space:]' < "$ETAT/forcer")"
        rm -f "$ETAT/forcer"
        cible=""
        if printf '%s' "$force" | grep -Eq '^[0-9a-f]{7,40}$'; then
            cible="$(git_ rev-parse -q --verify "$force^{commit}" 2>/dev/null)"
        fi
        if [ -z "$cible" ]; then log "Demande « forcer » refusée : commit « $force » inconnu ici"; return 1; fi
        log "FORCÉ à la main, sans attendre la CI : $(court "$cible")"
        if [ -f "$ETAT/refuses" ]; then
            grep -v "^$cible" "$ETAT/refuses" > "$ETAT/refuses.tmp"
            mv -f "$ETAT/refuses.tmp" "$ETAT/refuses"
        fi
        deployer "$avant" "$cible" || return 1
        # Retour volontaire à un ancien commit : ne pas remonter à la minute suivante.
        [ "$cible" = "$principal" ] || refuser "$principal" "écarté par un déploiement forcé"
        return 0
    fi

    if [ "$fetch_ok" = 0 ]; then
        [ -f "$ETAT/fetch-ko" ] || date +%s > "$ETAT/fetch-ko"
        depuis="$(cat "$ETAT/fetch-ko")"
        [ $(( $(date +%s) - depuis )) -lt 1800 ] \
            || log_une_fois "git fetch échoue depuis plus de 30 min (réseau ou GitHub)"
        return 0
    fi
    rm -f "$ETAT/fetch-ko"

    cible="$principal"
    [ "$avant" != "$cible" ] || return 0
    if git_ merge-base --is-ancestor "$cible" "$avant"; then
        log_une_fois "Le serveur est en avance sur main ($(court "$avant")) : commits locaux à pousser, rien à déployer"
        return 0
    fi
    if est_refuse "$cible"; then
        log_une_fois "$(court "$cible") déjà refusé, en attente d'un nouveau commit"
        return 0
    fi

    case "$(etat_ci "$cible")" in
        vert) ;;
        patience) return 0 ;;
        rouge) log_une_fois "CI rouge pour $(court "$cible") : pas déployé"; return 0 ;;
        injoignable) log_une_fois "CI de $(court "$cible") illisible (GitHub injoignable ou quota) ; urgence : echo $cible > $ETAT/forcer"; return 0 ;;
        absent) log_une_fois "Pas encore de CI pour $(court "$cible")"; return 0 ;;
        *) log_une_fois "CI en cours pour $(court "$cible")"; return 0 ;;
    esac

    deployer "$avant" "$cible" || return 1
    se_mettre_a_jour
}

main "$@"
exit
