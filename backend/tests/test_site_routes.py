"""
Contrat entre le site et l'API : chaque adresse écrite dans ``frontend/`` existe
vraiment, avec la bonne méthode et la bonne barre finale (sinon l'écran reste
vide, ou chaque appel coûte une redirection), et les rôles et droits affichés
sont ceux de ``permissions.py``.

Le JavaScript n'est pas exécuté : on lit les adresses écrites en toutes lettres.
Un morceau calculé (``${id}``, ``+ id``) devient ``{}`` et accepte n'importe quel
texte ; une adresse entièrement calculée n'est pas vérifiée.
"""

import re
from pathlib import Path

from backend.auth.permissions import ROLE_PERMISSIONS, VALID_ROLES
from backend.tests.routes_reelles import routes_a_plat

SITE = Path(__file__).resolve().parents[2] / "frontend"
OUVRANT = re.compile(r"""(?<![\w`])(['"`])(?=/(?:api|ws)/|\$\{[^}]*\}[^`]{0,40}?/ws/)""")
APPEL_DIRECT = re.compile(r"(?:Auth\.apiCall|\bfetch|\._get(?:Raw)?)\(\s*$")


def _litteral(src, i):
    """Chaîne ouverte en src[i] : (texte, position d'après), chaque ${…} devenant {}."""
    guillemet, texte = src[i], ""
    i += 1
    while src[i] != guillemet:
        if src[i] == "\\":
            texte, i = texte + src[i + 1], i + 2
        elif guillemet == "`" and src.startswith("${", i):
            texte, i = texte + "{}", _fermeture(src, i + 2) + 1
        else:
            texte, i = texte + src[i], i + 1
    return texte, i + 1


def _fermeture(src, i, arret=")}]"):
    """Position du premier caractère d'arrêt au même niveau que src[i]."""
    while src[i] not in arret:
        if src[i] in "'\"`":
            i = _litteral(src, i)[1]
        elif src[i] in "([{":
            i = _fermeture(src, i + 1) + 1
        else:
            i += 1
    return i


def _expression(src, i):
    """Chaîne suivie d'éventuels « + … » : (adresse, position de la fin)."""
    adresse, i = _litteral(src, i)
    while suite := re.compile(r"\s*\+\s*").match(src, i):
        i = suite.end()
        if src[i] in "'\"`":
            texte, i = _litteral(src, i)
        else:
            texte, i = "{}", _fermeture(src, i, "+,;)}]")
        adresse += texte
    return adresse, i


def adresses(src):
    """(ligne, adresse sans paramètres, méthodes ou None si elles ne se lisent pas ici)."""
    for m in OUVRANT.finditer(src):
        debut_ligne = src.rfind("\n", 0, m.start()) + 1
        if re.search(r"^\s*\*|//(?!\$)\s", src[debut_ligne:m.start()]):
            continue  # commentaire
        try:
            adresse, fin = _expression(src, m.start())
            methodes = {"GET"} if APPEL_DIRECT.search(src, 0, m.start()) else None
            if options := re.compile(r"\s*,\s*").match(src, fin):
                fin = options.end()
                if src[fin] != "{":
                    methodes = None
                elif choix := re.search(r"\bmethod:\s*([^,}]+)", src[fin:_fermeture(src, fin + 1)]):
                    methodes = set(re.findall(r"['\"](\w+)['\"]", choix.group(1))) or None
        except IndexError:
            continue  # texte que cette lecture simple ne sait pas suivre
        yield src.count("\n", 0, m.start()) + 1, re.sub(r"^.*?(?=/ws/)", "", adresse).split("?")[0], methodes


def _correspond(adresse, chemin):
    """Même nombre de morceaux, chacun égal ou calculé d'un côté ou de l'autre."""
    a, b = adresse.split("/"), chemin.split("/")
    if ":path}" in b[-1]:
        a, b = a[:len(b)], b
    return len(a) == len(b) and all(
        (bool(x) if y.startswith("{") else re.fullmatch(".*".join(map(re.escape, x.split("{}"))), y))
        for x, y in zip(a, b))


