"""Mise à jour du classeur : ce qui est annoncé doit être ce qui a été fait."""
import asyncio
import json
import sys

import pytest

import main
from bot.rate_limiter import check_rate_limit
from tests.outils import ISINS, bot, classeur, euro, ligne, preparer

ROUGE, ORANGE = "00FF0000", "00FF8C00"


@pytest.fixture
def liste(tmp_path):
    return classeur(tmp_path / "lista.xlsx", [ligne(isin) for isin in ISINS])


# --- site en panne --------------------------------------------------------------

def test_un_prix_non_lu_n_est_pas_annonce_mis_a_jour(monkeypatch, tmp_path, liste):
    preparer(monkeypatch, tmp_path, {ISINS[0]: 101.0})
    stats = asyncio.run(bot(liste).run_all())
    assert (stats["updated"], stats["errors"], stats["skipped"]) == (1, 3, 0)
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert ws["J4"].value is None
    assert [ws[f"J{r}"].fill.start_color.rgb for r in (5, 6, 7)] == [ROUGE] * 3


def test_prix_non_lu_et_case_vide_reste_une_erreur(monkeypatch, tmp_path):
    chemin = classeur(tmp_path / "lista.xlsx", [ligne(ISINS[0], prix=None)])
    preparer(monkeypatch, tmp_path, {})
    stats = asyncio.run(bot(chemin).run_all())
    assert (stats["errors"], stats["skipped"]) == (1, 0)
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert ws["J4"].fill.start_color.rgb == ROUGE


# --- limite du jour, lancement raté ---------------------------------------------

def _main(monkeypatch, *args):
    monkeypatch.setattr(sys, "argv", ["main.py", *args])
    asyncio.run(main.main())


def test_la_limite_du_jour_est_un_echec_pas_un_travail_termine(monkeypatch, tmp_path, liste):
    from datetime import date
    preparer(monkeypatch, tmp_path, {isin: 101.0 for isin in ISINS})
    (tmp_path / "limite.json").write_text(json.dumps(
        {"date": date.today().isoformat(), "runs": 5, "history": []}))
    with pytest.raises(SystemExit) as fin:
        _main(monkeypatch, "--all", "--file", liste)
    assert fin.value.code == 1


def test_un_navigateur_qui_ne_demarre_pas_ne_coute_pas_un_lancement(monkeypatch, tmp_path, liste):
    preparer(monkeypatch, tmp_path, {}, demarrage=RuntimeError("Chromium absent"))
    with pytest.raises(RuntimeError):
        asyncio.run(bot(liste).run_all())
    assert check_rate_limit() == (True, 5)


# --- rendement impossible -------------------------------------------------------

ECHUE = "Emittente AG 3% - 15.06.20"


def test_obligation_echue_marquee_meme_si_le_prix_est_lu(monkeypatch, tmp_path):
    chemin = classeur(tmp_path / "lista.xlsx", [ligne(ISINS[0], nom=ECHUE)])
    preparer(monkeypatch, tmp_path, {ISINS[0]: 99.5})
    stats = asyncio.run(bot(chemin).run_all())
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert ws["J4"].value == "●" and ws["J4"].fill.start_color.rgb == ROUGE
    assert ws["F4"].value == 0.01                   # l'ancien rendement, pas un inventé
    assert (stats["errors"], stats["updated"]) == (1, 0)


def test_obligation_echue_marquee_au_recalcul(monkeypatch, tmp_path):
    chemin = classeur(tmp_path / "lista.xlsx", [ligne(ISINS[0], nom=ECHUE)])
    stats = asyncio.run(bot(chemin).run_all(update_price=False))
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert ws["J4"].value == "●" and ws["J4"].fill.start_color.rgb == ROUGE
    assert (stats["errors"], stats["updated"]) == (1, 0)


@pytest.mark.parametrize("nom", [
    "Enel 3,375% 2033", "Enel 3,375% - 31.02.2033", "Enel 3,375 - 07/33"])
def test_une_echeance_illisible_n_est_pas_une_perpetuelle(tmp_path, nom):
    """Sans échéance lue, 3,375 % à 90 donnait 3,75 % « à vie » au lieu de ~5 %."""
    chemin = classeur(tmp_path / "lista.xlsx", [ligne(ISINS[0], nom=nom)])
    stats = asyncio.run(bot(chemin).run_all(update_price=False))
    ws = euro(tmp_path / "lista_AGGIORNATO.xlsx")
    assert ws["J4"].fill.start_color.rgb == ORANGE and ws["F4"].value == 0.01
    assert (stats["skipped"], stats["updated"]) == (1, 0)


@pytest.mark.parametrize("nom", [
    "Allianz 6,125%", "Allianz 6,125% perp (call 2030)", "Allianz 5 11/16%"])
def test_une_vraie_perpetuelle_reste_calculee(tmp_path, nom):
    chemin = classeur(tmp_path / "lista.xlsx", [ligne(ISINS[0], nom=nom, prix=100.0)])
    stats = asyncio.run(bot(chemin).run_all(update_price=False))
    assert stats["updated"] == 1
