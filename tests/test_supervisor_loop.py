"""The supervisor tick against a temp home with fake process plumbing: launches one
worker per tick with the settings env, stops gracefully then kills after 110 s, honours
boot grace and offline backoff, and exposes start / stop / stop-now / restart / retry."""

from __future__ import annotations

import json
import sys
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from brawlfarm import settings as S
from brawlfarm.api.alerts import AlertStore
from brawlfarm.core import config, scheduler, status
from brawlfarm.supervisor import Health, InstanceState, Supervisor
from brawlfarm.supervisor import loop as L
from brawlfarm.supervisor.state import RECYCLE_FAILED_REASON, InstanceView

T0 = datetime(2026, 9, 10, 12, 0, 0)


@dataclass
class FakeProc:
    pid: int
    exited: bool = False

    def poll(self):
        return 0 if self.exited else None


@dataclass
class World:
    now: datetime = T0
    online: dict[int, bool] = field(default_factory=dict)
    alive: set[int] = field(default_factory=set)
    refuse: set[int] = field(default_factory=set)
    kill_attempts: list[int] = field(default_factory=list)
    launches: list[tuple[list[str], dict[str, str], str]] = field(default_factory=list)
    kills: list[int] = field(default_factory=list)
    procs: list[FakeProc] = field(default_factory=list)
    refreshes: int = 0
    pings: int = 0
    next_pid: int = 100
    probe_delay_s: float = 0.0
    players: dict[str, int] = field(default_factory=dict)  # instance -> HD-Player PID
    player_gb: float = 1.0
    commit_gb: float = 100.0
    close_sticks: bool = False  # the close is delivered and HD-Player stays anyway
    close_ok: bool = True
    open_ok: bool = True
    booted: bool = True
    closes: list[tuple[int, float]] = field(default_factory=list)
    opens: list[tuple[str, str]] = field(default_factory=list)
    boot_checks: list[int] = field(default_factory=list)

    def clock(self):
        return self.now

    def probe(self, adb_path, port, timeout_s=15.0):
        if self.probe_delay_s:  # widen the real probe's subprocess window for race tests
            time.sleep(self.probe_delay_s)
        return self.online.get(port, True)

    def launcher(self, args, env, log_dir, name, module=None):
        self.launches.append((list(args), dict(env), name))
        proc = FakeProc(self.next_pid)
        self.next_pid += 1
        self.alive.add(proc.pid)
        self.procs.append(proc)
        return proc

    def is_alive(self, pid):
        return pid in self.alive

    def kill(self, pid, log=print):
        self.kill_attempts.append(pid)
        if pid in self.refuse:  # e.g. AccessDenied: the process stays alive
            return False
        if pid in self.alive:
            self.alive.discard(pid)
            self.kills.append(pid)
            return True
        return False

    def refresh(self, now=None):
        self.refreshes += 1
        return 0

    def ping(self) -> bool:
        self.pings += 1
        return True

    def find_player(self, instance):
        return self.players.get(instance)

    def private_gb(self, pid):
        return self.player_gb

    def commit_free_gb(self):
        return self.commit_gb

    def close_player(self, pid, grace_s, log=print):
        self.closes.append((pid, grace_s))
        if self.close_ok and not self.close_sticks:
            self.players = {n: p for n, p in self.players.items() if p != pid}
        return self.close_ok

    def open_player(self, path, instance, log=print):
        self.opens.append((path, instance))
        if not self.open_ok:
            return None
        self.players[instance] = 9000 + len(self.opens)
        return self.players[instance]

    def boot_done(self, adb_path, port):
        self.boot_checks.append(port)
        return self.booted


_PORTS = {"Pie64": 5555, "Rome64": 5565}
_TAGS = {"Pie64": "#2P0YLQ9", "Rome64": ""}


def _settings(names=("Pie64", "Rome64")) -> S.AppSettings:
    s = S.AppSettings(
        instances=[
            S.InstanceSettings(name=n, adb_port=_PORTS[n], player_tag=_TAGS[n]) for n in names
        ]
    )
    s.connection.brawl_api_token = "tok"  # the events refresh only runs with a token
    return s


def make_sup(tmp_path: Path, world: World, names=("Pie64", "Rome64")) -> Supervisor:
    s = _settings(names)
    S.save(s, tmp_path)
    sup = Supervisor(
        s,
        tmp_path,
        clock=world.clock,
        probe=world.probe,
        launcher=world.launcher,
        alive=world.is_alive,
        killer=world.kill,
        sleep=lambda _s: None,
        events_refresh=world.refresh,
        pinger=world.ping,
        find_player=world.find_player,
        private_gb=world.private_gb,
        commit_free_gb=world.commit_free_gb,
        close_player=world.close_player,
        open_player=world.open_player,
        boot_done=world.boot_done,
    )
    # Schedule off = legacy always-run, so tests control "desired" through overrides.
    scheduler.set_enabled(list(names), False)
    return sup


@pytest.fixture()
def world() -> World:
    return World()


@pytest.fixture()
def sup(tmp_path: Path, world: World) -> Supervisor:
    return make_sup(tmp_path, world)


def _heartbeat(tmp_path: Path, name: str, pid: int, now: datetime, age_s: float = 5, **fields):
    d = S.instance_dir(tmp_path, name)
    d.mkdir(parents=True, exist_ok=True)
    ts = (now - timedelta(seconds=age_s)).strftime("%Y-%m-%dT%H:%M:%S")
    status.write_status(d, {"pid": pid, "phase": "playing", "games_played": 3, **fields})
    # write_status stamps "now"; rewrite ts to the age we want
    p = d / "status.json"
    data = json.loads(p.read_text(encoding="utf-8"))
    data["ts"] = ts
    p.write_text(json.dumps(data), encoding="utf-8")


def _view(views, name):
    return next(v for v in views if v.name == name)


def test_init_points_the_core_at_home(sup: Supervisor, tmp_path: Path) -> None:
    from brawlfarm.core import config

    assert config.HOME_DIR == tmp_path.resolve()
    assert set(config.INSTANCES) == {"Pie64", "Rome64"}
    assert config.INSTANCES["Pie64"]["data"] == "instances/Pie64"


def test_first_tick_launches_one_worker_and_defers_the_rest(sup, world, tmp_path) -> None:
    views = sup.tick()
    assert len(world.launches) == 1
    args, env, name = world.launches[0]
    assert name == "Pie64"
    assert args == ["--select-brawler", "--dnd"]
    assert env["BRAWL_ADB_PORT"] == "5555"
    assert env["BRAWL_DATA_DIR"] == "instances/Pie64"
    assert env["BRAWLFARM_HOME"] == str(tmp_path.resolve())
    assert "SystemRoot" in env or "PATH" in env  # inherits the parent environment
    assert _view(views, "Pie64").state == InstanceState.STARTING
    assert _view(views, "Rome64").state == InstanceState.STARTING
    assert _view(views, "Rome64").note == "Waiting for its turn to start"
    assert world.refreshes == 1
    world.now += timedelta(seconds=60)
    sup.tick()
    assert [n for _, _, n in world.launches] == ["Pie64", "Rome64"]


def test_boot_grace_prevents_double_launch(sup, world) -> None:
    sup.tick()
    world.now += timedelta(seconds=60)
    sup.tick()
    world.now += timedelta(seconds=60)  # 120 s after Pie64's launch, still no heartbeat
    views = sup.tick()
    assert [n for _, _, n in world.launches] == ["Pie64", "Rome64"]
    assert _view(views, "Pie64").state == InstanceState.STARTING
    world.now += timedelta(seconds=120)  # 240 s: grace over, still dead -> relaunch
    sup.tick()
    assert [n for _, _, n in world.launches] == ["Pie64", "Rome64", "Pie64"]


def test_healthy_worker_is_farming_and_left_alone(sup, world, tmp_path) -> None:
    world.alive.add(4242)
    _heartbeat(tmp_path, "Pie64", 4242, world.now, farm_brawler="Shelly")
    views = sup.tick()
    v = _view(views, "Pie64")
    assert v.state == InstanceState.FARMING
    assert v.health == Health.HEALTHY
    assert v.pid == 4242
    assert v.games_played == 3
    assert v.farm_brawler == "Shelly"
    assert [n for _, _, n in world.launches] == ["Rome64"]


def test_stale_worker_is_killed_then_relaunched(sup, world, tmp_path) -> None:
    world.alive.add(4242)
    _heartbeat(tmp_path, "Pie64", 4242, world.now, age_s=500)
    sup.tick()
    assert world.kills == [4242]
    assert [n for _, _, n in world.launches] == ["Pie64"]


def test_failed_kill_never_double_launches(sup, world, tmp_path) -> None:
    world.alive.add(4242)
    world.refuse.add(4242)  # the killer reports failure and the process stays alive
    _heartbeat(tmp_path, "Pie64", 4242, world.now, age_s=500)
    views = sup.tick()
    assert world.kill_attempts == [4242]
    assert [n for _, _, n in world.launches] == ["Rome64"]  # Pie64 was NOT relaunched
    v = _view(views, "Pie64")
    assert v.pid == 4242
    assert "could not be stopped" in v.note


def test_malformed_pid_does_not_strand_the_fleet(sup, world, tmp_path) -> None:
    d = S.instance_dir(tmp_path, "Pie64")
    d.mkdir(parents=True, exist_ok=True)
    (d / "status.json").write_text('{"ts": "2026-09-10T11:59:55", "pid": "n/a"}', encoding="utf-8")
    views = sup.tick()
    assert _view(views, "Pie64").pid is None
    assert [n for _, _, n in world.launches] == ["Pie64"]  # treated as dead and launched
    assert _view(views, "Rome64").state == InstanceState.STARTING  # Rome64 still processed


