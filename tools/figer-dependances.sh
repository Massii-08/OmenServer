#!/usr/bin/env bash
# Régénère requirements-prod.txt (toutes les versions figées, avec empreintes)
# à partir de requirements.txt, pour la prod : Linux x86_64, Python 3.14.
#
#   bash tools/figer-dependances.sh             # garde les versions déjà figées
#   bash tools/figer-dependances.sh --upgrade   # monte tout ce qui peut l'être
#
# Demande `uv` (https://docs.astral.sh/uv/). Un paquet publié il y a moins de
# 14 jours est ignoré : une version piégée est en général retirée d'ici là.
set -euo pipefail
cd "$(dirname "$0")/.."

UV="${UV:-uv}"
LIMITE="${LIMITE:-$(python3 -c 'import datetime as d; print(d.date.today() - d.timedelta(days=14))')}"

"$UV" pip compile requirements.txt \
    --output-file requirements-prod.txt \
    --python-version 3.14 \
    --python-platform x86_64-manylinux_2_28 \
    --generate-hashes \
    --exclude-newer "$LIMITE" \
    --custom-compile-command "bash tools/figer-dependances.sh" \
    "$@"
