from backend.bots.harvester.crawl import absolute_url, parse_sitemap, next_page_url

SITEMAP = """<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://x.test/a.html</loc></url>
  <url><loc>https://x.test/b.html</loc></url>
</urlset>"""

SITEMAP_INDEX = """<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://x.test/sitemap1.xml</loc></sitemap>
  <sitemap><loc>https://x.test/sitemap2.xml</loc></sitemap>
</sitemapindex>"""

PAGE_WITH_NEXT = """
<html><body>
  <ul class="pager">
    <li class="next"><a href="page-2.html">next</a></li>
  </ul>
</body></html>"""

PAGE_NO_NEXT = "<html><body><ul class='pager'></ul></body></html>"


def test_absolute_url_resolves_relative():
    assert absolute_url("https://x.test/catalogue/page-1.html", "page-2.html") == \
        "https://x.test/catalogue/page-2.html"
    assert absolute_url("https://x.test/catalogue/page-1.html", "/z.html") == \
        "https://x.test/z.html"


def test_parse_sitemap_urlset():
    assert parse_sitemap(SITEMAP) == ["https://x.test/a.html", "https://x.test/b.html"]


def test_parse_sitemap_index():
    assert parse_sitemap(SITEMAP_INDEX) == \
        ["https://x.test/sitemap1.xml", "https://x.test/sitemap2.xml"]


def test_next_page_url_found():
    nxt = next_page_url(PAGE_WITH_NEXT, "https://x.test/catalogue/page-1.html",
                        {"tag": "li", "class": "next"})
    assert nxt == "https://x.test/catalogue/page-2.html"


def test_next_page_url_absent_returns_none():
    assert next_page_url(PAGE_NO_NEXT, "https://x.test/catalogue/page-1.html",
                         {"tag": "li", "class": "next"}) is None


# --- lien « suivant » : toutes les formes qu'un sélecteur peut prendre ----------------

WORDPRESS = ('<a class="page-numbers" href="/page/3">3</a>'
             '<a class="next page-numbers" href="/page/2">Suivant</a>')


def test_next_page_url_quand_le_selecteur_vise_le_lien_lui_meme():
    assert next_page_url(WORDPRESS, "https://x.test/", {"tag": "a", "class": "next"}) == \
        "https://x.test/page/2"


def test_next_page_url_plusieurs_classes_dans_n_importe_quel_ordre():
    for cls in ("next page-numbers", "page-numbers next"):
        assert next_page_url(WORDPRESS, "https://x.test/", {"class": cls}) == \
            "https://x.test/page/2"
    assert next_page_url(WORDPRESS, "https://x.test/", {"class": "next autre"}) is None


def test_next_page_url_accepte_une_chaine_comme_les_champs():
    html = '<a href="/ailleurs">x</a><li class="next"><a href="/2">Suivant</a></li>'
    chaine = [{"tag": "li", "class": "next"}, {"tag": "a"}]
    assert next_page_url(html, "https://x.test/", chaine) == "https://x.test/2"
    for vide in ([], {}, None):         # sans sélecteur : surtout pas le premier lien venu
        assert next_page_url(html, "https://x.test/", vide) is None
