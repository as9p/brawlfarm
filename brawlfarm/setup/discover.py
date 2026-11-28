"""Finding adb and the BlueStacks and MuMu instances the setup wizard offers.

Parsing plus one adb call: bluestacks.conf names the BlueStacks instances and their ADB
ports, MuMu's per-instance JSON under <install>\\vms names its instances and ports, and
`adb devices` says which of them are answering. Nothing here writes anything.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

from brawlfarm import settings as S
from brawlfarm.setup.checks import Runner, decode, first_line, run_adb, serial

DEFAULT_ADB = S.DEFAULT_ADB_PATH
CONF_NAME = "bluestacks.conf"

# bluestacks.conf is flat `key="value"` lines. Only the five keys the wizard shows are
# read, and the name group is already narrower than a folder name has to be.
_CONF_RE = re.compile(
    r'^bst\.instance\.([A-Za-z0-9_-]+)\.(adb_port|display_name|fb_width|fb_height|dpi)="(.*)"$'
)
_DEVICE_RE = re.compile(r"^127\.0\.0\.1:(\d+)\s+device\s*$")

# MuMu Player 12 (6.x): one folder per instance under <install>\vms, named
# "<build>-<android>-<index>" (MuMuPlayerGlobal-15.0-0 on this PC). The index is the
# number mumu-cli takes with -v. The adb port is MuMu's own port forward, read from the
# file rather than computed (16384 + 32 * index is the usual layout, not a promise).
_MUMU_DIR_RE = re.compile(r"^MuMuPlayer[A-Za-z]*-[\d.]+-(\d+)$")
_MUMU_UNINSTALL_KEYS = ("MuMuPlayerGlobal", "MuMuPlayer")
_MUMU_DEFAULT_DIR = Path("Netease") / "MuMuPlayer"


@dataclass(frozen=True)
class Discovered:
    """One row in the wizard's Instances step, from bluestacks.conf or MuMu's vms folder."""

    name: str
    display_name: str
    adb_port: int | None
    width: int | None
    height: int | None
    dpi: int | None
    emulator: str = "bluestacks"


def bluestacks_conf_path() -> Path:
    """%PROGRAMDATA%\\BlueStacks_nxt\\bluestacks.conf, where BlueStacks 5 keeps the
    instance table."""
    root = os.environ.get("PROGRAMDATA", "").strip() or r"C:\ProgramData"
    return Path(root) / "BlueStacks_nxt" / CONF_NAME


def find_adb(configured: str | None = None) -> str | None:
    """The adb to use: what the user configured if it is really there, else the one
    BlueStacks ships, else whatever is on PATH. None when nothing is installed."""
    for candidate in (configured, DEFAULT_ADB):
        if candidate and Path(candidate).exists():
            return str(candidate)
    return shutil.which("adb")


def parse_bluestacks_conf(text: str) -> list[Discovered]:
    """One Discovered per `bst.instance.<name>.*` block, sorted by name.

    A name that could not be a folder (INSTANCE_NAME_RE) is skipped: the wizard writes it
    straight into config.toml and creates <home>/instances/<name>/ from it.
    """
    fields: dict[str, dict[str, str]] = {}
    for line in (text or "").splitlines():
        m = _CONF_RE.match(line.strip())
        if not m:
            continue
        name, key, value = m.group(1), m.group(2), m.group(3)
        if not S.INSTANCE_NAME_RE.match(name):
            continue
        fields.setdefault(name, {})[key] = value
    out: list[Discovered] = []
    for name in sorted(fields):
        f = fields[name]
        out.append(
            Discovered(
                name=name,
                display_name=f.get("display_name") or name,
                adb_port=_int_or_none(f.get("adb_port")),
                width=_int_or_none(f.get("fb_width")),
                height=_int_or_none(f.get("fb_height")),
                dpi=_int_or_none(f.get("dpi")),
            )
        )
    return out


def mumu_root() -> Path | None:
    """Where MuMu Player is installed: its uninstall entry's InstallLocation, else the
    default %ProgramFiles%\\Netease\\MuMuPlayer when that folder exists. None when neither."""
    if sys.platform == "win32":
        import winreg

        for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
            for name in _MUMU_UNINSTALL_KEYS:
                key = rf"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{name}"
                try:
                    with winreg.OpenKey(hive, key) as k:
                        location, _ = winreg.QueryValueEx(k, "InstallLocation")
                except OSError:
                    continue
                if location and Path(location).is_dir():
                    return Path(location)
    root = os.environ.get("PROGRAMFILES", "").strip() or r"C:\Program Files"
    default = Path(root) / _MUMU_DEFAULT_DIR
    return default if default.is_dir() else None


def parse_mumu_vms(vms_dir: Path) -> list[Discovered]:
    """One Discovered per MuMu instance folder under `vms_dir`, sorted by index.

    The name is MuMu<index>: MuMu keeps no instance name of its own in these files, and
    the wizard needs one that is a valid folder name (INSTANCE_NAME_RE). A folder whose
    vm_config.json cannot be read is still listed, with no port, so the user sees it.
    """
    try:
        folders = [p for p in Path(vms_dir).iterdir() if p.is_dir()]
    except OSError:
        return []
    found: dict[int, Discovered] = {}
    for folder in folders:
        m = _MUMU_DIR_RE.search(folder.name)
        if not m:
            continue
        index = int(m.group(1))
        vm = _read_json(folder / "configs" / "vm_config.json")
        customer = _read_json(folder / "configs" / "customer_config.json")
        port = _int_or_none(_dig(vm, "vm", "nat", "port_forward", "adb", "host_port"))
        width, height, dpi = _mumu_resolution(_dig(customer, "setting", "resolution", "current"))
        found[index] = Discovered(
            name=f"MuMu{index}",
            display_name=f"MuMu {index}",
            adb_port=port,
            width=width,
            height=height,
            dpi=dpi,
            emulator="mumu",
        )
    return [found[i] for i in sorted(found)]


def parse_devices(text: str) -> set[int]:
    """The local ports `adb devices` reports as `device`. An `offline` or `unauthorized`
    row is not one of them."""
    ports: set[int] = set()
    for line in (text or "").splitlines():
        m = _DEVICE_RE.match(line.strip())
        if m:
            ports.add(int(m.group(1)))
    return ports


_UNSET = object()


def scan(
    adb_path: str | None,
    conf_path: Path | None = None,
    *,
    mumu_dir: Path | None | object = _UNSET,
    runner: Runner | None = None,
) -> dict:
    """What the wizard's Instances step shows: where adb is, whether bluestacks.conf and a
    MuMu install were found, and a row per instance (BlueStacks first, then MuMu) with its
    emulator, port, display size and whether it answers.

    `mumu_dir` is MuMu's install folder; left out, it is looked up (mumu_root), and None
    means "no MuMu". Blocking (it shells out to adb), so route handlers call it through
    asyncio.to_thread.
    """
    path = Path(conf_path) if conf_path is not None else bluestacks_conf_path()
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
        conf_found = True
    except OSError:
        text, conf_found = "", False
    root = mumu_root() if mumu_dir is _UNSET else mumu_dir
    mumu = parse_mumu_vms(Path(root) / "vms") if root is not None else []
    online = _online_ports(adb_path, runner) if adb_path else set()
    return {
        "adb_path": str(adb_path) if adb_path else None,
        "adb_found": bool(adb_path),
        "conf_found": conf_found,
        "mumu_found": root is not None,
        "instances": [
            {**asdict(d), "online": d.adb_port is not None and d.adb_port in online}
            for d in [*parse_bluestacks_conf(text), *mumu]
        ],
    }


def probe_port(
    adb_path: str, port: int, *, timeout_s: float = 15.0, runner: Runner | None = None
) -> dict:
    """Can the panel actually talk to this instance? `adb connect`, then `adb get-state`.

    Fails CLOSED, unlike supervisor.process.instance_online: the wizard is asking the user
    to trust this row, so an unanswered probe must read as "not working", not as
    "probably fine". The supervisor's probe fails open for the opposite reason -- a broken
    probe there would strand a healthy instance in backoff.
    """
    dev = serial(port)
    try:
        connected = run_adb(adb_path, ["connect", dev], timeout_s=timeout_s, runner=runner)
        state = run_adb(adb_path, ["-s", dev, "get-state"], timeout_s=timeout_s, runner=runner)
    except subprocess.TimeoutExpired:
        return {"ok": False, "detail": f"adb timed out talking to {dev}"}
    except (OSError, subprocess.SubprocessError) as exc:
        return {"ok": False, "detail": f"adb failed for {dev}: {exc}"}
    if decode(state.stdout).strip() == "device":
        return {"ok": True, "detail": f"{dev} answered"}
    reason = (
        first_line(state.stderr)
        or first_line(state.stdout)
        or first_line(connected.stdout)
        or "no answer"
    )
    return {"ok": False, "detail": f"{dev}: {reason}"}


def _online_ports(adb_path: str, runner: Runner | None) -> set[int]:
    try:
        done = run_adb(adb_path, ["devices"], runner=runner)
    except (OSError, subprocess.SubprocessError):
        return set()
    if done.returncode != 0:
        return set()
    return parse_devices(decode(done.stdout))


def _int_or_none(value: str | None) -> int | None:
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _read_json(path: Path) -> dict:
    """A JSON object from disk, or {} when it is missing, unreadable or not an object."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _dig(data: dict, *keys: str):
    """data[k1][k2]... or None as soon as a level is missing or not a dict."""
    for key in keys:
        if not isinstance(data, dict):
            return None
        data = data.get(key)
    return data


def _mumu_resolution(value) -> tuple[int | None, int | None, int | None]:
    """MuMu's "1600.000000:900.000000:240.000000" (width:height:dpi) as three ints."""
    parts = str(value or "").split(":")
    if len(parts) != 3:
        return None, None, None
    out = []
    for part in parts:
        try:
            out.append(int(float(part)))
        except ValueError:
            out.append(None)
    return out[0], out[1], out[2]
