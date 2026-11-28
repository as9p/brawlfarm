"""BF19: a panel Stop must never cost an extra match.

The 2026-11-28 MuMu run queued one more game after Stop: the worker only polled
stop.flag every 25 loops (~11 s), and a worker still starting deleted any stop.flag as
"left over from the previous worker", so a Stop sent during game launch was lost until
the supervisor's 110 s kill. Now the menu reads the flag fresh right before PLAY, and
startup deletes only a flag older than the process.
"""

from __future__ import annotations

import os
import time

from brawlfarm.core import config, quests
from brawlfarm.core import controller as ctrlmod
from brawlfarm.core.controller import Controller
from brawlfarm.core.states import State


def _flag():
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    return config.DATA_DIR / "stop.flag"


def _bare(started_at: float) -> Controller:
    c = Controller.__new__(Controller)
    c._stop_flag_seen = False
    c._process_started_at = started_at
    c.logged = []
    c.log = lambda msg, *a, **k: c.logged.append(msg)
    return c


def test_startup_clears_a_flag_older_than_the_process():
    flag = _flag()
    flag.write_text("stop requested\n", encoding="utf-8")
    old = time.time() - 600
    os.utime(flag, (old, old))
    c = _bare(started_at=time.time() - 5)
    c._clear_stale_stop_flag()
    assert not flag.exists()
    assert c._stop_flag_seen is False


def test_startup_keeps_a_flag_sent_while_starting():
    c = _bare(started_at=time.time() - 30)
    flag = _flag()
    flag.write_text("stop requested\n", encoding="utf-8")  # written after the start
    c._clear_stale_stop_flag()
    assert flag.exists()
    assert c._stop_flag_seen is True
    assert any("startup" in line for line in c.logged)


def test_startup_without_a_flag_does_nothing():
    c = _bare(started_at=time.time())
    c._clear_stale_stop_flag()
    assert c._stop_flag_seen is False


def test_menu_reads_the_flag_fresh_and_stops_before_play(monkeypatch):
    """The 25-loop poll has not seen the flag yet; the menu still stops, and PLAY is
    never pressed."""
    c = Controller.__new__(Controller)
    c.running = True
    c._stop_flag_seen = False  # the cadence poll has not run since the Stop
    c._soft_stop_since = None
    c.max_games = c.max_minutes = None
    c.games_played = 0
    c.start = time.monotonic()
    c.log = lambda *a, **k: None
    stopped: list[str] = []
    monkeypatch.setattr(c, "stop", lambda reason: stopped.append(reason))
    taps: list[tuple] = []
    monkeypatch.setattr(ctrlmod.adb, "tap", lambda *a, **k: taps.append(a))
    monkeypatch.setattr(quests, "quests_button_has_new", lambda s: False)
    _flag().write_text("stop requested\n", encoding="utf-8")

    c.phase_at_menu(object(), State.MENU)

    assert stopped == ["stop_flag"]
    assert taps == []


def test_menu_without_a_flag_does_not_stop(monkeypatch):
    c = Controller.__new__(Controller)
    c._stop_flag_seen = False
    c._soft_stop_since = None
    c.max_games = c.max_minutes = None
    c.games_played = 0
    c.start = time.monotonic()
    c._poll_stop_flag()
    assert c._soft_stop_reason() is None