def test_hung_worker_is_killed_before_relaunch(tmp_path, world) -> None:
    sup = make_sup(tmp_path, world, ("Pie64",))
    sup.tick()  # launches a worker that never writes status.json
    first = world.procs[0]
    world.now += timedelta(seconds=240)  # boot grace over, still no heartbeat, still running
    views = sup.tick()
    assert world.kills == [first.pid]
    assert [n for _, _, n in world.launches] == ["Pie64", "Pie64"]
    assert _view(views, "Pie64").state == InstanceState.STARTING


def test_graceful_stop_then_kill_after_escalation(sup, world, tmp_path) -> None:
    world.alive.add(4242)
    _heartbeat(tmp_path, "Pie64", 4242, world.now)
    sup.stop("Pie64")
    flag = S.instance_dir(tmp_path, "Pie64") / "stop.flag"
    assert flag.exists()
    views = sup.tick()
    v = _view(views, "Pie64")
    assert v.state == InstanceState.STOPPING
    assert v.until == world.now + timedelta(seconds=110)
    assert world.kills == []
    world.now += timedelta(seconds=60)
    _heartbeat(tmp_path, "Pie64", 4242, world.now)
    sup.tick()
    assert world.kills == []
    world.now += timedelta(seconds=60)
    _heartbeat(tmp_path, "Pie64", 4242, world.now)
    views = sup.tick()
    assert world.kills == [4242]
    assert _view(views, "Pie64").state == InstanceState.STOPPED  # killed this tick
    assert _view(views, "Pie64").pid is None
    world.now += timedelta(seconds=60)
    views = sup.tick()
    assert _view(views, "Pie64").state == InstanceState.STOPPED
    assert [n for _, _, n in world.launches] == ["Rome64"]  # never relaunched while stopped


def test_undo_stop_is_start(sup, world, tmp_path) -> None:
    world.alive.add(4242)
    _heartbeat(tmp_path, "Pie64", 4242, world.now)
    sup.stop("Pie64")
    sup.start("Pie64")
    assert not (S.instance_dir(tmp_path, "Pie64") / "stop.flag").exists()
    views = sup.tick()
    assert _view(views, "Pie64").state == InstanceState.FARMING
    assert world.kills == []


def test_stop_now_only_while_pending(sup, world, tmp_path) -> None:
    world.alive.add(4242)
    _heartbeat(tmp_path, "Pie64", 4242, world.now)
    assert sup.stop_now("Pie64") is False
    assert world.kills == []
    sup.stop("Pie64")
    assert sup.stop_now("Pie64") is True
    assert world.kills == [4242]


def test_a_refused_stop_now_leaves_the_stop_pending(sup, world, tmp_path, monkeypatch) -> None:
    world.alive.add(4242)
    _heartbeat(tmp_path, "Pie64", 4242, world.now)
    sup.stop("Pie64")
    monkeypatch.setattr(sup, "_kill", lambda pid, log: False)
    assert sup.stop_now("Pie64") is False
    monkeypatch.undo()
    assert sup.stop_now("Pie64") is True  # still pending, so asking again works
    assert world.kills == [4242]


def test_restart_stops_then_relaunches(sup, world, tmp_path) -> None:
    world.alive.add(4242)
    _heartbeat(tmp_path, "Pie64", 4242, world.now)
    sup.tick()
    sup.restart("Pie64")
    flag = S.instance_dir(tmp_path, "Pie64") / "stop.flag"
    assert flag.exists()
    views = sup.tick()
    assert _view(views, "Pie64").state == InstanceState.STOPPING
    world.alive.discard(4242)  # the worker exited at the menu
    world.now += timedelta(seconds=60)
    views = sup.tick()
    assert [n for _, _, n in world.launches] == ["Rome64", "Pie64"]
    assert _view(views, "Pie64").state == InstanceState.STARTING


def test_offline_backoff_and_alert(tmp_path, world, monkeypatch) -> None:
    sup = make_sup(tmp_path, world, ("Pie64",))  # one instance, so nothing else launches
    alerts: list[tuple[str, dict]] = []
    monkeypatch.setattr(L.notify, "maybe_alert", lambda kind, fields: alerts.append((kind, fields)))
    world.online[5555] = False
    views = sup.tick()
    v = _view(views, "Pie64")
    assert v.state == InstanceState.OFFLINE
    assert v.until == world.now + timedelta(minutes=2)
    assert v.note == "BlueStacks window not found. Retrying in 2 min."
    assert world.launches == []
    world.now += timedelta(minutes=1)
    sup.tick()  # still inside the 2 min window: no probe, no launch
    assert world.launches == []
    world.now += timedelta(minutes=1)
    sup.tick()  # miss 2 -> 4 min
    world.now += timedelta(minutes=4)
    sup.tick()  # miss 3 -> 8 min, alert
    assert alerts == [("offline", {"instance": "Pie64", "misses": 3})]
    assert world.launches == []
    sup.retry_now("Pie64")
    world.online[5555] = True
    views = sup.tick()
    assert [n for _, _, n in world.launches] == ["Pie64"]
    assert _view(views, "Pie64").state == InstanceState.STARTING


# behavior.open_emulator: the supervisor opens a closed emulator after an adb probe miss


@dataclass
class FakeMuMu:
    """mumu-cli stand-ins: info answers from ``started`` by index, control only records."""

    started: dict[int, bool | None] = field(default_factory=dict)
    infos: list[int] = field(default_factory=list)
    launches: list[tuple[str, int]] = field(default_factory=list)

    def running(self, cli, index):
        self.infos.append(index)
        return self.started.get(index, False)

    def open(self, cli, index, log=print):
        self.launches.append((str(cli), index))
        return 777


def _mumu_install(root: Path, vms: dict[int, int], cli: bool = True) -> Path:
    """A MuMu install folder: mumu-cli.exe (an empty file) and one vms folder per index."""
    for index, port in vms.items():
        configs = root / "vms" / f"MuMuPlayerGlobal-15.0-{index}" / "configs"
        configs.mkdir(parents=True)
        vm = {"vm": {"nat": {"port_forward": {"adb": {"host_port": str(port)}}}}}
        (configs / "vm_config.json").write_text(json.dumps(vm), encoding="utf-8")
    if cli:
        (root / "nx_main").mkdir(parents=True)
        (root / "nx_main" / "mumu-cli.exe").write_bytes(b"")
    return root


def make_open_sup(
    tmp_path: Path,
    world: World,
    *,
    name: str = "Rome64",
    port: int = 5565,
    kind: str = "bluestacks",
    on: bool = True,
    mumu: FakeMuMu | None = None,
    mumu_root: Path | None = None,
) -> Supervisor:
    """One instance, so nothing else launches, with open_emulator set and fake MuMu
    plumbing; never a real emulator or mumu-cli."""
    s = S.AppSettings(instances=[S.InstanceSettings(name=name, adb_port=port, emulator=kind)])
    s.behavior.open_emulator = on
    S.save(s, tmp_path)
    mumu = mumu or FakeMuMu()
    sup = Supervisor(
        s,
        tmp_path,
        clock=world.clock,
        probe=world.probe,
        launcher=world.launcher,
        alive=world.is_alive,
        killer=world.kill,
        sleep=lambda _s: None,
        events_refresh=world.refresh,
        pinger=world.ping,
        find_player=world.find_player,
        private_gb=world.private_gb,
        commit_free_gb=world.commit_free_gb,
        close_player=world.close_player,
        open_player=world.open_player,
        boot_done=world.boot_done,
        mumu_root=lambda: mumu_root,
        mumu_running=mumu.running,
        open_mumu=mumu.open,
    )
    scheduler.set_enabled([name], False)
    return sup


def test_open_emulator_off_opens_nothing(tmp_path, world) -> None:
    sup = make_open_sup(tmp_path, world, on=False)
    world.online[5565] = False
    v = _view(sup.tick(), "Rome64")
    assert world.opens == []
    assert v.note == "BlueStacks window not found. Retrying in 2 min."


def test_open_emulator_opens_a_closed_bluestacks_once_per_window(tmp_path, world) -> None:
    sup = make_open_sup(tmp_path, world)
    world.online[5565] = False
    v = _view(sup.tick(), "Rome64")  # miss 1: opened, retry in 2 min
    assert world.opens == [(S.DEFAULT_EMULATOR_PATH, "Rome64")]
    assert v.state == InstanceState.OFFLINE
    assert v.note == "Opening BlueStacks; waiting for it to boot"
    world.players.clear()  # it never came up
    world.now += timedelta(minutes=1)
    v = _view(sup.tick(), "Rome64")  # inside the backoff: no probe, the note stays
    assert v.note == "Opening BlueStacks; waiting for it to boot"
    world.now += timedelta(minutes=1)
    v = _view(sup.tick(), "Rome64")  # miss 2 at 120 s: inside OPEN_RETRY_S, not again
    world.now += timedelta(minutes=4)
    v = _view(sup.tick(), "Rome64")  # miss 3 at 360 s
    assert len(world.opens) == 1
    assert v.note == "Opening BlueStacks; waiting for it to boot"
    world.now += timedelta(minutes=8)
    v = _view(sup.tick(), "Rome64")  # miss 4 at 840 s: past OPEN_RETRY_S, opened again
    assert len(world.opens) == 2
    assert v.note == "Opening BlueStacks; waiting for it to boot"
    assert world.launches == []


def test_open_emulator_leaves_a_running_bluestacks_alone(tmp_path, world) -> None:
    sup = make_open_sup(tmp_path, world)
    world.online[5565] = False
    world.players["Rome64"] = 4321  # HD-Player is up, adb is not yet
    v = _view(sup.tick(), "Rome64")
    assert world.opens == []
    assert v.note == "BlueStacks window not found. Retrying in 2 min."


