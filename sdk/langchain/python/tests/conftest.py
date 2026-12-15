"""Every test gets its own home folder, so nothing ever reads or writes the real ~/.autonomo (spending or day passes)."""

import pytest


@pytest.fixture(autouse=True)
def _own_home(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
