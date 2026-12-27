"""
Engine — Moteur de planification APScheduler.

Gère le cycle de vie du scheduler :
- Démarrage au boot du serveur
- Chargement des tâches depuis la DB
- Exécution des actions (backup, restart)
- Mise à jour des timestamps last_run / next_run
"""

import logging
from datetime import datetime, timedelta, timezone

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.interval import IntervalTrigger
from apscheduler.triggers.cron import CronTrigger

from backend.activity.router import log_activity
from backend.database import SessionLocal
from backend.scheduler.models import ScheduledTask
from backend.game_server.models import GameServer
from backend.game_server import backup_manager, docker_manager
from backend.bots.models import Bot

logger = logging.getLogger("omenserver")

# Instance globale du scheduler
_scheduler: BackgroundScheduler = None

# Rattrapage au démarrage : laisser le panel et les serveurs se relever, puis une
# tâche à la fois
_CATCH_UP_DELAY = timedelta(minutes=10)
_CATCH_UP_GAP = timedelta(minutes=2)


def auto_backup(server: GameServer, db) -> dict:
    """Sauvegarde que personne ne regarde se faire : ne garde que les 10 dernières, et
    laisse une trace de son échec dans l'historique du serveur."""
    try:
        if not server.docker_id:
            raise RuntimeError("Ce serveur n'a pas de conteneur Docker associé")
        result = backup_manager.create_backup(
            server_id=server.id,
            server_name=server.name,
            docker_id=server.docker_id,
            backup_type="auto",
            game_type=server.game_type,
        )
    except Exception as e:
        log_activity(server.id, "planificateur", "Erreur", f"Sauvegarde automatique : {e}", db=db)
        raise
    backup_manager.cleanup_old_backups(server.id, keep=10, backup_type="auto")
    return result


def _execute_task(task_id: int):
    """
    Exécute une tâche planifiée.
    Appelé par APScheduler à chaque déclenchement.
    """
    db = SessionLocal()
    done = False
    try:
        task = db.query(ScheduledTask).filter(ScheduledTask.id == task_id).first()
        if not task or not task.enabled:
            return

        # ---- Tâches serveur de jeux ----
        if task.task_type in ("backup", "restart") and task.server_id:
            server = db.query(GameServer).filter(GameServer.id == task.server_id).first()
            if not server:
                logger.warning(f"⏰ Tâche #{task.id}: serveur #{task.server_id} introuvable")
                return

            logger.info(f"⏰ Exécution tâche #{task.id}: {task.task_type} pour '{server.name}'")

            if task.task_type == "backup":
                try:
                    result = auto_backup(server, db)
                    done = True
                    logger.info(f"Backup auto réussi: {result.get('filename', '?')}")
                except Exception as e:
                    logger.error(f"❌ Backup auto échoué: {e}")

            elif task.task_type == "restart":
                refusal = backup_manager.restore_refusal(server.id)
                if refusal:
                    logger.warning(f"⏰ Restart auto de '{server.name}' reporté : {refusal}")
                elif not server.wanted_on:
                    logger.info(f"⏰ Restart auto de '{server.name}' ignoré : éteint volontairement")
                elif server.docker_id:
                    try:
                        docker_manager.stop_container(server.docker_id)
                        docker_manager.start_container(server.docker_id)
                        server.status = "running"
                        done = True
                        logger.info(f"Restart auto réussi: '{server.name}'")
                    except Exception as e:
                        logger.error(f"❌ Restart auto échoué: {e}")

        # ---- Tâches bot ----
        elif task.task_type in ("bot_start", "bot_stop", "bot_restart") and task.bot_id:
            bot = db.query(Bot).filter(Bot.id == task.bot_id).first()
            if not bot:
                logger.warning(f"⏰ Tâche #{task.id}: bot #{task.bot_id} introuvable")
                return

            logger.info(f"⏰ Exécution tâche #{task.id}: {task.task_type} pour bot '{bot.name}'")

            try:
                from backend.bots.router import _start_bot_process, _stop_bot_process

                if task.task_type == "bot_start":
                    # L'état réel du process décide, pas la colonne status
                    if _start_bot_process(bot, db):
                        logger.info(f"Bot '{bot.name}' démarré par scheduler")
                    else:
                        logger.info(f"ℹ️ Bot '{bot.name}' non lancé (déjà en cours ou script absent)")

                elif task.task_type == "bot_stop":
                    _stop_bot_process(bot, db)
                    logger.info(f"Bot '{bot.name}' arrêté par scheduler")

                elif task.task_type == "bot_restart":
                    _stop_bot_process(bot, db)
                    if _start_bot_process(bot, db):
                        logger.info(f"Bot '{bot.name}' redémarré par scheduler")
                done = True

            except Exception as e:
                logger.error(f"❌ Tâche bot échouée: {e}")

        # « Dernier » sur le site : une exécution ratée n'en est pas une
        if done:
            task.last_run = datetime.utcnow()
        # L'échéance armée, pas « fin de l'exécution + intervalle »
        job = _scheduler.get_job(f"task_{task.id}") if _scheduler else None
        task.next_run = _utc(job.next_run_time) if job else compute_next_run(task)
        db.commit()

    except Exception as e:
        logger.error(f"❌ Erreur tâche planifiée #{task_id}: {e}")
        db.rollback()
    finally:
        db.close()


