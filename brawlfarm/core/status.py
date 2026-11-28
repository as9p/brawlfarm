"""Per-instance status heartbeat.

Each farm process writes a small ``status.json`` into its data dir (``BRAWL_DATA_DIR``,
e.g. ``data/<account>/``) so an OUT-OF-PROCESS reader — the control panel, a watchdog,
a dashboard — can see what every instance is doing without touching the process.

Written ATOMICALLY (temp file + ``os.replace``) so a reader never catches a half-written
file, and entirely best-effort: a status-write failure must never disturb the farm, so
everything is wrapped and swallowed.
"""

from __future__ import annotations

import json
import time
from pathlib import Path

from brawlfarm.core.jsonio import atomic_write_json


def write_status(data_dir, fields: dict) -> None:
    """Atomically write ``status.json`` into ``data_dir`` with ``fields`` (plus a ``ts``).
    Best-effort: any error is swallowed (status is observability, never load-bearing)."""
    try:
        payload = {"ts": time.strftime("%Y-%m-%dT%H:%M:%S"), **fields}
        atomic_write_json(Path(data_dir) / "status.json", payload)
    except Exception:
        pass


def process_start_time() -> float:
    """This process's wall-clock start (epoch seconds), or now if psutil cannot say. Now
    is a little later than the real start, which only ever errs toward keeping a flag."""
    try:
        import os

        import psutil

        return psutil.Process(os.getpid()).create_time()
    except Exception:
        return time.time()


def clear_stale_stop_flag(data_dir, started_at: float) -> bool:
    """At worker startup: delete a ``stop.flag`` left by the stop that ended the PREVIOUS
    worker, so it does not instantly stop this one. A flag written after ``started_at`` is
    a Stop the owner sent while this worker was still starting (BF19): keep it. Returns
    True when such a fresh flag is kept, so the caller stops at its first chance."""
    flag = Path(data_dir) / "stop.flag"
    try:
        if flag.stat().st_mtime < started_at:
            flag.unlink(missing_ok=True)
            return False
        return True
    except OSError:  # missing (the usual case) or unreadable: nothing to honor
        return False


def read_status(data_dir) -> dict | None:
    """Read a farm's ``status.json`` (for the control panel / watchdog). Returns the parsed
    dict, or None if it's missing/unreadable. Adds ``age_s`` = seconds since its ``ts`` so a
    reader can tell a live heartbeat from a stale one (a dead/hung farm stops updating it)."""
    try:
        path = Path(data_dir) / "status.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        try:
            stamped = time.mktime(time.strptime(data["ts"], "%Y-%m-%dT%H:%M:%S"))
            data["age_s"] = round(time.time() - stamped, 1)
        except Exception:
            data["age_s"] = None
        return data
    except Exception:
        return None
