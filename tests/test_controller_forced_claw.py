"""Forced DROP THE CLAW tutorial (live farm stall, 2026-12-02).

A login opened a still claw-machine screen whose clock button ignores taps. phase_returning
burst-tapped its safe point, pressed BACK and ran recover("stuck_returning") for seven hours;
one 2 s hold on the button cleared it. These tests pin the fix:

  1. The detector needs all three of its color gates.
  2. phase_returning holds the button once per pass, up to CLAW_MAX_ROUNDS, then falls
     through to the existing drop/BACK/recover ladder.

All offline: Controller.__new__ + minimal attrs (the test_controller_forced_gallery.py pattern).
"""

from __future__ import annotations

import time

import numpy as np

from brawlfarm.core import config, states
from brawlfarm.core import controller as controller_mod
from brawlfarm.core.controller import BACK_TRIES, DROP_TAPS, RETURN_PATIENCE, Controller
from brawlfarm.core.states import State

SCREEN = np.zeros((900, 1600, 3), dtype=np.uint8)
SKY = (255, 224, 161)  # BGR, the light blue sky (HSV about 100, 94, 255)
TEAL = (193, 255, 15)  # BGR, the joystick box face (HSV about 82, 240, 255)


class _DL:
    def __init__(self):
        self.events = []

    def event(self, etype, **fields):
        self.events.append((etype, fields))


def _ctrl(monkeypatch):
    c = Controller.__new__(Controller)  # skip __init__ (ApiClient/DataLog/adb)
    c.dl = _DL()
    c.phase = "returning"
    c.phase_started = time.monotonic()
    c.games_played = 0
    c.recovery_attempts = 0
    c.unknown_clears = 0
    c._ceremony_count = 0
    c._gallery_rounds = 0
    c._claw_rounds = 0
    c._dismiss_tried = True  # skip the soft dismiss ladder
    c._update_checked = True  # skip the Play Store check
    c._stop_flag_seen = False
    c._soft_stop_since = None
    c.max_games = None
    c.max_minutes = None
    c.start = time.monotonic()
    c.running = True
    c.last_change = 0.0
    c.taps = []
    c.holds = []
    c.keys = []
    c.shots = []
    monkeypatch.setattr(
        Controller, "tap", lambda self, point, kind=None: self.taps.append((point, kind))
    )
    monkeypatch.setattr(Controller, "log", lambda self, msg: None)
    monkeypatch.setattr(
        Controller, "event_shot", lambda self, screen, name, *a, **k: self.shots.append(name)
    )
    monkeypatch.setattr(Controller, "set_phase", lambda self, name: None)
    monkeypatch.setattr(Controller, "_handle_skin_popup", lambda self, s: False)
    monkeypatch.setattr(Controller, "_handle_ceremony", lambda self, s: False)
    monkeypatch.setattr(Controller, "_drop_wants_hold", lambda self, s: False)
    monkeypatch.setattr(controller_mod.time, "sleep", lambda s: None)
    monkeypatch.setattr(controller_mod.adb, "keyevent", lambda code: c.keys.append(code))
    monkeypatch.setattr(controller_mod.adb, "tap", lambda x, y: None)
    monkeypatch.setattr(controller_mod.adb, "swipe", lambda *a, **k: None)
    monkeypatch.setattr(
        controller_mod.adb, "tap_hold", lambda x, y, ms=4500: c.holds.append(((x, y), ms))
    )
    monkeypatch.setattr(controller_mod.states, "is_forced_gallery", lambda s: False)
    return c


def _claw_up(monkeypatch):
    monkeypatch.setattr(controller_mod.states, "is_forced_claw", lambda s: True)


def _frame(*, sky_left=True, sky_right=True, teal=True):
    frame = SCREEN.copy()
    if sky_left:
        frame[0:330, 0:560] = SKY
    if sky_right:
        frame[0:330, 1060:1600] = SKY
    if teal:
        frame[760:880, 330:500] = TEAL
    return frame


def test_detector_needs_all_three_gates():
    assert states.is_forced_claw(_frame())
    assert not states.is_forced_claw(_frame(sky_left=False))
    assert not states.is_forced_claw(_frame(sky_right=False))
    assert not states.is_forced_claw(_frame(teal=False))
    assert not states.is_forced_claw(SCREEN)


def test_holds_the_button_once_per_pass(monkeypatch):
    c = _ctrl(monkeypatch)
    _claw_up(monkeypatch)
    c.unknown_clears = 5
    for _ in range(2):
        c.phase_returning(SCREEN, State.UNKNOWN)
    hold = (config.CLAW_BUTTON, config.CLAW_HOLD_MS)
    assert c.holds == [hold, hold]
    assert c.taps == []  # never a tap: the button ignores them
    assert ("forced_claw", {"round": 2}) in c.dl.events
    assert c.shots == ["forced_claw"]  # the screen is saved once, on the first hold
    assert c.unknown_clears == 0


def test_cap_stops_the_holds_and_falls_through(monkeypatch):
    c = _ctrl(monkeypatch)
    _claw_up(monkeypatch)
    recovered = []
    monkeypatch.setattr(Controller, "recover", lambda self, reason: recovered.append(reason))
    for _ in range(config.CLAW_MAX_ROUNDS):
        c.phase_returning(SCREEN, State.UNKNOWN)
    assert len(c.holds) == config.CLAW_MAX_ROUNDS
    c.unknown_clears = RETURN_PATIENCE + DROP_TAPS
    c.phase_returning(SCREEN, State.UNKNOWN)
    assert c.keys == [4]  # the existing BACK step, not another hold
    c.unknown_clears = RETURN_PATIENCE + DROP_TAPS + BACK_TRIES
    c.phase_returning(SCREEN, State.UNKNOWN)
    assert recovered == ["stuck_returning"]
    assert len(c.holds) == config.CLAW_MAX_ROUNDS


def test_no_claw_leaves_the_ladder_alone(monkeypatch):
    c = _ctrl(monkeypatch)
    monkeypatch.setattr(controller_mod.states, "is_forced_claw", lambda s: False)
    c.phase_returning(SCREEN, State.UNKNOWN)
    assert c.holds == []
    assert c.unknown_clears == 1


def test_recover_gives_a_relaunch_fresh_holds(monkeypatch):
    c = _ctrl(monkeypatch)
    for name in ("go_home", "force_stop", "launch_app", "screencap"):
        monkeypatch.setattr(controller_mod.adb, name, lambda: None)
    monkeypatch.setattr(Controller, "stop", lambda self, reason: None)
    c._claw_rounds = config.CLAW_MAX_ROUNDS
    c.recover("stuck_returning")
    assert c._claw_rounds == 0