def _auto_network_ping():
    """
    Ping automatique toutes les 5 minutes.
    Stocke le résultat dans la table network_logs pour l'historique.
    """
    db = SessionLocal()
    try:
        from backend.network.router import _ping, _get_public_ip
        from backend.network.models import NetworkLog

        latency = _ping(count=1)
        public_ip = _get_public_ip()

        log = NetworkLog(
            latency_ms=latency,
            public_ip=public_ip,
        )
        db.add(log)
        db.commit()
    except Exception as e:
        logger.warning(f"📡 Auto-ping échoué: {e}")
        db.rollback()
    finally:
        db.close()


def _arm_paper_jobs(scheduler):
    """
    Arme les jobs planifiés du simulateur paper trading (Lot E : veille news
    des positions) et des guetteurs qui suivent (dépôts SEC "whales", radar
    d'hypothèses). Ces modules sont écrits par d'autres lots EN PARALLÈLE ->
    chaque job est isolé dans son PROPRE try/except : l'échec d'import de
    l'un ne doit JAMAIS empêcher les autres de s'armer, ni empêcher le
    scheduler de démarrer. Extrait dans sa propre fonction pour rester
    testable (double de scheduler injectable).
    """
    try:
        from backend.bots.paper import newswatch
        scheduler.add_job(
            newswatch.run_once,
            trigger=IntervalTrigger(minutes=5),
            id="paper_news_watch",
            name="Paper Trading — veille news (5min)",
            replace_existing=True,
        )
        logger.info("📰 Veille news paper trading activée (toutes les 5 min)")
    except Exception:
        logger.warning("📰 Veille news paper trading NON armée", exc_info=True)

    try:
        from backend.bots.paper import whales
        scheduler.add_job(
            whales.check_new_filings,
            trigger=IntervalTrigger(minutes=30),
            id="paper_whales_watch",
            name="Paper Trading — dépôts SEC (30min)",
            replace_existing=True,
        )
        logger.info("🐳 Veille dépôts SEC (whales) paper trading activée (toutes les 30 min)")
    except Exception:
        logger.warning("🐳 Veille dépôts SEC (whales) paper trading NON armée", exc_info=True)

    try:
        # 3 déclenchements/jour (décision Massii 24/08 soir) -- même import,
        # même try : si le module manque, aucun des trois ne s'arme, mais un
        # seul warning suffit (pas besoin de 3 try séparés ici).
        from backend.bots.paper import radar
        scheduler.add_job(
            radar.run_once,
            trigger=CronTrigger(hour=7, minute=45),
            id="paper_radar_0745",
            name="Paper Trading — radar d'hypothèses (07:45)",
            replace_existing=True,
        )
        scheduler.add_job(
            radar.run_once,
            trigger=CronTrigger(hour=12, minute=0),
            id="paper_radar_1200",
            name="Paper Trading — radar d'hypothèses (12:00)",
            replace_existing=True,
        )
        scheduler.add_job(
            radar.run_once,
            trigger=CronTrigger(hour=19, minute=0),
            id="paper_radar_1900",
            name="Paper Trading — radar d'hypothèses (19:00)",
            replace_existing=True,
        )
        logger.info("📡 Radar d'hypothèses paper trading activé (07:45 / 12:00 / 19:00)")
    except Exception:
        logger.warning("📡 Radar d'hypothèses paper trading NON armé", exc_info=True)


