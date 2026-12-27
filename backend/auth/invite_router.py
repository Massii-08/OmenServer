"""
Routes d'invitation — Permet aux admins d'inviter des joueurs.

Flux:
1. L'admin génère un code d'invitation (ex: "aB3kXz9m")
2. L'admin partage le lien: http://serveur:8000/login?invite=aB3kXz9m
3. Le joueur ouvre le lien → formulaire d'inscription avec le code pré-rempli
4. Le joueur crée son compte → rôle assigné automatiquement

Routes:
    POST   /api/auth/invitations       → Créer une invitation (admin only)
    GET    /api/auth/invitations       → Lister les invitations (admin only)
    DELETE /api/auth/invitations/{id}  → Supprimer une invitation (admin only)
    POST   /api/auth/join/{code}       → Créer un compte avec un code d'invitation
    GET    /api/auth/invite-info/{code} → Vérifier si un code est valide
    GET    /api/auth/users             → Lister les utilisateurs (admin only)
    PUT    /api/auth/users/{id}/role   → Changer le rôle d'un utilisateur (admin only)
    DELETE /api/auth/users/{id}        → Supprimer un utilisateur (admin only)
"""

from datetime import datetime, timezone, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status, Request
from pydantic import BaseModel
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from backend.database import get_db
from backend.auth.models import User, Invitation
from backend.auth.access_control import managed_server_ids
from backend.auth.accounts import commit_access_change, delete_account, new_token_version
from backend.auth.utils import get_current_user, hash_password, create_user_token
from backend.auth.permissions import VALID_ROLES, ROLE_NAMES

router = APIRouter(prefix="/api/auth", tags=["Invitations & Utilisateurs"])

# Valeurs de sécurité par défaut pour les NOUVELLES invitations (sans surcharge admin).
# - Expiration par défaut : 7 jours (un code éternel est un risque s'il fuit).
# - Usage unique : max_uses=1 (avant : 0 = illimité, jamais appliqué côté join).
DEFAULT_EXPIRY_MINUTES = 60 * 24 * 7  # 7 jours
DEFAULT_MAX_USES = 1


# --- Helpers ---

def _is_expired(invitation: Invitation) -> bool:
    """Un code est échu si expires_at est passé. expires_at=None → jamais."""
    if invitation.expires_at is None:
        return False
    exp = invitation.expires_at
    # SQLite stocke des datetimes naïfs → on les considère UTC pour comparer.
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    return exp <= datetime.now(timezone.utc)


def _is_used_up(invitation: Invitation) -> bool:
    """Plus aucune place. max_uses vide ou <= 0 → illimitée (anciennes invitations)."""
    max_uses = invitation.max_uses or 0
    return max_uses > 0 and (invitation.uses or 0) >= max_uses


def _purge_expired(db: Session) -> None:
    """Supprime définitivement les invitations échues (disparaissent de la liste)."""
    now = datetime.now(timezone.utc)
    expired = [
        inv for inv in db.query(Invitation).filter(Invitation.expires_at.isnot(None)).all()
        if _is_expired(inv)
    ]
    for inv in expired:
        db.delete(inv)
    if expired:
        db.commit()


def _heure_locale(moment: datetime) -> str:
    """La base garde l'heure UTC, le site affiche ce texte tel quel."""
    return moment.replace(tzinfo=timezone.utc).astimezone().strftime("%d/%m/%Y %H:%M")


def _serialize(inv: Invitation) -> dict:
    """Représentation d'une invitation pour le dashboard."""
    return {
        "id": inv.id,
        "code": inv.code,
        "role": inv.role,
        "role_name": ROLE_NAMES.get(inv.role, inv.role),
        "uses": inv.uses or 0,
        "never_expires": inv.expires_at is None,
        "expires_at": _heure_locale(inv.expires_at) if inv.expires_at else None,
        "created_at": _heure_locale(inv.created_at) if inv.created_at else "",
    }


# --- Schémas ---

class CreateInvitationRequest(BaseModel):
    role: str = "player"
    # Durée de validité en minutes. None ou <=0 → le code n'expire jamais.
    expires_in_minutes: Optional[int] = None

class JoinRequest(BaseModel):
    username: str
    password: str

class ChangeRoleRequest(BaseModel):
    role: str


# --- Invitations ---

