from __future__ import annotations

import importlib.util

from .conftest import SAMPLES


def test_prepared_answers_are_up_to_date():
    """Rebuild the file: this reruns every query and checks every quote against the samples."""
    spec = importlib.util.spec_from_file_location("make_sample_chats", SAMPLES / "make_sample_chats.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.OUT.read_text(encoding="utf-8") == module.render(), "run python samples/make_sample_chats.py"