def start_scheduler():
    """
    Démarre le scheduler et charge toutes les tâches actives depuis la DB.
    Appelé au démarrage du serveur (startup_event).
    """
    global _scheduler

    if _scheduler and _scheduler.running:
        return

    _scheduler = BackgroundScheduler()
    _scheduler.start()

    # Charger les tâches existantes
    db = SessionLocal()
    try:
        tasks = db.query(ScheduledTask).filter(ScheduledTask.enabled == True).all()
        _resume_tasks(tasks)
        db.commit()  # les échéances armées sont celles que le site affiche
        logger.info(f"⏰ Scheduler démarré: {len(tasks)} tâche(s) active(s)")

        # Panel coupé pendant une sauvegarde : Minecraft n'enregistre plus tout seul
        try:
            backup_manager.resume_autosaves(
                {s.id: s.docker_id for s in db.query(GameServer) if s.docker_id})
        except Exception:
            logger.error("Enregistrement automatique des serveurs non vérifié", exc_info=True)
    finally:
        db.close()

    # Auto-ping réseau toutes les 5 minutes (V4)
    _scheduler.add_job(
        _auto_network_ping,
        trigger=IntervalTrigger(minutes=5),
        id="auto_network_ping",
        name="Auto Network Ping (5min)",
        replace_existing=True,
    )
    logger.info("📡 Auto-ping réseau activé (toutes les 5 min)")

    # Jobs planifiés du paper trading (Lot E : veille news + whales + radar)
    _arm_paper_jobs(_scheduler)

    # Sauvegarde quotidienne de la base du panel (04:15 + rattrapage)
    try:
        from backend.scheduler import db_backup
        db_backup.arm_jobs(_scheduler)
        logger.info("💾 Sauvegarde quotidienne de la base activée (04:15)")
    except Exception:
        logger.error("💾 Sauvegarde quotidienne de la base NON armée", exc_info=True)

    # Auto-extinction programmée (Power Schedule)
    from backend.scheduler.power_manager import get_power_schedule
    power_config = get_power_schedule()
    if power_config.get("enabled"):
        _add_power_job(power_config)
    else:
        logger.info("🌙 Extinction programmée: désactivée")


def stop_scheduler():
    """Arrête proprement le scheduler."""
    global _scheduler
    if _scheduler and _scheduler.running:
        _scheduler.shutdown(wait=False)
        logger.info("⏰ Scheduler arrêté")


