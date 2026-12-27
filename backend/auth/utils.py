"""
Utilitaires d'authentification — Hash de mots de passe et tokens JWT.

Comment ça marche :
1. L'utilisateur s'inscrit → on "hashe" son mot de passe (on le transforme
   en chaîne illisible) avant de le stocker. Même si quelqu'un vole la base
   de données, il ne peut pas retrouver le mot de passe.

2. L'utilisateur se connecte → on vérifie que son mot de passe correspond
   au hash stocké, puis on lui donne un JWT (JSON Web Token).

3. Le JWT est un "badge d'accès" temporaire. Le frontend l'envoie à chaque
   requête pour prouver que l'utilisateur est connecté.
"""

from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
import jwt
from jwt import PyJWTError as JWTError
import bcrypt as _bcrypt
from sqlalchemy.orm import Session

from backend.config import settings
from backend.database import get_db
from backend.auth.models import User

# --- Hash des mots de passe ---
# bcrypt est l'algorithme recommandé : lent exprès pour résister au bruteforce
# On utilise bcrypt directement (pas passlib) pour compatibilité Python 3.14+

# Aucun mot de passe n'y correspond. Même coût (12) que hash_password : vérifier un
# nom inconnu demande autant de calcul qu'un nom connu.
UNKNOWN_USER_HASH = "$2b$12$" + "." * 53


def hash_password(password: str) -> str:
    """
    Transforme un mot de passe en hash.
    Exemple: "monmdp123" → "$2b$12$LJ3m5..."
    bcrypt a une limite de 72 octets, on tronque silencieusement.
    """
    pwd_bytes = password.encode("utf-8")[:72]
    salt = _bcrypt.gensalt(rounds=12)
    return _bcrypt.hashpw(pwd_bytes, salt).decode("utf-8")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """
    Vérifie si un mot de passe correspond à un hash.
    Retourne True si ça correspond, False sinon.
    """
    pwd_bytes = plain_password.encode("utf-8")[:72]
    hash_bytes = hashed_password.encode("utf-8")
    try:
        return _bcrypt.checkpw(pwd_bytes, hash_bytes)
    except Exception:
        return False


# --- Tokens JWT ---
# OAuth2PasswordBearer dit à FastAPI où trouver le token dans la requête
# (dans le header "Authorization: Bearer <token>")
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")


def create_access_token(data: dict) -> str:
    """
    Crée un token JWT avec une date d'expiration.

    Le token contient les données (ex: {"sub": "admin"}) + une date d'expiration.
    Il est signé avec la SECRET_KEY pour qu'on puisse vérifier qu'il n'a pas
    été modifié.
    """
    to_encode = data.copy()
    expire = datetime.now(timezone.utc) + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITHM)
    return encoded_jwt


def create_user_token(user: User) -> str:
    """Jeton de session d'un compte. À préférer à ``create_access_token`` : il porte
    la version ``tv`` qui permet de l'invalider."""
    return create_access_token({"sub": user.username, "tv": user.token_version or 0})


def token_is_current(payload: dict, version: Optional[int]) -> bool:
    """Le jeton porte-t-il la version actuelle du compte (``User.token_version``) ?

    TOUT code qui décode un JWT doit passer par ici (ou par ``get_current_user`` /
    ``ws_auth.user_from_token``, qui le font). Un jeton sans ``tv`` (émis avant ce
    mécanisme) vaut tant que le compte est à la version 0.
    """
    current = version or 0
    if "tv" not in payload:
        return current == 0
    return type(payload["tv"]) is int and payload["tv"] == current


def revoke_user_tokens(user: User) -> None:
    """Invalide tous les jetons déjà émis (mot de passe changé ou réinitialisé,
    compte désactivé). L'appelant fait le commit."""
    user.token_version = (user.token_version or 0) + 1


def decode_token(token: str) -> dict:
    """
    Décode un token JWT et retourne le payload.
    Retourne None si le token est invalide.
    ⚠️ Ne vérifie NI l'existence du compte NI la version du jeton : pour
    authentifier quelqu'un, utiliser ``ws_auth.user_from_token``.
    """
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.JWT_ALGORITHM])
        return payload
    except JWTError:
        return None


def get_current_user(
    token: str = Depends(oauth2_scheme),
    db: Session = Depends(get_db)
) -> User:
    """
    Dépendance FastAPI qui vérifie le token et retourne l'utilisateur.

    Utilisation dans un router:
        @router.get("/protege")
        def route_protegee(user: User = Depends(get_current_user)):
            return {"message": f"Salut {user.username}!"}

    Si le token est invalide ou expiré → erreur 401 automatique.
    """
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Token invalide ou expiré",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        # Décode le token et vérifie la signature + expiration
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.JWT_ALGORITHM])
        username: str = payload.get("sub")
        if username is None:
            raise credentials_exception
    except JWTError:
        raise credentials_exception

    # Cherche l'utilisateur dans la base de données
    user = db.query(User).filter(User.username == username).first()
    if user is None or not token_is_current(payload, user.token_version):
        raise credentials_exception
    return user
