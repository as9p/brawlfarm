/** The two emulators an instance can run in: what each is called on screen and the adb
 * port each listens on first. The ports are core/config.py's DEFAULT_ADB_PORTS. */
import type { Emulator } from "../api/types";

export const EMULATOR_LABEL: Record<Emulator, string> = {
  bluestacks: "BlueStacks",
  mumu: "MuMu",
};

export const DEFAULT_ADB_PORT: Record<Emulator, number> = {
  bluestacks: 5555,
  mumu: 16384,
};

/** MuMu gives instance n the port 16384 + 32n, and this panel reads at most 32 of them. */
const MUMU_PORT_STEP = 32;
const MUMU_MAX_INSTANCES = 32;

/** The emulator a port typed in by hand most likely belongs to. A port on MuMu's ladder
 * (16384, 16416, 16448 and so on) is MuMu; anything else is BlueStacks, which is the
 * default everywhere else too. A guess from the port alone, so Settings can correct it. */
export function emulatorForPort(port: number): Emulator {
  const offset = port - DEFAULT_ADB_PORT.mumu;
  const onLadder =
    offset >= 0 && offset < MUMU_PORT_STEP * MUMU_MAX_INSTANCES && offset % MUMU_PORT_STEP === 0;
  return onLadder ? "mumu" : "bluestacks";
}
