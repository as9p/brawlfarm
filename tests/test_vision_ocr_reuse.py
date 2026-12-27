"""OCR answers are reused only for exactly the same pixels at the same scale."""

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


def test_the_same_pixels_in_a_new_frame_are_read_once(monkeypatch) -> None:
    engine = _engine(monkeypatch)
    for _tick in range(3):
        assert vision.read_lines(_frame(7), REGION) == [("value 7", 0.9)]
        assert vision.find_text(_frame(7), "VALUE", region=REGION) == (105, 102)
        assert vision.read_lines_boxes(_frame(7), REGION) == [("value 7", 0.9, (105, 102))]
    assert engine.calls == 1


def test_one_changed_pixel_or_another_scale_is_read_again(monkeypatch) -> None:
    engine = _engine(monkeypatch)
    frame = _frame(7)
    vision.read_text(frame, REGION)
    frame[199, 299, 2] = 8  # in place: the kept crop must be a copy
    vision.read_text(frame, REGION)
    vision.read_text(frame, REGION, scale=1.0)
    assert engine.calls == 3


def test_a_crop_with_no_text_is_remembered_too(monkeypatch) -> None:
    engine = _engine(monkeypatch)
    assert not states.is_choose_a_brawler(_frame(0))  # looks for two words in one region
    assert engine.calls == 1


def test_an_old_crop_is_forgotten(monkeypatch) -> None:
    engine = _engine(monkeypatch)
    for value in range(1, vision._OCR_KEEP + 2):
        vision.read_text(_frame(value), REGION)
    assert vision.read_text(_frame(1), REGION) == "value 1"
    assert engine.calls == vision._OCR_KEEP + 2
