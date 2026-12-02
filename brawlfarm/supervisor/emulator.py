"""OS helpers for restarting BlueStacks: find one instance's HD-Player, size it, read the
free commit charge, close and reopen it, and check that Android finished booting.

Safety rail: HD-Player is only ever found by the exact --instance value on its command
line, and close_player() refuses a PID that is not HD-Player, so a reused PID or a sibling
instance can never be closed by mistake. Only the given PID is signalled, never its tree:
the BlueStacks services are shared with every other instance.

Each helper does one thing and returns. boot_done() never loops and nothing here sleeps
past the grace it was given, because the caller is the supervisor's 60 s tick.

The mumu_* helpers and open_mumu() do the same for MuMu Player through its mumu-cli, for
behavior.open_emulator: a MuMu instance is told apart by its mumu-cli index, never by name.
MuMu brings its windows to the front as it starts, on a desktop other programs share, so
open_mumu() also minimizes the windows the launch opens, so they do not cover what is on
screen; the game keeps running minimized. MuMu still takes the keyboard focus as it
starts (Windows refuses to hand it back from a background process), until the next click.
open_player() does the same for HD-Player, and also asks Windows to show its first window
minimized and inactive, since BlueStacks pulled the keyboard from another program's bot.
"""

from __future__ import annotations

import ctypes
import json
import math
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

import psutil

from brawlfarm.setup import discover
from brawlfarm.supervisor.process import Runner, _default_runner, pid_alive

PLAYER_NAME = "HD-Player.exe"
INSTANCE_FLAG = "--instance"
BOOT_PROP = "sys.boot_completed"
MUMU_CLI = Path("nx_main") / "mumu-cli.exe"  # under MuMu's install folder

_GB = 1024**3  # binary, the same unit as PowerShell's 1GB
_WM_CLOSE = 0x0010
_SW_SHOWMINNOACTIVE = 7  # minimize, and leave the active window as it is
_GW_OWNER = 4
# The MuMu processes that open windows: the player ("Android Device") and the launcher.
MUMU_WINDOW_PROCS = ("MuMuNxDevice.exe", "MuMuNxMain.exe")
PLAYER_WINDOW_PROCS = (PLAYER_NAME,)
_STARTF_USESHOWWINDOW = 0x00000001
# DETACHED_PROCESS rather than the CREATE_NO_WINDOW launch_worker uses: Windows ignores
# CREATE_NO_WINDOW alongside it, and this child has to keep no tie to the supervisor's
# console. Neither shows a console window.
_DETACHED_FLAGS = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(
    subprocess, "CREATE_NEW_PROCESS_GROUP", 0
)


class _MemoryStatusEx(ctypes.Structure):
    """MEMORYSTATUSEX. The "PageFile" fields are misnamed: they are the system commit limit
    and what is left of it, not the size of pagefile.sys."""

    _fields_ = [
        ("dwLength", ctypes.c_ulong),
        ("dwMemoryLoad", ctypes.c_ulong),
        ("ullTotalPhys", ctypes.c_ulonglong),
        ("ullAvailPhys", ctypes.c_ulonglong),
        ("ullTotalPageFile", ctypes.c_ulonglong),
        ("ullAvailPageFile", ctypes.c_ulonglong),
        ("ullTotalVirtual", ctypes.c_ulonglong),
        ("ullAvailVirtual", ctypes.c_ulonglong),
        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
    ]


if sys.platform == "win32":
    # The same plain ctypes types as process.py, on this module's own library objects so
    # the argtypes set here stay out of its handle.
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _kernel32.GlobalMemoryStatusEx.restype = ctypes.c_int
    _kernel32.GlobalMemoryStatusEx.argtypes = [ctypes.POINTER(_MemoryStatusEx)]
    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p)
    _user32.EnumWindows.restype = ctypes.c_int
    _user32.EnumWindows.argtypes = [_WNDENUMPROC, ctypes.c_void_p]
    _user32.GetWindowThreadProcessId.restype = ctypes.c_ulong
    _user32.GetWindowThreadProcessId.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]
    _user32.IsWindowVisible.restype = ctypes.c_int
    _user32.IsWindowVisible.argtypes = [ctypes.c_void_p]
    _user32.ShowWindow.restype = ctypes.c_int
    _user32.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
    _user32.IsIconic.restype = ctypes.c_int
    _user32.IsIconic.argtypes = [ctypes.c_void_p]
    _user32.GetWindow.restype = ctypes.c_void_p
    _user32.GetWindow.argtypes = [ctypes.c_void_p, ctypes.c_uint]
    _user32.PostMessageW.restype = ctypes.c_int
    _user32.PostMessageW.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint,
        ctypes.c_size_t,
        ctypes.c_ssize_t,
    ]
