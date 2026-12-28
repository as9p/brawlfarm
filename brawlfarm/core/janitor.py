"""Log rotation: folds old session logs into monthly archives and rolls the event history.

The supervisor calls ``run`` about a minute after it starts and then once a day, on a
thread of its own, so the farm loop never waits for it. Without it the logs only pile up:
every worker run writes a new session file, and the rotation snapshots only append.

What moves, and when. Nothing here deletes a log line: every line ends up in an archive,
and archives are kept until you delete them yourself.

  - ``instances/<name>/session-<ts>.jsonl``: once the session started and was last written
    more than KEEP_DAYS ago, its lines are appended to ``archive/sessions-YYYY-MM.jsonl``
    in the same folder and the original is removed. The newest KEEP_NEWEST files and the
    session named in ``status.json`` always stay, so the panel's feed, which reads the
    newest file, always finds it.
  - ``data/events_history.jsonl``: past BIG_LOG_MAX_BYTES, and with no write in the last
    BIG_LOG_QUIET_S, it is renamed to ``data/archive/events_history-<ts>.jsonl``. The next
    snapshot starts a new file.

Safety:
  - Only those two kinds of file are ever moved, only inside the home folder, and never
    through a link that leads out of it.
  - A session is removed only after its copy is flushed to disk. If the copy or the
    removal fails (on Windows, a file somebody has open), the archive is cut back to the
    size it had, so the next day's try does not store the lines twice. Only a process
    killed between the copy and the removal can leave one session in the archive twice.
  - One pass at a time per home folder, across processes: a pass holds a lock on
    ``logs/log-rotation.lock``, and one that finds it taken does nothing. Two brawlfarms
    can share a home on different ports, and one must not cut back what the other added.
  - A failure is logged and skipped. ``run`` never raises.

CLI, for the event history only (the instance table is filled by the supervisor, so from
here it is empty):
  python -m brawlfarm.core.janitor --dry-run  # report what would move, touch nothing
"""

from __future__ import annotations

import argparse
import logging
import os
import re
import shutil
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path

from brawlfarm.core import config, status

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

log = logging.getLogger("brawlfarm.janitor")

KEEP_DAYS = 7  # only sessions started and last written longer ago than this are eligible
KEEP_NEWEST = 3  # never touch the newest N session files (the live tailers' headroom)

# Append-only logs that grow without bound (no per-session split), rolled by size.
BIG_LOG_NAMES = ("events_history.jsonl",)
BIG_LOG_MAX_BYTES = 5 * 1024 * 1024  # roll once a log crosses ~5 MB
BIG_LOG_QUIET_S = 60  # ...but only when it hasn't been written in the last 60 s

# session-YYYYMMDD-HHMMSS.jsonl
_SESSION_RE = re.compile(r"^session-(\d{8})-(\d{6})\.jsonl$")


def _root() -> Path:
    """Env-overridable project root (BRAWL_SCHED_DATA_ROOT) so tests run against a tmp
    dir — the same knob core/scheduler.py uses."""
    return Path(os.environ.get("BRAWL_SCHED_DATA_ROOT", "") or config.HOME_DIR)


def _session_ts(path: Path) -> datetime | None:
    """Parse the timestamp encoded in a session filename, or None if it doesn't match."""
    m = _SESSION_RE.match(path.name)
    if not m:
        return None
    try:
        return datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M%S")
    except ValueError:
        return None


def _archive_path(acct_dir: Path, ts: datetime) -> Path:
    """The monthly archive a given session timestamp folds into."""
    return acct_dir / "archive" / f"sessions-{ts.strftime('%Y-%m')}.jsonl"


def _inside(path: Path, root: Path) -> bool:
    """True when ``path``, with every link followed, is still under ``root``."""
    return path.resolve().is_relative_to(root.resolve())


@contextmanager
def _only_pass(root: Path) -> Iterator[bool]:
    """Hold the home's rotation lock; yields False when another pass has it. The system
    lets go of it when the process ends, however it ends. The empty file stays: removing
    it would let two passes lock two different files."""
    path = root / "logs" / "log-rotation.lock"
    if not _inside(path, root):
        raise OSError(f"{path} leads outside {root}")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("ab") as f:
        try:
            if sys.platform == "win32":
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
            return
        yield True  # closing the file releases it


def _end_line(f) -> None:
    """Close an unfinished last line, so two sessions never share one."""
    if f.seek(0, os.SEEK_END):
        f.seek(-1, os.SEEK_END)
        if f.read(1) != b"\n":
            f.write(b"\n")


