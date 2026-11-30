import pytest

import sources


def test_sources_dir_accepts_an_operator_configured_external_directory(monkeypatch, tmp_path):
    monkeypatch.setenv("CONTACT_SOURCES_DIR", str(tmp_path))
    assert sources.sources_dir() == tmp_path.resolve()


def test_sources_dir_rejects_unexpected_directories_inside_repository(monkeypatch):
    monkeypatch.setenv("CONTACT_SOURCES_DIR", str(sources.REPO_ROOT / "docs"))
    with pytest.raises(SystemExit, match="utanför repot"):
        sources.sources_dir()


def test_sources_load_rejects_path_segments_in_source_name():
    with pytest.raises(ValueError, match="källnamn"):
        sources.load("../secrets")


def test_sources_dir_rejects_directories_outside_the_allowed_roots(monkeypatch):
    monkeypatch.setenv("CONTACT_SOURCES_DIR", "/etc")
    with pytest.raises(SystemExit, match="måste ligga under"):
        sources.sources_dir()


def test_sources_dir_rejects_a_symlink_that_leaves_the_allowed_roots(monkeypatch, tmp_path):
    link = tmp_path / "linked"
    link.symlink_to("/etc")
    monkeypatch.setenv("CONTACT_SOURCES_DIR", str(link))
    with pytest.raises(SystemExit, match="måste ligga under"):
        sources.sources_dir()


def test_sources_dir_requires_an_existing_directory(monkeypatch, tmp_path):
    monkeypatch.setenv("CONTACT_SOURCES_DIR", str(tmp_path / "missing"))
    with pytest.raises(SystemExit, match="inte en katalog"):
        sources.sources_dir()