else:  # pragma: no cover - the supervisor only runs on Windows
    _kernel32 = None
    _user32 = None


def find_player(instance: str) -> int | None:
    """The PID of the HD-Player running exactly this instance, or None. The value after
    --instance is compared whole, so Pie64 never matches Pie64_2. A process that denies
    access or vanishes mid-scan is stepped over."""
    for proc in psutil.process_iter(["name"]):
        if (proc.info.get("name") or "").lower() != PLAYER_NAME.lower():
            continue
        try:
            argv = proc.cmdline()
        except (psutil.NoSuchProcess, psutil.AccessDenied, ValueError):
            continue
        if (INSTANCE_FLAG, instance) in zip(argv, argv[1:], strict=False):
            return proc.pid
    return None


def private_gb(pid: int) -> float | None:
    """Committed private memory in GB, or None when the process is gone or unreadable.

    psutil's ``private`` is PrivateUsage from GetProcessMemoryInfo. PowerShell's
    PagedMemorySize64 reports the same number (Windows fills PagefileUsage from it), and
    the working set (rss) is the wrong one: it hides whatever was trimmed to disk. The
    pid_alive check covers the moment Windows still lists a PID that has already exited.
    """
    if not pid_alive(pid):
        return None
    try:
        return psutil.Process(pid).memory_info().private / _GB
    except (psutil.NoSuchProcess, psutil.AccessDenied, ValueError):
        return None


def _avail_page_file() -> int | None:
    """Bytes of commit charge left system-wide (ullAvailPageFile), or None on failure."""
    if _kernel32 is None:
        return None
    status = _MemoryStatusEx()
    status.dwLength = ctypes.sizeof(_MemoryStatusEx)
    if not _kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        return None
    return status.ullAvailPageFile


def commit_free_gb(read: Callable[[], int | None] = _avail_page_file) -> float:
    """Free commit charge in GB, the same number as Win32_OperatingSystem.FreeVirtualMemory.
    This is the figure that runs out: free physical memory stayed near 5.6 GB while commit
    was exhausted, so psutil.virtual_memory() would never have seen it. Fails OPEN (inf) on
    a failed read, so a broken probe can never restart a healthy emulator."""
    try:
        available = read()
    except Exception:
        return math.inf
    return math.inf if available is None else available / _GB


def _post_wm_close(pid: int) -> int:
    """Ask each visible top-level window of ``pid`` to close; returns how many were asked.
    PostMessage, not SendMessage: it queues and returns, so a hung window cannot block the
    tick. Hidden helper windows are left alone."""
    if _user32 is None:
        return 0
    asked = 0

    def visit(hwnd: int, _lparam: int) -> int:
        nonlocal asked
        owner = ctypes.c_ulong()
        _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if (
            owner.value == pid
            and _user32.IsWindowVisible(hwnd)
            and _user32.PostMessageW(hwnd, _WM_CLOSE, 0, 0)
        ):
            asked += 1
        return 1  # keep enumerating

    _user32.EnumWindows(_WNDENUMPROC(visit), None)
    return asked


def close_player(
    pid: int,
    grace_s: float,
    post_close: Callable[[int], object] = _post_wm_close,
    log: Callable[[str], None] = print,
) -> bool:
    """Ask the window to close, wait up to ``grace_s``, then terminate this one PID.

    True when the process is gone or the terminate was delivered. Terminating does not wait
    for the exit, so the whole call stays within the grace: the caller confirms with
    find_player() on its next tick. False (and logs why) when the PID is not HD-Player or
    could not be signalled. A PID already gone is True: nothing is left to close.
    """
    try:
        proc = psutil.Process(pid)
        if (proc.name() or "").lower() != PLAYER_NAME.lower():
            log(f"close {pid}: refused, process is not {PLAYER_NAME}")
            return False
        post_close(pid)
        try:
            proc.wait(timeout=grace_s)
            return True
        except psutil.TimeoutExpired:
            log(f"close {pid}: still running after {grace_s}s, terminating")
        proc.terminate()  # this Process object refuses a PID that was reused meanwhile
    except psutil.NoSuchProcess:
        return True
    except (psutil.Error, OSError, ValueError, ctypes.ArgumentError) as exc:
        log(f"close {pid}: failed: {exc}")
        return False
    return True


