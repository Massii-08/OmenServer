"""Test de la ligne cron de tools/setup_omen_agent.sh : la vraie ligne, exécutée
par sh avec de faux rtcwake, sleep et systemctl, et un `date` à heure figée.

    python -m pytest tools/tests -q
"""

import os
import shutil
import subprocess
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "setup_omen_agent.sh"
FUSEAU = "Europe/Zurich"  # celui que le script configure

# Le vrai date GNU, dont on fige seulement « maintenant ».
DATE = r'''#!/bin/sh
if [ "$1" = -d ]; then
    case $2 in
        "06:00") d="$JOUR 06:00" ;;
        "tomorrow 06:00") d="$JOUR tomorrow 06:00" ;;
        *) echo "date -d imprévu : $2" >&2; exit 1 ;;
    esac
    shift 2
else
    d="$JOUR $HEURE"
fi
exec "$VRAI_DATE" -d "$d" "$@"
'''


def date_gnu():
    chemin = shutil.which("date")
    version = subprocess.run([chemin, "--version"], capture_output=True, text=True).stdout
    if "GNU" not in version:
        raison = "date GNU absent (la ligne cron ne tourne que sous Linux)"
        if os.environ.get("CI") == "true":
            pytest.fail(raison)
        pytest.skip(raison)
    return chemin


def commande_cron():
    """La commande telle que cron la passe à sh : sans horaire ni `\\%`."""
    lignes = [l for l in SCRIPT.read_text().splitlines()
              if l.startswith("echo '0 1 ") and "rtcwake" in l]
    assert len(lignes) == 1
    cron = lignes[0].split("'")[1]
    assert "%" not in cron.replace(r"\%", ""), "cron couperait la ligne à un % nu"
    return cron.split(None, 5)[5].replace(r"\%", "%")


@pytest.mark.parametrize("maintenant, reveil", [
    ("2026-12-27 01:00", "2026-12-27 06:00"),
    ("2026-12-27 23:00", "2026-12-28 06:00"),
    ("2026-12-27 05:59", "2026-12-27 06:00"),
    ("2026-12-27 06:01", "2026-12-28 06:00"),
    # nuits du changement d'heure
    ("2026-03-28 23:00", "2026-03-29 06:00"),
    ("2026-03-29 01:00", "2026-03-29 06:00"),
    ("2026-10-24 23:00", "2026-10-25 06:00"),
    ("2026-10-25 01:00", "2026-10-25 06:00"),
])
def test_reveil_au_prochain_6h(tmp_path, maintenant, reveil):
    vrai_date = date_gnu()
    commande = commande_cron()
    for chemin in ("/usr/sbin/rtcwake", "/usr/bin/systemctl"):
        assert chemin in commande
        commande = commande.replace(chemin, str(tmp_path / Path(chemin).name))
    faux = {"date": DATE}
    for nom in ("rtcwake", "sleep", "systemctl"):
        faux[nom] = f'#!/bin/sh\necho "{nom} $*" >> "$APPELS"\n'
    for nom, contenu in faux.items():
        (tmp_path / nom).write_text(contenu)
        (tmp_path / nom).chmod(0o755)

    jour, heure = maintenant.split()
    env = dict(os.environ, PATH=f"{tmp_path}{os.pathsep}{os.environ['PATH']}", TZ=FUSEAU,
               JOUR=jour, HEURE=heure, VRAI_DATE=vrai_date, APPELS=str(tmp_path / "appels"))
    subprocess.run(["sh", "-c", commande], env=env, check=True, timeout=30)

    attendu = int(datetime.fromisoformat(reveil).replace(tzinfo=ZoneInfo(FUSEAU)).timestamp())
    assert (tmp_path / "appels").read_text().splitlines() == [
        f"rtcwake -m no -l -t {attendu}", "sleep 5", "systemctl suspend"]
