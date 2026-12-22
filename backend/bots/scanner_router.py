"""
Routes Bond Scanner — Scansione automatica del mercato obbligazionario.

Ce router gère le bot spécialisé "Bond Scanner" qui :
1. Scanne le marché obligataire sur Deutsche Börse
2. Filtre selon les critères configurables (prix, yield, scadenza, rating)
3. Calcule le yield avec la formule 30/360
4. Génère un fichier Excel au format "Lista acquisti"

Routes:
    POST   /api/bots/scanner/run          → Lancer un scan
    GET    /api/bots/scanner/status/{id}  → État + logs temps réel
    GET    /api/bots/scanner/download/{id} → Télécharger le résultat
    GET    /api/bots/scanner/usage        → Rate limit (2/jour)
    POST   /api/bots/scanner/stop/{id}    → Arrêter un scan
    GET    /api/bots/scanner/active       → Job actif (reconnexion)
"""

import json
import logging
import os
import re
import sys
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

from backend.auth.models import User
from backend.auth.permissions import require_role
from backend.bots import detached_run

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/bots/scanner", tags=["Bond Scanner"])

# Dossier du bot scanner — dans le repo (synced via git pull)
_project_root = Path(__file__).resolve().parent.parent.parent
SCANNER_BOT_DIR = Path(os.environ.get(
    "SCANNER_BOT_DIR",
    str(_project_root / "bond-scanner")
))
# Outputs dans un dossier séparé
_home = Path.home()
OUTPUTS_DIR = Path(os.environ.get(
    "SCANNER_OUTPUTS_DIR",
    str(_home / "omenserver" / "bots" / "scanner-outputs")
))

# Suivi en mémoire, reconstruit depuis le disque après un redémarrage du service
# (``job.json`` + ``run.log`` de chaque dossier, cf. ``detached_run``).
_scanner_jobs: dict[str, dict] = {}
_restore_lock = threading.Lock()
_restored_from: Optional[Path] = None
_RESTORE_MAX = 20
_JOB_ID_RE = re.compile(r"[A-Za-z0-9-]{1,64}\Z")
_PERSISTED = ("status", "output_path", "criteria", "created_at", "user",
              "owner_id", "closing")


def _new_job(output_path: Optional[str], criteria: dict, created_at: str, user: str,
             owner_id: Optional[int] = None) -> dict:
    return {
        "status": "running",
        "logs": [],
        "process": None,
        "output_path": output_path,
        "criteria": criteria,
        "stats": {
            "total_scanned": 0,
            "total_filtered": 0,
            "total_discarded": 0,
            "total_errors": 0,
        },
        "created_at": created_at,
        "user": user,
        "owner_id": owner_id,
    }


def _state(job: dict) -> dict:
    return {k: job.get(k) for k in _PERSISTED}


def _save_job(job_id: str, job: dict) -> None:
    detached_run.save_state(OUTPUTS_DIR / job_id, _state(job))


def _owned_job(job_id: str, user: User) -> dict:
    """Le scan, s'il appartient à ``user`` (ou si c'est un admin). Même 404 que
    pour un scan inconnu : rien ne révèle ceux des autres."""
    _restore_jobs()
    job = _scanner_jobs.get(job_id)
    if job is None or not detached_run.can_access(job, user):
        raise HTTPException(404, "Job non trovato")
    return job


def _log(job: dict, line: str) -> None:
    job["logs"] = (job["logs"] + [line])[-500:]


def _close_job(job_id: str, job: dict, status: str, closing: Optional[str] = None) -> None:
    """Fin du travail : statut et dernière ligne, sur le disque PUIS en mémoire
    (un service tué entre les deux ne se contredit pas au redémarrage)."""
    if closing:
        job["closing"] = closing
    _save_job(job_id, dict(job, status=status))
    if closing:
        _log(job, closing)
    job["process"] = None
    job["status"] = status


