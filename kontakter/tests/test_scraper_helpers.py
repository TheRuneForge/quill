import asyncio
import os
import stat

import pytest

# scraper.py importerar playwright/pypdf; hoppa över lokalt om de saknas.
pytest.importorskip("playwright")
pytest.importorskip("pypdf")
import scraper as sc


def test_is_valid_email():
    assert sc.is_valid_email("anna.ek@kommun.example")
    assert not sc.is_valid_email("noreply@kommun.example")   # SKIP_KEYWORDS
    assert not sc.is_valid_email("info@region.example")       # "info@region"
    assert not sc.is_valid_email("inte en adress")


def test_email_from_mailto_href():
    assert sc.email_from_mailto_href("mailto:Anna@Kommun.example") == "anna@kommun.example"
    # url-kodat inledande blanksteg ska strippas
    assert sc.email_from_mailto_href("mailto:%20a@b.example?subject=x") == "a@b.example"


def test_email_local_part_translitteration():
    assert sc._email_local_part("Åsa") == "asa"
    assert sc._email_local_part("Görel") == "gorel"   # å/ä/ö -> a/a/o
    assert sc._email_local_part("André") == "andre"   # é -> e
    assert sc._email_local_part("Per-Erik") == "per-erik"  # bindestreck bevaras


def test_swedish_key_orders_after_z():
    names = ["Öberg", "Andersson", "Ähtävä", "Åberg", "Zetterlund"]
    assert sorted(names, key=sc.swedish_key) == [
        "Andersson", "Zetterlund", "Åberg", "Ähtävä", "Öberg",
    ]


def test_looks_like_name():
    assert sc._looks_like_name("Anna Ek")
    assert not sc._looks_like_name("a@b.example")
    assert not sc._looks_like_name("")

@pytest.mark.parametrize(
    "url",
    [
        "file:///etc/passwd",
        "http://127.0.0.1/",
        "http://127.1/",
        "http://2130706433/",
        "http://[::1]/",
        "http://169.254.169.254/latest/meta-data/",
        "http://metadata.google.internal/",
        "https://service.local/",
        "https://example.org:8443/",
        "https://user:pass@example.org/",
    ],
)
def test_is_safe_network_url_rejects_local_and_nonstandard_targets(url):
    assert not sc.is_safe_network_url(url)


def test_profile_urls_must_stay_on_the_trusted_https_host():
    allowed = sc.trusted_profile_hosts("https://www.netpublicator.com/elected/list")
    assert sc.is_trusted_profile_url("https://netpublicator.com/politician/1", allowed)
    assert not sc.is_trusted_profile_url("https://evil.example/politician/1", allowed)
    assert not sc.is_trusted_profile_url("http://www.netpublicator.com/politician/1", allowed)


def test_main_loads_region_sources_without_shadowing_module(monkeypatch, tmp_path):
    calls = []

    class FakeContext:
        async def route(self, *_args):
            pass

        async def close(self):
            pass

    class FakeBrowser:
        async def new_context(self, **_kwargs):
            return FakeContext()

        async def close(self):
            pass

    class FakeChromium:
        async def launch(self, **_kwargs):
            return FakeBrowser()

    class FakePlaywright:
        chromium = FakeChromium()

    class FakePlaywrightManager:
        async def __aenter__(self):
            return FakePlaywright()

        async def __aexit__(self, *_args):
            return False

    monkeypatch.setattr(sc, "async_playwright", FakePlaywrightManager)
    monkeypatch.setattr(sc.sources, "load", lambda name: calls.append(name) or [])
    monkeypatch.setattr(sc, "OUT_DIR", str(tmp_path))

    asyncio.run(sc.main())

    assert calls == ["regioner"]
    assert (tmp_path / "Alla_regioner.vcf").is_file()


def test_output_directory_is_confined_to_documented_roots(monkeypatch, tmp_path):
    monkeypatch.setenv("OUTPUT_DIR", str(tmp_path))
    assert sc._configured_directory("OUTPUT_DIR", "/output") == str(tmp_path.resolve())

    monkeypatch.setenv("OUTPUT_DIR", "/etc")
    with pytest.raises(ValueError, match="OUTPUT_DIR"):
        sc._configured_directory("OUTPUT_DIR", "/output")


