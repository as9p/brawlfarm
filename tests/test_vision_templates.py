from pathlib import Path

import cv2
import numpy as np

from brawlfarm.core import config, vision


def test_template_names_match_folder():
    names = sorted(p.stem for p in config.TEMPLATES_DIR.glob("*.png"))
    assert list(vision.TEMPLATE_NAMES) == names
    assert "play" in vision.TEMPLATE_NAMES


def test_template_path_prefers_override(tmp_path: Path):
    config.set_home(tmp_path)
    assert vision.template_source("play") == "package"
    assert vision.template_path("play") == config.TEMPLATES_DIR / "play.png"
    override = tmp_path / "calibration" / "templates"
    override.mkdir(parents=True)
    img = np.zeros((10, 20, 3), dtype=np.uint8)
    cv2.imwrite(str(override / "play.png"), img)
    assert vision.template_source("play") == "override"
    assert vision.template_path("play") == override / "play.png"


def test_loader_picks_up_override_without_restart(tmp_path: Path):
    config.set_home(tmp_path)
    packaged = vision._load_template("play")
    override = tmp_path / "calibration" / "templates"
    override.mkdir(parents=True)
    img = np.full((10, 20, 3), 7, dtype=np.uint8)
    cv2.imwrite(str(override / "play.png"), img)
    loaded = vision._load_template("play")
    assert loaded.shape == (10, 20, 3)
    assert loaded.shape != packaged.shape
    (override / "play.png").unlink()
    assert vision._load_template("play").shape == packaged.shape


def test_threshold_for_matches_find_defaults():
    assert vision.threshold_for("play") == config.MATCH_THRESHOLD
    assert vision.threshold_for("teams_left") == config.IN_MATCH_THRESHOLD
    assert vision.threshold_for("matchmaking") == config.MATCHMAKING_THRESHOLD


TEAMS_LEFT = Path(__file__).parent / "fixtures" / "teams_left"


def test_teams_left_matches_frames_the_full_box_missed():
    # BF22: top-left crops of two real in-match frames. The full-box match scored them
    # 0.695 (a MuMu Idle Disconnect frame) and 0.648 (a BlueStacks capture), under its
    # old 0.70 threshold, so the bot saw no match and sent no input. The lettering-only
    # match scores both near 1.
    for name in ("in_match_mumu_idle_kick.png", "in_match_bluestacks_missed.png"):
        crop = cv2.imread(str(TEAMS_LEFT / name))
        assert crop is not None, name
        match = vision.find(crop, "teams_left")
        assert match is not None, name
        assert match.confidence > 0.95
        assert match.x < 200 and match.y < 70  # on the HUD line, not somewhere else


def test_teams_left_stays_off_screens_that_are_not_a_match():
    for name in ("not_match_ceremony.png", "not_match_unknown.png"):
        crop = cv2.imread(str(TEAMS_LEFT / name))
        assert crop is not None, name
        assert vision.find(crop, "teams_left") is None, name
        assert vision.score(crop, "teams_left") < 0.6


def test_teams_left_mask_survives_a_flat_frame():
    # A masked TM_CCOEFF_NORMED divides by zero on a flat window; that must read as
    # no match, never as NaN or a spurious 1.0.
    flat = np.full((130, 440, 3), 90, dtype=np.uint8)
    assert vision.find(flat, "teams_left") is None
    assert vision.score(flat, "teams_left") == 0.0
    # near-flat: one-level noise, where the normalization can blow up past 1
    rng = np.random.default_rng(3)
    near = (90 + rng.integers(0, 2, size=(130, 440, 3))).astype(np.uint8)
    assert vision.find(near, "teams_left") is None
    assert vision.score(near, "teams_left") <= 1.001


def test_teams_left_override_without_lettering_matches_the_full_box(tmp_path: Path):
    # A re-cropped override with no white lettering gets no mask, so the match still
    # works on the whole box instead of on an empty mask.
    config.set_home(tmp_path)
    override = tmp_path / "calibration" / "templates"
    override.mkdir(parents=True)
    tile = np.zeros((26, 177, 3), dtype=np.uint8)
    tile[:, ::8] = 120
    cv2.imwrite(str(override / "teams_left.png"), tile)
    frame = np.zeros((130, 440, 3), dtype=np.uint8)
    frame[40:66, 100:277] = tile
    match = vision.find(frame, "teams_left")
    assert match is not None
    assert (match.x, match.y) == (100 + 177 // 2, 40 + 26 // 2)
