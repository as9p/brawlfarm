/** Which emulator a hand-typed port is taken for. */
import { describe, expect, it } from "vitest";

import { emulatorForPort } from "./emulator";

describe("emulatorForPort", () => {
  it("takes a port on MuMu's ladder for MuMu and anything else for BlueStacks", () => {
    expect(emulatorForPort(16384)).toBe("mumu");
    expect(emulatorForPort(16416)).toBe("mumu");
    expect(emulatorForPort(16384 + 32 * 31)).toBe("mumu");
    // Past the last instance, between two rungs, and below the first.
    expect(emulatorForPort(16384 + 32 * 32)).toBe("bluestacks");
    expect(emulatorForPort(16385)).toBe("bluestacks");
    expect(emulatorForPort(16352)).toBe("bluestacks");
    expect(emulatorForPort(5555)).toBe("bluestacks");
  });
});