def _fold(src: Path, dst: Path) -> None:
    """Append ``src`` to ``dst``, then remove ``src``. On any OSError ``dst`` is cut back
    to its old size and ``src`` is still there."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    before = dst.stat().st_size if dst.exists() else 0
    try:
        with dst.open("a+b") as out:
            _end_line(out)  # a pass that was killed mid-copy can leave half a line
            with src.open("rb") as f:
                shutil.copyfileobj(f, out)
            _end_line(out)
            out.flush()
            os.fsync(out.fileno())
        src.unlink(missing_ok=True)  # already gone: the archive now has the only copy
    except OSError:
        if dst.exists():
            os.truncate(dst, before)
        raise


def rotate_account(
    acct_dir: Path, now: datetime, *, root: Path | None = None, dry_run: bool = False
) -> dict:
    """Rotate one account's old session files into monthly archives. Returns a summary
    ``{moved, skipped_recent, kept_newest, errors}``. A problem with one file is logged,
    counted under ``errors``, and the next file is tried."""
    summary = {"moved": 0, "skipped_recent": 0, "kept_newest": 0, "errors": 0}
    if not acct_dir.is_dir():
        return summary
    root = root or _root()
    if not _inside(acct_dir, root):
        log.warning("log rotation: %s leads outside %s, skipped", acct_dir, root)
        summary["errors"] += 1
        return summary

    # Oldest first, so an archive reads in time order.
    dated = sorted(
        (
            (p, ts)
            for p in acct_dir.glob("session-*.jsonl")
            if (ts := _session_ts(p)) and p.is_file() and not p.is_symlink()
        ),
        key=lambda pt: pt[1],
    )
    cutoff = now - timedelta(days=KEEP_DAYS)
    keep = {p.name for p, _ in dated[-KEEP_NEWEST:]}
    keep.add(str((status.read_status(acct_dir) or {}).get("session")))

    for path, ts in dated:
        if path.name in keep:
            summary["kept_newest"] += 1
            continue
        try:
            # The name says when the session started, the file time when it was last written.
            if ts >= cutoff or path.stat().st_mtime >= cutoff.timestamp():
                summary["skipped_recent"] += 1
                continue
            dst = _archive_path(acct_dir, ts)
            if not _inside(dst, root):
                raise OSError(f"{dst} leads outside {root}")
            if not dry_run:
                _fold(path, dst)
            summary["moved"] += 1
        except OSError as e:
            log.warning("log rotation: %s left in place: %r", path.name, e)
            summary["errors"] += 1
    return summary


def rotate_all(
    now: datetime,
    *,
    root: Path | None = None,
    data_dirs: dict[str, str] | None = None,
    dry_run: bool = False,
) -> dict:
    """Rotate every account folder: ``data_dirs`` maps a name to its folder under ``root``,
    by default the ones in config.INSTANCES. Returns ``{<acct>: summary}``."""
    root = root or _root()
    if data_dirs is None:
        data_dirs = {name: inst["data"] for name, inst in config.INSTANCES.items()}
    out: dict = {}
    for name, data in data_dirs.items():
        try:
            out[name] = rotate_account(root / data, now, root=root, dry_run=dry_run)
        except Exception as e:  # noqa: BLE001 — one bad account must not abort the rest
            log.warning("log rotation failed for %s: %r", name, e)
            out[name] = {"moved": 0, "skipped_recent": 0, "kept_newest": 0, "errors": 1}
    return out


def rotate_big_logs(now: datetime, *, root: Path | None = None, dry_run: bool = False) -> dict:
    """Rename each oversized log into ``data/archive/``. A rename, not a copy: there is no
    moment when a line is in neither file, and a writer that has the file open keeps
    writing to the renamed one. Returns ``{<name>: {rolled, skipped, errors}}``."""
    root = root or _root()
    data_dir = root / "data"
    out: dict = {}
    for name in BIG_LOG_NAMES:
        summary = {"rolled": 0, "skipped": 0, "errors": 0}
        out[name] = summary
        src = data_dir / name
        try:
            if not src.is_file() or src.stat().st_size < BIG_LOG_MAX_BYTES:
                continue
            dst = data_dir / "archive" / f"{src.stem}-{now.strftime('%Y%m%d-%H%M%S')}.jsonl"
            if src.is_symlink() or not (_inside(src, root) and _inside(dst, root)):
                raise OSError(f"{src} leads outside {root}")
            if now.timestamp() - src.stat().st_mtime < BIG_LOG_QUIET_S or dst.exists():
                summary["skipped"] += 1  # just written: the next pass takes it
                continue
            if not dry_run:
                dst.parent.mkdir(parents=True, exist_ok=True)
                src.rename(dst)
            summary["rolled"] += 1
        except OSError as e:
            log.warning("log rotation: %s left in place: %r", name, e)
            summary["errors"] += 1
    return out


def run(now: datetime, root: Path, data_dirs: dict[str, str]) -> None:
    """One whole pass. It takes everything it needs as arguments because it runs on its own
    thread, where a settings change could swap config's globals halfway. Never raises."""
    try:
        with _only_pass(root) as mine:
            if not mine:
                log.info("log rotation: another brawlfarm is doing it, skipped")
                return
            sessions = rotate_all(now, root=root, data_dirs=data_dirs)
            big = rotate_big_logs(now, root=root)
        log.info(
            "log rotation: %d session files archived, %d event logs rolled, %d problems",
            sum(s["moved"] for s in sessions.values()),
            sum(s["rolled"] for s in big.values()),
            sum(s["errors"] for s in (*sessions.values(), *big.values())),
        )
    except Exception:
        log.exception("log rotation failed")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Rotate old session JSONL into monthly archives")
    ap.add_argument("--dry-run", action="store_true", help="report what would move, change nothing")
    args = ap.parse_args(argv)
    with _only_pass(_root()) as mine:
        if not mine:
            print("another rotation is running, try again in a minute")
            return 1
        return _report(datetime.now(), dry_run=args.dry_run)


def _report(now: datetime, *, dry_run: bool) -> int:
    results = rotate_all(now, dry_run=dry_run)
    tag = "[dry-run] " if dry_run else ""
    for name, s in results.items():
        print(
            f"{tag}{name}: moved={s['moved']} skipped_recent={s['skipped_recent']} "
            f"kept_newest={s['kept_newest']} errors={s['errors']}"
        )
    for name, s in rotate_big_logs(now, dry_run=dry_run).items():
        print(f"{tag}{name}: rolled={s['rolled']} skipped={s['skipped']} errors={s['errors']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