def test_output_files_must_be_direct_children_of_output_dir(monkeypatch, tmp_path):
    monkeypatch.setattr(sc, "OUT_DIR", str(tmp_path))
    allowed = tmp_path / "region.vcf"
    assert sc._safe_output_file(str(allowed)) == str(allowed)

    with pytest.raises(ValueError, match="Utdatafilen"):
        sc._safe_output_file(str(tmp_path.parent / "outside.vcf"))

    outside = tmp_path.parent / "outside-target.vcf"
    outside.write_text("keep", encoding="utf-8")
    link = tmp_path / "linked.vcf"
    link.symlink_to(outside)
    with pytest.raises(ValueError, match="Utdatafilen"):
        sc._safe_output_file(str(link))


def test_scraper_log_values_and_region_filenames_are_safe():
    assert sc._safe_log_value("logs\r\nforged") == r"logs\r\nforged"
    filename = sc._safe_filename("../Region/Dalarna")
    assert "/" not in filename
    assert "\\" not in filename
    assert not filename.startswith(".")


def test_regions_that_normalize_alike_get_distinct_filenames():
    names = sc._RegionFilenames()
    plain = names("A B")
    other = names("A+B")
    assert plain == "A_B"
    assert other != plain
    assert other.startswith("A_B-")
    # Repeating a region keeps its file name; case-insensitive clashes are separated too.
    assert names("A B") == plain
    assert names("a b").casefold() != plain.casefold()
    # The disambiguated name is stable for the same input.
    assert sc._RegionFilenames()("A B") == plain
    assert sc._RegionFilenames()("A+B") == "A_B"
    assert names("A+B") == other


def test_a_digest_suffixed_name_cannot_be_taken_twice():
    import hashlib

    digest = hashlib.sha256(b"A+B").hexdigest()[:8]
    names = sc._RegionFilenames()
    first = names("A B")
    second = names(f"A_B-{digest}")
    third = names("A+B")
    assert len({first, second, third}) == 3
    assert {n.casefold() for n in (first, second, third)} == {first.casefold(), second.casefold(), third.casefold()}
    assert names("A B") == first
    assert names(f"A_B-{digest}") == second
    assert names("A+B") == third


def test_symlinked_directory_cannot_escape_the_allowed_roots(monkeypatch, tmp_path):
    link = tmp_path / "linked"
    link.symlink_to("/etc")
    monkeypatch.setenv("OUTPUT_DIR", str(link))
    with pytest.raises(ValueError, match="OUTPUT_DIR"):
        sc._configured_directory("OUTPUT_DIR", "/output")
    monkeypatch.setenv("OUTPUT_DIR", "/run/secrets")
    with pytest.raises(ValueError, match="OUTPUT_DIR"):
        sc._configured_directory("OUTPUT_DIR", "/output")


def test_log_file_is_never_created_private_to_the_owner(tmp_path):
    previous = os.umask(0)
    try:
        sc._open_log_stream(str(tmp_path)).close()
    finally:
        os.umask(previous)
    mode = stat.S_IMODE((tmp_path / "scraper.log").stat().st_mode)
    assert mode & 0o077 == 0


def test_log_file_is_not_opened_through_a_symlink(tmp_path):
    with sc._open_log_stream(str(tmp_path)) as stream:
        stream.write("one\n")
    with sc._open_log_stream(str(tmp_path)) as stream:
        stream.write("two\n")
    assert (tmp_path / "scraper.log").read_text(encoding="utf-8") == "one\ntwo\n"

    target = tmp_path / "elsewhere.txt"
    target.write_text("keep", encoding="utf-8")
    other = tmp_path / "other"
    other.mkdir()
    (other / "scraper.log").symlink_to(target)
    with pytest.raises(OSError):
        sc._open_log_stream(str(other))
    assert target.read_text(encoding="utf-8") == "keep"
