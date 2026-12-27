import json

from backend.bots.harvester import __main__ as entry
from backend.bots.harvester.config import HarvestConfig
from backend.bots.harvester.store import Store

CFG = {
    "url": "https://x.test/page-1.html",
    "recipe": {
        "item_selector": {"tag": "article", "class": "product_pod"},
        "fields": {"title": {"selector": {"tag": "a"}, "extract": "attr:title"}},
    },
    "plan": {"mode": "sitemap"},
    "pacing": {"min_interval_s": 0.0, "jitter": [0.0, 0.0]},
    "feed_key": "k",
}

PAGE = ('<html><body><article class="product_pod"><h3>'
        '<a title="A">a</a></h3></article></body></html>')


class FakeFetcher(object):
    def get(self, url):
        return PAGE


def test_run_harvest_writes_store(tmp_path, monkeypatch):
    HarvestConfig.from_dict(CFG).save(str(tmp_path))
    # seed the frontier with the start url
    store = Store(str(tmp_path / "store.json"))
    store.add_todo(CFG["url"])
    store.save()

    rc = entry.run_harvest(str(tmp_path), fetcher=FakeFetcher())
    assert rc == 0

    written = Store.load(str(tmp_path / "store.json"))
    assert written.records() == [{"title": "A"}]
    assert written.counts()["done"] == 1


def test_build_engine_uses_adaptive_pacer_from_config(tmp_path, monkeypatch):
    from backend.bots.harvester import __main__ as entry
    from backend.bots.harvester.pacing import AdaptivePacer

    cfg = dict(CFG)
    cfg["pacing"] = {"min_interval_s": 7.0, "jitter": [0.0, 0.0]}
    HarvestConfig.from_dict(cfg).save(str(tmp_path))
    store = Store(str(tmp_path / "store.json"))
    store.add_todo(cfg["url"])
    store.save()

    captured = {}
    real_engine = entry.Engine

    def spy_engine(*args, **kwargs):
        captured["pacer"] = kwargs.get("pacer")
        return real_engine(*args, **kwargs)

    monkeypatch.setattr(entry, "Engine", spy_engine)
    rc = entry.run_harvest(str(tmp_path), fetcher=FakeFetcher())
    assert rc == 0
    assert isinstance(captured["pacer"], AdaptivePacer)
    assert captured["pacer"].base == 7.0


class AlwaysPushbackFetcher(object):
    def get(self, url):
        from backend.bots.harvester.fetch import PushbackError
        raise PushbackError("429", status=429, retry_after=None)


def test_run_harvest_emits_tier_recommendation(tmp_path, capsys):
    # Seam complet engine -> _emit(stdout) : un blocage persistant émet bien
    # une ligne JSON recommend_tier (captée ensuite par le router en run.log).
    cfg = dict(CFG)
    cfg["plan"] = {"mode": "sitemap"}
    cfg["pacing"] = {"min_interval_s": 0.0, "jitter": [0.0, 0.0]}
    HarvestConfig.from_dict(cfg).save(str(tmp_path))
    store = Store(str(tmp_path / "store.json"))
    store.add_todo(cfg["url"])
    store.save()

    rc = entry.run_harvest(str(tmp_path), fetcher=AlwaysPushbackFetcher())
    assert rc == 0
    out = capsys.readouterr().out
    assert '"recommend_tier"' in out
    assert '"tier": "unblocker"' in out


def test_un_store_illisible_n_est_jamais_ecrase(tmp_path, capsys):
    HarvestConfig.from_dict(CFG).save(str(tmp_path))
    coupe = '{"todo": ["https://x.test/9"], "records": [{"title": "A"}, {"ti'
    (tmp_path / "store.json").write_text(coupe, encoding="utf-8")
    assert entry.run_harvest(str(tmp_path), fetcher=FakeFetcher()) == 1
    assert (tmp_path / "store.json").read_text(encoding="utf-8") == coupe
    assert '"type": "error"' in capsys.readouterr().out


def test_site_muet_moisson_interrompue_pas_en_erreur(tmp_path, capsys):
    from backend.bots import harvester_router as hr
    from backend.bots.harvester.fetch import TransientError

    class Muet(object):
        def get(self, url):
            raise TransientError("site muet")
    HarvestConfig.from_dict(CFG).save(str(tmp_path))
    assert entry.run_harvest(str(tmp_path), fetcher=Muet()) == 1
    (tmp_path / "run.log").write_text(capsys.readouterr().out, encoding="utf-8")
    store = Store(str(tmp_path / "store.json"))
    store.add_todo(CFG["url"])
    store.save()
    assert hr._status_from_disk(str(tmp_path), is_alive=lambda p: False) == "interrupted"