def _debute(adresse, chemin):
    """Début d'adresse, complété plus loin par la fonction qui le reçoit."""
    debut = adresse.rstrip("/")
    return _correspond(debut, "/".join(chemin.split("/")[:debut.count("/") + 1]))


def _source(fichier):
    texte = fichier.read_text(encoding="utf-8")
    if fichier.name == "agentchat.js":  # ses adresses sont écrites sans leur début commun
        debut = re.search(r"API: '([^']+)'", texte).group(1)
        texte = re.sub(r"(this\.api\(\s*['\"`])(?=/)", rf"\g<1>{debut}", texte.replace("${this.API}", debut)).replace(f"API: '{debut}'", "")
    return texte


def test_chaque_adresse_du_site_existe_avec_sa_methode():
    from backend.main import app

    routes = [(r.path, getattr(r, "methods", None) or {"WS"}) for r in routes_a_plat(app) if getattr(r, "path", None)]
    lues, fausses = 0, []
    for fichier in sorted([*SITE.glob("js/*.js"), *SITE.glob("*.html")]):
        for ligne, adresse, methodes in adresses(_source(fichier)):
            lues += 1
            permises = [m for chemin, m in routes if _correspond(adresse, chemin)]
            if methodes is None and any(_debute(adresse, chemin) for chemin, _ in routes):
                continue
            if not permises or not (methodes or set()) <= set().union(*permises):
                fausses.append(f"{fichier.name}:{ligne} {'/'.join(sorted(methodes or []))} {adresse}")
    assert lues > 350, f"{lues} adresses lues : la lecture passe à côté"
    assert not fausses, "Adresses sans route :\n" + "\n".join(fausses)


def test_la_lecture_des_adresses():
    def lire(src):
        return [(a, m) for _, a, m in adresses(src)]

    assert lire("await Auth.apiCall('/api/x')") == [("/api/x", {"GET"})]
    assert lire("await Auth.apiCall('/api/x/' + f(id, 1) + '/y?z=' + z, { method: 'POST', body: b })") == [("/api/x/{}/y", {"POST"})]
    assert lire("Auth.apiCall(`/api/x/${a ? `b${c}` : 'd'}/y`, { method: on ? 'PUT' : 'DELETE' })") == [("/api/x/{}/y", {"PUT", "DELETE"})]
    assert lire("Auth.apiCall('/api/x', options)") == [("/api/x", None)]
    assert lire("new WebSocket(`${proto}://${location.host}/ws/x/${id}`)") == [("/ws/x/{}", None)]
    assert lire(" // ancienne route `/api/x`\n") == []
    assert _correspond("/api/x/{}", "/api/x/{id}") and _correspond("/api/x{}", "/api/x")
    assert not _correspond("/api/x", "/api/x/") and not _correspond("/api/x/{}/y", "/api/x/{id}")


def test_les_roles_et_les_droits_affiches_sont_ceux_de_l_api():
    app_js = (SITE / "js" / "app.js").read_text(encoding="utf-8")
    proposes = re.findall(r"""<option value="(\w+)"' \+ \(u\.role ===""", app_js)
    assert sorted(proposes) == sorted(VALID_ROLES)
    invitables = re.findall(r'<option value="(\w+)"', re.search(r'id="invite-role"(.*?)</select>', app_js, re.S).group(1))
    assert invitables and set(invitables) <= set(VALID_ROLES)

    droits = re.search(r"const rolePerms = \{(.*?)\n \};", app_js, re.S).group(1)
    affiches = {role: set(re.findall(r"'(\w+)'", liste)) for role, liste in re.findall(r"(\w+): \[(.*?)\]", droits)}
    assert affiches == {role: set(liste) for role, liste in ROLE_PERMISSIONS.items() if role != "admin"}
    # L'administrateur a tout : chaque droit doit avoir un nom à l'écran
    assert set(re.findall(r"(\w+): Lang\.t\('users\.perm_", app_js)) == set().union(*ROLE_PERMISSIONS.values())