def test_open_emulator_shows_the_offline_note_when_the_open_fails(tmp_path, world) -> None:
    sup = make_open_sup(tmp_path, world)
    world.online[5565] = False
    world.open_ok = False
    v = _view(sup.tick(), "Rome64")
    assert len(world.opens) == 1
    assert v.note == "BlueStacks window not found. Retrying in 2 min."
    world.now += timedelta(minutes=2)
    sup.tick()  # a failed open is rate limited too
    assert len(world.opens) == 1


def test_open_emulator_opens_nothing_when_stop_is_wanted(tmp_path, world) -> None:
    sup = make_open_sup(tmp_path, world)
    world.online[5565] = False
    sup.stop("Rome64")
    v = _view(sup.tick(), "Rome64")
    assert world.opens == []
    assert v.state == InstanceState.STOPPED


def test_open_emulator_finds_a_renamed_mumu_instance_by_port(tmp_path, world) -> None:
    root = _mumu_install(tmp_path / "MuMuPlayer", {0: 16384, 2: 16448})
    mumu = FakeMuMu()
    sup = make_open_sup(
        tmp_path, world, name="Farm1", port=16448, kind="mumu", mumu=mumu, mumu_root=root
    )
    world.online[16448] = False
    v = _view(sup.tick(), "Farm1")
    assert mumu.infos == [2]
    assert mumu.launches == [(str(root / "nx_main" / "mumu-cli.exe"), 2)]
    assert world.opens == []  # never HD-Player for a MuMu instance
    assert v.note == "Opening MuMu; waiting for it to boot"


def test_open_emulator_leaves_a_running_mumu_alone(tmp_path, world) -> None:
    root = _mumu_install(tmp_path / "MuMuPlayer", {1: 16416})
    mumu = FakeMuMu(started={1: True})
    sup = make_open_sup(
        tmp_path, world, name="MuMu1", port=16416, kind="mumu", mumu=mumu, mumu_root=root
    )
    world.online[16416] = False
    v = _view(sup.tick(), "MuMu1")
    assert mumu.infos == [1]
    assert mumu.launches == []
    assert v.note == "MuMu not reachable. Retrying in 2 min."


def test_open_emulator_without_mumu_cli_warns_once(tmp_path, world, caplog) -> None:
    root = _mumu_install(tmp_path / "MuMuPlayer", {1: 16416}, cli=False)
    mumu = FakeMuMu()
    sup = make_open_sup(
        tmp_path, world, name="MuMu1", port=16416, kind="mumu", mumu=mumu, mumu_root=root
    )
    world.online[16416] = False
    with caplog.at_level("WARNING", logger="brawlfarm.supervisor"):
        v = _view(sup.tick(), "MuMu1")
        world.now += timedelta(minutes=2)
        sup.tick()
        world.now += timedelta(minutes=4)
        sup.tick()
    assert mumu.infos == mumu.launches == []
    assert v.note == "MuMu not reachable. Retrying in 2 min."
    assert sum("mumu-cli.exe not found" in r.getMessage() for r in caplog.records) == 1


def test_open_emulator_survives_a_mumu_helper_that_raises(tmp_path, world) -> None:
    root = _mumu_install(tmp_path / "MuMuPlayer", {1: 16416})
    mumu = FakeMuMu()

    def broken(cli, index):
        raise RuntimeError("boom")

    mumu.running = broken
    sup = make_open_sup(
        tmp_path, world, name="MuMu1", port=16416, kind="mumu", mumu=mumu, mumu_root=root
    )
    world.online[16416] = False
    v = _view(sup.tick(), "MuMu1")
    assert v.state == InstanceState.OFFLINE
    assert v.note == "MuMu not reachable. Retrying in 2 min."


def test_offline_note_names_the_emulator() -> None:
    retry = T0 + timedelta(minutes=4)
    assert L._offline_note(retry, T0) == "BlueStacks window not found. Retrying in 4 min."
    assert L._offline_note(retry, T0, "mumu") == "MuMu not reachable. Retrying in 4 min."


def test_events_refresh_only_with_a_token(tmp_path, world) -> None:
    sup = make_sup(tmp_path, world, ("Pie64",))
    sup.settings.connection.brawl_api_token = ""
    sup.apply_settings(sup.settings)
    sup.tick()
    assert world.refreshes == 0


def test_scheduled_break_and_run_for_hours(sup, world, tmp_path) -> None:
    scheduler.write_override("Pie64", "stop", world.now + timedelta(hours=2))
    views = sup.tick()
    assert _view(views, "Pie64").state == InstanceState.STOPPED
    scheduler.set_enabled(["Pie64"], True)  # caps come from the scheduler, so turn it on
    sup.start("Pie64", hours=1.5)
    views = sup.tick()
    assert _view(views, "Pie64").state == InstanceState.STARTING
    assert world.launches[-1][0] == ["--select-brawler", "--dnd", "--max-minutes", "90"]


def test_state_change_callbacks(sup, world, tmp_path) -> None:
    seen: list[tuple[str, str]] = []
    sup.subscribe(lambda v: seen.append((v.name, v.state)))
    sup.tick()
    world.now += timedelta(seconds=60)
    sup.tick()
    assert seen == [("Pie64", "starting"), ("Rome64", "starting")]
    world.alive.add(7)
    _heartbeat(tmp_path, "Pie64", 7, world.now)
    sup.tick()
    assert seen[-1] == ("Pie64", "farming")


def test_desired_stop_from_scheduler_writes_flag_without_user_action(sup, world, tmp_path) -> None:
    world.alive.add(4242)
    _heartbeat(tmp_path, "Pie64", 4242, world.now)
    scheduler.write_override("Pie64", "stop", world.now + timedelta(hours=1))
    views = sup.tick()
    assert (S.instance_dir(tmp_path, "Pie64") / "stop.flag").exists()
    assert _view(views, "Pie64").state == InstanceState.STOPPING


@pytest.mark.asyncio
async def test_run_forever_ticks_and_shuts_down(sup, world) -> None:
    import asyncio

    sup.interval_s = 0.05
    task = asyncio.create_task(sup.run_forever())
    for _ in range(1000):  # two ticks with no poke: the interval alone brings the next one
        if world.pings >= 2:
            break
        await asyncio.sleep(0.01)
    sup.poke()
    await asyncio.sleep(0.05)
    sup.request_shutdown()
    await asyncio.wait_for(task, 10)
    assert world.pings >= 2 and world.launches


@pytest.mark.asyncio
async def test_the_loop_rotates_logs_a_minute_in_and_then_daily(sup, world, tmp_path) -> None:
    import asyncio

    calls: list[tuple] = []
    sup._rotate = lambda *args: calls.append((*args, threading.current_thread().name))

    async def ticks(n: int) -> None:
        goal = world.pings + n
        for _ in range(3000):
            if world.pings >= goal:
                return
            await asyncio.sleep(0.01)
        raise AssertionError("the loop stopped ticking")

    sup.interval_s = 0.01
    task = asyncio.create_task(sup.run_forever())
    await ticks(3)
    assert calls == []  # not during the start
    world.now += timedelta(seconds=61)
    first = world.now
    await ticks(3)
    dirs = {"Pie64": "instances/Pie64", "Rome64": "instances/Rome64"}
    assert calls == [(first, tmp_path.resolve(), dirs, "log-rotation")]
    world.now += timedelta(hours=23)
    await ticks(3)
    assert len(calls) == 1
    world.now += timedelta(hours=1)
    await ticks(3)
    assert len(calls) == 2
    sup.request_shutdown()
    await asyncio.wait_for(task, 10)


@pytest.mark.asyncio
async def test_a_stuck_rotation_holds_nothing_up_and_is_not_doubled(sup, world) -> None:
    import asyncio

    release, started = threading.Event(), []

    def stuck(*_args) -> None:
        started.append(1)
        release.wait(60)

    sup._rotate = stuck
    sup.interval_s = 0.01
    task = asyncio.create_task(sup.run_forever())
    try:
        for _ in range(3000):
            world.now += timedelta(days=1)
            if started and world.pings >= 10:
                break
            await asyncio.sleep(0.01)
        assert world.pings >= 10 and started == [1]
    finally:
        release.set()
        sup.request_shutdown()
        await asyncio.wait_for(task, 10)


def test_a_rotation_that_cannot_start_is_logged_and_swallowed(sup, monkeypatch, caplog) -> None:
    class NoThread:
        def __init__(self, *a, **k) -> None:
            raise RuntimeError("can't start new thread")

    monkeypatch.setattr(L.threading, "Thread", NoThread)
    sup._rotate_at = T0
    sup._maybe_rotate_logs()
    assert "log rotation could not start" in caplog.text


def test_a_single_tick_never_rotates(sup, world) -> None:
    calls = []
    sup._rotate = lambda *args: calls.append(args)
    world.now += timedelta(days=30)
    sup.tick()
    assert calls == []


def test_every_completed_tick_pings_healthchecks(sup, world) -> None:
    sup.tick()
    sup.tick()
    assert world.pings == 2


def test_offline_alert_also_reaches_the_panel(tmp_path, world, monkeypatch) -> None:
    sup = make_sup(tmp_path, world, ("Pie64",))
    monkeypatch.setattr(L.notify, "maybe_alert", lambda kind, fields: None)
    seen: list[tuple[str, str, dict]] = []
    sup.subscribe_alerts(lambda name, kind, fields: seen.append((name, kind, fields)))
    world.online[5555] = False
    sup.tick()  # miss 1 -> retry in 2 min
    world.now += timedelta(minutes=2)
    sup.tick()  # miss 2 -> retry in 4 min
    world.now += timedelta(minutes=4)
    sup.tick()  # miss 3 -> alert
    assert seen == [("Pie64", "offline", {"misses": 3})]


