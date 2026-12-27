"""
Routes Yield Bot — Upload, exécution et suivi du bot calcul yield.

Ce router gère le bot spécialisé "Calcul Yield" qui :
1. Prend un fichier Excel d'obligations (.xlsx)
2. Scrape les prix depuis Deutsche Börse (mode --all)
3. Calcule le yield avec formule 30/360
4. Génère un fichier _AGGIORNATO.xlsx avec les données mises à jour

Routes:
    POST   /api/bots/yield/upload         → Upload d'un fichier Excel
    POST   /api/bots/yield/run/{job_id}   → Lancer le bot sur le fichier
    GET    /api/bots/yield/status/{job_id} → État + logs temps réel
    GET    /api/bots/yield/download/{job_id} → Télécharger le résultat
    GET    /api/bots/yield/usage           → Vérifier le rate limit
"""

import json
import logging
import os
import re
import shutil
import sys
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from fastapi.responses import FileResponse
from pydantic import BaseModel

from backend.auth.models import User
from backend.auth.permissions import require_role
from backend.bots import detached_run

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/bots/yield", tags=["Yield Bot"])

# Dossier du bot yield — par défaut dans le repo (synced via git pull)
_project_root = Path(__file__).resolve().parent.parent.parent
YIELD_BOT_DIR = Path(os.environ.get(
    "YIELD_BOT_DIR",
    str(_project_root / "yield-bot")
))
# Uploads dans un dossier séparé (données, pas du code)
_home = Path.home()
UPLOADS_DIR = Path(os.environ.get(
    "YIELD_UPLOADS_DIR",
    str(_home / "omenserver" / "bots" / "yield-uploads")
))

# Suivi en mémoire, reconstruit depuis le disque après un redémarrage du service
# (``job.json`` + ``run.log`` de chaque dossier, cf. ``detached_run``).
_yield_jobs: dict[str, dict] = {}
_restore_lock = threading.Lock()
_restored_from: Optional[Path] = None
_RESTORE_MAX = 20
_PERSISTED = ("status", "filename", "input_path", "output_path", "bonds_count",
              "sheets", "mode", "created_at", "finished_at", "user", "owner_id",
              "closing")


def _state(job: dict) -> dict:
    return {k: job.get(k) for k in _PERSISTED}


def _save_job(job_id: str, job: dict) -> None:
    detached_run.save_state(UPLOADS_DIR / job_id, _state(job))


def _owned_job(job_id: str, user: User) -> dict:
    """Le travail, s'il appartient à ``user`` (ou si c'est un admin). Même 404
    que pour un travail inconnu : rien ne révèle ceux des autres."""
    _restore_jobs()
    job = _yield_jobs.get(job_id)
    if job is None or not detached_run.can_access(job, user):
        raise HTTPException(404, "Job non trouvé")
    return job


def _log(job: dict, line: str) -> None:
    job["logs"] = (job["logs"] + [line])[-500:]


def _reset_progress(job: dict) -> None:
    job["logs"] = []
    job["stats"] = {"total": job["bonds_count"], "updated": 0, "skipped": 0, "errors": 0}
    for key in ("_processed", "_price_failed", "_in_summary", "closing"):
        job.pop(key, None)


def _close_job(job_id: str, job: dict, status: str, closing: Optional[str] = None) -> None:
    """Fin du travail : statut et dernière ligne, sur le disque PUIS en mémoire
    (un service tué entre les deux ne se contredit pas au redémarrage)."""
    if closing:
        job["closing"] = closing
    job["finished_at"] = datetime.utcnow().isoformat()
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
        "RIEPILOGO" in line for line in detached_run.log_tail(UPLOADS_DIR / job_id, 100))


def _finish(job_id: str, job: dict, returncode: Optional[int]) -> None:
    """Le process est sorti de lui-même. ``returncode`` None : inconnu, il est
    mort avec l'ancien service."""
    done = _reached_summary(job_id, job) if returncode is None else returncode == 0
    if done:
        output_path = f"{os.path.splitext(job['input_path'])[0]}_AGGIORNATO.xlsx"
        if os.path.exists(output_path):
            job["output_path"] = output_path
        _close_job(job_id, job, "completed")
    else:
        code = "inconnu" if returncode is None else returncode
        _close_job(job_id, job, "error", f"❌ Process terminé avec code {code}")
    logger.info(f"[Yield] Job {job_id} terminé: {job['status']}")


