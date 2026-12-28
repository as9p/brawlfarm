"""Log rotation (brawlfarm/core/janitor.py), on a throwaway home with an injected `now`.

Covers: only files older than KEEP_DAYS move; the newest KEEP_NEWEST are always kept;
today's file is never touched; lines are appended to the right monthly archive in time
order; the move is idempotent on re-run; a dry run touches nothing; a file that cannot be
removed stays whole and is not archived twice; nothing else in the home folder changes.

Run:  uv run pytest tests/test_data_janitor.py -q
"""

from __future__ import annotations

import logging
import os
import subprocess
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from brawlfarm.core import config
from brawlfarm.core import janitor as J

NOW = datetime(2026, 6, 20, 12, 0, 0)

# rotate_all walks config.INSTANCES, which ships empty; register stand-ins so the
# per-account walk has something to walk.
INSTANCES = {"Pie64": {"port": "5555", "tag": "", "data": "data/Pie64"}}


@pytest.fixture(autouse=True)
def _registered():
    config.set_instances(INSTANCES)


@pytest.fixture()
def acct(tmp_path, monkeypatch):
    """A tmp data root with one real account dir; returns that account dir Path."""
    monkeypatch.setenv("BRAWL_SCHED_DATA_ROOT", str(tmp_path))
    name = next(iter(config.INSTANCES))
    d = tmp_path / config.INSTANCES[name]["data"]
    d.mkdir(parents=True)
    return d


def _write_session(acct_dir, ts: datetime, lines: list[str]) -> Path:
    p = acct_dir / f"session-{ts.strftime('%Y%m%d-%H%M%S')}.jsonl"
    p.write_text("\n".join(lines) + "\n", encoding="utf-8")
    os.utime(p, (ts.timestamp(), ts.timestamp()))  # last written when it started
    return p


def _session_files(acct_dir):
    return sorted(p.name for p in acct_dir.glob("session-*.jsonl"))


def test_only_old_files_move_newest_and_today_kept(acct):
    # 6 old files (10-16 days back) + 2 recent (2 days back) + today.
    olds = [NOW - timedelta(days=d) for d in (16, 15, 14, 13, 12, 11)]
    recents = [NOW - timedelta(days=2, hours=h) for h in (1, 2)]
    today = NOW - timedelta(hours=3)
    for i, ts in enumerate(olds):
        _write_session(acct, ts, [f'{{"i": {i}}}'])
    for ts in recents:
        _write_session(acct, ts, ['{"r": 1}'])
    _write_session(acct, today, ['{"today": 1}'])

    summary = J.rotate_account(acct, NOW)

    # The newest 3 (today + the 2 recents) are protected outright; the 3 oldest of the
    # remaining olds move (the 4th-from-newest old is still > KEEP_NEWEST but old enough).
    remaining = _session_files(acct)
    # today + 2 recents always survive
    assert f"session-{today.strftime('%Y%m%d-%H%M%S')}.jsonl" in remaining
    for ts in recents:
        assert f"session-{ts.strftime('%Y%m%d-%H%M%S')}.jsonl" in remaining
    # at least the 3 oldest old files were archived
    assert summary["moved"] >= 3
    assert summary["kept_newest"] == J.KEEP_NEWEST
    # nothing newer than the cutoff was moved
    archive = acct / "archive"
    assert archive.is_dir()


def test_newest_three_never_touched_even_when_all_old(acct):
    # ALL files are ancient — the newest KEEP_NEWEST must STILL be kept (the live
    # tailers' headroom), so the readers always find their file.
    times = [NOW - timedelta(days=d) for d in (30, 29, 28, 27, 26)]
    for i, ts in enumerate(times):
        _write_session(acct, ts, [f'{{"i": {i}}}'])
    J.rotate_account(acct, NOW)
    remaining = _session_files(acct)
    assert len(remaining) == J.KEEP_NEWEST
    # the kept ones are the NEWEST three (largest timestamps)
    newest3 = sorted(
        f"session-{t.strftime('%Y%m%d-%H%M%S')}.jsonl" for t in times[-J.KEEP_NEWEST :]
    )
    assert remaining == newest3