def test_two_ticks_at_once_launch_only_one_worker(tmp_path: Path, world: World) -> None:
    """The API's startup tick and the supervisor loop's first tick land in two worker
    threads at the same instant (brawlfarm/api/app.py's lifespan and _serve's task). Two
    ticks running together would each read "nothing is running" from status.json, both
    pass the launch guard and start a second worker for the same instance, which is the
    one-worker-per-instance rail. tick() serialises instead."""
    world.probe_delay_s = 0.05  # the real probe shells out to adb; that is the window
    sup = make_sup(tmp_path, world, ("Pie64",))
    ready = threading.Barrier(2)
    failures: list[Exception] = []

    def ticker() -> None:
        try:
            ready.wait(timeout=5)
            sup.tick()
        except Exception as exc:  # a thread that dies would otherwise just print and pass
            failures.append(exc)

    previous_interval = sys.getswitchinterval()
    sys.setswitchinterval(1e-6)
    try:
        threads = [threading.Thread(target=ticker) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
    finally:
        sys.setswitchinterval(previous_interval)

    assert failures == []
    assert all(not t.is_alive() for t in threads)  # both ticks finished
    assert len(world.launches) == 1
    assert len(world.alive) == 1


def test_clearing_the_token_clears_the_applied_one(tmp_path, world, monkeypatch) -> None:
    monkeypatch.delenv("BRAWL_API_TOKEN", raising=False)
    sup = make_sup(tmp_path, world, ("Pie64",))
    assert config.API_TOKEN == "tok"  # _settings() sets one, and __init__ applied it

    sup.settings.connection.brawl_api_token = ""
    sup.apply_settings(sup.settings)
    # Blank means blank. Before this, the last non-blank token stuck for the life of the
    # process, so clearing it in Settings changed nothing until a restart.
    assert config.API_TOKEN == ""

    monkeypatch.setenv("BRAWL_API_TOKEN", "from-the-environment")
    sup.apply_settings(sup.settings)
    # The environment override the spec promises is still the fallback, not the leftover.
    assert config.API_TOKEN == "from-the-environment"


def test_observe_override_launches_the_worker_with_observe(sup, world, tmp_path) -> None:
    sup.observe("Pie64", True)
    assert (scheduler.read_override("Pie64") or {})["mode"] == "observe"
    world.now += timedelta(seconds=L.BOOT_GRACE_S + 20)
    sup.tick()
    args = [a for a, _env, n in world.launches if n == "Pie64"][-1]
    assert args == ["--observe"]
    assert "--select-brawler" not in args and "--dnd" not in args


def test_observe_does_not_read_as_a_scheduled_break(sup, world, tmp_path) -> None:
    sup.observe("Pie64", True)
    views = sup.tick()
    view = _view(views, "Pie64")
    assert view.desired == "observe"
    assert view.state == InstanceState.STARTING


def test_observe_off_is_the_ordinary_stop(sup, world, tmp_path) -> None:
    sup.observe("Pie64", True)
    sup.observe("Pie64", False)
    assert (scheduler.read_override("Pie64") or {})["mode"] == "stop"
    assert (S.instance_dir(tmp_path, "Pie64") / "stop.flag").exists()


def test_observe_stops_a_live_farm_worker_before_relaunching_it(sup, world, tmp_path) -> None:
    world.alive.add(4242)
    _heartbeat(tmp_path, "Pie64", 4242, world.now)  # no "mode" field = a farm worker
    sup.observe("Pie64", True)
    views = sup.tick()
    # The farm worker taps, so it is stopped rather than left running under an observe
    # override; the relaunch is the next tick's job.
    assert (S.instance_dir(tmp_path, "Pie64") / "stop.flag").exists()
    assert _view(views, "Pie64").state == InstanceState.STOPPING
    assert world.kills == []
    world.alive.discard(4242)  # the worker exited at the menu
    world.now += timedelta(seconds=60)
    sup.tick()
    assert [a for a, _env, n in world.launches if n == "Pie64"][-1] == ["--observe"]


def test_a_live_observer_stops_when_observe_is_cleared(sup, world, tmp_path) -> None:
    world.alive.add(4242)
    _heartbeat(tmp_path, "Pie64", 4242, world.now, mode="observe")
    # No override and the schedule off means desired run, and an observer has no session
    # cap of its own, so the tick has to stop it.
    views = sup.tick()
    assert (S.instance_dir(tmp_path, "Pie64") / "stop.flag").exists()
    assert _view(views, "Pie64").state == InstanceState.STOPPING


# --- the emulator guard: restart a leaking HD-Player, one step per tick -----------------

PLAYER = 777
WORKER = 4242


def _guarded(
    tmp_path: Path, world: World, recycle_gb: float = 40.0, floor_gb: float = 0.0
) -> Supervisor:
    """One farming instance with a live worker and a live HD-Player, limits applied."""
    sup = make_sup(tmp_path, world, ("Pie64",))
    sup.settings.behavior.emulator_recycle_gb = recycle_gb
    sup.settings.behavior.commit_floor_gb = floor_gb
    sup.apply_settings(sup.settings)
    world.alive.add(WORKER)
    world.players["Pie64"] = PLAYER
    _heartbeat(tmp_path, "Pie64", WORKER, world.now)
    return sup


def _next(sup: Supervisor, world: World, seconds: float = 60) -> InstanceView:
    world.now += timedelta(seconds=seconds)
    return _view(sup.tick(), "Pie64")


def _to_booting(sup: Supervisor, world: World) -> None:
    """Trigger, the worker exits, close, confirm gone: the next tick opens HD-Player."""
    world.player_gb = 41.0
    sup.tick()
    world.alive.discard(WORKER)
    _next(sup, world)
    _next(sup, world)


def _capture_alerts(sup: Supervisor, monkeypatch) -> tuple[list, list]:
    pushed: list = []
    panel: list = []
    monkeypatch.setattr(L.notify, "maybe_alert", lambda kind, fields: pushed.append((kind, fields)))
    sup.subscribe_alerts(lambda name, kind, fields: panel.append((name, kind, fields)))
    return pushed, panel


def _schedule_files(tmp_path: Path) -> dict[Path, dict]:
    """Both files as data, less the stamp the scheduler's own tick moves every minute."""
    out = {}
    for f in tmp_path.rglob("*.json"):
        if f.name in ("schedule.json", "override.json"):
            data = json.loads(f.read_text(encoding="utf-8"))
            for section in data.values():
                if isinstance(section, dict):
                    section.pop("updated_at", None)
            out[f] = data
    return out


def test_guard_is_off_by_default(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world, recycle_gb=0.0, floor_gb=0.0)
    world.player_gb = 500.0
    world.commit_gb = 0.1
    view = _view(sup.tick(), "Pie64")
    assert view.state == InstanceState.FARMING
    assert view.desired_reason == "disabled"  # the schedule's own reason, nothing of ours
    assert not (S.instance_dir(tmp_path, "Pie64") / "stop.flag").exists()
    assert world.closes == []


def test_guard_needs_a_player_to_restart(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    world.players.clear()
    assert _view(sup.tick(), "Pie64").state == InstanceState.FARMING
    assert not (S.instance_dir(tmp_path, "Pie64") / "stop.flag").exists()


def test_guard_never_acts_on_a_mumu_instance(tmp_path, world) -> None:
    """Even with an HD-Player of the same name over the limit: MuMu has no HD-Player."""
    sup = _guarded(tmp_path, world)
    sup.settings.instances[0].emulator = "mumu"
    sup.apply_settings(sup.settings)
    world.player_gb = 41.0
    assert _view(sup.tick(), "Pie64").state == InstanceState.FARMING
    assert not (S.instance_dir(tmp_path, "Pie64") / "stop.flag").exists()
    assert world.closes == []


def test_guard_ignores_a_failed_commit_read(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world, recycle_gb=0.0, floor_gb=12.0)
    world.player_gb = 41.0
    world.commit_gb = float("inf")  # what commit_free_gb answers when the read fails
    assert _view(sup.tick(), "Pie64").state == InstanceState.FARMING


def test_memory_trigger_runs_the_full_restart_and_launches_once(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    sup.tick()  # the scheduler's own first tick writes schedule.json
    before = _schedule_files(tmp_path)
    assert before
    world.player_gb = 40.0  # at the limit counts

    view = _view(sup.tick(), "Pie64")  # 1. stopping: the graceful path, the match finishes
    assert view.state == InstanceState.STOPPING
    assert view.desired_reason == "emulator_recycle"
    assert (S.instance_dir(tmp_path, "Pie64") / "stop.flag").exists()
    assert world.kills == [] and world.closes == []

    _heartbeat(tmp_path, "Pie64", WORKER, world.now)
    assert _next(sup, world).state == InstanceState.STOPPING  # still in its match
    assert world.closes == []

    world.alive.discard(WORKER)
    view = _next(sup, world)  # 2. closing
    assert view.state == InstanceState.SCHEDULED_BREAK
    assert view.desired_reason == "emulator_recycle"
    assert world.closes == [(PLAYER, 20.0)]
    assert world.opens == []

    view = _next(sup, world)  # gone is confirmed on a later tick, and that is the whole tick
    assert world.opens == []

    view = _next(sup, world)  # 3. booting: open, and no boot check on the same tick
    assert world.opens == [(sup.settings.behavior.emulator_path, "Pie64")]
    assert world.boot_checks == []

    world.booted = False
    view = _next(sup, world)
    assert world.boot_checks == [5555]
    assert view.state == InstanceState.SCHEDULED_BREAK

    world.booted = True
    _next(sup, world)  # 4. settling starts here
    assert world.boot_checks == [5555, 5555]
    view = _next(sup, world)
    assert view.desired_reason == "emulator_recycle"
    assert world.launches == []

    view = _next(sup, world)  # 120 s after boot: 5. the normal path launches
    assert [n for _, _, n in world.launches] == ["Pie64"]
    assert view.state == InstanceState.STARTING
    assert view.desired_reason == "disabled"  # the schedule's own reason, nothing of ours
    assert not (S.instance_dir(tmp_path, "Pie64") / "stop.flag").exists()

    _next(sup, world)
    assert len(world.launches) == 1
    assert len(world.closes) == 1
    assert _schedule_files(tmp_path) == before  # never the schedule, never the override
    assert scheduler.read_override("Pie64") is None


def test_stubborn_worker_is_killed_by_the_existing_escalation(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    sup.tick()
    _heartbeat(tmp_path, "Pie64", WORKER, world.now)
    _next(sup, world, L.RECYCLE_STOP_GRACE_S)
    assert world.kills == [WORKER]
    assert world.closes == []  # the kill was this tick's step
    _next(sup, world)
    assert world.closes == [(PLAYER, 20.0)]


def test_a_restart_waits_out_the_match_before_the_kill(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    asked = world.now
    deadline = asked + timedelta(seconds=L.RECYCLE_STOP_GRACE_S)
    assert _view(sup.tick(), "Pie64").until == deadline

    _heartbeat(tmp_path, "Pie64", WORKER, world.now + timedelta(seconds=111))
    view = _next(sup, world, 111)  # past STOP_ESCALATE_S, still in its match
    assert view.state == InstanceState.STOPPING
    assert view.until == deadline
    assert world.kills == []

    _heartbeat(tmp_path, "Pie64", WORKER, deadline - timedelta(seconds=1))
    assert _next(sup, world, L.RECYCLE_STOP_GRACE_S - 112).state == InstanceState.STOPPING
    assert world.kills == []

    _next(sup, world, 1)
    assert world.kills == [WORKER]
    assert world.closes == []


def _override_stop(sup: Supervisor, world: World) -> None:
    scheduler.write_override("Pie64", "stop", world.now + timedelta(days=1))


@pytest.mark.parametrize(
    "ask",
    [
        lambda sup, world: sup.stop("Pie64"),
        _override_stop,
        lambda sup, world: sup.restart("Pie64"),
        lambda sup, world: sup.observe("Pie64", True),  # wrong_kind: a farm worker has to go
    ],
    ids=["owner_stop", "desired_stop", "restart", "wrong_kind"],
)
def test_every_other_stop_keeps_the_ordinary_limit(tmp_path, world, ask) -> None:
    sup = _guarded(tmp_path, world)
    asked = world.now
    ask(sup, world)
    assert _view(sup.tick(), "Pie64").until == asked + timedelta(seconds=L.STOP_ESCALATE_S)

    world.now = asked + timedelta(seconds=L.STOP_ESCALATE_S - 1)
    _heartbeat(tmp_path, "Pie64", WORKER, world.now)
    sup.tick()
    assert world.kills == []

    _heartbeat(tmp_path, "Pie64", WORKER, world.now + timedelta(seconds=1))
    _next(sup, world, 1)
    assert world.kills == [WORKER]


def test_a_stop_during_stopping_keeps_the_original_ask_time(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    asked = world.now
    sup.tick()
    world.now += timedelta(seconds=60)
    sup.stop("Pie64")

    _heartbeat(tmp_path, "Pie64", WORKER, world.now + timedelta(seconds=49))
    view = _next(sup, world, 49)  # 109 s from the restart's ask, not from the press
    assert view.state == InstanceState.STOPPING
    assert view.desired_reason == "override_stop"
    assert view.until == asked + timedelta(seconds=L.STOP_ESCALATE_S)
    assert sup._recycling == {} and world.kills == []

    _next(sup, world, 1)
    assert world.kills == [WORKER]


def test_a_stop_past_the_ordinary_limit_kills_on_the_next_tick(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    sup.tick()
    world.now += timedelta(seconds=200)
    sup.stop("Pie64")
    _next(sup, world, 1)
    assert sup._recycling == {}
    assert world.kills == [WORKER]
    assert world.closes == []  # abandoned, so the emulator is left alone


def test_closed_emulator_is_not_an_offline_fault(tmp_path, world, monkeypatch) -> None:
    sup = _guarded(tmp_path, world)
    pushed, panel = _capture_alerts(sup, monkeypatch)
    _to_booting(sup, world)
    world.online[5555] = False  # adb cannot see a closed or booting emulator
    world.booted = False
    for _ in range(4):
        view = _next(sup, world)
        assert view.state == InstanceState.SCHEDULED_BREAK
        assert sup._backoff.until("Pie64", world.now) is None
    assert sup._backoff.misses("Pie64") == 0
    assert pushed == [] and panel == []


def test_commit_trigger_needs_hd_player_to_hold_the_memory(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world, recycle_gb=0.0, floor_gb=12.0)
    world.commit_gb = 11.9
    world.player_gb = L.MIN_RECYCLE_GB - 0.1  # something else holds the commit
    view = _view(sup.tick(), "Pie64")
    assert view.state == InstanceState.FARMING
    assert not (S.instance_dir(tmp_path, "Pie64") / "stop.flag").exists()

    world.player_gb = L.MIN_RECYCLE_GB
    _heartbeat(tmp_path, "Pie64", WORKER, world.now)
    assert _next(sup, world).desired_reason == "emulator_recycle"


def test_commit_at_the_floor_does_not_trigger(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world, recycle_gb=0.0, floor_gb=12.0)
    world.commit_gb = 12.0
    world.player_gb = 41.0
    assert _view(sup.tick(), "Pie64").state == InstanceState.FARMING


def test_no_second_restart_inside_thirty_minutes(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    started = world.now
    _to_booting(sup, world)
    for _ in range(5):
        _next(sup, world)
    assert len(world.launches) == 1

    # The leak is back at once and the new worker is up, but the window is from the start.
    world.alive.add(5000)
    world.now = started + timedelta(seconds=L.MIN_INTERVAL_S - 1)
    _heartbeat(tmp_path, "Pie64", 5000, world.now)
    assert _view(sup.tick(), "Pie64").state == InstanceState.FARMING

    world.now = started + timedelta(seconds=L.MIN_INTERVAL_S)
    _heartbeat(tmp_path, "Pie64", 5000, world.now)
    assert _view(sup.tick(), "Pie64").desired_reason == "emulator_recycle"


def test_boot_timeout_alerts_once_and_stays_stopped_until_start(
    tmp_path, world, monkeypatch
) -> None:
    sup = _guarded(tmp_path, world)
    pushed, panel = _capture_alerts(sup, monkeypatch)
    world.booted = False
    _to_booting(sup, world)
    _next(sup, world)  # open

    for _ in range(5):  # 300 s after the open: still waiting
        assert _next(sup, world).desired_reason == "emulator_recycle"
    assert pushed == []

    view = _next(sup, world)  # 360 s
    assert view.state == InstanceState.STOPPED
    assert view.desired_reason == "emulator_recycle_failed"
    assert view.pid is None
    assert view.note != ""
    assert len(pushed) == 1 and len(panel) == 1
    assert pushed[0][0] == "offline"
    assert panel[0][:2] == ("Pie64", "offline")

    world.booted = True  # no retry, even with the emulator up and adb answering
    checks = len(world.boot_checks)
    for _ in range(5):
        view = _next(sup, world)
        assert view.desired_reason == "emulator_recycle_failed"
    assert len(world.boot_checks) == checks
    assert len(world.opens) == 1 and world.launches == []
    assert len(pushed) == 1 and len(panel) == 1

    sup.start("Pie64")
    view = _next(sup, world)
    assert [n for _, _, n in world.launches] == ["Pie64"]
    assert view.desired_reason == "disabled"  # the schedule's own reason, nothing of ours


def test_failed_open_goes_straight_to_failed(tmp_path, world, monkeypatch) -> None:
    sup = _guarded(tmp_path, world)
    pushed, _panel = _capture_alerts(sup, monkeypatch)
    world.open_ok = False
    _to_booting(sup, world)
    view = _next(sup, world)
    assert view.desired_reason == "emulator_recycle_failed"
    assert len(pushed) == 1
    _next(sup, world)
    assert len(world.opens) == 1
    assert len(pushed) == 1


def test_close_never_confirmed_fails_after_three_ticks(tmp_path, world, monkeypatch) -> None:
    sup = _guarded(tmp_path, world)
    pushed, _panel = _capture_alerts(sup, monkeypatch)
    world.close_sticks = True
    world.player_gb = 41.0
    sup.tick()
    world.alive.discard(WORKER)
    _next(sup, world)  # the close
    assert _next(sup, world).desired_reason == "emulator_recycle"
    assert _next(sup, world).desired_reason == "emulator_recycle"
    assert _next(sup, world).desired_reason == "emulator_recycle_failed"
    assert len(pushed) == 1
    assert world.opens == []
    assert len(world.closes) == 1


def test_refused_close_fails_without_waiting(tmp_path, world, monkeypatch) -> None:
    sup = _guarded(tmp_path, world)
    pushed, _panel = _capture_alerts(sup, monkeypatch)
    world.close_ok = False
    world.player_gb = 41.0
    sup.tick()
    world.alive.discard(WORKER)
    assert _next(sup, world).desired_reason == "emulator_recycle_failed"
    assert len(pushed) == 1
    assert world.opens == []


def test_owner_stop_while_stopping_abandons_the_restart(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    sup.tick()
    sup.stop("Pie64")
    world.alive.discard(WORKER)
    for _ in range(8):
        view = _next(sup, world)
        assert view.state == InstanceState.STOPPED
        assert view.desired_reason == "override_stop"
    assert world.closes == [] and world.opens == [] and world.launches == []


def test_owner_stop_past_stopping_finishes_the_boot_then_stays_stopped(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    _to_booting(sup, world)
    sup.stop("Pie64")
    for _ in range(8):
        view = _next(sup, world)
        assert view.state == InstanceState.STOPPED
        assert view.desired_reason == "override_stop"
    assert len(world.opens) == 1  # not left closed halfway through
    assert world.launches == []

    sup.start("Pie64")
    _next(sup, world)
    assert [n for _, _, n in world.launches] == ["Pie64"]


def test_guard_settings_apply_through_apply_settings(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world, recycle_gb=0.0, floor_gb=0.0)
    world.player_gb = 41.0
    assert _view(sup.tick(), "Pie64").state == InstanceState.FARMING

    sup.settings.behavior.emulator_recycle_gb = 40.0
    sup.apply_settings(sup.settings)
    _heartbeat(tmp_path, "Pie64", WORKER, world.now)
    assert _next(sup, world).desired_reason == "emulator_recycle"


def test_guard_changes_nothing_while_desired_is_stop(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    sup.stop("Pie64")
    world.alive.discard(WORKER)
    for _ in range(3):
        assert _next(sup, world).desired_reason == "override_stop"
    assert world.closes == []


def test_guard_never_restarts_under_a_dead_worker(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    world.alive.discard(WORKER)
    view = _view(sup.tick(), "Pie64")
    assert view.desired_reason == "disabled"  # the schedule's own reason, nothing of ours
    assert [n for _, _, n in world.launches] == ["Pie64"]  # the ordinary relaunch
    assert world.closes == []


def test_guard_leaves_an_observer_alone(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    scheduler.write_override("Pie64", "observe", world.now + timedelta(days=1))
    _heartbeat(tmp_path, "Pie64", WORKER, world.now, mode="observe")
    assert _view(sup.tick(), "Pie64").state == InstanceState.FARMING
    assert world.closes == []


def test_restart_respects_the_one_launch_per_tick_rule(tmp_path, world) -> None:
    sup = make_sup(tmp_path, world)
    sup.settings.behavior.emulator_recycle_gb = 40.0
    sup.apply_settings(sup.settings)
    world.alive |= {1111, 2222}
    world.players["Rome64"] = PLAYER  # Pie64 has no player, so only Rome64 restarts
    world.player_gb = 41.0
    _heartbeat(tmp_path, "Pie64", 1111, world.now)
    _heartbeat(tmp_path, "Rome64", 2222, world.now)
    sup.tick()
    world.alive.discard(2222)
    for _ in range(5):  # close, confirm, open, boot, settle: the next tick launches
        world.now += timedelta(seconds=60)
        _heartbeat(tmp_path, "Pie64", 1111, world.now)
        sup.tick()
    assert world.launches == []

    world.alive.discard(1111)  # Pie64 goes first this tick and takes the launch
    world.now += timedelta(seconds=60)
    views = sup.tick()
    assert [n for _, _, n in world.launches] == ["Pie64"]
    assert _view(views, "Rome64").note == "Waiting for its turn to start"
    world.now += timedelta(seconds=60)
    sup.tick()
    assert [n for _, _, n in world.launches] == ["Pie64", "Rome64"]


# --- a supervisor restart in the middle of an emulator restart --------------------------


def _reboot(tmp_path: Path, world: World) -> Supervisor:
    """A new supervisor over the same home: everything it held in memory is gone."""
    sup = make_sup(tmp_path, world, ("Pie64",))
    sup.settings.behavior.emulator_recycle_gb = 40.0
    sup.apply_settings(sup.settings)
    return sup


def _to_phase(sup: Supervisor, world: World, phase: str) -> None:
    """Walk a restart up to ``phase``, stopping right after the tick that reached it.
    "closed" is the moment BOOTING has begun and HD-Player has not been opened yet."""
    world.player_gb = 41.0
    sup.tick()  # stopping
    world.alive.discard(WORKER)
    steps = {"closing": 1, "closed": 2, "booting": 3, "settling": 4}
    for _ in range(steps[phase]):
        _next(sup, world)


def _job_file(tmp_path: Path) -> Path:
    return S.instance_dir(tmp_path, "Pie64") / L.RECYCLE_FILE


def _job_data(tmp_path: Path) -> dict:
    return json.loads(_job_file(tmp_path).read_text(encoding="utf-8"))


def _last_data(tmp_path: Path) -> dict:
    path = S.instance_dir(tmp_path, "Pie64") / L.RECYCLE_LAST_FILE
    return json.loads(path.read_text(encoding="utf-8"))


def _age_job(tmp_path: Path, world: World, seconds: float) -> None:
    """Rewrite the saved job as ``seconds`` old, as if the supervisor had been down that long."""
    data = _job_data(tmp_path)
    data["since"] = (world.now - timedelta(seconds=seconds)).isoformat()
    _job_file(tmp_path).write_text(json.dumps(data), encoding="utf-8")


def _count_probes(sup: Supervisor) -> list:
    probes: list = []
    sup._probe = lambda *args, **kwargs: probes.append(args) or True
    return probes


@pytest.mark.parametrize("phase", ["closing", "closed", "booting", "settling"])
def test_supervisor_restart_resumes_and_launches_once(tmp_path, world, monkeypatch, phase) -> None:
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, phase)
    assert _job_file(tmp_path).exists()

    fresh = _reboot(tmp_path, world)
    pushed, panel = _capture_alerts(fresh, monkeypatch)
    probes = _count_probes(fresh)
    for _ in range(12):
        view = _next(fresh, world)
        if world.launches:
            break
        assert view.desired_reason == "emulator_recycle"
        assert view.state == InstanceState.SCHEDULED_BREAK
        assert probes == []  # the closed emulator is never mistaken for an offline one

    assert [n for _, _, n in world.launches] == ["Pie64"]
    assert len(world.opens) == 1
    assert len(probes) == 1  # only the ordinary pre-launch probe
    assert fresh._backoff.misses("Pie64") == 0
    assert pushed == [] and panel == []
    assert not _job_file(tmp_path).exists()


@pytest.mark.parametrize("phase", ["booting", "settling"])
def test_resume_reopens_a_player_that_died_meanwhile(tmp_path, world, monkeypatch, phase) -> None:
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, phase)
    world.players.clear()

    fresh = _reboot(tmp_path, world)
    pushed, _panel = _capture_alerts(fresh, monkeypatch)
    for _ in range(12):
        _next(fresh, world)
        if world.launches:
            break
    assert len(world.opens) == 2
    assert len(world.launches) == 1
    assert pushed == []


def test_resume_never_opens_a_second_player_over_a_crash_after_the_open(tmp_path, world) -> None:
    """The open happened and the supervisor died before anything recorded it."""
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, "closed")
    world.players["Pie64"] = PLAYER

    fresh = _reboot(tmp_path, world)
    for _ in range(4):
        _next(fresh, world)
    assert world.opens == []
    assert [n for _, _, n in world.launches] == ["Pie64"]


def test_resume_gives_a_boot_a_full_window(tmp_path, world, monkeypatch) -> None:
    """The boot clock does not fail a job for the minutes nobody was watching."""
    sup = _guarded(tmp_path, world)
    world.booted = False
    _to_phase(sup, world, "booting")

    fresh = _reboot(tmp_path, world)
    pushed, _panel = _capture_alerts(fresh, monkeypatch)
    # 360 s since the saved time: a full boot window gone, and still young enough to resume
    assert _next(fresh, world, 300).desired_reason == "emulator_recycle"
    for _ in range(5):  # 300 s from the resume
        assert _next(fresh, world).desired_reason == "emulator_recycle"
    assert pushed == []
    assert _next(fresh, world).desired_reason == "emulator_recycle_failed"  # 360 s
    assert len(pushed) == 1
    assert len(world.opens) == 1


def test_resume_keeps_the_settle_clock(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, "settling")
    world.now += timedelta(seconds=60)

    fresh = _reboot(tmp_path, world)
    assert _next(fresh, world).state == InstanceState.STARTING  # 120 s since the boot
    assert [n for _, _, n in world.launches] == ["Pie64"]


def test_a_job_file_from_the_future_is_clamped(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, "settling")
    data = _job_data(tmp_path)
    data["since"] = (world.now + timedelta(days=30)).isoformat()
    _job_file(tmp_path).write_text(json.dumps(data), encoding="utf-8")

    fresh = _reboot(tmp_path, world)
    _next(fresh, world)
    assert world.launches == []
    _next(fresh, world)
    assert [n for _, _, n in world.launches] == ["Pie64"]


def test_stopping_resumes_as_stopping(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    sup.tick()
    assert _job_data(tmp_path)["phase"] == "stopping"

    fresh = _reboot(tmp_path, world)
    world.now += timedelta(seconds=30)
    _heartbeat(tmp_path, "Pie64", WORKER, world.now)
    view = _view(fresh.tick(), "Pie64")
    assert view.state == InstanceState.STOPPING
    assert view.desired_reason == "emulator_recycle"
    assert (S.instance_dir(tmp_path, "Pie64") / L.STOP_FLAG).exists()
    assert world.closes == []

    world.alive.discard(WORKER)
    _next(fresh, world)
    assert len(world.closes) == 1


def test_a_resumed_stopping_job_keeps_the_restart_grace(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    sup.tick()

    fresh = _reboot(tmp_path, world)
    world.now += timedelta(seconds=30)
    asked = world.now  # the new supervisor has no ask on record, so its first tick is one
    _heartbeat(tmp_path, "Pie64", WORKER, asked)
    deadline = asked + timedelta(seconds=L.RECYCLE_STOP_GRACE_S)
    assert _view(fresh.tick(), "Pie64").until == deadline

    _heartbeat(tmp_path, "Pie64", WORKER, world.now + timedelta(seconds=111))
    assert _next(fresh, world, 111).state == InstanceState.STOPPING
    assert world.kills == []

    _next(fresh, world, L.RECYCLE_STOP_GRACE_S - 111)
    assert world.kills == [WORKER]


def test_a_stop_after_the_restart_abandons_a_resumed_stopping_job(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    sup.tick()
    fresh = _reboot(tmp_path, world)
    fresh.stop("Pie64")
    world.alive.discard(WORKER)
    assert _next(fresh, world).desired_reason == "override_stop"
    assert world.closes == []
    assert not _job_file(tmp_path).exists()


_RESUME_LIMIT_S = L.BOOT_TIMEOUT_S + L.SETTLE_S


@pytest.mark.parametrize("age_s", [_RESUME_LIMIT_S + 1, 6 * 3600])
@pytest.mark.parametrize("phase", ["closing", "closed", "booting", "settling"])
def test_a_stale_job_is_dropped_and_never_reopens(
    tmp_path, world, monkeypatch, caplog, phase, age_s
) -> None:
    """A power cut: HD-Player went with everything else and the job is left over."""
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, phase)
    world.players.clear()
    opens = len(world.opens)
    last = _last_data(tmp_path)
    _age_job(tmp_path, world, age_s)

    fresh = _reboot(tmp_path, world)
    pushed, panel = _capture_alerts(fresh, monkeypatch)
    with caplog.at_level("WARNING", logger="brawlfarm.supervisor"):
        view = _next(fresh, world, 0)
    assert "too old to resume" in caplog.text
    assert view.desired_reason != "emulator_recycle"
    assert "Pie64" not in fresh._recycling
    assert not _job_file(tmp_path).exists()
    assert _last_data(tmp_path) == last

    assert [n for _, _, n in world.launches] == ["Pie64"]  # the normal path took over
    for _ in range(3):
        _next(fresh, world)
    assert len(world.opens) == opens
    assert pushed == [] and panel == []


@pytest.mark.parametrize("phase", ["closing", "closed", "booting", "settling"])
def test_a_stop_wins_over_a_resumed_job(tmp_path, world, monkeypatch, caplog, phase) -> None:
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, phase)
    opens, closes = len(world.opens), len(world.closes)
    players = dict(world.players)
    last = _last_data(tmp_path)

    fresh = _reboot(tmp_path, world)
    fresh.stop("Pie64")
    pushed, panel = _capture_alerts(fresh, monkeypatch)
    with caplog.at_level("WARNING", logger="brawlfarm.supervisor"):
        for _ in range(4):
            view = _next(fresh, world)
            assert view.state == InstanceState.STOPPED
            assert view.desired_reason == "override_stop"
    assert "a stop is wanted" in caplog.text
    assert "Pie64" not in fresh._recycling
    assert not _job_file(tmp_path).exists()
    assert _last_data(tmp_path) == last
    assert len(world.opens) == opens and len(world.closes) == closes
    assert world.players == players  # left as it is, closed or open
    assert world.launches == []
    assert pushed == [] and panel == []


@pytest.mark.parametrize("phase", ["closing", "closed", "booting", "settling"])
def test_a_job_at_the_age_limit_with_want_run_still_resumes(tmp_path, world, phase) -> None:
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, phase)
    world.players.clear()
    opens = len(world.opens)
    last = _last_data(tmp_path)
    _age_job(tmp_path, world, _RESUME_LIMIT_S)

    fresh = _reboot(tmp_path, world)
    assert _next(fresh, world, 0).desired_reason == "emulator_recycle"
    assert len(world.opens) == opens + 1
    assert fresh._recycling["Pie64"].phase == L._Phase.BOOTING
    assert _job_file(tmp_path).exists()
    assert _last_data(tmp_path) == last


def test_a_dropped_job_keeps_the_thirty_minute_limit(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, "settling")
    _age_job(tmp_path, world, _RESUME_LIMIT_S + 1)

    fresh = _reboot(tmp_path, world)
    _next(fresh, world, 0)
    assert not _job_file(tmp_path).exists()
    worker = world.procs[-1].pid

    world.now += timedelta(seconds=60)
    _heartbeat(tmp_path, "Pie64", worker, world.now)
    assert _view(fresh.tick(), "Pie64").desired_reason != "emulator_recycle"  # 41 GB, too soon

    world.now = T0 + timedelta(seconds=L.MIN_INTERVAL_S)
    _heartbeat(tmp_path, "Pie64", worker, world.now)
    assert _view(fresh.tick(), "Pie64").desired_reason == "emulator_recycle"


def test_a_stale_stopping_job_keeps_resuming(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.player_gb = 41.0
    sup.tick()
    _age_job(tmp_path, world, 6 * 3600)

    fresh = _reboot(tmp_path, world)
    world.alive.discard(WORKER)
    assert _next(fresh, world).desired_reason == "emulator_recycle"
    assert len(world.closes) == 1


def test_a_stale_failed_job_stays_failed(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    world.open_ok = False
    _to_phase(sup, world, "booting")
    world.open_ok = True
    _age_job(tmp_path, world, 6 * 3600)

    fresh = _reboot(tmp_path, world)
    assert _next(fresh, world).desired_reason == "emulator_recycle_failed"
    assert _job_file(tmp_path).exists()


def test_failed_survives_a_restart_until_start(tmp_path, world, monkeypatch) -> None:
    sup = _guarded(tmp_path, world)
    world.open_ok = False
    _to_phase(sup, world, "booting")
    assert sup._recycling["Pie64"].phase == L._Phase.FAILED

    world.open_ok = True
    fresh = _reboot(tmp_path, world)
    pushed, panel = _capture_alerts(fresh, monkeypatch)
    opens = len(world.opens)
    for _ in range(4):
        view = _next(fresh, world)
        assert view.state == InstanceState.STOPPED
        assert view.desired_reason == "emulator_recycle_failed"
    assert len(world.opens) == opens and world.launches == []
    assert pushed == [] and panel == []  # the one alert already went out

    fresh = _reboot(tmp_path, world)  # and again, this time with Start before any tick
    fresh.start("Pie64")
    assert not _job_file(tmp_path).exists()
    _next(fresh, world)
    assert [n for _, _, n in world.launches] == ["Pie64"]


@pytest.mark.parametrize(
    "junk",
    [
        b"{not json",
        b"\xff\xfe\x00",
        b"[]",
        b"null",
        b'{"phase": "booting"}',
        b'{"phase": "nonsense", "since": "2026-09-10T12:00:00"}',
        b'{"phase": "booting", "since": "yesterday"}',
        b'{"phase": "booting", "since": 5}',
        b'{"phase": "booting", "since": "2026-09-10T12:00:00+00:00"}',
    ],
)
def test_a_corrupt_job_file_is_ignored_with_a_log_line(tmp_path, world, caplog, junk) -> None:
    _job_file(tmp_path).parent.mkdir(parents=True, exist_ok=True)
    _job_file(tmp_path).write_bytes(junk)
    with caplog.at_level("WARNING", logger="brawlfarm.supervisor"):
        sup = _reboot(tmp_path, world)
        view = _view(sup.tick(), "Pie64")
    assert L.RECYCLE_FILE in caplog.text
    assert sup._recycling == {}
    assert view.desired_reason != "emulator_recycle"
    assert [n for _, _, n in world.launches] == ["Pie64"]


def test_a_job_file_write_that_fails_does_not_stop_the_restart(
    tmp_path, world, monkeypatch, caplog
) -> None:
    def refuse(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(L, "atomic_write_json", refuse)
    sup = _guarded(tmp_path, world)
    with caplog.at_level("WARNING", logger="brawlfarm.supervisor"):
        _to_phase(sup, world, "settling")
    assert sup._recycling["Pie64"].phase == L._Phase.SETTLING
    assert "disk full" in caplog.text


def test_the_job_file_goes_when_the_restart_ends(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    sup.tick()
    before = _schedule_files(tmp_path)
    _to_phase(sup, world, "settling")
    assert _job_file(tmp_path).exists()
    _next(sup, world)
    _next(sup, world)
    assert world.launches != []
    assert not _job_file(tmp_path).exists()
    assert _schedule_files(tmp_path) == before


def test_thirty_minute_limit_survives_a_restart_after_the_job_ended(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, "settling")
    _next(sup, world)
    _next(sup, world)  # done 6 minutes in, and the worker is back
    assert not _job_file(tmp_path).exists()
    world.alive.add(WORKER)

    fresh = _reboot(tmp_path, world)
    world.player_gb = 45.0
    for _ in range(4):  # 11, 16, 21 and 26 minutes after the first restart began
        world.now += timedelta(minutes=5)
        _heartbeat(tmp_path, "Pie64", WORKER, world.now)
        assert _view(fresh.tick(), "Pie64").state == InstanceState.FARMING

    fresh = _reboot(tmp_path, world)
    world.now += timedelta(minutes=5)  # 31 minutes
    _heartbeat(tmp_path, "Pie64", WORKER, world.now)
    assert _view(fresh.tick(), "Pie64").desired_reason == "emulator_recycle"


def test_thirty_minute_limit_survives_a_restart_mid_job_too(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, "closing")
    fresh = _reboot(tmp_path, world)
    assert fresh._recycled_at["Pie64"] == T0


def test_a_corrupt_last_restart_file_is_ignored(tmp_path, world, caplog) -> None:
    path = S.instance_dir(tmp_path, "Pie64") / L.RECYCLE_LAST_FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"{not json")
    with caplog.at_level("WARNING", logger="brawlfarm.supervisor"):
        sup = _reboot(tmp_path, world)
    assert L.RECYCLE_LAST_FILE in caplog.text
    assert sup._recycled_at == {}


# --- the failed restart's alert ---------------------------------------------------------


def test_failed_restart_alert_has_its_own_title(tmp_path, world, monkeypatch) -> None:
    sup = _guarded(tmp_path, world)  # the default events list; saved lists carry the same kind
    sent: list[tuple[str, str]] = []
    monkeypatch.setattr(L.notify, "configured", lambda: True)
    monkeypatch.setattr(L.notify, "notify", lambda title, msg: sent.append((title, msg)) or True)
    store = AlertStore()
    sup.subscribe_alerts(store.add)
    L.notify.maybe_alert("offline", {"instance": "Rome64"})  # must not swallow what follows

    world.open_ok = False
    _to_phase(sup, world, "booting")

    assert [title for title, _ in sent] == ["Instance offline", "Emulator restart failed"]
    assert "step=opening" in sent[-1][1]
    assert [a.title for a in store._alerts] == ["Emulator restart failed"]


def test_an_ordinary_offline_alert_keeps_its_title() -> None:
    assert L.notify.alert_title("offline") == "Instance offline"
    assert L.notify.alert_title("offline", {"misses": 3}) == "Instance offline"
    assert L.notify.alert_title("crash", {"reason": RECYCLE_FAILED_REASON}) == "Bot crashed"
    assert L.notify.alert_title("offline", {"reason": ["junk"]}) == "Instance offline"


# --- a guard step that raises -----------------------------------------------------------


def _raises(*args, **kwargs):
    raise RuntimeError("boom")


def test_a_raising_step_fails_the_job_with_one_alert(tmp_path, world, monkeypatch, caplog) -> None:
    sup = _guarded(tmp_path, world)
    pushed, panel = _capture_alerts(sup, monkeypatch)
    _to_phase(sup, world, "booting")
    sup._boot_done = _raises
    with caplog.at_level("ERROR", logger="brawlfarm.supervisor"):
        view = _next(sup, world)
    assert view.desired_reason == "emulator_recycle_failed"
    assert view.state == InstanceState.STOPPED
    assert "boom" in caplog.text
    _next(sup, world)
    assert len(pushed) == 1 and len(panel) == 1
    assert _job_data(tmp_path)["phase"] == "failed"


@pytest.mark.parametrize("broken", ["log", "readings", "both"])
def test_one_alert_when_logging_raises(tmp_path, world, monkeypatch, broken) -> None:
    sup = _guarded(tmp_path, world)
    pushed, panel = _capture_alerts(sup, monkeypatch)
    world.close_ok = False
    world.player_gb = 41.0
    sup.tick()
    world.alive.discard(WORKER)
    if broken in ("log", "both"):
        monkeypatch.setattr(L.log, "log", _raises)
    if broken in ("readings", "both"):
        sup._private_gb = _raises
        sup._commit_free_gb = _raises
    assert _next(sup, world).desired_reason == "emulator_recycle_failed"
    assert _next(sup, world).desired_reason == "emulator_recycle_failed"
    assert len(pushed) == 1 and len(panel) == 1


def test_a_restart_starts_even_when_its_log_line_raises(tmp_path, world, monkeypatch) -> None:
    sup = _guarded(tmp_path, world)
    monkeypatch.setattr(L.log, "log", _raises)
    world.player_gb = 41.0
    assert _view(sup.tick(), "Pie64").desired_reason == "emulator_recycle"
    assert sup._recycling["Pie64"].phase == L._Phase.STOPPING


def test_a_raising_push_still_reaches_the_panel_and_keeps_the_tick(
    tmp_path, world, monkeypatch
) -> None:
    sup = _guarded(tmp_path, world)
    panel: list = []
    sup.subscribe_alerts(lambda name, kind, fields: panel.append(kind))
    monkeypatch.setattr(L.notify, "maybe_alert", _raises)
    world.open_ok = False
    _to_phase(sup, world, "booting")
    assert _next(sup, world).desired_reason == "emulator_recycle_failed"
    assert panel == ["offline"]


def test_persistent_raises_in_stopping_never_block_the_graceful_stop(
    tmp_path, world, monkeypatch
) -> None:
    sup = _guarded(tmp_path, world)
    pushed, _panel = _capture_alerts(sup, monkeypatch)
    world.player_gb = 41.0
    sup.tick()
    sup._find_player = _raises
    sup._private_gb = _raises
    sup._commit_free_gb = _raises

    _heartbeat(tmp_path, "Pie64", WORKER, world.now + timedelta(seconds=60))
    assert _next(sup, world).state == InstanceState.STOPPING
    assert (S.instance_dir(tmp_path, "Pie64") / L.STOP_FLAG).exists()
    assert pushed == []  # nothing has failed yet: the worker is finishing its match

    _heartbeat(tmp_path, "Pie64", WORKER, world.now + timedelta(seconds=L.RECYCLE_STOP_GRACE_S))
    _next(sup, world, L.RECYCLE_STOP_GRACE_S)
    assert world.kills == [WORKER]

    view = _next(sup, world)
    assert view.desired_reason == "emulator_recycle_failed"
    assert view.state == InstanceState.STOPPED
    _next(sup, world)
    assert len(pushed) == 1
    assert world.launches == []


def test_a_stop_in_stopping_abandons_when_the_readings_raise(tmp_path, world, monkeypatch) -> None:
    sup = _guarded(tmp_path, world)
    pushed, _panel = _capture_alerts(sup, monkeypatch)
    world.player_gb = 41.0
    sup.tick()
    sup._find_player = _raises
    sup.stop("Pie64")
    _heartbeat(tmp_path, "Pie64", WORKER, world.now + timedelta(seconds=60))
    view = _next(sup, world)
    assert view.state == InstanceState.STOPPING
    assert view.desired_reason == "override_stop"
    assert sup._recycling == {} and pushed == []


def test_a_raising_trigger_leaves_a_healthy_farm_alone(tmp_path, world, monkeypatch) -> None:
    """Nothing has been touched yet, so a broken reading must not take the instance down."""
    sup = _guarded(tmp_path, world)
    pushed, _panel = _capture_alerts(sup, monkeypatch)
    sup._private_gb = _raises
    view = _view(sup.tick(), "Pie64")
    assert view.state == InstanceState.FARMING
    assert sup._recycling == {} and pushed == []


# --- instances that leave the settings --------------------------------------------------


@pytest.mark.parametrize("phase", ["stopping", "booting"])
def test_removing_an_instance_drops_its_job_and_files(tmp_path, world, caplog, phase) -> None:
    sup = make_sup(tmp_path, world)
    sup.settings.behavior.emulator_recycle_gb = 40.0
    sup.apply_settings(sup.settings)
    world.alive |= {WORKER, 2222}
    world.players["Pie64"] = PLAYER
    world.player_gb = 41.0
    _heartbeat(tmp_path, "Pie64", WORKER, world.now)
    _heartbeat(tmp_path, "Rome64", 2222, world.now)
    sup.tick()
    assert _job_file(tmp_path).exists()
    world.alive.discard(WORKER)
    if phase == "booting":
        for _ in range(3):
            _next(sup, world)
    opens = len(world.opens)

    keep = _settings(("Rome64",))
    keep.behavior.emulator_recycle_gb = 40.0
    sup.apply_settings(keep)
    with caplog.at_level("WARNING", logger="brawlfarm.supervisor"):
        views = sup.tick()
    assert [v.name for v in views] == ["Rome64"]
    assert "Pie64" not in sup._recycling and "Pie64" not in sup._recycled_at
    assert not _job_file(tmp_path).exists()
    assert not (S.instance_dir(tmp_path, "Pie64") / L.RECYCLE_LAST_FILE).exists()
    assert "Pie64" in caplog.text
    assert len(world.opens) == opens  # a closed emulator stays closed: nothing owns it now

    sup.apply_settings(_settings())  # back again, with nothing left over
    assert _view(sup.tick(), "Pie64").desired_reason != "emulator_recycle"


def test_instance_removed_while_the_supervisor_was_down(tmp_path, world) -> None:
    sup = _guarded(tmp_path, world)
    _to_phase(sup, world, "booting")
    fresh = make_sup(tmp_path, world, ("Rome64",))
    fresh.tick()
    assert fresh._recycling == {}
    assert not _job_file(tmp_path).exists()


# --- a failed commit read ---------------------------------------------------------------


def _commit_warnings(caplog) -> int:
    return sum("commit" in r.getMessage() and r.levelname == "WARNING" for r in caplog.records)


def test_failed_commit_read_logs_once_then_again_after_it_recovers(tmp_path, world, caplog) -> None:
    sup = _guarded(tmp_path, world, recycle_gb=0.0, floor_gb=12.0)
    world.commit_gb = float("inf")
    with caplog.at_level("WARNING", logger="brawlfarm.supervisor"):
        for _ in range(4):
            _heartbeat(tmp_path, "Pie64", WORKER, world.now)
            _next(sup, world)
        assert _commit_warnings(caplog) == 1

        world.commit_gb = 100.0
        _heartbeat(tmp_path, "Pie64", WORKER, world.now)
        _next(sup, world)
        world.commit_gb = float("inf")
        for _ in range(3):
            _heartbeat(tmp_path, "Pie64", WORKER, world.now)
            _next(sup, world)
        assert _commit_warnings(caplog) == 2
    assert sup._recycling == {}


def test_failed_commit_read_stays_quiet_with_no_floor_set(tmp_path, world, caplog) -> None:
    sup = _guarded(tmp_path, world, recycle_gb=40.0, floor_gb=0.0)
    world.commit_gb = float("inf")
    with caplog.at_level("WARNING", logger="brawlfarm.supervisor"):
        sup.tick()
    assert _commit_warnings(caplog) == 0
