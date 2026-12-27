"""Android "Rate Brawl Stars" dialog (live on MuMu, 2026-11-28).

The dialog (LATER / NEVER / REVIEW) opened over the Daily Wins screen after a match.
Safe-point taps and BACK left it up, so the run ended in recover("stuck_returning")
after 2.5 minutes. These tests pin the fix:

  1. states.is_rate_dialog: a flat, low-saturation band above the buttons gates a
     single OCR of the card; loading screens and busy frames never reach the OCR.
  2. handle_rate_dialog taps the OCR'd NEVER (else LATER, never REVIEW), and the
     UNKNOWN-path repeat guard escalates to recover("rate_dialog_stuck").

The fixture is the dialog card cropped from the live frame at (380, 330).
"""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np

from brawlfarm.core import config, states
from brawlfarm.core import controller as controller_mod
from brawlfarm.core.controller import Controller
from brawlfarm.core.states import State

FIXTURES = Path(__file__).parent / "fixtures"
CARD_ORIGIN = (380, 330)  # (x, y) of the crop in the live 1600x900 frame


def _dialog_frame() -> np.ndarray:
    f = np.zeros((900, 1600, 3), dtype=np.uint8)
    f[:, :] = (20, 90, 20)  # a green backdrop like the Daily Wins screen
    card = cv2.imread(str(FIXTURES / "rate_dialog_card.png"))
    x, y = CARD_ORIGIN
    f[y : y + card.shape[0], x : x + card.shape[1]] = card
    return f


def _no_ocr(monkeypatch):
    def boom(*a, **k):
        raise AssertionError("OCR ran on a frame the gate should have rejected")

    monkeypatch.setattr(states.vision, "read_text", boom)


# --- states.is_rate_dialog ----------------------------------------------------


def test_rate_dialog_detected_on_the_live_card():
    assert states.is_rate_dialog(_dialog_frame()) is True


def test_flat_gray_frame_passes_the_gate_but_not_the_ocr():
    f = np.full((900, 1600, 3), 48, dtype=np.uint8)  # the flat-gray frames seen in recordings
    assert states.is_rate_dialog(f) is False


def test_saturated_flat_band_skips_the_ocr(monkeypatch):
    _no_ocr(monkeypatch)
    f = np.zeros((900, 1600, 3), dtype=np.uint8)
    f[:, :] = (35, 6, 2)  # BGR of the loading screen band: flat but saturated
    assert states.is_rate_dialog(f) is False


def test_busy_band_skips_the_ocr(monkeypatch):
    _no_ocr(monkeypatch)
    rng = np.random.default_rng(0)
    f = rng.integers(0, 256, size=(900, 1600, 3), dtype=np.uint8)
    assert states.is_rate_dialog(f) is False


# --- controller: handler and guard -------------------------------------------


class _DL:
    def __init__(self):
        self.events = []

    def event(self, etype, **fields):
        self.events.append((etype, fields))


def _ctrl(monkeypatch):
    c = Controller.__new__(Controller)  # skip __init__ (ApiClient/DataLog/adb)
    c.dl = _DL()
    c._repeat_handler = None
    c._repeat_count = 0
    c.taps = []
    c.keys = []
    c.recovered = []
    monkeypatch.setattr(
        Controller, "tap", lambda self, point, kind=None: self.taps.append((point, kind))
    )
    monkeypatch.setattr(Controller, "recover", lambda self, reason: self.recovered.append(reason))
    monkeypatch.setattr(Controller, "log", lambda self, msg: None)
    monkeypatch.setattr(controller_mod.time, "sleep", lambda s: None)
    monkeypatch.setattr(controller_mod.adb, "keyevent", lambda code: c.keys.append(code))
    return c


def test_handler_taps_never_on_the_live_card(monkeypatch):
    c = _ctrl(monkeypatch)
    c.handle_rate_dialog(_dialog_frame())
    assert len(c.taps) == 1
    (x, y), kind = c.taps[0]
    assert kind == "rate_never"
    # NEVER sits at about (1035, 526) on the live frame; REVIEW starts at x 1104.
    assert 1000 <= x <= 1070 and 510 <= y <= 545
    assert c.dl.events == [("popup_close", {"popup": "rate_dialog", "action": "never"})]
    assert c.keys == []


def _fake_text(monkeypatch, found: dict):
    def find_text(screen, needle, region=None, scale=2.0, exact=False):
        assert region == config.RATE_DIALOG_CARD_REGION
        return found.get(needle.upper())

    monkeypatch.setattr(controller_mod.vision, "find_text", find_text)


def test_handler_falls_back_to_later(monkeypatch):
    c = _ctrl(monkeypatch)
    _fake_text(monkeypatch, {"LATER": (452, 526), "REVIEW": (1141, 526)})
    c.handle_rate_dialog(np.zeros((900, 1600, 3), dtype=np.uint8))
    assert c.taps == [((452, 526), "rate_later")]


def test_handler_never_taps_review(monkeypatch):
    c = _ctrl(monkeypatch)
    _fake_text(monkeypatch, {"REVIEW": (1141, 526)})
    c.handle_rate_dialog(np.zeros((900, 1600, 3), dtype=np.uint8))
    assert c.taps == []
    assert c.keys == []


def test_unknown_modal_runs_the_rate_handler_before_the_streak(monkeypatch):
    c = _ctrl(monkeypatch)
    monkeypatch.setattr(controller_mod.states, "is_rate_dialog", lambda s: True)
    monkeypatch.setattr(controller_mod.states, "is_daily_streak", lambda s: True)
    ran = []
    monkeypatch.setattr(Controller, "handle_rate_dialog", lambda self, s: ran.append("rate"))
    monkeypatch.setattr(Controller, "handle_daily_streak", lambda self, s: ran.append("streak"))
    assert c._unknown_modal(np.zeros((900, 1600, 3), dtype=np.uint8), State.UNKNOWN) is True
    assert ran == ["rate"]


def test_rate_dialog_that_will_not_close_escalates_to_recover(monkeypatch):
    c = _ctrl(monkeypatch)
    monkeypatch.setattr(controller_mod.states, "is_rate_dialog", lambda s: True)
    monkeypatch.setattr(Controller, "handle_rate_dialog", lambda self, s: None)
    screen = np.zeros((900, 1600, 3), dtype=np.uint8)
    for _ in range(config.HANDLER_REPEAT_MAX):
        assert c._unknown_modal(screen, State.UNKNOWN) is True
    assert c.recovered == ["rate_dialog_stuck"]


def test_rate_dialog_not_checked_on_in_match_frames(monkeypatch):
    c = _ctrl(monkeypatch)
    called = []
    monkeypatch.setattr(controller_mod.states, "is_rate_dialog", lambda s: called.append(1))
    assert c._unknown_modal(np.zeros((900, 1600, 3), dtype=np.uint8), State.IN_MATCH) is False
    assert called == []