def _follow(job_id: str, job: dict) -> None:
    """Branche le suivi en direct (``process`` à None : travail retrouvé)."""
    proc = job["process"]

    def current() -> bool:
        return job["status"] == "running" and job["process"] is proc

    def on_line(line: str) -> None:
        if current():
            _log(job, line)
            _parse_progress(job, line)

    def on_end(returncode: Optional[int]) -> None:
        if current():                   # sinon : arrêté ou relancé entre-temps
            _finish(job_id, job, returncode)

    detached_run.follow(UPLOADS_DIR / job_id, proc, on_line, on_end)


def _restore_jobs() -> None:
    """Retrouve, une fois par démarrage, les travaux connus du disque."""
    global _restored_from
    with _restore_lock:
        if _restored_from == UPLOADS_DIR:
            return
        _restored_from = UPLOADS_DIR
        for run_dir, state in detached_run.recent_states(UPLOADS_DIR, _RESTORE_MAX):
            job_id = run_dir.name
            if job_id in _yield_jobs or not state.get("input_path"):
                continue
            job = {k: state.get(k) for k in _PERSISTED}
            job["bonds_count"] = job["bonds_count"] or 0
            job["process"] = None
            _reset_progress(job)
            _yield_jobs[job_id] = job
            if job["status"] == "running":
                _follow(job_id, job)
                continue
            detached_run.replay(run_dir, lambda line: (
                _log(job, line), _parse_progress(job, line)))
            if state.get("closing"):
                job["closing"] = state["closing"]
                _log(job, state["closing"])


class YieldRunRequest(BaseModel):
    mode: str = "all"  # "all" ou "recalculate"
    sheet: Optional[str] = None
    isin: Optional[str] = None
    skip: int = 0  # Nombre de bonds à sauter (pour resume)
    price_threshold: float = 101  # Seuil prix pour coloration rouge/noir


# ================================================================
#  UPLOAD
# ================================================================

@router.post("/upload")
async def upload_yield_file(
    file: UploadFile = File(...),
    current_user: User = Depends(require_role("admin", "money")),
):
    """Upload d'un fichier Excel pour le bot yield."""
    # Nom de fichier assaini : basename strict (rejette `../../tmp/x.xlsx` qui
    # sortirait de job_dir) + extension .xlsx obligatoire.
    safe_name = os.path.basename(file.filename or "")
    if not safe_name or not safe_name.lower().endswith('.xlsx'):
        raise HTTPException(400, "Seuls les fichiers .xlsx sont acceptés")

    # Générer un job_id
    job_id = str(uuid.uuid4())[:8]

    # Créer le dossier du job
    job_dir = UPLOADS_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    # Sauvegarder le fichier — garde-fou de confinement : la cible résolue DOIT
    # rester sous job_dir (défense en profondeur au cas où basename laisserait
    # passer un cas tordu sur une autre plateforme).
    file_path = (job_dir / safe_name)
    if job_dir.resolve() not in file_path.resolve().parents:
        raise HTTPException(400, "Nom de fichier invalide")
    content = await file.read()
    file_path.write_bytes(content)

    logger.info(f"[Yield] Fichier uploadé: {safe_name} → {file_path}")

    # Analyser le fichier pour le summary
    bonds_count = 0
    summary = ""
    sheets_info = {}

    try:
        import sys
        sys.path.insert(0, str(YIELD_BOT_DIR))
        from excel.processor import BondExcelProcessor

        processor = BondExcelProcessor(str(file_path))
        all_bonds = processor.get_all_bonds()
        bonds_count = len(all_bonds)

        # Compter par feuille
        for bond in all_bonds:
            sheet_name = bond['sheet']
            sheets_info[sheet_name] = sheets_info.get(sheet_name, 0) + 1

        summary = ", ".join(f"{k}: {v}" for k, v in sheets_info.items())

        # Nettoyer le path d'import
        sys.path.remove(str(YIELD_BOT_DIR))
    except Exception as e:
        logger.warning(f"[Yield] Impossible d'analyser le fichier: {e}")
        summary = "Analyse non disponible"

    # Stocker le job
    _yield_jobs[job_id] = {
        "status": "pending",
        "filename": safe_name,
        "input_path": str(file_path),
        "output_path": None,
        "logs": [],
        "process": None,
        "bonds_count": bonds_count,
        "sheets": list(sheets_info.keys()),
        "mode": None,
        "stats": {"total": bonds_count, "updated": 0, "skipped": 0, "errors": 0},
        "created_at": datetime.utcnow().isoformat(),
        "user": getattr(current_user, "username", None),
        "owner_id": getattr(current_user, "id", None),
    }
    _save_job(job_id, _yield_jobs[job_id])

    return {
        "job_id": job_id,
        "filename": safe_name,
        "bonds_count": bonds_count,
        "sheets": list(sheets_info.keys()),
        "summary": summary,
    }


