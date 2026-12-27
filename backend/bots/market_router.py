"""Router Market Pulse — 3ᵉ bot de la suite finance.

Il lance le moteur `market-pulse/main.py` en subprocess DÉTACHÉ et sert les
fichiers qu'il produit. Le patron est celui du AI Harvester, pas celui du Bond
Scanner : **le disque est la source de vérité**, pas le registre mémoire.
L'auto-deploy redémarre uvicorn toutes les minutes ; un run en cours doit
survivre à ce redémarrage, et l'UI doit pouvoir se reconnecter après.

Accès : lecture et lancement pour `admin` et `money` (l'utilisateur final,
l'investisseur, a un compte `money` — c'est la convention des deux autres bots
finance). La PLANIFICATION, elle, est admin strict : c'est une configuration
de la machine, pas une consultation.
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
from typing import Any, Dict, Iterator, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel

from backend.auth.models import User
from backend.auth.permissions import require_role
from backend.bots import detached_run
from backend.bots import market_engine as me
from backend.bots import market_schedule as ms

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/bots/market", tags=["Market Pulse"])

_project_root = Path(__file__).resolve().parent.parent.parent
MARKET_PULSE_DIR = _project_root / "market-pulse"
MARKET_RUNS_DIR = _project_root / "data" / "market_pulse" / "runs"

# Les préférences de la phase D : quelles bourses, quels titres, quelles sources.
# Le moteur les lit aussi (même chemin par défaut) ; le router les passe
# explicitement au subprocess pour ne dépendre d'aucun répertoire courant.
PREFS_PATH = str(_project_root / "data" / "market_pulse" / "prefs.json")

RUN_RETENTION_DAYS = 30

# Laissée par le moteur dans le dossier d'un run coupé (même nom dans market-pulse/main.py)
UNFINISHED_FLAG = "unfinished.flag"

_JOB_ID_RE = re.compile(r"\A[0-9a-f]{32}\Z")


def _check_job_id(job_id: str) -> None:
    """Un job_id qui n'est pas 32 hexa ne compose JAMAIS un chemin.

    404 et non 400 : on ne confirme même pas qu'un identifiant mal formé
    aurait pu exister.
    """
    if not _JOB_ID_RE.match(job_id or ""):
        raise HTTPException(status_code=404, detail="Job introuvable")


def _run_dir(job_id: str) -> Path:
    return Path(MARKET_RUNS_DIR) / job_id


def _status_from_disk(run_dir) -> str:
    """Statut reconstruit depuis le disque (survit à un restart uvicorn)."""
    run_dir = Path(run_dir)
    # Vivant d'abord : un arrêt demandé mais pas obtenu n'est pas « stopped ».
    if detached_run.is_active(run_dir):
        return "running"
    if (run_dir / "stop.flag").is_file():
        return "stopped"
    # Process mort : sans snapshot, le moteur n'a rien pu produire ; avec la
    # marque, il a été coupé avant les briefings ou l'Excel. Un échec dans les
    # deux cas : le dire, et laisser le rattrapage le refaire.
    done = (run_dir / "snapshot.json").is_file() and not (run_dir / UNFINISHED_FLAG).is_file()
    return "completed" if done else "error"


def _excel_name(run_dir) -> Optional[str]:
    try:
        for entry in sorted(Path(run_dir).glob("*.xlsx")):
            return entry.name
    except OSError:
        pass
    return None


def _files_of(run_dir) -> Dict[str, Any]:
    run_dir = Path(run_dir)
    return {
        "snapshot": (run_dir / "snapshot.json").is_file(),
        "history": (run_dir / "history.json").is_file(),
        "report": (run_dir / "report.txt").is_file(),
        "news": (run_dir / "news.json").is_file(),
        "briefings": (run_dir / "briefings.json").is_file(),
        "excel": _excel_name(run_dir),
    }


def _read_json(path) -> Optional[Any]:
    """JSON du disque, ou None. Un fichier à moitié écrit (run tué en plein
    vol) ne doit jamais rendre un 500 à l'utilisateur."""
    try:
        with open(str(path), "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def _read_text(path) -> Optional[str]:
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None


def _run_dirs() -> List[Path]:
    """Dossiers de run, du plus récent au plus ancien."""
    base = Path(MARKET_RUNS_DIR)
    try:
        entries = [d for d in base.iterdir() if d.is_dir() and _JOB_ID_RE.match(d.name)]
    except OSError:
        return []
    return sorted(entries, key=lambda d: d.stat().st_mtime, reverse=True)


def _meta(run_dir) -> Dict[str, Any]:
    return _read_json(Path(run_dir) / "meta.json") or {}


def _since_last_report(name: str) -> Iterator[Tuple[Path, Any]]:
    """Le fichier `name` de chaque run, du plus récent au dernier rapport COMPLET
    compris. L'ouverture d'une place COMPLÈTE la page : elle n'en efface pas les
    autres places. Ce qui précède le rapport complet est périmé."""
    read = _read_text if name.endswith(".txt") else _read_json
    for d in _run_dirs():
        content = read(d / name)
        if content is None:             # pas encore écrit, ou à moitié
            continue
        yield d, content
        if not _meta(d).get("exchanges"):
            return


def _latest(name: str) -> Optional[Any]:
    return next((content for _d, content in _since_last_report(name)), None)


def _as_of(run_dir: Path, content: Dict[str, Any]) -> str:
    """Heure du relevé, fuseau compris. Des chiffres d'heures différentes se
    côtoient sur la page : chacun doit dire la sienne."""
    ts = content.get("generated_at") or run_dir.stat().st_mtime
    return datetime.fromtimestamp(ts).astimezone().isoformat(timespec="seconds")


# ================================================================
#  LANCEMENT
# ================================================================

DEFAULT_OPTS = {"stats": True, "report": True, "excel": True, "news": True,
                "briefings": True}


def _build_cmd(run_dir: str, opts: Dict[str, Any]) -> List[str]:
    """Ligne de commande du moteur — contrat de `market-pulse/main.py`."""
    cmd = [sys.executable, "main.py", "--out", str(run_dir)]
    for flag in ("stats", "news", "report", "excel", "briefings"):
        if opts.get(flag):
            cmd.append("--" + flag)
    if opts.get("briefings"):
        # Chemin EXPLICITE : c'est le router qui décide où vit la config, pas le
        # répertoire courant du subprocess.
        cmd += ["--prefs", PREFS_PATH]
        borse = [str(b) for b in (opts.get("borse") or []) if str(b).strip()]
        if borse:
            # Sans ce filtre, l'ouverture de Tokyo régénérerait aussi Milan et
            # New York — et autant d'appels au LLM pour rien.
            cmd += ["--borse", ",".join(borse)]
    return cmd


def _launch_subprocess(run_dir: str, opts: Optional[Dict[str, Any]] = None) -> None:
    """Lance le moteur détaché ; l'état se relit ensuite sur le disque."""
    opts = dict(DEFAULT_OPTS, **(opts or {}))
    detached_run.launch(run_dir, _build_cmd(run_dir, opts), cwd=str(MARKET_PULSE_DIR),
                        env=dict(os.environ, PYTHONUNBUFFERED="1"))


def _live_job_id() -> Optional[str]:
    """Identifiant du run vivant, s'il y en a un (lu sur le DISQUE)."""
    for d in _run_dirs():
        if _status_from_disk(d) == "running":
            return d.name
    return None


_start_lock = threading.Lock()


def _start_run(username: str, opts: Optional[Dict[str, Any]] = None,
               groups: Optional[List[str]] = None,
               today: Optional[datetime] = None) -> Dict[str, Any]:
    """Un démarrage à la fois : deux clics d'affilée verraient sinon tous les
    deux que rien ne tourne."""
    with _start_lock:
        return _start_or_join(username, opts, groups, today)


def _start_or_join(username: str, opts: Optional[Dict[str, Any]],
                   groups: Optional[List[str]],
                   today: Optional[datetime]) -> Dict[str, Any]:
    """Démarre un run, ou rend celui qui tourne déjà.

    On vérifie AVANT de créer le dossier : empiler deux relevés simultanés
    doublerait les appels réseau chez Yahoo pour rien.

    `groups` est la liste des clés d'ouverture couvertes par ce run : c'est elle
    qui permet au rattrapage de savoir, **par groupe**, ce qui a déjà tourné
    aujourd'hui. Sans ça, un run de New York annulerait le rattrapage de Tokyo.
    """
    live = _live_job_id()
    if live:
        return {"job_id": live, "already_running": True}

    job_id = uuid.uuid4().hex
    run_dir = _run_dir(job_id)
    run_dir.mkdir(parents=True, exist_ok=True)

    now = today or datetime.now()
    meta = {
        "job_id": job_id,
        "user": username,
        "created_at": now.isoformat(timespec="seconds"),
        # Date LOCALE : c'est elle que lit le rattrapage matinal.
        "date": now.strftime("%Y-%m-%d"),
        "exchanges": list((opts or {}).get("borse") or []),
        "groups": list(groups or []),
    }
    try:
        (run_dir / "meta.json").write_text(
            json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass

    _launch_subprocess(str(run_dir), opts)
    return {"job_id": job_id, "already_running": False}


# ================================================================
#  PLANIFICATION — rattrapage
# ================================================================

def _now() -> datetime:
    """L'heure de la machine AVEC son fuseau. Sans lui, « 06:00 » serait lu comme
    06:00 à Tokyo ou à New York par le rattrapage de ces places."""
    return datetime.now().astimezone()


def last_run_date() -> Optional[str]:
    """Date locale du run le plus récent (affichée avec la planification)."""
    for d in _run_dirs():
        day = _meta(d).get("date")
        if day:
            return str(day)
    return None


def _done_metas() -> Iterator[Dict[str, Any]]:
    """Les runs qui comptent pour un rattrapage, du plus récent au plus ancien :
    un échec total laisse son créneau à refaire."""
    return (_meta(d) for d in _run_dirs() if _status_from_disk(d) != "error")


def _last_report_date() -> Optional[str]:
    """Date du dernier rapport COMPLET : l'ouverture d'une place (Tokyo sonne la
    nuit) ne tient pas lieu de rapport du matin."""
    for meta in _done_metas():
        if meta.get("date") and not meta.get("exchanges"):
            return str(meta["date"])
    return None


def run_scheduled() -> Optional[str]:
    """Cible du job APScheduler. Rend l'id du run (ou de celui en cours)."""
    result = _start_run("scheduler")
    logger.info("[Market Pulse] run planifié %s (déjà en cours: %s)",
                result["job_id"], result["already_running"])
    return result["job_id"]


def catch_up_if_needed(now: Optional[datetime] = None) -> Optional[str]:
    """Rattrapage au démarrage du backend.

    Sans jobstore persistant, APScheduler ne sait RIEN d'un déclenchement
    manqué pendant que la machine dormait (01:00 → 06:00) : c'est ici, et
    seulement ici, que le rapport du matin est récupéré.
    """
    cfg = ms.load(ms.DEFAULT_PATH)
    if not ms.should_catch_up(cfg, _last_report_date(), now or _now()):
        return None
    logger.info("[Market Pulse] créneau du matin manqué → rattrapage")
    return run_scheduled()


def _scheduler():
    """Le scheduler du dépôt, ou None s'il n'est pas encore monté."""
    try:
        from backend.scheduler import engine
        return getattr(engine, "_scheduler", None)
    except Exception:
        return None


def _selected_groups() -> List[Any]:
    """Groupes d'ouverture des bourses choisies dans `prefs.json`.

    Ne lève jamais : sans moteur ni préférences lisibles, on rend une liste vide
    et le backend démarre quand même.
    """
    try:
        conf, _warnings = me.load_prefs(PREFS_PATH)
        return me.opening_groups(conf.get("borse") or [])
    except Exception as e:
        logger.warning("[Market Pulse] groupes d'ouverture indisponibles: %r", e)
        return []


def _reregister_schedule(cfg: Dict[str, Any]) -> None:
    """Réinstalle le rapport du matin ET un réveil par ouverture de bourse."""
    scheduler = _scheduler()
    if scheduler is None:
        return
    try:
        ms.register_job(scheduler, run_scheduled, cfg)
    except Exception as e:
        logger.warning("[Market Pulse] réinstallation du job matinal impossible: %r", e)
    try:
        installed = ms.register_exchange_jobs(scheduler, run_exchange_group,
                                              _selected_groups(), cfg)
        logger.info("[Market Pulse] %d réveil(s) d'ouverture installé(s)",
                    len(installed or []))
    except Exception as e:
        logger.warning("[Market Pulse] réveils d'ouverture impossibles: %r", e)


def run_exchange_group(exchange_ids: Optional[List[str]] = None,
                       today: Optional[datetime] = None) -> Optional[str]:
    """Cible des jobs d'ouverture : le briefing des places qui sonnent.

    Un seul run par groupe, et il ne régénère QUE ces places — le reste de la
    journée n'a pas bougé, et chaque briefing en trop coûte un appel au LLM.
    """
    ids = [str(x) for x in (exchange_ids or []) if str(x).strip()]
    keys = []
    for group_ids, tz, opens_at in _selected_groups():
        if set(group_ids) & set(ids):
            keys.append(ms.group_key(tz, opens_at))
    result = _start_run("scheduler", {"borse": ids}, groups=keys, today=today)
    logger.info("[Market Pulse] apertura %s -> run %s (déjà en cours: %s)",
                "+".join(ids) or "?", result["job_id"], result["already_running"])
    return result["job_id"]


def last_run_dates() -> Dict[str, str]:
    """Date locale du dernier run **par groupe d'ouverture**.

    Le rattrapage se décide groupe par groupe : sinon un run de New York
    annulerait celui de Tokyo, et l'ouverture asiatique manquée pendant la veille
    de la machine ne serait jamais récupérée.
    """
    out = {}   # type: Dict[str, str]
    for meta in _done_metas():
        day = meta.get("date")
        if not day:
            continue
        for key in (meta.get("groups") or []):
            out.setdefault(str(key), str(day))
    return out


def catch_up_exchange_groups(now: Optional[datetime] = None) -> List[str]:
    """Rattrape les ouvertures manquées pendant la veille de la machine.

    L'Omen dort de 01:00 à 06:00 : Tokyo, Hong Kong et Bombay sonnent pendant son
    sommeil. APScheduler, sans jobstore persistant, n'en sait rien au réveil.

    Les groupes manqués sont lancés en **UN seul run** : `_start_run` refuserait
    d'en empiler un second de toute façon, et le run couvre alors toutes les
    places d'un coup — c'est moins cher et le meta reste juste.
    """
    try:
        cfg = ms.load(ms.DEFAULT_PATH)
        groups = _selected_groups()
        todo = ms.groups_to_catch_up(cfg, groups, last_run_dates(),
                                     now or _now())
    except Exception as e:
        logger.warning("[Market Pulse] rattrapage des ouvertures impossible: %r", e)
        return []
    if not todo:
        return []
    ids, keys = [], []
    for group in todo:
        ids.extend(group["ids"])
        keys.append(group["key"])
    logger.info("[Market Pulse] ouverture(s) manquée(s) → rattrapage de %s",
                "+".join(ids))
    _start_run("scheduler", {"borse": ids}, groups=keys, today=now)
    return keys


def register_startup_job() -> None:
    """Appelé au démarrage du backend : installe les jobs + rattrape si besoin."""
    cfg = ms.load(ms.DEFAULT_PATH)
    _reregister_schedule(cfg)
    try:
        catch_up_if_needed()
    except Exception as e:
        logger.warning("[Market Pulse] rattrapage matinal échoué: %r", e)
    try:
        catch_up_exchange_groups()
    except Exception as e:
        logger.warning("[Market Pulse] rattrapage des ouvertures échoué: %r", e)


# ================================================================
#  PURGE
# ================================================================

def purge_old_runs(max_age_days: int = RUN_RETENTION_DAYS) -> List[str]:
    """Supprime les vieux runs. Ne touche jamais un run VIVANT, ni le plus
    récent (sinon `/snapshot` se viderait après une longue absence)."""
    import shutil
    import time as _time

    dirs = _run_dirs()
    if not dirs:
        return []
    keep_newest = dirs[0].name
    cutoff = _time.time() - max_age_days * 86400
    purged = []
    for d in dirs:
        if d.name == keep_newest:
            continue
        if detached_run.is_active(d):
            continue
        try:
            if d.stat().st_mtime >= cutoff:
                continue
            shutil.rmtree(str(d))
        except OSError:
            continue
        purged.append(d.name)
    return purged


# ================================================================
#  ENDPOINTS
# ================================================================

class RunRequest(BaseModel):
    stats: bool = True
    report: bool = True
    excel: bool = True
    news: bool = True
    briefings: bool = True
    # Limite les briefings à ces bourses. Vide = celles de prefs.json.
    borse: Optional[List[str]] = None


class PrefsPayload(BaseModel):
    """Préférences de la phase D. Tout est optionnel : le moteur valide.

    On accepte des types larges puis on passe par `pulse.prefs.validate`, qui
    rend les avertissements — une faute de frappe doit se VOIR, pas se perdre.
    """
    borse: Optional[List[str]] = None
    titoli: Optional[Dict[str, List[str]]] = None
    opzioni: Optional[Dict[str, Any]] = None


class SchedulePayload(BaseModel):
    enabled: bool = False
    time: str = "07:30"
    tz: str = "Europe/Rome"
    days: str = "weekdays"


@router.post("/run")
def market_run(data: RunRequest,
               current_user: User = Depends(require_role("admin", "money"))):
    return _start_run(current_user.username, data.dict())


@router.get("/status/{job_id}")
def market_status(job_id: str,
                  current_user: User = Depends(require_role("admin", "money"))):
    _check_job_id(job_id)
    run_dir = _run_dir(job_id)
    if not run_dir.is_dir():
        raise HTTPException(status_code=404, detail="Job introuvable")
    status = _status_from_disk(run_dir)
    return {
        "job_id": job_id,
        "status": status,
        "files": _files_of(run_dir),
        "logs": detached_run.log_tail(run_dir, 50),
        "meta": _meta(run_dir),
    }


@router.get("/active")
def market_active(current_user: User = Depends(require_role("admin", "money"))):
    """Run vivant, sinon le dernier terminé — pour la reconnexion de l'UI."""
    for d in _run_dirs():
        status = _status_from_disk(d)
        return {"found": True, "job_id": d.name, "status": status,
                "files": _files_of(d), "meta": _meta(d)}
    return {"found": False}


@router.post("/stop/{job_id}")
def market_stop(job_id: str,
                current_user: User = Depends(require_role("admin", "money"))):
    _check_job_id(job_id)
    run_dir = _run_dir(job_id)
    if not run_dir.is_dir():
        raise HTTPException(status_code=404, detail="Job introuvable")
    try:
        stopped = detached_run.stop(run_dir)
    except detached_run.StopFailed as e:
        raise HTTPException(status_code=500, detail="Arrêt impossible : %s" % e)
    if stopped:                         # sinon il venait de finir de lui-même
        try:
            (run_dir / "stop.flag").write_text("1", encoding="utf-8")
        except OSError:
            pass
    return {"status": _status_from_disk(run_dir), "job_id": job_id}


@router.get("/snapshot")
def market_snapshot(current_user: User = Depends(require_role("admin", "money"))):
    """Tout ce que l'UI affiche, en un appel : dernier relevé exploitable.

    On saute les runs qui n'ont pas encore de snapshot (un run en cours ne
    doit pas masquer la photographie de ce matin). Un marché que le dernier
    relevé n'a pas obtenu garde sa valeur précédente ; `as_of` date chacun.
    """
    runs = list(_since_last_report("snapshot.json"))
    if not runs:
        return {"job_id": None, "snapshot": None, "history": None, "news": None,
                "report": None, "files": None, "status": None, "ran_at": None}
    markets = {}    # type: Dict[Any, Dict[str, Any]]
    for run, snap in reversed(runs):
        for m in snap.get("markets") or []:
            markets[m.get("symbol")] = dict(m, as_of=_as_of(run, snap))
    d, latest = runs[0]
    return {
        "job_id": d.name,
        "snapshot": dict(latest, markets=list(markets.values())),
        "history": _latest("history.json"),
        "news": _latest("news.json"),
        "report": _latest("report.txt"),
        "files": _files_of(d),
        "status": _status_from_disk(d),
        "ran_at": _meta(d).get("created_at") or datetime.fromtimestamp(
            d.stat().st_mtime).isoformat(timespec="seconds"),
    }


@router.get("/download/{job_id}")
def market_download(job_id: str,
                    current_user: User = Depends(require_role("admin", "money"))):
    _check_job_id(job_id)
    name = _excel_name(_run_dir(job_id))
    if not name:
        raise HTTPException(status_code=404, detail="File Excel non trovato")
    return FileResponse(
        path=str(_run_dir(job_id) / name),
        filename=name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="%s"' % name},
    )


@router.get("/report/{job_id}")
def market_report(job_id: str,
                  current_user: User = Depends(require_role("admin", "money"))):
    _check_job_id(job_id)
    text = _read_text(_run_dir(job_id) / "report.txt")
    if text is None:
        raise HTTPException(status_code=404, detail="Rapporto non trovato")
    return PlainTextResponse(text)


@router.get("/briefings")
def market_briefings(current_user: User = Depends(require_role("admin", "money"))):
    """Le dernier briefing de CHAQUE bourse depuis le rapport complet : à
    l'ouverture d'une place, un run ne refait que le sien. `as_of` date chacun.

    On saute les runs sans `briefings.json` : un relevé en cours ne doit pas
    vider la page pendant ses deux minutes de travail.
    """
    runs = list(_since_last_report("briefings.json"))
    if not runs:
        return {"job_id": None, "briefings": None, "exchanges": [],
                "status": None, "ran_at": None}
    briefings = {}  # type: Dict[str, Dict[str, Any]]
    for run, places in reversed(runs):
        for place, brief in places.items():
            briefings[place] = dict(brief, as_of=_as_of(run, brief))
    d = runs[0][0]
    meta = _meta(d)
    return {
        "job_id": d.name,
        "briefings": briefings,
        "exchanges": meta.get("exchanges") or [],
        "status": _status_from_disk(d),
        "ran_at": meta.get("created_at") or datetime.fromtimestamp(
            d.stat().st_mtime).isoformat(timespec="seconds"),
    }


def _prefs_view(clean: Dict[str, Any], warnings: List[str]) -> Dict[str, Any]:
    """Ce que l'UI reçoit : les préférences, le catalogue et les réveils.

    Le catalogue voyage AVEC les préférences pour que le sélecteur n'ait pas à
    coder en dur une liste de bourses qui vivrait alors à deux endroits.
    """
    try:
        rows = me.catalogue()
    except me.EngineUnavailable:
        rows = []
    groups = []
    try:
        for ids, tz, opens_at in me.opening_groups(clean.get("borse") or []):
            groups.append({"key": ms.group_key(tz, opens_at), "ids": list(ids),
                           "tz": str(tz), "opens_at": opens_at,
                           # L'heure à laquelle le briefing part vraiment.
                           "fires_at": ms.lead_time(opens_at)})
    except Exception as e:
        logger.warning("[Market Pulse] groupes non calculables: %r", e)
    return {"prefs": clean, "warnings": list(warnings or []),
            "exchanges": rows, "groups": groups,
            "lead_minutes": ms.LEAD_MINUTES}


@router.get("/prefs")
def market_get_prefs(current_user: User = Depends(require_role("admin", "money"))):
    """Bourses suivies, titres suivis, sources et options."""
    try:
        clean, warnings = me.load_prefs(PREFS_PATH)
    except me.EngineUnavailable as e:
        raise HTTPException(status_code=503, detail=str(e))
    return _prefs_view(clean, warnings)


@router.post("/prefs")
def market_set_prefs(data: PrefsPayload,
                     current_user: User = Depends(require_role("admin"))):
    """Admin STRICT : choisir les bourses suivies règle les réveils de la machine.

    Miroir de la planification — lecture pour l'investisseur, écriture pour
    l'administrateur.
    """
    raw = dict((k, v) for k, v in data.dict().items() if v is not None)
    try:
        clean = me.save_prefs(raw, PREFS_PATH)
        _clean, warnings = me.validate_prefs(raw)
    except me.EngineUnavailable as e:
        raise HTTPException(status_code=503, detail=str(e))
    # La sélection a changé : les réveils d'ouverture doivent suivre, sinon une
    # bourse décochée continuerait à produire son briefing chaque matin.
    _reregister_schedule(ms.load(ms.DEFAULT_PATH))
    return _prefs_view(clean, warnings)


@router.get("/schedule")
def market_get_schedule(current_user: User = Depends(require_role("admin", "money"))):
    view = ms.public_view(ms.load(ms.DEFAULT_PATH))
    view["last_run_date"] = last_run_date()
    return view


@router.post("/schedule")
def market_set_schedule(data: SchedulePayload,
                        current_user: User = Depends(require_role("admin"))):
    """Admin STRICT : régler l'heure du rapport, c'est configurer la machine."""
    try:
        saved = ms.save(data.dict(), ms.DEFAULT_PATH)
    except ms.ScheduleError as e:
        # Une config invalide est une erreur d'entrée, pas une panne serveur.
        raise HTTPException(status_code=400, detail=str(e))
    _reregister_schedule(saved)
    view = ms.public_view(saved)
    view["last_run_date"] = last_run_date()
    return view