def _reached_summary(job_id: str, job: dict) -> bool:
    """Le résumé final, écrit APRÈS la sauvegarde du fichier et propre à ce
    lancement (le log lui appartient), prouve que le travail est allé au bout.
    L'existence du fichier, elle, ne prouve rien."""
    return bool(job.get("_in_summary")) or any(
        "RIEPILOGO" in line for line in detached_run.log_tail(OUTPUTS_DIR / job_id, 100))


def _finish(job_id: str, job: dict, returncode: Optional[int]) -> None:
    """Le process est sorti de lui-même. ``returncode`` None : inconnu, il est
    mort avec l'ancien service."""
    done = _reached_summary(job_id, job) if returncode is None else returncode == 0
    if done:
        if not os.path.exists(job["output_path"] or ""):
            job["output_path"] = None
        _close_job(job_id, job, "completed")
    else:
        code = "sconosciuto" if returncode is None else returncode
        _close_job(job_id, job, "error", f"❌ Process terminato con codice {code}")
    logger.info(f"[Scanner] Job {job_id} terminato: {job['status']}")


def _follow(job_id: str, job: dict) -> None:
    """Branche le suivi en direct (``process`` à None : travail retrouvé)."""
    proc = job["process"]

    def current() -> bool:
        return job["status"] == "running" and job["process"] is proc

    def on_line(line: str) -> None:
        if current():
            _log(job, line)
            _parse_scanner_progress(job, line)

    def on_end(returncode: Optional[int]) -> None:
        if current():                   # sinon : arrêté entre-temps
            _finish(job_id, job, returncode)

    detached_run.follow(OUTPUTS_DIR / job_id, proc, on_line, on_end)


def _restore_jobs() -> None:
    """Retrouve, une fois par démarrage, les scans connus du disque."""
    global _restored_from
    with _restore_lock:
        if _restored_from == OUTPUTS_DIR:
            return
        _restored_from = OUTPUTS_DIR
        for run_dir, state in detached_run.recent_states(OUTPUTS_DIR, _RESTORE_MAX):
            job_id = run_dir.name
            if job_id in _scanner_jobs:
                continue
            job = _new_job(state.get("output_path"), state.get("criteria") or {},
                           state.get("created_at") or "", state.get("user") or "?",
                           state.get("owner_id"))
            _scanner_jobs[job_id] = job
            if state.get("status") == "running":
                _follow(job_id, job)
                continue
            detached_run.replay(run_dir, lambda line: (
                _log(job, line), _parse_scanner_progress(job, line)))
            if state.get("closing"):
                _log(job, state["closing"])
            job["status"] = state.get("status") or "error"


class ScanRequest(BaseModel):
    max_price: float = 100.0
    min_yield: float = 0.03
    max_maturity: int = 9
    min_rating: str = "BBB"          # Task 15 (2026-05-28) — default BBB
    currencies: str = "EUR,USD,GBP"
    price_threshold: float = 101.0
    target_count: int = 50           # Range 1-50 — best-N classés 50 % rating / 50 % yield (2026-10-17)


# ================================================================
#  RUN
# ================================================================

