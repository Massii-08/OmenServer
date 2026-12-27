"""
Filet anti-IDOR : parcourt les routes RÉELLES de l'application et échoue si une
route des modules serveurs / mods / tâches / sites / réseau qui prend un
identifiant de ressource n'appelle aucun garde d'autorisation.

Analyse statique (AST) du handler : un garde est soit un appel à une fonction de
``GUARDS`` (directement ou via un helper du même module), soit un ``if`` sur
``.is_admin`` qui lève une HTTPException. Une nouvelle route sans garde fait donc
échouer ce test tant qu'elle n'est ni protégée, ni ajoutée à EXCEPTIONS avec sa
raison. Le niveau exigé (view_only/start/manage) est vérifié par les tests de
rôle de chaque module, pas ici.
"""

import ast
import inspect
import sys
import textwrap

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from backend.tests.routes_reelles import routes_a_plat

MODULE_PREFIXES = (
    "backend.scheduler.",
    "backend.mods.",
    "backend.game_server.",
    "backend.webserver.",
    "backend.network.",
    "backend.monitoring.container_router",
    "backend.activity.",
)

RESOURCE_IDS = {"server_id", "bot_id", "task_id", "site_id", "device_id"}

GUARDS = {"require_resource_access", "can_access_resource"}

# (méthode, chemin) → raison. Toute entrée doit être justifiée.
EXCEPTIONS = {
    ("POST", "/api/network/wake/{device_id}"):
        "un appareil WoL n'a pas de propriétaire : tout compte connecté peut "
        "envoyer un magic packet (comportement historique, sans accès aux données)",
}


def _function_node(func):
    return ast.parse(textwrap.dedent(inspect.getsource(func))).body[0]


def _raises(node):
    return any(isinstance(n, ast.Raise) for child in node.body for n in ast.walk(child))


def _is_guarded(func, _seen=None):
    seen = _seen if _seen is not None else set()
    if func in seen:
        return False
    seen.add(func)
    module = sys.modules[func.__module__]
    for node in ast.walk(_function_node(func)):
        if isinstance(node, ast.If) and _raises(node) and any(
            isinstance(n, ast.Attribute) and n.attr == "is_admin" for n in ast.walk(node.test)
        ):
            return True
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id in GUARDS:
                return True
            helper = getattr(module, node.func.id, None)
            if inspect.isfunction(helper) and helper.__module__ == func.__module__ \
                    and _is_guarded(helper, seen):
                return True
    return False


def _resource_ids(route):
    """Identifiants de ressource pris par la route (chemin, query ou corps JSON)."""
    names = set()
    for name, param in inspect.signature(route.endpoint).parameters.items():
        names.add(name)
        if inspect.isclass(param.annotation) and issubclass(param.annotation, BaseModel):
            names.update(param.annotation.model_fields)
    return names & RESOURCE_IDS


def _targeted(routes):
    for route in routes:
        # Les montages de fichiers statiques n'ont pas de handler à analyser.
        if not inspect.isfunction(getattr(route, "endpoint", None)):
            continue
        if not route.endpoint.__module__.startswith(MODULE_PREFIXES):
            continue
        if _resource_ids(route):
            for method in sorted(getattr(route, "methods", None) or {"WS"}):
                yield method, route.path, route.endpoint


def test_toute_route_prenant_une_ressource_a_un_garde():
    from backend.main import app

    targeted = list(_targeted(routes_a_plat(app)))
    # Le balayage voit bien l'application (sinon le test passerait à vide).
    assert len(targeted) > 50
    assert any(m == "WS" for m, _, _ in targeted)

    missing = [f"{m} {p}" for m, p, f in targeted
               if (m, p) not in EXCEPTIONS and not _is_guarded(f)]
    assert not missing, "Routes sans garde d'autorisation :\n" + "\n".join(missing)


def test_les_exceptions_correspondent_a_des_routes_reelles():
    from backend.main import app

    known = {(m, p) for m, p, _ in _targeted(routes_a_plat(app))}
    assert set(EXCEPTIONS) <= known


# --- Le détecteur lui-même doit savoir dire non ---

class _Body(BaseModel):
    server_id: int


def _nue(server_id: int, user=Depends(lambda: None)):
    return server_id


def _nue_corps(request: _Body):
    return request.server_id


def _admin_lu_sans_refus(server_id: int, user=None):
    if user.is_admin:
        return "tout"
    return "rien"


def _helper(user):
    if not user.is_admin:
        raise PermissionError


def _via_helper(server_id: int, user=None):
    _helper(user)


def test_le_detecteur_distingue_garde_et_absence_de_garde():
    assert not _is_guarded(_nue)
    assert not _is_guarded(_nue_corps)
    assert not _is_guarded(_admin_lu_sans_refus)
    assert _is_guarded(_via_helper)

    router = APIRouter()
    router.add_api_route("/x", _nue_corps, methods=["POST"])
    assert _resource_ids(router.routes[0]) == {"server_id"}