def _quiet_startupinfo() -> object | None:
    """STARTUPINFO asking for the first window minimized and not activated, or None off
    Windows. A program may ignore it, so the windows are also minimized after the launch."""
    make = getattr(subprocess, "STARTUPINFO", None)
    if make is None:
        return None
    info = make()
    info.dwFlags |= _STARTF_USESHOWWINDOW
    info.wShowWindow = _SW_SHOWMINNOACTIVE
    return info


def _player_windows_before() -> set[int]:
    """Every HD-Player window up before a launch (other instances too), so none is touched."""
    return mumu_windows(PLAYER_WINDOW_PROCS, include_minimized=True)


def _player_windows() -> set[int]:
    return mumu_windows(PLAYER_WINDOW_PROCS)


def _minimize_players_in_background(before: set[int]) -> None:
    threading.Thread(
        target=minimize_new_windows,
        args=(before,),
        kwargs={"windows": _player_windows},
        name="player-minimize",
        daemon=True,
    ).start()


def open_player(
    path: str,
    instance: str,
    popen: Callable[..., subprocess.Popen] = subprocess.Popen,
    log: Callable[[str], None] = print,
    windows: Callable[[], set[int]] = _player_windows_before,
    keep_down: Callable[[set[int]], object] = _minimize_players_in_background,
) -> int | None:
    """Start HD-Player for ``instance``, detached so it outlives the supervisor, with no
    console window and no handles of ours, asked to open minimized and inactive. Then the
    windows the launch opens are minimized without taking focus, as open_mumu() does; the
    farm drives the game over adb, so it keeps running. Returns the PID, or None (and logs
    why) when it could not start, say a wrong emulator_path."""
    try:
        before = windows()
    except Exception:  # the launch must not depend on the window scan
        before = set()
    extra = {}
    info = _quiet_startupinfo()
    if info is not None:
        extra["startupinfo"] = info
    try:
        proc = popen(
            [path, INSTANCE_FLAG, instance],
            cwd=str(Path(path).parent),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=_DETACHED_FLAGS,
            **extra,
        )
    except (OSError, ValueError) as exc:
        log(f"open {instance}: failed: {exc}")
        return None
    keep_down(before)
    return proc.pid


def boot_done(
    adb_path: str, port: int, timeout_s: float = 5.0, runner: Runner = _default_runner
) -> bool:
    """One check: adb connect, then getprop sys.boot_completed. True only on "1". Unlike
    instance_online() this fails CLOSED: a missing adb, a timeout or any other probe error
    answers False, so a restart is never declared finished on a broken probe. Worst case
    is two ``timeout_s`` calls; it never loops, the caller's tick does."""
    if not Path(adb_path).exists():
        return False
    serial = f"127.0.0.1:{int(port)}"
    try:
        runner([adb_path, "connect", serial], timeout_s)
        out = runner([adb_path, "-s", serial, "shell", "getprop", BOOT_PROP], timeout_s)
    except (OSError, subprocess.SubprocessError, ValueError):
        return False
    return out.strip() == "1"


def mumu_cli(root: Path | None) -> Path | None:
    """mumu-cli.exe under MuMu's install folder, or None when there is no install or no exe."""
    if root is None:
        return None
    cli = Path(root) / MUMU_CLI
    return cli if cli.is_file() else None


def mumu_index(
    root: Path, port: int, parse: Callable[[Path], list] = discover.parse_mumu_vms
) -> int | None:
    """The mumu-cli -v index of the MuMu instance whose adb port is ``port``, read from the
    vms folder rather than the instance name, which the owner may change. None when no
    instance has that port."""
    for found in parse(Path(root) / "vms"):
        if found.adb_port == port:
            try:
                return int(found.name.removeprefix("MuMu"))
            except ValueError:
                return None
    return None


