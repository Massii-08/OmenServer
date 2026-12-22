"""Brave Search n'est plus utilisé (ratings = Fitch par ISIN) : plus aucune clé ni
réserve Brave ne doit piloter les bots. L'ancienne « réserve » pouvait refuser un
scan (429) sur la foi d'un vieux fichier, pour un service qu'on n'appelle plus."""
from pathlib import Path

import pytest

from backend.bots import scanner_router, yield_router

ROOT = Path(__file__).resolve().parents[3]
FILES = (
    "backend/bots/scanner_router.py", "backend/bots/yield_router.py",
    "yield-bot/bot/yield_bot.py", "yield-bot/scraper/rating_fetcher.py",
    "frontend/js/bots_module.js", "frontend/js/lang.js",
)


@pytest.mark.parametrize("name", FILES)
def test_plus_aucun_appel_ni_reglage_brave(name):
    text = (ROOT / name).read_text(encoding="utf-8").lower()
    for word in ("brave_search_api_key", "brave.key", "api.search.brave.com",
                 "rating-key", "brave_remaining"):
        assert word not in text, word


@pytest.mark.parametrize("router", (scanner_router.router, yield_router.router))
def test_plus_de_route_de_cle(router):
    assert not [r.path for r in router.routes if "rating-key" in r.path]