def test_archive_append_preserves_lines_and_order(acct):
    # two old files in the SAME month fold into one monthly archive, in time order,
    # with every line preserved.
    a = NOW - timedelta(days=14)  # older
    b = NOW - timedelta(days=12)  # newer (still old)
    _write_session(acct, a, ['{"n": "a1"}', '{"n": "a2"}'])
    _write_session(acct, b, ['{"n": "b1"}'])
    # padding so a, b are NOT in the protected newest-3
    for d in (5, 4, 3):
        _write_session(acct, NOW - timedelta(days=d), ['{"pad": 1}'])

    J.rotate_account(acct, NOW)

    arch = acct / "archive" / f"sessions-{a.strftime('%Y-%m')}.jsonl"
    assert arch.is_file()
    lines = arch.read_text(encoding="utf-8").splitlines()
    # a's lines come before b's (oldest-first), nothing dropped
    assert lines == ['{"n": "a1"}', '{"n": "a2"}', '{"n": "b1"}']


def test_idempotent_on_rerun(acct):
    for d in (20, 19, 18, 17, 16, 15):
        _write_session(acct, NOW - timedelta(days=d), [f'{{"d": {d}}}'])
    first = J.rotate_account(acct, NOW)
    arch_files = sorted((acct / "archive").glob("*.jsonl"))
    contents = {p.name: p.read_text(encoding="utf-8") for p in arch_files}
    # a second pass finds nothing new to move and does NOT re-append anything
    second = J.rotate_account(acct, NOW)
    assert second["moved"] == 0
    contents_after = {
        p.name: p.read_text(encoding="utf-8") for p in sorted((acct / "archive").glob("*.jsonl"))
    }
    assert contents_after == contents  # archives unchanged on the idempotent re-run
    assert first["moved"] >= 1


def test_dry_run_changes_nothing(acct):
    for d in (20, 19, 18, 17):
        _write_session(acct, NOW - timedelta(days=d), ['{"x": 1}'])
    before = _session_files(acct)
    summary = J.rotate_account(acct, NOW, dry_run=True)
    assert _session_files(acct) == before  # no file removed
    assert not (acct / "archive").exists()  # no archive written
    assert summary["moved"] >= 1  # but it reported what WOULD move


def test_monthly_buckets_split_by_timestamp(acct):
    # files in different months land in different archive buckets
    may = datetime(2026, 5, 10, 8, 0, 0)
    apr = datetime(2026, 4, 10, 8, 0, 0)
    _write_session(acct, may, ['{"m": "may"}'])
    _write_session(acct, apr, ['{"m": "apr"}'])
    for d in (5, 4, 3):  # padding to clear the protected newest-3
        _write_session(acct, NOW - timedelta(days=d), ['{"pad": 1}'])
    J.rotate_account(acct, NOW)
    assert (acct / "archive" / "sessions-2026-05.jsonl").is_file()
    assert (acct / "archive" / "sessions-2026-04.jsonl").is_file()


def test_rotate_all_best_effort_and_summary(tmp_path, monkeypatch):
    monkeypatch.setenv("BRAWL_SCHED_DATA_ROOT", str(tmp_path))
    # one account dir populated with old files, the others absent -> no crash
    name = next(iter(config.INSTANCES))
    d = tmp_path / config.INSTANCES[name]["data"]
    d.mkdir(parents=True)
    for day in (20, 19, 18, 17):
        _write_session(d, NOW - timedelta(days=day), ['{"x": 1}'])
    out = J.rotate_all(NOW)
    assert set(out) == set(config.INSTANCES)  # a summary per account
    assert out[name]["moved"] >= 1


def test_missing_account_dir_is_noop(tmp_path, monkeypatch):
    monkeypatch.setenv("BRAWL_SCHED_DATA_ROOT", str(tmp_path))
    s = J.rotate_account(tmp_path / "data" / "ghost", NOW)
    assert s == {"moved": 0, "skipped_recent": 0, "kept_newest": 0, "errors": 0}


# --- the event history, rolled by size --------------------------------------------------


def _big_log(tmp_path, name, *, size, age_s):
    """Write data/<name> at ~``size`` bytes whose mtime is ``age_s`` seconds old."""
    p = tmp_path / "data" / name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("x" * size, encoding="utf-8")
    stamp = NOW.timestamp() - age_s
    os.utime(p, (stamp, stamp))
    return p