# Mapping jour abrégé → index APScheduler
_DAY_MAP = {"mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6}


def _build_trigger(task: ScheduledTask):
    """
    Construit le trigger APScheduler adapté à la tâche.
    - Si schedule_time est défini → CronTrigger (heure fixe, jours spécifiés)
    - Sinon → IntervalTrigger classique
    """
    if task.schedule_time:
        # Parser "HH:MM"
        parts = task.schedule_time.split(":")
        hour = int(parts[0])
        minute = int(parts[1]) if len(parts) > 1 else 0

        # Jours
        days = task.schedule_days or "daily"
        if days == "daily":
            day_of_week = "*"
        else:
            # "mon,wed,fri" → "0,2,4"
            day_indices = []
            for d in days.split(","):
                d = d.strip().lower()
                if d in _DAY_MAP:
                    day_indices.append(str(_DAY_MAP[d]))
            day_of_week = ",".join(day_indices) if day_indices else "*"

        return CronTrigger(hour=hour, minute=minute, day_of_week=day_of_week)
    else:
        return IntervalTrigger(hours=task.interval_hours or 6)


def compute_next_run(task: ScheduledTask) -> datetime:
    """Prochaine échéance, lue sur le déclencheur lui-même (UTC sans fuseau, comme
    en base) : l'heure et les jours choisis sont ceux de l'horloge locale."""
    trigger = _build_trigger(task)
    return _utc(trigger.get_next_fire_time(None, datetime.now(trigger.timezone)))


def _utc(due: datetime) -> datetime:
    """Une échéance d'APScheduler, telle que la base la garde."""
    return due.astimezone(timezone.utc).replace(tzinfo=None)


def _resume_tasks(tasks):
    """Arme les tâches au démarrage. L'échéance gardée en base fait foi : sans elle,
    chaque redémarrage repousserait une tâche de 24 h, qui ne partirait jamais. Déjà
    passée, elle est rattrapée une fois ; à heure fixe, pour une sauvegarde seulement
    (un redémarrage ou un bot doit partir à l'heure dite ou pas du tout)."""
    now = datetime.utcnow()
    slot = now + _CATCH_UP_DELAY
    for task in sorted(tasks, key=lambda t: t.next_run or now):
        due = compute_next_run(task)
        kept = task.next_run
        if kept and (not task.schedule_time or task.task_type == "backup"):
            if kept <= now:
                kept, slot = slot, slot + _CATCH_UP_GAP
            due = min(due, kept)
        _add_job(task, due)


def _add_job(task: ScheduledTask, due: datetime = None):
    """Ajoute une tâche au scheduler APScheduler. `due` : première échéance (UTC sans
    fuseau), sinon celle du déclencheur."""
    global _scheduler
    if not _scheduler:
        return

    job_id = f"task_{task.id}"

    # Supprimer l'ancien job s'il existe
    try:
        _scheduler.remove_job(job_id)
    except Exception:
        pass

    if task.enabled:
        trigger = _build_trigger(task)
        task.next_run = due or compute_next_run(task)
        target_label = f"server #{task.server_id}" if task.server_id else f"bot #{task.bot_id}"
        _scheduler.add_job(
            _execute_task,
            trigger=trigger,
            next_run_time=task.next_run.replace(tzinfo=timezone.utc),
            args=[task.id],
            id=job_id,
            name=f"{task.task_type} - {target_label}",
            replace_existing=True,
            # Par défaut, une échéance ratée d'une seconde (machine figée) est sautée
            misfire_grace_time=3600,
            coalesce=True,
        )


def add_task(task: ScheduledTask):
    """Enregistre une nouvelle tâche dans le scheduler."""
    _add_job(task)


def remove_task(task_id: int):
    """Retire une tâche du scheduler."""
    global _scheduler
    if not _scheduler:
        return
    try:
        _scheduler.remove_job(f"task_{task_id}")
    except Exception:
        pass


def update_task(task: ScheduledTask):
    """Met à jour une tâche (changement d'intervalle ou activation/désactivation)."""
    if task.enabled:
        _add_job(task)
    else:
        remove_task(task.id)


# === Power Schedule (extinction/réveil automatique) ===

def _add_power_job(config: dict):
    """
    Ajoute le job d'extinction automatique au scheduler.
    Utilise un CronTrigger basé sur l'heure configurée.
    """
    global _scheduler
    if not _scheduler:
        return

    # Parser l'heure d'extinction "HH:MM"
    parts = config["shutdown_hour"].split(":")
    hour = int(parts[0])
    minute = int(parts[1]) if len(parts) > 1 else 0

    # Jours
    days = config.get("days", "daily")
    if days == "daily":
        day_of_week = "*"
    else:
        day_indices = []
        for d in days.split(","):
            d = d.strip().lower()
            if d in _DAY_MAP:
                day_indices.append(str(_DAY_MAP[d]))
        day_of_week = ",".join(day_indices) if day_indices else "*"

    from backend.scheduler.power_manager import execute_scheduled_shutdown

    _scheduler.add_job(
        execute_scheduled_shutdown,
        trigger=CronTrigger(hour=hour, minute=minute, day_of_week=day_of_week),
        id="auto_power_shutdown",
        name=f"Auto Power Shutdown ({config['shutdown_hour']})",
        replace_existing=True,
    )
    logger.info(f"🌙 Extinction programmée activée: {config['shutdown_hour']} → réveil {config.get('wake_hour', '?')} ({config.get('mode', 'shutdown')})")


def update_power_job(config: dict):
    """
    Met à jour ou supprime le job d'extinction selon la config.
    Appelé quand la config est modifiée via l'API.
    """
    global _scheduler
    if not _scheduler:
        return

    # Supprimer l'ancien job
    try:
        _scheduler.remove_job("auto_power_shutdown")
    except Exception:
        pass

    # Re-créer si activé
    if config.get("enabled"):
        _add_power_job(config)
    else:
        logger.info("🌙 Extinction programmée: désactivée")