@router.post("/run")
async def run_scanner(
    data: ScanRequest,
    current_user: User = Depends(require_role("admin", "money")),
):
    """Lance une scansione del mercato."""
    # Générer un job_id
    job_id = str(uuid.uuid4())[:8]

    # Créer le dossier de sortie
    job_dir = OUTPUTS_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    # Chemin du fichier de sortie — suffixe des devises scannées (demande Massii) :
    #   3 devises → ..._USD_GBP_EURO.xlsx ; EUR seul → ..._EURO.xlsx
    _CUR_LABEL = {"USD": "USD", "GBP": "GBP", "EUR": "EURO", "CHF": "CHF"}
    _CUR_ORDER = ["USD", "GBP", "EUR", "CHF"]  # ordre d'affichage fixe
    _selected = {c.strip().upper() for c in (data.currencies or "").split(",") if c.strip()}
    cur_suffix = "".join(f"_{_CUR_LABEL[c]}" for c in _CUR_ORDER if c in _selected)
    output_path = str(
        job_dir / f"Opportunita_Bond_{datetime.now().strftime('%Y-%m-%d')}{cur_suffix}.xlsx"
    )

    # Construire la commande
    cmd = [
        sys.executable, "main.py", "--scan",
        "--max-price", str(data.max_price),
        "--min-yield", str(data.min_yield),
        "--max-maturity", str(data.max_maturity),
        "--min-rating", data.min_rating,
        "--currencies", data.currencies,
        "--price-threshold", str(data.price_threshold),
        "--target-count", str(data.target_count),
        "--output", output_path,
    ]

    logger.info(f"[Scanner] Lancement: {' '.join(cmd)}")

    job = _new_job(output_path, data.dict(), datetime.utcnow().isoformat(),
                   current_user.username, getattr(current_user, "id", None))
    _scanner_jobs[job_id] = job

    try:
        job["process"] = detached_run.launch(
            job_dir, cmd, cwd=str(SCANNER_BOT_DIR),
            env={**os.environ, "PYTHONUNBUFFERED": "1"}, state=_state(job))
        _follow(job_id, job)
        return {"status": "running", "job_id": job_id}

    except Exception as e:
        _close_job(job_id, job, "error", f"❌ Errore di avvio: {str(e)}")
        logger.error(f"[Scanner] Erreur lancement job {job_id}: {e}")
        raise HTTPException(500, f"Erreur au lancement: {e}")


def _parse_scanner_progress(job: dict, line: str):
    """Parse une ligne de log pour extraire les stats en temps réel."""
    # Bond trovati: "📊 EUR: 150 bond trovati sul mercato"
    match = re.search(r'(\d+) bond trovati sul mercato', line)
    if match:
        count = int(match.group(1))
        job["stats"]["total_scanned"] = job["stats"].get("total_scanned", 0) + count

    # Pre-filtro scartati: "📋 Pre-filtro: X candidati (scartati Y per ...)"
    match = re.search(r'Pre-filtro:.*scartati (\d+)', line)
    if match:
        count = int(match.group(1))
        job["stats"]["total_discarded"] = job["stats"].get("total_discarded", 0) + count

    # Bond accettato: "ACCETTATO"
    if "ACCETTATO" in line:
        job["stats"]["total_filtered"] = job["stats"].get("total_filtered", 0) + 1

    # Bond scartato: "❌ Scartato:"
    if "❌ Scartato:" in line:
        job["stats"]["total_discarded"] = job["stats"].get("total_discarded", 0) + 1

    # Errori: "❌ Errore:"
    if "❌ Errore:" in line and "Scartato" not in line:
        job["stats"]["total_errors"] = job["stats"].get("total_errors", 0) + 1

    # Progression: "[X/Y]"
    match = re.search(r'\[(\d+)/(\d+)\]', line)
    if match:
        job["_current"] = int(match.group(1))
        job["_total_candidates"] = int(match.group(2))

    # Valuta completata: "📊 EUR completato: X accettati"
    match = re.search(r'(\w+) completato: (\d+) accettati', line)
    if match:
        currency = match.group(1)
        accepted = int(match.group(2))
        job["_completed_currencies"] = job.get("_completed_currencies", [])
        job["_completed_currencies"].append(currency)

    # Résumé final: écraser avec les chiffres exacts
    if "RIEPILOGO SCANSIONE" in line:
        job["_in_summary"] = True

    if job.get("_in_summary"):
        match = re.search(r'Bond scansionati:\s*(\d+)', line)
        if match:
            job["stats"]["total_scanned"] = int(match.group(1))

        match = re.search(r'Bond accettati:\s*(\d+)', line)
        if match:
            job["stats"]["total_filtered"] = int(match.group(1))

        match = re.search(r'Bond scartati:\s*(\d+)', line)
        if match:
            job["stats"]["total_discarded"] = int(match.group(1))

        match = re.search(r'Errori:\s*(\d+)', line)
        if match:
            job["stats"]["total_errors"] = int(match.group(1))