def test_big_log_over_threshold_and_quiet_rolls(tmp_path, monkeypatch):
    monkeypatch.setenv("BRAWL_SCHED_DATA_ROOT", str(tmp_path))
    p = _big_log(tmp_path, "events_history.jsonl", size=J.BIG_LOG_MAX_BYTES + 10, age_s=120)
    out = J.rotate_big_logs(NOW)
    assert out["events_history.jsonl"]["rolled"] == 1
    arch = tmp_path / "data" / "archive" / "events_history-20260620-120000.jsonl"
    assert arch.stat().st_size == J.BIG_LOG_MAX_BYTES + 10  # every byte is still there
    assert not p.exists()  # the next snapshot starts a new file


def test_big_log_under_threshold_is_left_alone(tmp_path, monkeypatch):
    monkeypatch.setenv("BRAWL_SCHED_DATA_ROOT", str(tmp_path))
    _big_log(tmp_path, "events_history.jsonl", size=1000, age_s=120)  # small
    out = J.rotate_big_logs(NOW)
    assert (
        out["events_history.jsonl"]["rolled"] == 0 and out["events_history.jsonl"]["skipped"] == 0
    )
    assert not (tmp_path / "data" / "archive").exists()


def test_big_log_written_recently_is_skipped(tmp_path, monkeypatch):
    # Big enough to roll, but touched 5 s ago -> a mid-write roll could drop a line.
    monkeypatch.setenv("BRAWL_SCHED_DATA_ROOT", str(tmp_path))
    _big_log(tmp_path, "events_history.jsonl", size=J.BIG_LOG_MAX_BYTES + 10, age_s=5)
    out = J.rotate_big_logs(NOW)
    assert out["events_history.jsonl"]["rolled"] == 0
    assert out["events_history.jsonl"]["skipped"] == 1


def test_big_log_dry_run_touches_nothing(tmp_path, monkeypatch):
    monkeypatch.setenv("BRAWL_SCHED_DATA_ROOT", str(tmp_path))
    p = _big_log(tmp_path, "events_history.jsonl", size=J.BIG_LOG_MAX_BYTES + 10, age_s=120)
    out = J.rotate_big_logs(NOW, dry_run=True)
    assert out["events_history.jsonl"]["rolled"] == 1  # reported...
    assert p.stat().st_size >= J.BIG_LOG_MAX_BYTES  # ...but nothing moved
    assert not (tmp_path / "data" / "archive").exists()


def test_big_log_missing_file_is_noop(tmp_path, monkeypatch):
    monkeypatch.setenv("BRAWL_SCHED_DATA_ROOT", str(tmp_path))
    out = J.rotate_big_logs(NOW)
    assert out == {n: {"rolled": 0, "skipped": 0, "errors": 0} for n in J.BIG_LOG_NAMES}


# --- what must never happen -------------------------------------------------------------


def _old_sessions(folder: Path, days=(20, 19, 18, 17, 16)) -> list[Path]:
    folder.mkdir(parents=True, exist_ok=True)
    return [
        _write_session(folder, NOW - timedelta(days=d), [f'{{"d": {d}}}'])
        for d in sorted(days)[::-1]
    ]


def _archived(folder: Path) -> str:
    return "".join(p.read_text(encoding="utf-8") for p in sorted((folder / "archive").glob("*")))


def test_the_age_limit_is_seven_days(acct):
    _old_sessions(acct, days=(1, 2, 3))  # the protected newest three
    young = _write_session(acct, NOW - timedelta(days=7) + timedelta(minutes=1), ["{}"])
    old = _write_session(acct, NOW - timedelta(days=7, minutes=1), ["{}"])
    J.rotate_account(acct, NOW)
    assert young.exists() and not old.exists()


def test_a_long_session_still_being_written_stays(acct):
    # an observe worker has no session cap: started weeks ago, last line this morning
    first = _old_sessions(acct)[0]
    recent = (NOW - timedelta(hours=4)).timestamp()
    os.utime(first, (recent, recent))
    J.rotate_account(acct, NOW)
    assert first.exists()


