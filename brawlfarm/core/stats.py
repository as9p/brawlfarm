"""
Read games.csv, one row per match from the API battlelog (core/datalog.py writes it).
"""

from __future__ import annotations

from pathlib import Path

import pandas as pd

from brawlfarm.core import config


def games_csv() -> Path:
    """Per-instance games log; resolved at call time so config.set_home() is honoured."""
    return config.DATA_DIR / "games.csv"


# battleTime from the API looks like "20260607T170728.000Z".
_BATTLETIME_FMT = "%Y%m%dT%H%M%S.%fZ"


def load_games(path: str | Path | None = None) -> pd.DataFrame:
    """Load games.csv with times parsed and numeric columns coerced, sorted oldest
    first. Returns an empty frame if the file doesn't exist yet."""
    path = Path(path) if path else games_csv()
    if not path.exists():
        return pd.DataFrame()
    df = pd.read_csv(path)
    if "battleTime" in df:
        df["battleTime"] = pd.to_datetime(
            df["battleTime"], format=_BATTLETIME_FMT, errors="coerce", utc=True
        )
    if "logged_at" in df:
        df["logged_at"] = pd.to_datetime(df["logged_at"], errors="coerce")
    for col in ("rank", "trophyChange", "duration_s"):
        if col in df:
            df[col] = pd.to_numeric(df[col], errors="coerce")
    if "battleTime" in df:
        df = df.sort_values("battleTime").reset_index(drop=True)
    return df