# ================================================================
#  RUN
# ================================================================

@router.post("/run/{job_id}")
async def run_yield_bot(
    job_id: str,
    data: YieldRunRequest,
    current_user: User = Depends(require_role("admin", "money")),
):
    """Lance le bot yield sur un fichier uploadé."""
    job = _owned_job(job_id, current_user)

    if job["status"] == "running" or detached_run.is_active(UPLOADS_DIR / job_id):
        raise HTTPException(400, "Le bot est déjà en cours d'exécution")

    input_path = job["input_path"]
    if not os.path.exists(input_path):
        raise HTTPException(404, "Fichier uploadé introuvable")

    # Vérifier le mode
    if data.mode not in ("all", "recalculate"):
        raise HTTPException(400, "Mode invalide. Utiliser 'all' ou 'recalculate'")

    # Construire la commande
    skip = data.skip if hasattr(data, 'skip') and data.skip else 0
    threshold = data.price_threshold if hasattr(data, 'price_threshold') else 101
    cmd = [sys.executable, "main.py", f"--{data.mode}", "--file", input_path,
           "--price-threshold", str(threshold)]
    if skip > 0:
        cmd += ["--skip", str(skip)]

    if data.sheet:
        # Override: utiliser --sheet au lieu de --all/--recalculate
        cmd = [sys.executable, "main.py", "--sheet", data.sheet, "--file", input_path,
               "--price-threshold", str(threshold)]

    if data.isin:
        cmd = [sys.executable, "main.py", "--isin", data.isin, "--file", input_path,
               "--price-threshold", str(threshold)]

    logger.info(f"[Yield] Lancement: {' '.join(cmd)}")

    job["status"] = "running"
    job["mode"] = data.mode
    _reset_progress(job)

    try:
        job["process"] = detached_run.launch(
            UPLOADS_DIR / job_id, cmd, cwd=str(YIELD_BOT_DIR),
            env={**os.environ, "PYTHONUNBUFFERED": "1"},
            truncate=True,              # une relance repart d'un log vierge
            state=_state(job))
        _follow(job_id, job)
        return {"status": "running", "job_id": job_id}

    except Exception as e:
        _close_job(job_id, job, "error", f"❌ Erreur de lancement: {str(e)}")
        logger.error(f"[Yield] Erreur lancement job {job_id}: {e}")
        raise HTTPException(500, f"Erreur au lancement: {e}")