def test_the_session_in_status_json_stays(acct):
    first = _old_sessions(acct)[0]
    status = acct / "status.json"
    status.write_text(f'{{"pid": 1, "session": "{first.name}"}}', encoding="utf-8")
    before = status.read_bytes()
    summary = J.rotate_account(acct, NOW)
    assert first.exists() and summary["moved"] == 1
    assert status.read_bytes() == before


def test_a_file_that_cannot_be_removed_is_not_archived_twice(acct, monkeypatch, caplog):
    first, second, *_ = _old_sessions(acct)
    real = Path.unlink

    def locked(self, *a, **k):
        if self.name == first.name:
            raise PermissionError(13, "in use")
        return real(self, *a, **k)

    monkeypatch.setattr(Path, "unlink", locked)
    with caplog.at_level(logging.WARNING, logger="brawlfarm.janitor"):
        for _ in range(3):  # three days with the same file locked
            summary = J.rotate_account(acct, NOW)
            assert summary["errors"] == 1
    assert first.read_text(encoding="utf-8") == '{"d": 20}\n'
    assert not second.exists()  # the next file still went
    assert _archived(acct) == '{"d": 19}\n'
    assert first.name in caplog.text

    monkeypatch.setattr(Path, "unlink", real)
    J.rotate_account(acct, NOW)
    assert not first.exists() and _archived(acct).count('{"d": 20}') == 1


@pytest.mark.skipif(sys.platform != "win32", reason="only Windows refuses to remove an open file")
def test_a_file_really_held_open_on_windows_is_skipped(acct, tmp_path):
    first = _old_sessions(acct)[0]
    big = _big_log(tmp_path, "events_history.jsonl", size=J.BIG_LOG_MAX_BYTES + 10, age_s=120)
    with first.open("rb"), big.open("rb"):
        assert J.rotate_account(acct, NOW)["errors"] == 1
        assert J.rotate_big_logs(NOW)["events_history.jsonl"]["errors"] == 1
    assert first.exists() and '{"d": 20}' not in _archived(acct)
    assert big.stat().st_size == J.BIG_LOG_MAX_BYTES + 10


def test_a_copy_that_fails_halfway_leaves_the_archive_as_it_was(acct, monkeypatch):
    first = _old_sessions(acct)[0]
    archive = acct / "archive" / f"sessions-{(NOW - timedelta(days=20)):%Y-%m}.jsonl"
    archive.parent.mkdir()
    archive.write_bytes(b'{"kept": 1}\n')

    def disk_full(src, dst):
        dst.write(src.read(4))
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(J.shutil, "copyfileobj", disk_full)
    assert J.rotate_account(acct, NOW)["errors"] == 2
    assert archive.read_bytes() == b'{"kept": 1}\n' and first.exists()


def test_half_a_line_in_the_archive_does_not_swallow_the_next_session(acct):
    _old_sessions(acct)
    archive = acct / "archive" / f"sessions-{(NOW - timedelta(days=20)):%Y-%m}.jsonl"
    archive.parent.mkdir()
    archive.write_bytes(b'{"cut')
    J.rotate_account(acct, NOW)
    assert archive.read_bytes().splitlines() == [b'{"cut', b'{"d": 20}']


def test_bytes_that_are_not_utf8_are_archived_as_they_are(acct):
    first = _old_sessions(acct)[0]
    stamp = first.stat().st_mtime
    first.write_bytes(b"\xff\xfe torn line")
    os.utime(first, (stamp, stamp))
    assert J.rotate_account(acct, NOW)["errors"] == 0
    archive = acct / "archive" / "sessions-2026-05.jsonl"
    assert archive.read_bytes() == b"\xff\xfe torn line\n"