# ================================================================
#  STATUS
# ================================================================

@router.get("/status/{job_id}")
async def get_scanner_status(
    job_id: str,
    current_user: User = Depends(require_role("admin", "money")),
):
    """État de la scansione + logs en temps réel."""
    job = _owned_job(job_id, current_user)

    # Progression
    current = job.get("_current", 0)
    total_candidates = job.get("_total_candidates", 0)
    completed_currencies = job.get("_completed_currencies", [])

    # Estimer la progression globale
    currencies = job.get("criteria", {}).get("currencies", "EUR,USD,GBP").split(",")
    total_currencies = len(currencies)
    completed_count = len(completed_currencies)

    if total_currencies > 0:
        if job["status"] == "completed" or job["status"] == "error":
            progress_percent = 100
        elif completed_count > 0:
            # Progression basée sur les valutes terminées + progression dans la valute courante
            base_progress = (completed_count / total_currencies) * 100
            if total_candidates > 0:
                current_progress = (current / total_candidates) * (100 / total_currencies)
            else:
                current_progress = 0
            progress_percent = min(99, int(base_progress + current_progress))
        else:
            # Première valute en cours
            if total_candidates > 0:
                progress_percent = min(30, int((current / total_candidates) * 33))
            else:
                progress_percent = 5  # En attente de résultats
    else:
        progress_percent = 0

    return {
        "status": job["status"],
        "progress_percent": progress_percent,
        "stats": job["stats"],
        "logs": job["logs"][-100:],
        "logs_count": len(job["logs"]),
        "result_file": os.path.basename(job["output_path"]) if job.get("output_path") and os.path.exists(job.get("output_path", "")) else None,
        "criteria": job.get("criteria"),
        "completed_currencies": completed_currencies,
    }


# ================================================================
#  DOWNLOAD
# ================================================================

@router.get("/download/{job_id}")
async def download_scanner_result(
    job_id: str,
    current_user: User = Depends(require_role("admin", "money")),
):
    """Télécharge le fichier Excel résultat."""
    _restore_jobs()
    output_path = None

    # 1. Chercher dans les jobs en mémoire
    if job_id in _scanner_jobs:
        job = _owned_job(job_id, current_user)
        if job["status"] != "completed":
            raise HTTPException(400, "La scansione non è ancora terminata")
        output_path = job.get("output_path")

    # 2. Fallback : un scan trop ancien pour être en mémoire. Son propriétaire se
    #    lit dans son job.json ; sans lui, seul l'admin y a droit.
    if (not output_path or not os.path.exists(output_path)) and _JOB_ID_RE.match(job_id):
        job_dir = OUTPUTS_DIR / job_id
        state = detached_run.load_state(job_dir) or {}
        if (job_dir.is_dir() and detached_run.can_access(state, current_user)
                and state.get("status", "completed") == "completed"):
            xlsx_files = list(job_dir.glob("*.xlsx"))
            if xlsx_files:
                output_path = str(xlsx_files[0])

    if not output_path or not os.path.exists(output_path):
        raise HTTPException(404, "File risultato non trovato")

    download_name = os.path.basename(output_path)

    return FileResponse(
        path=output_path,
        filename=download_name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{download_name}"'},
    )


# ================================================================
#  STOP
# ================================================================

@router.post("/stop/{job_id}")
def stop_scanner(
    job_id: str,
    current_user: User = Depends(require_role("admin", "money")),
):
    """Arrête un scan en cours."""
    job = _owned_job(job_id, current_user)

    if job["status"] != "running":
        raise HTTPException(400, "La scansione non è in esecuzione")

    # Statut posé AVANT le signal : la fin du process ne doit pas passer pour une erreur.
    job["status"] = "stopped"
    try:
        stopped = detached_run.stop(OUTPUTS_DIR / job_id)
    except detached_run.StopFailed as e:
        job["status"] = "running"
        raise HTTPException(500, f"Arrêt impossible : {e}")
    if not stopped:                     # il venait de finir de lui-même
        _finish(job_id, job, detached_run.exit_code(job["process"]))
        return {"status": job["status"], "job_id": job_id}
    _close_job(job_id, job, "stopped", "⏹ Scansione interrotta dall'utente")
    logger.info(f"[Scanner] Job {job_id} arrêté")

    return {"status": "stopped", "job_id": job_id}


