"""Screen evals: given this screen, does the worker name the right state and send the right
first input?

Every row is a screen that stalled a farm once, or one next to it that must not be mistaken
for it. The real run() loop gets the screen a few times, with adb stubbed, and stops at its first
input, so the order of the checks is under test and not only one detector at a time.

The repo holds crops, not full captures, so a screen here is the crop at its real place on a
black frame. Rows marked "drawn" have no crop: they are painted from the measured colours or
written with plain letters, and show the wiring, not that the live pixels are recognised.

Score sheet: uv run pytest tests/test_screen_evals.py -v
"""

from __future__ import annotations

import pathlib
import time
from dataclasses import dataclass

import cv2
import numpy as np
import pytest

from brawlfarm.core import config, preview, states
from brawlfarm.core import controller as controller_mod
from brawlfarm.core.controller import FORCED_CONFIRM, QUEUE_REPRESS, RETURN_PATIENCE, Controller
from brawlfarm.core.states import State

FIXTURES = pathlib.Path(__file__).parent / "fixtures"
TICKS = FORCED_CONFIRM + 1  # the last one is for the phase a forced tutorial hands over to
NEAR = 45  # px around the expected point; the buttons are larger than this
SKY, TEAL = (255, 224, 161), (193, 255, 15)  # BGR, as in test_controller_forced_claw.py
WALL, SIGN = (30, 30, 240), (40, 200, 240)  # BGR, inside the _GALLERY_* ranges
GRAY = (70, 70, 70)  # the server-error box


def screen(*parts) -> np.ndarray:
    """A black frame with parts on it: ("name", x, y) pastes a template or a fixture with its
    top left corner there, (colour, x1, y1, x2, y2) fills a box, ("=text", x, y) writes and
    ("dim",) halves the light of what is there so far."""
    frame = np.zeros((config.SCREEN_H, config.SCREEN_W, 3), dtype=np.uint8)
    for what, *at in parts:
        if what == "dim":
            frame //= 2
        elif isinstance(what, tuple):
            x1, y1, x2, y2 = at
            frame[y1:y2, x1:x2] = what
        elif what.startswith("="):
            cv2.putText(frame, what[1:], at, cv2.FONT_HERSHEY_SIMPLEX, 1.6, (255, 255, 255), 4)
        else:
            folder = FIXTURES if (FIXTURES / f"{what}.png").is_file() else config.TEMPLATES_DIR
            crop = cv2.imread(str(folder / f"{what}.png"))
            x, y = at
            frame[y : y + crop.shape[0], x : x + crop.shape[1]] = crop
    return frame