def test_run_moves_only_the_two_kinds_of_log(tmp_path):
    home = tmp_path / "home"
    alpha = home / "instances" / "alpha"
    moved = _old_sessions(alpha)[:2]
    unregistered = _old_sessions(home / "instances" / "gone")
    others = [
        home / "config.toml",
        home / ".env",
        home / "data" / "events.json",
        home / "data" / "audit.jsonl",
        home / "logs" / "supervisor.log",
        home / "calibration" / "recordings" / "alpha" / "20260101-000000" / "labels.jsonl",
        home / "captures" / "session-20260101-000000.jsonl",
        alpha / "status.json",
        alpha / "games.csv",
        alpha / "session-notes.jsonl",
        alpha / "shadow" / "session-20260101-000000.jsonl",
        tmp_path / "session-20260101-000000.jsonl",  # beside the home folder
    ]
    for path in others:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("x" * 40, encoding="utf-8")
        os.utime(path, (1, 1))  # as old as a file can be
    before = {p: (p.read_bytes(), p.stat().st_mtime) for p in tmp_path.rglob("*") if p.is_file()}

    J.run(NOW, home, {"alpha": "instances/alpha", "never-ran": "instances/never-ran"})

    after = {p: (p.read_bytes(), p.stat().st_mtime) for p in tmp_path.rglob("*") if p.is_file()}
    assert set(before) - set(after) == set(moved)
    new = set(after) - set(before)
    lock = home / "logs" / "log-rotation.lock"
    assert {p.parent for p in new - {lock}} == {alpha / "archive"}
    assert after[lock][0] == b""
    assert all(after[p] == before[p] for p in set(before) & set(after))
    assert all(p.exists() for p in (*others, *unregistered))


def test_a_folder_that_leads_outside_the_home_is_left_alone(tmp_path):
    outside = tmp_path / "outside"
    files = _old_sessions(outside)
    home = tmp_path / "home"
    (home / "instances").mkdir(parents=True)
    try:
        (home / "instances" / "alpha").symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("this account may not create links")
    J.run(NOW, home, {"alpha": "instances/alpha", "up": "../outside"})
    assert all(p.exists() for p in files) and not (outside / "archive").exists()


def test_run_logs_an_error_and_never_raises(tmp_path, monkeypatch, caplog):
    def boom(*a, **k):
        raise RuntimeError("boom")

    monkeypatch.setattr(J, "rotate_big_logs", boom)
    with caplog.at_level(logging.INFO, logger="brawlfarm.janitor"):
        J.run(NOW, tmp_path, {})
    assert "log rotation failed" in caplog.text


def test_run_says_what_it_did(tmp_path, caplog):
    _old_sessions(tmp_path / "instances" / "alpha")
    with caplog.at_level(logging.INFO, logger="brawlfarm.janitor"):
        J.run(NOW, tmp_path, {"alpha": "instances/alpha"})
    assert "2 session files archived, 0 event logs rolled, 0 problems" in caplog.text


def test_a_pass_in_another_process_makes_this_one_wait_for_tomorrow(tmp_path, caplog):
    # Two brawlfarms can share a home on different ports. Rolling back a failed copy while
    # the other one appends would cut off lines whose originals are already gone.
    files = _old_sessions(tmp_path / "instances" / "alpha")
    dirs = {"alpha": "instances/alpha"}
    hold = (
        "import sys, time; from pathlib import Path; from brawlfarm.core import janitor as J\n"
        "with J._only_pass(Path(sys.argv[1])) as mine:\n"
        "    print(mine, flush=True); time.sleep(60)"
    )
    other = subprocess.Popen(
        [sys.executable, "-c", hold, str(tmp_path)], stdout=subprocess.PIPE, text=True
    )
    try:
        assert other.stdout.readline().strip() == "True"
        with caplog.at_level(logging.INFO, logger="brawlfarm.janitor"):
            J.run(NOW, tmp_path, dirs)
        assert "another brawlfarm is doing it" in caplog.text
        assert all(p.exists() for p in files)
    finally:
        other.kill()  # the process this test started; its lock must go with it
        other.communicate()
    J.run(NOW, tmp_path, dirs)
    assert [p.exists() for p in files] == [False, False, True, True, True]


def test_an_original_that_vanishes_after_the_copy_stays_archived(acct, monkeypatch):
    files = _old_sessions(acct)
    real = Path.unlink

    def gone_first(self, missing_ok=False):
        real(self)
        real(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", gone_first)
    out = J.rotate_account(acct, NOW)
    assert out["moved"] == 2 and out["errors"] == 0
    assert _archived(acct) == '{"d": 20}\n{"d": 19}\n'
    assert not files[0].exists()