@router.post("/invitations")
def create_invitation(
    request: CreateInvitationRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Créer une invitation (moderators, developers et admins)."""
    from backend.auth.permissions import has_permission, INVITABLE_ROLES

    # RBAC : seuls ceux qui ont la permission "invite" peuvent créer des invitations
    if not has_permission(current_user, "invite"):
        raise HTTPException(status_code=403, detail="Tu n'as pas le droit de créer des invitations.")

    # Les non-admins ne peuvent inviter qu'avec le rôle "player"
    if not current_user.is_admin and request.role not in INVITABLE_ROLES:
        raise HTTPException(
            status_code=403,
            detail=f"Tu peux uniquement inviter avec le rôle: {', '.join(INVITABLE_ROLES)}"
        )

    if request.role not in VALID_ROLES or request.role == "admin":
        raise HTTPException(
            status_code=400,
            detail=f"Rôle invalide. Choix possibles: {', '.join(r for r in VALID_ROLES if r != 'admin')}"
        )

    # Échéance : si une durée est fournie, on calcule la date d'expiration.
    # Sécurité : sinon, on applique une expiration PAR DÉFAUT (7 jours) — un code
    # éternel est un risque (réutilisation indéfinie si la valeur fuit).
    if request.expires_in_minutes and request.expires_in_minutes > 0:
        # Plafond raisonnable : 2 ans (anti-débordement / valeurs absurdes)
        minutes = min(request.expires_in_minutes, 60 * 24 * 365 * 2)
        expires_at = datetime.now(timezone.utc) + timedelta(minutes=minutes)
    else:
        expires_at = datetime.now(timezone.utc) + timedelta(minutes=DEFAULT_EXPIRY_MINUTES)

    invitation = Invitation(
        role=request.role,
        created_by=current_user.id,
        expires_at=expires_at,
        max_uses=DEFAULT_MAX_USES,  # 1 par défaut (usage unique) — plus de codes illimités
    )
    db.add(invitation)
    db.commit()
    db.refresh(invitation)

    return _serialize(invitation)


@router.get("/invitations")
def list_invitations(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lister toutes les invitations (admin uniquement)."""
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Réservé aux administrateurs")

    # Les codes échus disparaissent de la liste (purge à l'affichage).
    _purge_expired(db)

    invitations = db.query(Invitation).order_by(Invitation.created_at.desc()).all()

    return {"invitations": [_serialize(inv) for inv in invitations]}


@router.delete("/invitations/{invitation_id}")
def delete_invitation(
    invitation_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprimer une invitation (admin uniquement)."""
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Réservé aux administrateurs")

    invitation = db.query(Invitation).filter(Invitation.id == invitation_id).first()
    if not invitation:
        raise HTTPException(status_code=404, detail="Invitation non trouvée")

    db.delete(invitation)
    db.commit()
    return {"message": "Invitation supprimée"}


@router.get("/invite-info/{code}")
def get_invite_info(code: str, db: Session = Depends(get_db)):
    """Vérifier si un code d'invitation est valide (public)."""
    invitation = db.query(Invitation).filter(Invitation.code == code).first()

    if not invitation:
        raise HTTPException(status_code=404, detail="Code d'invitation invalide")

    if _is_expired(invitation):
        db.delete(invitation)
        db.commit()
        raise HTTPException(status_code=410, detail="Ce code d'invitation a expiré")
    if _is_used_up(invitation):
        raise HTTPException(status_code=410, detail="Cette invitation est épuisée")

    return {
        "valid": True,
        "role": invitation.role,
        "role_name": ROLE_NAMES.get(invitation.role, invitation.role),
    }


@router.post("/join/{code}")
def join_with_invite(
    code: str,
    request: JoinRequest,
    http_request: Request,
    db: Session = Depends(get_db),
):
    """
    Créer un compte avec un code d'invitation.
    Le rôle est assigné automatiquement selon l'invitation.
    """
    # Rate limiting : protéger contre le bruteforce de codes
    from backend.auth.rate_limiter import check_rate_limit
    check_rate_limit(http_request, endpoint="join")

    # Validation du mot de passe (min 8 caractères)
    if len(request.password) < 8:
        raise HTTPException(status_code=400, detail="Le mot de passe doit contenir au moins 8 caractères.")

    # Vérifier le code
    invitation = db.query(Invitation).filter(Invitation.code == code).first()
    if not invitation:
        raise HTTPException(status_code=404, detail="Code d'invitation invalide")

    if _is_expired(invitation):
        db.delete(invitation)
        db.commit()
        raise HTTPException(status_code=410, detail="Ce code d'invitation a expiré")

    # Sécurité : faire RESPECTER max_uses. max_uses<=0 = illimité (rétro-compat avec
    # les anciennes invitations) ; sinon on rejette dès que le quota est atteint.
    # Ce contrôle évite un calcul inutile ; c'est la réservation plus bas qui fait foi.
    if _is_used_up(invitation):
        raise HTTPException(status_code=400, detail="Cette invitation est épuisée")

    # Vérifier le username
    if not request.username or len(request.username) < 2:
        raise HTTPException(status_code=400, detail="Le nom d'utilisateur doit faire au moins 2 caractères")

    existing = db.query(User).filter(User.username == request.username).first()
    if existing:
        raise HTTPException(status_code=400, detail="Ce nom d'utilisateur est déjà pris")

    if len(request.password) < 8:
        raise HTTPException(status_code=400, detail="Le mot de passe doit faire au moins 8 caractères")

    # Créer le compte
    new_user = User(
        username=request.username,
        hashed_password=hash_password(request.password),
        is_admin=False,
        role=invitation.role,
        invited_by=invitation.created_by,
        token_version=new_token_version(),
    )

    # Une place se réserve en UNE requête, dans la même transaction que le compte :
    # deux inscriptions simultanées ne peuvent pas prendre la même.
    prises, places = func.coalesce(Invitation.uses, 0), func.coalesce(Invitation.max_uses, 0)
    reservee = db.query(Invitation).filter(
        Invitation.id == invitation.id,
        or_(places <= 0, prises < places),
    ).update({"uses": prises + 1, "used_at": datetime.now(timezone.utc)},
             synchronize_session=False)
    if not reservee:
        db.rollback()
        raise HTTPException(status_code=400, detail="Cette invitation est épuisée")

    db.add(new_user)
    try:
        db.flush()          # donne son numéro au compte
    except IntegrityError:  # même nom créé entre-temps
        db.rollback()
        raise HTTPException(status_code=400, detail="Ce nom d'utilisateur est déjà pris")
    invitation.used_by = new_user.id

    db.commit()
    db.refresh(new_user)

    # Créer le token
    access_token = create_user_token(new_user)

    return {
        "access_token": access_token,
        "token_type": "bearer",
        "user": {
            "id": new_user.id,
            "username": new_user.username,
            "is_admin": new_user.is_admin,
            "role": new_user.role,
        }
    }


# --- Gestion des utilisateurs ---

@router.get("/users")
def list_users(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lister tous les utilisateurs (admin uniquement)."""
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Réservé aux administrateurs")

    users = db.query(User).order_by(User.created_at.asc()).all()
    return {
        "users": [
            {
                "id": u.id,
                "username": u.username,
                "is_admin": u.is_admin,
                "role": getattr(u, 'role', 'player') or 'player',
                "role_name": ROLE_NAMES.get(getattr(u, 'role', 'player') or 'player', 'Joueur'),
                "created_at": u.created_at.strftime("%d/%m/%Y %H:%M") if u.created_at else "",
            }
            for u in users
        ]
    }


@router.put("/users/{user_id}/role")
def change_user_role(
    user_id: int,
    request: ChangeRoleRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Changer le rôle d'un utilisateur (admin uniquement)."""
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Réservé aux administrateurs")

    if request.role not in VALID_ROLES:
        raise HTTPException(status_code=400, detail=f"Rôle invalide: {request.role}")

    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur non trouvé")

    if user.id == current_user.id:
        raise HTTPException(status_code=400, detail="Tu ne peux pas changer ton propre rôle")

    managed = managed_server_ids(user, db)
    user.role = request.role
    user.is_admin = (request.role == "admin")
    warning = commit_access_change(db, managed, user)

    return {
        "message": f"Rôle de '{user.username}' changé en {ROLE_NAMES.get(request.role)}",
        "user": {
            "id": user.id,
            "username": user.username,
            "role": user.role,
            "is_admin": user.is_admin,
        },
        "sftp_warning": warning,
    }


@router.delete("/users/{user_id}")
def delete_user(
    user_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Supprimer un utilisateur (admin uniquement)."""
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Réservé aux administrateurs")

    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur non trouvé")

    if user.id == current_user.id:
        raise HTTPException(status_code=400, detail="Tu ne peux pas te supprimer toi-même")

    username = user.username
    warning = delete_account(db, user, current_user)
    return {"message": f"Utilisateur '{username}' supprimé", "sftp_warning": warning}
