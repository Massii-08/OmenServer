"""Configuration de l'agent : pose 4 questions et écrit `.env` (mode 600).

Appelé par setup_macos.sh et setup_windows.bat, utilisable seul sous Linux :
    ./venv/bin/python configure.py

Le jeton se crée dans OmenServer (module Diagnostic, « Créer un jeton pour ce
PC »). La saisie est masquée : le format est donc contrôlé ici, un collage en
double ou incomplet est refusé tout de suite. Python 3.9+, bibliothèque standard.
"""
import getpass
import os
import re
import socket
import sys
from pathlib import Path

ENV_PATH = Path(__file__).resolve().parent / ".env"
DEFAULT_HUB = "wss://omenserver.org/ws/sysdoc"
TOKEN_RE = re.compile(r"oma_[A-Za-z0-9_-]{43}")
TOKEN_LENGTH = 47
ATTEMPTS = 3


def clean_token(raw):
    """Retire espaces, retours à la ligne et caractères de contrôle du collage."""
    return "".join(c for c in raw if c.isprintable() and not c.isspace())


def token_error(token):
    """Raison du refus, ou None si le format est bon."""
    if not token:
        return "Jeton vide. Rien n'a été collé (sous Windows : clic droit pour coller)."
    if TOKEN_RE.fullmatch(token):
        return None
    copies = token.count("oma_")
    if copies > 1 and len(token) == copies * TOKEN_LENGTH:
        return "Jeton collé %d fois. Colle-le UNE seule fois, puis Entrée." % copies
    return ("Jeton invalide : %d caractères reçus, %d attendus, commençant par oma_."
            % (len(token), TOKEN_LENGTH))


def clean_machine(raw):
    """Même règle que main.py."""
    return re.sub(r"[^a-zA-Z0-9_-]", "-", raw.strip()).strip("-")


def read_env(path):
    values = {}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return values
    for line in lines:
        key, sep, value = line.strip().partition("=")
        if sep and not key.startswith("#"):
            values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def write_env(path, values):
    """Écriture atomique, fichier créé directement en 600."""
    tmp = path.with_name(path.name + ".tmp")
    if tmp.exists():
        tmp.unlink()
    fd = os.open(str(tmp), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
        f.write("# Diagnostic Agent - genere par configure.py. NE PAS commiter.\n")
        for key, value in values.items():
            f.write("%s=%s\n" % (key, value))
    os.replace(str(tmp), str(path))


def main(env_path=ENV_PATH, ask=input, ask_secret=getpass.getpass, say=print):
    current = read_env(env_path)

    def question(label, default):
        answer = ask("%s%s : " % (label, " [%s]" % default if default else "")).strip()
        return answer or default

    username = question("Username OmenServer", current.get("OMEN_AGENT_USERNAME", ""))
    if not username:
        say("[ERREUR] Username vide.")
        return 1
    hub = question("URL hub", current.get("OMEN_HUB_URL") or DEFAULT_HUB)
    say("Nom de la machine : exactement celui choisi en créant le jeton.")
    machine = clean_machine(question(
        "Nom de la machine",
        clean_machine(current.get("OMEN_AGENT_MACHINE") or socket.gethostname())))
    if not machine:
        say("[ERREUR] Nom de machine vide.")
        return 1

    say("Jeton : OmenServer > Diagnostic > Ajouter un PC > Créer un jeton pour ce PC.")
    for _ in range(ATTEMPTS):
        token = clean_token(ask_secret("Jeton (saisie masquée, colle UNE fois) : "))
        error = token_error(token)
        if error is None:
            break
        say("[ERREUR] " + error)
    else:
        say("Abandon : la configuration n'a pas été modifiée.")
        return 1

    # Seules ces clés sont réécrites : l'ancienne OMEN_JWT_SECRET (clé du hub)
    # disparaît donc de ce PC.
    write_env(env_path, {
        "OMEN_AGENT_USERNAME": username,
        "OMEN_HUB_URL": hub,
        "OMEN_AGENT_MACHINE": machine,
        "OMEN_AGENT_TOKEN": token,
    })
    say("[OK] Configuration écrite dans %s (machine : %s)" % (env_path, machine))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (KeyboardInterrupt, EOFError):
        print("\nAnnulé.")
        sys.exit(1)