# ================================================================
#  USAGE (RATE LIMIT)
# ================================================================

@router.get("/usage")
async def get_scanner_usage(
    current_user: User = Depends(require_role("admin", "money")),
):
    """Vérifie le rate limit du scanner."""
    try:
        import sys as _sys
        _sys.path.insert(0, str(SCANNER_BOT_DIR))
        from bot.rate_limiter import get_usage_data
        usage = get_usage_data()
        _sys.path.remove(str(SCANNER_BOT_DIR))
        return usage
    except Exception as e:
        logger.warning(f"[Scanner] Erreur lecture usage: {e}")
        return {
            "today_scans": 0,
            "max_scans": 2,
            "remaining": 2,
            "history": [],
        }


@router.post("/reset-usage")
async def reset_scanner_usage(
    current_user: User = Depends(require_role("admin")),
):
    """Reset del contatore rate limit (solo admin)."""
    import json as _json
    rate_file = SCANNER_BOT_DIR / "bot" / ".rate_limit.json"
    try:
        reset_data = {"date": "", "scans": 0, "history": []}
        with open(rate_file, 'w') as f:
            _json.dump(reset_data, f, indent=2)
        logger.info(f"[Scanner] Rate limit resettato da {current_user.username}")
        return {"status": "ok", "message": "Contatore resettato a 0"}
    except Exception as e:
        logger.error(f"[Scanner] Erreur reset usage: {e}")
        raise HTTPException(500, f"Errore reset: {e}")


# ================================================================
#  ACTIVE JOB (RECONNEXION)
# ================================================================

@router.get("/active")
async def get_active_scanner_job(
    current_user: User = Depends(require_role("admin", "money")),
):
    """Vérifie s'il y a un job actif pour la reconnexion."""
    _restore_jobs()
    # Du plus récent au plus ancien, parmi ceux que l'utilisateur peut voir
    jobs = sorted(
        ((job_id, job) for job_id, job in list(_scanner_jobs.items())
         if detached_run.can_access(job, current_user)),
        key=lambda x: x[1].get("created_at", ""),
        reverse=True,
    )

    # Chercher d'abord un job running
    for job_id, job in jobs:
        if job["status"] == "running":
            return {
                "found": True,
                "job_id": job_id,
                "status": "running",
                "criteria": job.get("criteria"),
            }

    # Sinon, le dernier job terminé
    for job_id, job in jobs:
        if job["status"] in ("completed", "error", "stopped"):
            return {
                "found": True,
                "job_id": job_id,
                "status": job["status"],
                "criteria": job.get("criteria"),
                "result_file": os.path.basename(job["output_path"]) if job.get("output_path") and os.path.exists(job.get("output_path", "")) else None,
                "stats": job.get("stats"),
            }

    return {"found": False}


# ================================================================
#  DEDUP — Historique des bonds déjà livrés (2026-05-28)
# ================================================================
#
# La dédup persistante du Bond Scanner stocke les ISINs déjà livrés dans
# ~/.cache/bond-scanner-found-isins.json (écrit par le subprocess bot).
# Le backend lit/supprime ce fichier directement (même user → même path)
# sans importer le package bond-scanner.

FOUND_STORE_PATH = Path.home() / ".cache" / "bond-scanner-found-isins.json"
SEEN_STORE_PATH = Path.home() / ".cache" / "bond-scanner-seen.json"


