"""
Tests zip-slip / arbitrary-archive-selection sur backup_manager (issue #5).

On teste :
  (a) validation de backup_id (rejet de `/`, `..`)
  (b) une archive est réécrite en flux vers le conteneur, jamais extraite sur
      la machine hôte ; les membres traversants ou absolus sont refusés
"""

import io
import tarfile

import pytest

from backend.game_server import backup_manager


# ---------------------------------------------------------------------------
# (a) validation de backup_id
# ---------------------------------------------------------------------------

EVIL_IDS = [
    "../../../etc/passwd",
    "..%2f..%2fetc",
    "foo/bar",
    "/etc/shadow",
    "a/../../../b",
    "..",
    "foo\x00bar",
]


@pytest.mark.parametrize("bid", EVIL_IDS)
def test_restore_rejects_evil_backup_id(bid):
    # docker_id factice : la validation backup_id doit court-circuiter AVANT Docker.
    with pytest.raises(RuntimeError):
        backup_manager.restore_backup(1, bid, "deadbeef", backup_type="manual")


@pytest.mark.parametrize("bid", EVIL_IDS)
def test_delete_rejects_evil_backup_id(bid):
    with pytest.raises(RuntimeError):
        backup_manager.delete_backup(1, bid, backup_type="manual")


def test_valid_backup_id_passes_validation_but_not_found():
    # Un id valide mais inexistant → "non trouvée", PAS un rejet de validation.
    with pytest.raises(RuntimeError) as exc:
        backup_manager.restore_backup(1, "monbackup_20260101_120000", "deadbeef")
    assert "trouvée" in str(exc.value) or "trouv" in str(exc.value).lower()


# ---------------------------------------------------------------------------
# (b) rien n'est extrait sur l'hôte, les membres malveillants sont refusés
# ---------------------------------------------------------------------------

def _archive(tmp_path, member_name, linkname=None):
    """Sauvegarde contenant un seul membre, potentiellement malveillant."""
    path = tmp_path / "travail" / "archive.tar.gz"
    path.parent.mkdir()
    with tarfile.open(path, "w:gz") as tar:
        info = tarfile.TarInfo(name=member_name)
        if linkname:
            info.type, info.linkname = tarfile.SYMTYPE, linkname
            tar.addfile(info)
        else:
            info.size = 5
            tar.addfile(info, io.BytesIO(b"pwned"))
    return path


def _unwrap(archive):
    """Renvoie (dossiers du conteneur, membres envoyés, fichiers présents sur l'hôte)."""
    dest = archive.with_name("restore.tar")
    folders = backup_manager._unwrap_archive(archive, dest, ["/data"])
    with tarfile.open(dest) as tar:
        members = tar.getmembers()
    return folders, members, sorted(p.name for p in archive.parent.parent.rglob("*"))


@pytest.mark.parametrize("name", [
    "save/data/../../evil.txt", "../../evil.txt", "/tmp/omen_zipslip_abs.txt", "/data/x",
])
def test_traversal_and_absolute_members_are_refused(tmp_path, name):
    archive = _archive(tmp_path, name)
    with pytest.raises(RuntimeError, match="non sûr"):
        _unwrap(archive)
    assert sorted(p.name for p in tmp_path.rglob("*")) == ["archive.tar.gz", "restore.tar", "travail"]


@pytest.mark.parametrize("name", ["save/etc/passwd", "save/database/x", "save/x"])
def test_a_member_outside_the_data_folders_is_refused(tmp_path, name):
    with pytest.raises(RuntimeError, match="pas sa place dans ce serveur"):
        _unwrap(_archive(tmp_path, name))


def test_symlink_is_only_forwarded_to_the_container(tmp_path):
    folders, members, on_host = _unwrap(_archive(tmp_path, "save/data/link", linkname="/etc/passwd"))
    assert folders == ["/data"]
    assert [(m.name, m.issym(), m.linkname) for m in members] == [("data/link", True, "/etc/passwd")]
    assert on_host == ["archive.tar.gz", "restore.tar", "travail"]


def test_clean_member_keeps_its_path(tmp_path):
    folders, members, _ = _unwrap(_archive(tmp_path, "save/data/world/level.dat"))
    assert (folders, [m.name for m in members]) == (["/data"], ["data/world/level.dat"])