def centred(name: str, point: tuple[int, int]) -> tuple:
    """The part that puts a template's middle on the button it belongs to."""
    h, w = cv2.imread(str(config.TEMPLATES_DIR / f"{name}.png")).shape[:2]
    return (name, min(point[0] - w // 2, config.SCREEN_W - w), max(point[1] - h // 2, 0))


@dataclass
class Row:
    name: str
    parts: tuple
    state: State
    action: str | None  # "tap", "hold", "key 4" (BACK) or None for no input at all
    at: tuple[int, int] | None = None
    phase: str = "returning"


PLAY = centred("play", config.PLAY_BUTTON)
TRIO = ("trio_showdown", 900, 810)
TEAMS = ("teams_left/in_match_mumu_idle_kick", 0, 0)
RELOAD = centred("reload", config.RELOAD_BUTTON)
RATE = ("rate_dialog_card", 380, 330)
NEVER = (1035, 526)  # its middle on that crop; REVIEW is 107 px to the right
DIM = ("dim",)  # Android darkens the screen under its dialogs
CHOOSE = ("r8_choose_title", 300, 10)
CLAIM = ("=CLAIM", 1240, 720)
GALLERY = ((WALL, 0, 0, 1600, 300), (SIGN, 290, 80, 400, 130))
CLAW = ((SKY, 0, 0, 560, 330), (SKY, 1060, 0, 1600, 330), (TEAL, 330, 760, 500, 880))
STREAK = ("=DAILY STREAK", 480, 200)
INVITE = ("=TEAM INVITE", 620, 240)

ROWS = [
    # The screens of a normal round.
    Row("menu", (PLAY, TRIO), State.MENU, "tap", config.PLAY_BUTTON, "at_menu"),
    Row("matchmaking", (("matchmaking", 660, 60),), State.MATCHMAKING, None, None, "queuing"),
    Row(
        "results_proceed",
        (centred("proceed", config.PROCEED_BUTTON),),
        State.RESULTS,
        "tap",
        config.PROCEED_BUTTON,
    ),
    Row(
        "results_exit_beside_play_again",
        (centred("exit", config.EXIT_BUTTON), centred("playagain", config.PLAY_AGAIN_BUTTON)),
        State.RESULTS,
        "tap",
        config.EXIT_BUTTON,
    ),
    Row(
        "results_play_again_only",
        (centred("playagain", config.PLAY_AGAIN_BUTTON),),
        State.RESULTS,
        "tap",
        config.PLAY_AGAIN_BUTTON,
    ),
    Row(
        "trophy_road", (("trophy_screen", 120, 20),), State.TROPHY_SCREEN, "tap", config.HOME_BUTTON
    ),
    Row(
        "brawler_trophies",
        (("trophy_brawler", 120, 20),),
        State.TROPHY_SCREEN,
        "tap",
        config.HOME_BUTTON,
    ),
    Row(
        "rank_up_lets_go",
        (("trophy_brawler", 120, 20), ("r8_cta_letsgo_band", 0, 780)),
        State.TROPHY_SCREEN,
        "tap",
        (1380, 822),
    ),
    # New popups.
    Row("rate_dialog", (RATE,), State.UNKNOWN, "tap", NEVER),
    Row("rate_dialog_while_playing", (RATE,), State.UNKNOWN, "tap", NEVER, "playing"),
    Row("rate_dialog_over_the_menu", (PLAY, TRIO, DIM, RATE), State.MENU, "tap", NEVER, "queuing"),
    Row("rate_dialog_over_a_popup", (("close_x", 1360, 50), DIM, RATE), State.POPUP, "tap", NEVER),
    Row(
        "rate_dialog_over_results",
        (centred("proceed", config.PROCEED_BUTTON), DIM, RATE),
        State.RESULTS,
        "tap",
        NEVER,
    ),
    Row("daily_streak_drawn", (STREAK, CLAIM), State.UNKNOWN, "tap", config.DAILY_STREAK_CLAIM),
    Row("daily_streak_no_claim_drawn", (STREAK,), State.UNKNOWN, "key 4"),
    Row("team_invite_drawn", (INVITE,), State.UNKNOWN, "tap", config.INVITE_MUTE_BUTTON),
    Row(
        "team_invite_over_the_menu_drawn",
        (PLAY, TRIO, INVITE),
        State.MENU,
        "tap",
        config.INVITE_MUTE_BUTTON,
        "queuing",
    ),
    Row("skin_reward", (("skin_popup", 1080, 750),), State.UNKNOWN, "tap", config.CONTINUE_BUTTON),
    # Forced tutorials and unlock screens.
    Row(
        "forced_gallery_drawn",
        GALLERY,
        State.UNKNOWN,
        "tap",
        config.GALLERY_CANNON_LEFT,
    ),
    Row(
        "forced_claw_drawn",
        CLAW,
        State.UNKNOWN,
        "hold",
        config.CLAW_BUTTON,
    ),
    Row(
        "forced_gallery_after_a_reload_drawn",
        GALLERY,
        State.UNKNOWN,
        "tap",
        config.GALLERY_CANNON_LEFT,
        "playing",
    ),
    Row(
        "forced_claw_after_a_reload_drawn",
        CLAW,
        State.UNKNOWN,
        "hold",
        config.CLAW_BUTTON,
        "playing",
    ),
    Row(
        "unlock_after_a_reload",
        (("r8_cta_letsgo_band", 0, 780),),
        State.UNKNOWN,
        "tap",
        (1380, 822),
        "playing",
    ),
    Row("unlock_lets_go", (("r8_cta_letsgo_band", 0, 780),), State.UNKNOWN, "tap", (1380, 822)),
    Row("trait_got_it", (("r8_cta_gotit_band", 0, 780),), State.UNKNOWN, "tap", (800, 822)),
    Row(
        "choose_nothing_picked",
        (CHOOSE, ("r8_choose_nocta_band", 0, 780)),
        State.UNKNOWN,
        "tap",
        config.CHOOSE_BRAWLER_CENTER_CARD,
    ),
    Row(
        "choose_card_picked_never_try",
        (CHOOSE, ("r8_choose_cta_band", 0, 780)),
        State.UNKNOWN,
        "tap",
        config.CHOOSE_BRAWLER_CONFIRM,
    ),
    Row(
        "hold_drop_drawn",
        (("=TAP AND HOLD!", 600, 820),),
        State.UNKNOWN,
        "hold",
        config.SAFE_HOLD_POINT,
    ),
    Row("black_loading_screen", (), State.UNKNOWN, "tap", config.SAFE_DISMISS_POINT),
    # Buttons that moved: the tap must follow the button, not the saved coordinate.
    Row("close_x_top_right", (("close_x", 1360, 50),), State.POPUP, "tap", (1400, 80)),
    Row("close_x_moved_left", (("close_x", 1130, 190),), State.POPUP, "tap", (1170, 220)),
    Row(
        "close_x_over_the_menu",
        (PLAY, ("close_x", 1130, 190)),
        State.POPUP,
        "tap",
        (1170, 220),
        "at_menu",
    ),
    Row("disconnect", (RELOAD,), State.DISCONNECT, "tap", config.RELOAD_BUTTON, "playing"),
    Row(
        "disconnect_moved", (("reload", 700, 600),), State.DISCONNECT, "tap", (750, 619), "playing"
    ),
    Row(
        "disconnect_over_a_match",
        (TEAMS, (GRAY, 560, 320, 1040, 480), RELOAD),
        State.DISCONNECT,
        "tap",
        config.RELOAD_BUTTON,
        "playing",
    ),
    Row(
        "other_device_over_results",
        (centred("proceed", config.PROCEED_BUTTON), ("other_device", 420, 380), RELOAD),
        State.DISCONNECT,
        "tap",
        config.RELOAD_BUTTON,
    ),
    # In the match, and what looks like it.
    Row(
        "server_error_in_a_match",
        (TEAMS, ("r8_modal_body", 560, 320)),
        State.IN_MATCH,
        "tap",
        config.INGAME_MODAL_OK_BUTTON,
        "playing",
    ),
    Row(
        "teams_left_new_map",
        (("teams_left/in_match_bluestacks_missed", 0, 0),),
        State.IN_MATCH,
        "play",
        None,
        "playing",
    ),
    Row("teams_left_idle_kick_map", (TEAMS,), State.IN_MATCH, "play", None, "playing"),
    Row(
        "corner_of_a_ceremony",
        (("teams_left/not_match_ceremony", 0, 0),),
        State.UNKNOWN,
        None,
        None,
        "playing",
    ),
    Row(
        "corner_of_an_unknown",
        (("teams_left/not_match_unknown", 0, 0),),
        State.UNKNOWN,
        None,
        None,
        "playing",
    ),
]


class _Stop(BaseException):
    """Ends run() from inside a stub; no handler in the loop catches it."""


def first_look(monkeypatch, frame: np.ndarray, phase: str) -> tuple[State, tuple | None, str]:
    """Run the real loop on one unchanging frame: the state it names, its first input
    or None, and the phase it ends in."""
    monkeypatch.setattr(controller_mod, "ApiClient", lambda: None)
    c = Controller()
    c.phase = phase
    c.unknown_clears = RETURN_PATIENCE  # an unknown screen has had its short wait already
    c._update_checked = True  # no Play Store check
    c.phase_started = time.monotonic() - QUEUE_REPRESS - 1  # PLAY was pressed a while ago
    c._playing_modal_i = config.INGAME_MODAL_CHECK_EVERY - 1  # the modal scan is due
    seen: list[tuple] = []
    named: list[State] = []
    classify = states.classify

    def spy(screen, phase=None):
        named.append(classify(screen, phase))
        return named[-1]

    monkeypatch.setattr(states, "classify", spy)
    shots = 0

    def screencap():
        nonlocal shots
        shots += 1
        if shots > TICKS:
            raise _Stop
        return frame

    def record(kind):
        def stub(*args, **_kw):
            seen.append((kind, *args))
            raise _Stop

        return stub

    adb = controller_mod.adb
    for name, value in {
        "connect": None,
        "emulator_mismatch": None,
        "screen_size": (config.SCREEN_W, config.SCREEN_H),
        "current_package": config.BS_PACKAGE,
    }.items():
        monkeypatch.setattr(adb, name, lambda value=value: value)
    monkeypatch.setattr(adb, "screencap", screencap)
    for name in ("tap", "tap_hold", "swipe", "keyevent", "force_stop", "launch_app", "go_home"):
        monkeypatch.setattr(adb, name, record(name))
    monkeypatch.setattr(preview, "maybe_write", lambda _frame: None)
    monkeypatch.setattr(controller_mod.time, "sleep", lambda _s: None)
    for name in ("ensure_game_open", "maybe_snapshot_trophies", "maybe_log_battlelog"):
        monkeypatch.setattr(Controller, name, lambda self: True)
    monkeypatch.setattr(Controller, "event_shot", lambda *a: None)
    with pytest.raises(_Stop):
        c.run()
    return named[0], seen[0] if seen else None, c.phase


KNOWN_GAPS = {
    # The worker waits MATCH_TIMEOUT (6 minutes) here. The green button gate was measured on
    # few in-match frames, so letting it end the playing phase needs live frames first.
    "unlock_after_a_reload",
}


@pytest.mark.parametrize(
    "row",
    [
        pytest.param(
            row,
            id=row.name,
            marks=[pytest.mark.xfail(strict=True)] if row.name in KNOWN_GAPS else [],
        )
        for row in ROWS
    ],
)
def test_names_the_screen_and_sends_the_right_first_input(row, monkeypatch):
    frame = screen(*row.parts)
    got_state, got, phase = first_look(monkeypatch, frame, row.phase)
    assert got_state is row.state
    if row.action is None:
        assert got is None
        assert phase == row.phase  # the returning phase would tap a few frames later
    elif row.action == "play":  # the joystick, and not the OK of a modal that is not there
        assert got is not None and got[:3] == ("swipe", *config.MOVE_ORIGIN)
    elif row.action.startswith("key"):
        assert got == ("keyevent", int(row.action.split()[1]))
    else:
        assert got is not None and got[0] == {"tap": "tap", "hold": "tap_hold"}[row.action]
        assert abs(got[1] - row.at[0]) <= NEAR and abs(got[2] - row.at[1]) <= NEAR


def test_a_forced_tutorial_must_stay_up_before_the_playing_phase_hands_over(monkeypatch):
    tutorial, loading = screen(*GALLERY), screen()
    monkeypatch.setattr(controller_mod, "ApiClient", lambda: None)
    c = Controller()
    c.phase = "playing"
    for _ in range(3):  # short of the count each time: a frame in between starts it again
        for _ in range(FORCED_CONFIRM - 1):
            c.phase_playing(tutorial, State.UNKNOWN)
        c.phase_playing(loading, State.UNKNOWN)
    assert c.phase == "playing"
    for _ in range(FORCED_CONFIRM):
        c.phase_playing(tutorial, State.UNKNOWN)
    assert c.phase == "returning"