def mumu_running(
    cli: str | Path, index: int, timeout_s: float = 10.0, runner: Runner = _default_runner
) -> bool | None:
    """One ``mumu-cli info -v <index>``: its JSON's is_process_started. None when the call
    fails or the answer has no such flag, so the caller can tell closed from cannot tell."""
    try:
        data = json.loads(runner([str(cli), "info", "-v", str(int(index))], timeout_s))
    except (OSError, subprocess.SubprocessError, ValueError, TypeError):
        return None
    started = data.get("is_process_started") if isinstance(data, dict) else None
    return started if isinstance(started, bool) else None


def mumu_windows(
    names: tuple[str, ...] = MUMU_WINDOW_PROCS, include_minimized: bool = False
) -> set[int]:
    """Handles of the visible, unowned top-level windows of MuMu's processes (or of the
    processes named in ``names``, such as HD-Player), minimized ones
    only with ``include_minimized``. Owned popups are left out: minimizing the main window
    takes them along."""
    if _user32 is None:
        return set()
    wanted = {n.lower() for n in names}
    seen: dict[int, bool] = {}
    found: set[int] = set()

    def is_mumu(pid: int) -> bool:
        if pid not in seen:
            try:
                seen[pid] = psutil.Process(pid).name().lower() in wanted
            except (psutil.Error, OSError):
                seen[pid] = False
        return seen[pid]

    def visit(hwnd: int, _lparam: int) -> int:
        if (
            hwnd
            and _user32.IsWindowVisible(hwnd)
            and (include_minimized or not _user32.IsIconic(hwnd))
            and not _user32.GetWindow(hwnd, _GW_OWNER)
        ):
            owner = ctypes.c_ulong()
            _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
            if is_mumu(owner.value):
                found.add(int(hwnd))
        return 1  # keep enumerating

    _user32.EnumWindows(_WNDENUMPROC(visit), None)
    return found


def _minimize_no_activate(hwnd: int) -> None:
    if _user32 is not None:
        _user32.ShowWindow(hwnd, _SW_SHOWMINNOACTIVE)


def minimize_new_windows(
    before: set[int],
    seconds: float = 120.0,
    interval: float = 0.25,
    tries: int = 3,
    windows: Callable[[], set[int]] = mumu_windows,
    minimize: Callable[[int], object] = _minimize_no_activate,
    sleep: Callable[[float], object] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> int:
    """For ``seconds``, minimize without activating every window (MuMu's by default, or
    those ``windows`` lists) that was not up in
    ``before``. A window MuMu brings back up is minimized again, ``tries`` times in all, so
    the owner restoring it by hand wins. Windows open before the launch are never touched.
    Returns how many minimizes it sent."""
    done: dict[int, int] = {}
    sent = 0
    end = clock() + seconds
    while clock() < end:
        try:
            up = windows()
        except Exception:  # a scan that fails is retried on the next pass
            up = set()
        for hwnd in up - before:
            if done.get(hwnd, 0) < tries:
                done[hwnd] = done.get(hwnd, 0) + 1
                minimize(hwnd)
                sent += 1
        sleep(interval)
    return sent


def _mumu_windows_before() -> set[int]:
    """Every MuMu window up before a launch, minimized ones too, so none of them is touched."""
    return mumu_windows(include_minimized=True)


def _minimize_in_background(before: set[int]) -> None:
    threading.Thread(
        target=minimize_new_windows, args=(before,), name="mumu-minimize", daemon=True
    ).start()


def open_mumu(
    cli: str | Path,
    index: int,
    popen: Callable[..., subprocess.Popen] = subprocess.Popen,
    log: Callable[[str], None] = print,
    windows: Callable[[], set[int]] = _mumu_windows_before,
    keep_down: Callable[[set[int]], object] = _minimize_in_background,
) -> int | None:
    """``mumu-cli control -v <index> launch``, started like open_player(): detached, no
    console window, no handles of ours. Then the windows the launch opens are minimized
    without taking focus (``keep_down``, a background thread); the windows already up are
    read first so they are left alone. Returns the PID of mumu-cli, not of the emulator,
    or None (and logs why) when it could not start."""
    try:
        before = windows()
    except Exception:  # the launch must not depend on the window scan
        before = set()
    try:
        proc = popen(
            [str(cli), "control", "-v", str(int(index)), "launch"],
            cwd=str(Path(cli).parent),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=_DETACHED_FLAGS,
        )
    except (OSError, ValueError) as exc:
        log(f"open MuMu {index}: failed: {exc}")
        return None
    keep_down(before)
    return proc.pid
