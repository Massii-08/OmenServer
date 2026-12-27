"""
Modèle GameServer — Représente un serveur de jeu dans la base de données.

Chaque serveur de jeu que tu crées (ex: "Mon Minecraft Survival") est stocké
dans cette table avec ses paramètres et son état.
"""

from datetime import datetime

from sqlalchemy import Column, Integer, String, DateTime, ForeignKey
from sqlalchemy.orm import relationship

from backend.database import Base


class GameServer(Base):
    """
    Table des serveurs de jeux.

    Attributs:
        id:            Numéro unique auto-incrémenté
        name:          Nom du serveur (ex: "Minecraft Survie")
        game_type:     Type de jeu (ex: "minecraft")
        server_type:   Variante du serveur (ex: "PAPER", "FORGE", "FABRIC")
        version:       Version du jeu (ex: "1.21.4")
        docker_id:     ID du conteneur Docker (rempli quand le serveur est créé)
        port:          Port du serveur (ex: 25565 pour Minecraft)
        memory_mb:     RAM allouée en Mo (ex: 2048 = 2 Go)
        status:        État observé: "stopped", "running", "starting", "error"
        desired_status: État voulu: "running" ou "stopped". Écrit seulement quand quelqu'un
                       démarre, arrête, redémarre ou change de version : l'extinction de la
                       nuit et la lecture de Docker n'y touchent pas
        created_at:    Date de création
    """
    __tablename__ = "game_servers"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(100), nullable=False)
    game_type = Column(String(50), default="minecraft")
    server_type = Column(String(30), default="VANILLA")  # VANILLA, PAPER, SPIGOT, FORGE, FABRIC, etc.
    version = Column(String(20), default="LATEST")
    docker_id = Column(String(100), nullable=True)
    port = Column(Integer, default=25565)
    memory_mb = Column(Integer, default=2048)
    cpu_percent = Column(Integer, default=100)  # % CPU alloué (100 = 1 cœur)
    jvm_flags = Column(String(500), default="")  # Flags JVM personnalisés
    status = Column(String(20), default="stopped")
    desired_status = Column(String(20), default="stopped")
    connect_alias = Column(String(100), nullable=True)  # Alias de connexion (remplace l'IP réelle)
    sftp_password = Column(String(50), nullable=True)  # Mot de passe SFTP auto-généré
    created_at = Column(DateTime, default=datetime.utcnow)
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=True)  # Créateur du serveur

    # Relations
    owner = relationship("User", foreign_keys=[owner_id])

    @property
    def wanted_on(self) -> bool:
        return (self.desired_status or self.status) == "running"
