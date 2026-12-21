"""Liste à plat des routes de l'application, quelle que soit la version de FastAPI.

Depuis 2026, ``include_router`` ne recopie plus les routes dans ``app.routes`` :
il y range un routeur inclus, à déplier avec ``iter_route_contexts``. Un test qui
parcourt ``app.routes`` directement ne voit alors presque rien.
"""

from fastapi import routing


def routes_a_plat(app):
    deplier = getattr(routing, "iter_route_contexts", None)
    return list(app.routes if deplier is None else deplier(app.routes))
