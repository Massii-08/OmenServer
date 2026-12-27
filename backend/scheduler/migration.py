"""
Migration de la table des tâches planifiées, lancée à chaque démarrage.

`server_id` était obligatoire dans la première version de la table. Une tâche de
bot n'a pas de serveur, et SQLite ne sait pas rendre une colonne facultative :
sur une base de cette époque, il faut refaire la table.
"""

import logging

from sqlalchemy.schema import CreateTable

from backend.scheduler.models import ScheduledTask

logger = logging.getLogger("omenserver")


def allow_bot_tasks(engine):
    """Refait la table si `server_id` y est encore obligatoire, lignes et numéros
    gardés. Tout ou rien : en cas de panne, l'ancienne table reste telle quelle."""
    table = ScheduledTask.__table__
    try:
        with engine.begin() as conn:
            required = {row[1]: row[3] for row in conn.exec_driver_sql("PRAGMA table_info(scheduled_tasks)")}
            if not required.get("server_id"):
                return
            # Explicite : sqlite3 n'ouvre pas de transaction pour CREATE, DROP ou ALTER
            conn.exec_driver_sql("BEGIN IMMEDIATE")
            columns = ", ".join(c.name for c in table.columns if c.name in required)
            conn.exec_driver_sql(str(CreateTable(table).compile(engine)).replace(table.name, "scheduled_tasks_new", 1))
            conn.exec_driver_sql(f"INSERT INTO scheduled_tasks_new ({columns}) SELECT {columns} FROM scheduled_tasks")
            conn.exec_driver_sql("DROP TABLE scheduled_tasks")
            conn.exec_driver_sql("ALTER TABLE scheduled_tasks_new RENAME TO scheduled_tasks")
            for index in table.indexes:  # les anciens sont partis avec leur table
                index.create(conn)
        logger.info("🔧 Migration: scheduled_tasks accepte les tâches de bots")
    except Exception as e:  # noqa: BLE001 — le site démarre quand même
        logger.error(f"🔧 Migration de scheduled_tasks annulée, les tâches de bots restent refusées : {e}")
