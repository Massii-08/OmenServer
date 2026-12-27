"""
Modèle pour l'historique d'un serveur de jeux.
"""

from datetime import datetime

from sqlalchemy import Column, DateTime, Integer, String

from backend.database import Base


class ServerActivity(Base):
    """
    Une ligne de l'onglet « Historique » d'un serveur.

    Pas de clé étrangère : SQLite ne les applique pas ici, c'est la suppression
    du serveur qui efface ses lignes (il redonne son numéro au suivant).
    """
    __tablename__ = "server_activity"

    id = Column(Integer, primary_key=True)                             # Ordre d'arrivée
    server_id = Column(Integer, nullable=False, index=True)
    timestamp = Column(DateTime, nullable=False, default=datetime.now)  # Heure locale, celle qu'affiche le site
    username = Column(String, nullable=False)                          # Nom au moment de l'action
    action = Column(String, nullable=False)
    details = Column(String, nullable=False, default="")
