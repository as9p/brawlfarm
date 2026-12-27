"""OCR answers are reused within one frame only, for the same region at the same scale."""

from __future__ import annotations

import numpy as np

from brawlfarm.core import states, vision

REGION = (100, 100, 300, 200)


class Engine:
    """Reads the crop's top-left pixel, so a stale answer is a wrong answer."""

    def __init__(self) -> None:
        self.calls = 0

    def __call__(self, img):
        self.calls += 1
        value = int(img[0, 0, 0])
        box = [[0, 0], [20, 0], [20, 10], [0, 10]]
        return ([[box, f"value {value}", 0.9]] if value else None), 0.0


def _engine(monkeypatch) -> Engine:
    engine = Engine()
    monkeypatch.setattr(vision, "_get_ocr", lambda: engine)
    return engine


def _frame(value: int) -> np.ndarray:
    return np.full((900, 1600, 3), value, dtype=np.uint8)


def test_one_region_of_one_frame_is_read_once(monkeypatch) -> None:
    engine = _engine(monkeypatch)
    frame = _frame(7)
    assert vision.read_lines(frame, REGION) == [("value 7", 0.9)]
    assert vision.find_text(frame, "VALUE", region=REGION) == (105, 102)
    assert vision.read_lines_boxes(frame, REGION) == [("value 7", 0.9, (105, 102))]
    assert engine.calls == 1


def test_a_new_frame_is_read_again_even_when_it_looks_the_same(monkeypatch) -> None:
    # The stuck-screen ladders count attempts: skipping this read would force-stop sooner.
    engine = _engine(monkeypatch)
    first, second = _frame(7), _frame(7)
    vision.read_text(first, REGION)
    vision.read_text(second, REGION)
    assert engine.calls == 2


def test_another_region_or_scale_is_read_again(monkeypatch) -> None:
    engine = _engine(monkeypatch)
    frame = _frame(7)
    vision.read_text(frame, REGION)
    vision.read_text(frame, REGION, scale=1.0)
    assert vision.find_text(frame, "VALUE", region=(200, 100, 400, 200)) == (205, 102)
    assert engine.calls == 3


def test_a_region_with_no_text_is_remembered_too(monkeypatch) -> None:
    engine = _engine(monkeypatch)
    assert not states.is_choose_a_brawler(_frame(0))  # looks for two words in one region
    assert engine.calls == 1
