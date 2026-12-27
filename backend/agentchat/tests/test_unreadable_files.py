"""Un fichier d'Agent Chat illisible est une panne visible, jamais une liste vide :
la prochaine écriture remplacerait tous les salons (ou toutes les clés)."""
import pytest

from backend.agentchat import store


@pytest.fixture
def salons(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "AGENTCHAT_DIR", tmp_path)
    store.create_room("jeu", "Jeu", ["abdull"])
    store.set_board("jeu", "Pets : A")
    store.create_or_rotate_personal("abdull", "Claude d'Abdull")
    return tmp_path


@pytest.mark.parametrize("ecrire", [
    lambda: store.create_room("neuf", "Neuf"),
    lambda: store.create_or_rotate_personal("chou", "Claude de Chou"),
    lambda: store.forget_user("abdull"),
])
@pytest.mark.parametrize("nom", ["rooms.json", "claudes.json"])
def test_un_fichier_illisible_n_est_jamais_remplace(salons, nom, ecrire):
    casse = (salons / nom).read_text(encoding="utf-8")[:-20]        # fin perdue
    (salons / nom).write_text(casse, encoding="utf-8")
    with pytest.raises(store.StoreError):
        ecrire()
    assert (salons / nom).read_text(encoding="utf-8") == casse


def test_une_lecture_impossible_ne_vide_rien(salons, monkeypatch):
    """Panne passagère (disque, trop de fichiers ouverts) : le contenu survit."""
    avant = (salons / "rooms.json").read_text(encoding="utf-8")
    with monkeypatch.context() as m:
        m.setattr(store.json, "load", lambda f: (_ for _ in ()).throw(OSError("trop de fichiers")))
        with pytest.raises(store.StoreError):
            store.create_room("neuf", "Neuf")
    assert (salons / "rooms.json").read_text(encoding="utf-8") == avant


def test_premier_usage_sans_fichier(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "AGENTCHAT_DIR", tmp_path / "absent")
    assert store.list_rooms() == [] and store.list_personal() == []
    store.forget_user("personne")
    assert not (tmp_path / "absent").exists()