def _parse_progress(job: dict, line: str):
    """
    Parse une ligne de log pour extraire la progression et les stats en temps réel.
    
    Format des logs du bot:
      Mode all:    "📌 [Sheet:row] Bond Name"
      Mode recalc: "  [Sheet:row] Bond Name"
      Yield OK:    "   📈 Yield calcolato: ..."  ou  "    Yield: old → new"
      Skip:        "   ⚠️ Nessun prezzo" / "⚠️ Dati insufficienti" / "⚠️ Prezzo non numerico"
      Error:       "   ❌ Errore: ..."  ou  "⚠️ Errore: ..."  ou  "⚠️ Scraping fallito: ..."
      Summary:     "  ✅ Aggiornate:       X"
    """
    # Détecter une nouvelle obligation traitée: "[SheetName:row]"
    # Le nom de feuille peut contenir espaces, accents, tirets, etc.
    if re.search(r'\[.+?:\d+\]', line):
        job["_processed"] = job.get("_processed", 0) + 1
        job["_price_failed"] = False

    # Reprise : celles d'avant l'arrêt sont déjà faites
    resumed = re.search(r'Skip dei primi (\d+) bond', line)
    if resumed:
        job["_processed"] = int(resumed.group(1))

    # Prix non lu : erreur, comme dans le résumé. Ce qui suit pour cette ligne
    # (rendement refait avec l'ANCIEN prix) ne compte plus.
    if "Scraping fallito" in line:
        job["_price_failed"] = True
        job["stats"]["errors"] = job["stats"].get("errors", 0) + 1
    if job.get("_price_failed") and "RIEPILOGO" not in line and not job.get("_in_summary"):
        return

    # Incrémenter les stats en temps réel
    if "Yield calcolato:" in line or ("Yield:" in line and "→" in line):
        job["stats"]["updated"] = job["stats"].get("updated", 0) + 1
    elif "Zero-coupon: Yield=" in line or "Yield zero-coupon:" in line:
        job["stats"]["updated"] = job["stats"].get("updated", 0) + 1
    elif "Perpetua: Yield=" in line or "Yield perpetuo:" in line:
        job["stats"]["updated"] = job["stats"].get("updated", 0) + 1

    # Détecter les skips (obligations sans données suffisantes pour calculer le yield)
    if ("⚠️ Nessun prezzo" in line
            or "⚠️ Dati insufficienti" in line
            or "⚠️ Prezzo non numerico" in line):
        job["stats"]["skipped"] = job["stats"].get("skipped", 0) + 1

    # Détecter les erreurs
    if any(x in line for x in ("❌ Errore:", "⚠️ Errore:", "⚠️  Errore:", "⚠️ Errore calcolo yield:")):
        job["stats"]["errors"] = job["stats"].get("errors", 0) + 1

    # Détecter le résumé final — écraser avec les chiffres exacts
    if "RIEPILOGO" in line:
        job["_in_summary"] = True

    if job.get("_in_summary"):
        match = re.search(r'Aggiornate:\s*(\d+)', line)
        if match:
            job["stats"]["updated"] = int(match.group(1))

        match = re.search(r'Saltate:\s*(\d+)', line)
        if match:
            job["stats"]["skipped"] = int(match.group(1))

        match = re.search(r'Errori:\s*(\d+)', line)
        if match:
            job["stats"]["errors"] = int(match.group(1))


# ================================================================
#  STATUS
# ================================================================

@router.get("/status/{job_id}")
async def get_yield_status(
    job_id: str,
    current_user: User = Depends(require_role("admin", "money")),
):
    """État de l'exécution + logs en temps réel."""
    job = _owned_job(job_id, current_user)

    # Progression: utiliser le compteur live au lieu de re-scanner
    processed = job.get("_processed", 0)
    total = job["bonds_count"] or 1
    progress = f"{processed}/{total}"

    return {
        "status": job["status"],
        "progress": progress,
        "progress_percent": min(100, int(processed / total * 100)) if total > 0 else 0,
        "processed": processed,
        "logs": job["logs"][-100:],  # Dernières 100 lignes
        "logs_count": len(job["logs"]),
        "result_file": os.path.basename(job["output_path"]) if job.get("output_path") else None,
        "filename": job["filename"],
        "mode": job.get("mode"),
        "stats": job["stats"],
    }


# ================================================================
#  DOWNLOAD
# ================================================================