@router.get("/found-count")
async def get_found_count(
    current_user: User = Depends(require_role("admin", "money")),
):
    """Nombre de bonds dans l'historique dédup (déjà livrés)."""
    if not FOUND_STORE_PATH.is_file():
        return {"count": 0}
    try:
        data = json.loads(FOUND_STORE_PATH.read_text())
        return {"count": len(data) if isinstance(data, dict) else 0}
    except Exception:
        return {"count": 0}


@router.post("/reset-found")
async def reset_found(
    current_user: User = Depends(require_role("admin")),
):
    """Vide la mémoire dédup : livrés (found) + rejetés (seen) redeviennent cherchables."""
    cleared = 0
    for store_path in (FOUND_STORE_PATH, SEEN_STORE_PATH):
        if not store_path.is_file():
            continue
        try:
            data = json.loads(store_path.read_text())
            cleared += len(data) if isinstance(data, dict) else 0
        except Exception:
            pass
        try:
            store_path.unlink()
        except OSError as e:
            raise HTTPException(500, f"Impossible de vider {store_path.name} : {e!r}")
    logger.info(f"Mémoire dédup (found+seen) vidée par {current_user.username} ({cleared} entrées)")
    return {"message": f"{cleared} bond effacés (livrés + rejetés) — ils redeviennent cherchables", "cleared": cleared}


@router.post("/reset-seen")
async def reset_seen(
    current_user: User = Depends(require_role("admin", "money")),
):
    """Vide UNIQUEMENT les bonds REJETÉS (seen). Les LIVRÉS (found) restent.

    Les rejetés redeviennent cherchables au prochain scan (sinon ils expirent
    de toute façon automatiquement après 60 jours, cf. SeenStore TTL).
    """
    if not SEEN_STORE_PATH.is_file():
        return {"message": "Aucun bond rejeté en mémoire", "cleared": 0}
    try:
        data = json.loads(SEEN_STORE_PATH.read_text())
        n = len(data) if isinstance(data, dict) else 0
    except Exception:
        n = 0
    try:
        SEEN_STORE_PATH.unlink()
    except OSError as e:
        raise HTTPException(500, f"Impossible de vider les rejetés : {e!r}")
    logger.info(f"Seen store vidé par {current_user.username} ({n} rejetés)")
    return {"message": f"{n} bonds rejetés oubliés — ils reconcourront au prochain scan", "cleared": n}


# ================================================================
#  RATING CACHE — reset (2026-05-28)
# ================================================================
#
# Le cache de ratings ~/.cache/bond-scanner-ratings.json peut être pollué
# (ex. bug "disabled" du 28/05 qui a caché un faux CCC pour tous les bonds
# scannés). Cet endpoint le vide pour forcer un re-fetch propre auprès de Fitch.

RATING_CACHE_PATH = Path.home() / ".cache" / "bond-scanner-ratings.json"


@router.get("/rating-cache-count")
async def get_rating_cache_count(
    current_user: User = Depends(require_role("admin", "money")),
):
    """Nombre d'entrées dans le cache de ratings."""
    if not RATING_CACHE_PATH.is_file():
        return {"count": 0}
    try:
        data = json.loads(RATING_CACHE_PATH.read_text())
        return {"count": len(data) if isinstance(data, dict) else 0}
    except Exception:
        return {"count": 0}


@router.post("/reset-rating-cache")
async def reset_rating_cache(
    current_user: User = Depends(require_role("admin")),
):
    """Vide le cache de ratings (force un re-fetch Fitch au prochain scan)."""
    if not RATING_CACHE_PATH.is_file():
        return {"message": "Aucun cache à vider", "cleared": 0}
    try:
        data = json.loads(RATING_CACHE_PATH.read_text())
        n = len(data) if isinstance(data, dict) else 0
    except Exception:
        n = 0
    try:
        RATING_CACHE_PATH.unlink()
    except OSError as e:
        raise HTTPException(500, f"Impossible de vider le cache : {e!r}")
    logger.info(f"Rating cache vidé par {current_user.username} ({n} entrées)")
    return {"message": f"{n} ratings effacés du cache — re-fetch Fitch au prochain scan", "cleared": n}
