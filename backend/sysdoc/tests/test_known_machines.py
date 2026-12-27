"""PC déjà vus par le Diagnostic : la liste qui affiche aussi les PC éteints."""
from backend.sysdoc import ws_router as sd


def test_une_ecriture_ratee_garde_les_pc_deja_connus(monkeypatch, tmp_path):
    monkeypatch.setattr(sd, "_KNOWN_MACHINES_FILE", tmp_path / "known.json")
    sd._add_known_machine("ada", "pc-salon")

    def disque_plein(*_args, **_kwargs):
        raise OSError(28, "No space left on device")

    with monkeypatch.context() as m:
        m.setattr(sd.json, "dump", disque_plein)
        sd._add_known_machine("ada", "pc-bureau")

    assert sd._get_known_machines("ada") == ["pc-salon"]
    sd._add_known_machine("ada", "pc-bureau")
    assert sd._get_known_machines("ada") == ["pc-bureau", "pc-salon"]