@router.get("/download/{job_id}")
async def download_yield_result(
    job_id: str,
    current_user: User = Depends(require_role("admin", "money")),
):
    """Télécharge le fichier résultat _AGGIORNATO.xlsx."""
    job = _owned_job(job_id, current_user)

    if job["status"] != "completed":
        raise HTTPException(400, "Le job n'est pas encore terminé")

    output_path = job.get("output_path")
    if not output_path or not os.path.exists(output_path):
        raise HTTPException(404, "Fichier résultat introuvable")

    # Nom du fichier pour le téléchargement
    download_name = os.path.basename(output_path)

    return FileResponse(
        path=output_path,
        filename=download_name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


# ================================================================
#  ACTIVE JOB (reconnexion après navigation/refresh)
# ================================================================

@router.get("/active")
async def get_active_yield_job(
    current_user: User = Depends(require_role("admin", "money")),
):
    """
    Retourne le job yield actif (running) ou le dernier terminé récemment.
    Permet au frontend de se reconnecter après un refresh ou un changement de page.
    """
    _restore_jobs()
    jobs = [(job_id, job) for job_id, job in list(_yield_jobs.items())
            if detached_run.can_access(job, current_user)]
    # Priorité 1: job en cours d'exécution
    for job_id, job in jobs:
        if job["status"] == "running":
            processed = job.get("_processed", 0)
            total = job["bonds_count"] or 1
            return {
                "found": True,
                "job_id": job_id,
                "status": job["status"],
                "filename": job["filename"],
                "mode": job.get("mode"),
                "progress": f"{processed}/{total}",
                "progress_percent": min(100, int(processed / total * 100)) if total > 0 else 0,
                "processed": processed,
                "stats": job["stats"],
                "logs": job["logs"][-100:],
                "logs_count": len(job["logs"]),
                "result_file": os.path.basename(job["output_path"]) if job.get("output_path") else None,
            }

    # Priorité 2: job terminé récemment (< 30 min) — pour récupérer le résultat.
    # Compté depuis la FIN : un long travail dure plus que ça à lui seul.
    from datetime import timedelta
    latest = datetime.utcnow() - timedelta(minutes=30)

    best_job = None
    best_job_id = None
    for job_id, job in jobs:
        if job["status"] in ("completed", "error", "stopped"):
            ended = job.get("finished_at") or job.get("created_at")
            if ended and datetime.fromisoformat(ended) > latest:
                best_job, best_job_id = job, job_id
                latest = datetime.fromisoformat(ended)

    if best_job:
        processed = best_job.get("_processed", 0)
        total = best_job["bonds_count"] or 1
        return {
            "found": True,
            "job_id": best_job_id,
            "status": best_job["status"],
            "filename": best_job["filename"],
            "mode": best_job.get("mode"),
            "progress": f"{processed}/{total}",
            "progress_percent": min(100, int(processed / total * 100)) if total > 0 else 0,
            "processed": processed,
            "stats": best_job["stats"],
            "logs": best_job["logs"][-100:],
            "logs_count": len(best_job["logs"]),
            "result_file": os.path.basename(best_job["output_path"]) if best_job.get("output_path") else None,
        }

    return {"found": False}


# ================================================================
#  USAGE / RATE LIMIT
# ================================================================

@router.get("/usage")
async def get_yield_usage(
    current_user: User = Depends(require_role("admin", "money")),
):
    """Vérifie le rate limit quotidien du scraping."""
    rate_file = YIELD_BOT_DIR / "bot" / ".rate_limit.json"

    from datetime import date
    today = date.today().isoformat()

    try:
        if rate_file.exists():
            data = json.loads(rate_file.read_text())
            if data.get("date") == today:
                runs = data.get("runs", 0)
                history = data.get("history", [])
                return {
                    "today_runs": runs,
                    "max_runs": 5,
                    "remaining": max(0, 5 - runs),
                    "history": history,
                }
    except Exception as e:
        logger.warning(f"[Yield] Erreur lecture rate limit: {e}")

    return {
        "today_runs": 0,
        "max_runs": 5,
        "remaining": 5,
        "history": [],
    }


# ================================================================
#  STOP
# ================================================================

@router.post("/stop/{job_id}")
def stop_yield_bot(
    job_id: str,
    current_user: User = Depends(require_role("admin", "money")),
):
    """Arrête le bot yield en cours d'exécution."""
    job = _owned_job(job_id, current_user)

    if job["status"] != "running":
        raise HTTPException(400, "Aucun process en cours")

    # Statut posé AVANT le signal : la fin du process ne doit pas passer pour une erreur.
    job["status"] = "stopped"
    try:
        stopped = detached_run.stop(UPLOADS_DIR / job_id)
    except detached_run.StopFailed as e:
        job["status"] = "running"
        raise HTTPException(500, f"Erreur à l'arrêt: {e}")
    if not stopped:                     # il venait de finir de lui-même
        _finish(job_id, job, detached_run.exit_code(job["process"]))
        return {"message": "Le bot avait déjà terminé"}
    _close_job(job_id, job, "stopped", "⏹ Bot arrêté par l'utilisateur")
    return {"message": "Bot arrêté"}


# ================================================================
#  CLEANUP
# ================================================================

@router.delete("/job/{job_id}")
def cleanup_yield_job(
    job_id: str,
    current_user: User = Depends(require_role("admin", "money")),
):
    """Supprime un job et ses fichiers."""
    job = _owned_job(job_id, current_user)

    # Rien n'est effacé tant qu'on n'est pas sûr que plus rien n'écrit là.
    job_dir = UPLOADS_DIR / job_id
    before = job["status"]
    if before == "running":
        job["status"] = "stopped"
    try:
        detached_run.stop(job_dir)
    except detached_run.StopFailed as e:
        job["status"] = before
        raise HTTPException(500, f"Erreur à l'arrêt: {e}")

    if job_dir.exists():
        shutil.rmtree(job_dir, ignore_errors=True)

    _yield_jobs.pop(job_id, None)

    return {"message": "Job supprimé"}
