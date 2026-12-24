import discover_sources as ds


class FakeWeb:
    def __init__(self, pages):
        self.pages = pages

    def get(self, url):
        return (url, self.pages[url]) if url in self.pages else None


def test_areas_are_named_like_the_party_register():
    rows = [["KF", "", "", "", "", "Östra Göinge"], ["RF", "Regionfullmäktige i Region Skåne", "", "", "", "x"]]
    assert ds.areas(rows) == [
        ("Östra Göinge kommun", "kommunfullmäktige", ["ostragoinge", "ostra-goinge"]),
        ("Region Skåne", "regionfullmäktige", ["skane"]),
    ]


def test_finds_the_council_board_in_a_register():
    web = FakeWeb({
        "https://x.tromanpublik.se/": '<title>X kommuns förtroendevalda</title><a href="/organisation/1">Kommunfullmäktiges valberedning</a>'
        '<a href="/organisation/2">Kommunfullmäktige</a>',
    })
    assert ds.discover(web, "X kommun", "kommunfullmäktige", ["x"]) == {
        "namn": "X kommun", "typ": "troman", "url": "https://x.tromanpublik.se/organisation/2",
    }


def test_follows_the_municipal_site_to_netpublicator():
    web = FakeWeb({
        "https://www.x.se/": '<title>X kommun</title><a href="/politik">Politik</a>',
        "https://www.x.se/politik": '<a href="https://www.netpublicator.com/elected/registry/ab12">Register</a>',
        "https://www.netpublicator.com/elected/registry/ab12": '<a href="/elected/registry/ab12/board/cd-34">Kommunfullmäktige</a>',
    })
    assert ds.discover(web, "X kommun", "kommunfullmäktige", ["x"]) == {
        "namn": "X kommun", "typ": "netpublicator", "netpub_registry": "ab12", "netpub_board": "cd-34",
    }


def test_only_https_pages_are_fetched():
    assert ds.Web("http://127.0.0.1:1").get("http://x.se/") is None
    assert ds.Web("http://127.0.0.1:1").get("file:///etc/passwd") is None


def test_a_register_for_a_similarly_named_municipality_is_refused():
    page = "<title>Håbo kommuns förtroendevalda</title>"
    assert ds.belongs_to("Håbo kommun", page)
    assert not ds.belongs_to("Habo kommun", page)
    assert ds.belongs_to("Region Skåne", "<title>Region Skåne</title>")
    assert ds.belongs_to("Borås kommun", "<title>Borås Stad</title>")
