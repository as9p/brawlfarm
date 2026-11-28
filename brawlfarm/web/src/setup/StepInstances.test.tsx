/** Step 2: the table of what BlueStacks has, testing a row, adding a port by hand, and
 * what Continue writes. */
import { renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Setup } from "./Setup";
import type { AppSettings, ScanResponse } from "../api/types";
import { resetToasts, useToasts } from "../lib/toast";
import { makeSettings } from "../test/fixtures";
import { type FetchCall, jsonResponse, stubFetch } from "../test/http";
import { renderWithProviders } from "../test/renderWithProviders";

const SCAN = "/api/setup/scan";
const TEST = "/api/setup/test";

/** The path config.toml already names, so walking through step 1 saves nothing. */
const ADB = makeSettings().connection.adb_path;

const TWO: ScanResponse = {
  adb_path: ADB,
  adb_found: true,
  conf_found: true,
  mumu_found: false,
  instances: [
    {
      name: "Pie64",
      emulator: "bluestacks",
      display_name: "Nougat 64",
      adb_port: 5555,
      width: 1600,
      height: 900,
      dpi: 240,
      online: true,
    },
    {
      name: "Pie64_3",
      emulator: "bluestacks",
      display_name: "Nougat 64 3",
      adb_port: 5585,
      width: null,
      height: null,
      dpi: null,
      online: false,
    },
  ],
};

const NONE: ScanResponse = {
  adb_path: ADB,
  adb_found: true,
  conf_found: false,
  mumu_found: false,
  instances: [],
};

/** A settings document with an adb path and no fleet yet, which opens the wizard on step
 * 1; landOnInstances walks it from there to step 2. */
function server(options: { scan?: ScanResponse; test?: { ok: boolean; detail: string } } = {}) {
  let stored = makeSettings({ instances: [] });
  const { calls } = stubFetch((url, init) => {
    if (url === SCAN) return jsonResponse(options.scan ?? TWO);
    if (url === TEST) {
      return jsonResponse(options.test ?? { ok: true, detail: "127.0.0.1:5555 answered" });
    }
    // Continue lands on step 3, which checks every instance it was handed.
    if (url === "/api/setup/display-check") {
      return jsonResponse({
        ok: true,
        width: 1600,
        height: 900,
        dpi: 240,
        detail: "1600x900 at 240 dpi",
        hint: "",
        expected: { width: 1600, height: 900, dpi: 240 },
      });
    }
    if (url !== "/api/settings") throw new Error(`unstubbed request: ${url}`);
    if (init?.method !== "PUT") return jsonResponse(stored);
    stored = JSON.parse(String(init.body)) as AppSettings;
    return jsonResponse(stored);
  });
  return { calls, current: () => stored };
}

function bodies(calls: FetchCall[], url: string): unknown[] {
  return calls
    .filter((call) => call.url === url)
    .map((call) => JSON.parse(String(call.init?.body)) as unknown);
}

function puts(calls: FetchCall[]): AppSettings[] {
  return calls
    .filter((call) => call.url === "/api/settings" && call.init?.method === "PUT")
    .map((call) => JSON.parse(String(call.init?.body)) as AppSettings);
}

function toastMessages(): string[] {
  return renderHook(() => useToasts()).result.current.map((item) => item.message);
}

/** The wizard opens on its first step, so every case here walks through it. The scan has
 * already found adb at the path on disk, so Continue writes nothing and step 2 arrives with
 * that scan in hand rather than running its own. */
async function landOnInstances(): Promise<void> {
  renderWithProviders(<Setup />, { route: "/setup" });
  const user = userEvent.setup();
  const go = await screen.findByRole("button", { name: "Continue" });
  await waitFor(() => {
    expect(go).toBeEnabled();
  });
  await user.click(go);
  await screen.findByRole("heading", { name: "Instances" });
}

/** The <tr> an instance sits in, found by its checkbox: a hand-added row is named after
 * its port, so its name appears in two cells and getByText would be ambiguous. */
function row(name: string): HTMLElement {
  const cell = screen.getByRole("checkbox", { name }).closest("tr");
  if (cell === null) throw new Error(`no row for ${name}`);
  return cell;
}

afterEach(() => {
  resetToasts();
  vi.unstubAllGlobals();
});

describe("Setup step 2: Instances", () => {
  it("lists what the scan found, with its columns and the status it starts from", async () => {
    server();
    await landOnInstances();
    // By heading, because the step rail beside it carries the same word as a button.
    expect(await screen.findByRole("heading", { name: "Instances" })).toBeInTheDocument();
    expect(
      screen.getByText("Pick the BlueStacks or MuMu instances brawlfarm should farm."),
    ).toBeInTheDocument();
    expect(await screen.findByText("Pie64")).toBeInTheDocument();

    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
    expect(headers).toEqual([
      "select",
      "Name",
      "Emulator",
      "Display name",
      "ADB port",
      "Status",
      "test",
    ]);
    expect(within(row("Pie64")).getByText("Nougat 64")).toBeInTheDocument();
    expect(within(row("Pie64")).getByText("5555")).toBeInTheDocument();
    // The scan said this one answers, so it starts at Reachable; the other was not probed
    // by the scan and has not been tested here either.
    expect(within(row("Pie64")).getByText("Reachable")).toBeInTheDocument();
    expect(within(row("Pie64_3")).getByText("Not tested")).toBeInTheDocument();
    expect(
      screen.getByText("Enable ADB in BlueStacks: Settings, Advanced, Android Debug Bridge."),
    ).toBeInTheDocument();
    // No tag column here: tags are asked on step 4.
    expect(screen.queryByText("Player tag")).not.toBeInTheDocument();
  });

  it("tests one row and says what happened, with that row's own port", async () => {
    const { calls } = server({ test: { ok: false, detail: "127.0.0.1:5585: no answer" } });
    await landOnInstances();
    expect(await screen.findByText("Pie64_3")).toBeInTheDocument();

    await userEvent.click(within(row("Pie64_3")).getByRole("button", { name: "Test" }));
    await waitFor(() => {
      expect(bodies(calls, TEST)).toEqual([{ adb_port: 5585 }]);
    });
    expect(await within(row("Pie64_3")).findByText("No answer")).toBeInTheDocument();
    expect(
      within(row("Pie64_3")).getByText("No answer on 5585. Is the instance running?"),
    ).toBeInTheDocument();
    // The other row is untouched by its neighbour's probe.
    expect(within(row("Pie64")).getByText("Reachable")).toBeInTheDocument();
  });

  it("adds a port by hand and lets it be picked", async () => {
    const { calls } = server({ scan: NONE });
    await landOnInstances();
    expect(
      await screen.findByText(
        "No BlueStacks or MuMu found. Install one, start an instance, then Scan again.",
      ),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Add a port" }));
    await userEvent.type(screen.getByLabelText("ADB port"), "5605");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("checkbox", { name: "5605" })).toBeInTheDocument();
    expect(within(row("5605")).getByText("Not tested")).toBeInTheDocument();

    await userEvent.click(within(row("5605")).getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(puts(calls)).toHaveLength(1);
    });
    // Named after the port, which is the only thing known about it.
    expect(puts(calls)[0].instances).toEqual([
      { name: "5605", emulator: "bluestacks", adb_port: 5605, player_tag: "" },
    ]);
  });

  it("takes a hand-added port on MuMu's ladder for MuMu and any other for BlueStacks", async () => {
    const { calls } = server({ scan: NONE });
    await landOnInstances();
    await screen.findByText(
      "No BlueStacks or MuMu found. Install one, start an instance, then Scan again.",
    );

    for (const port of ["16384", "5555"]) {
      await userEvent.click(screen.getByRole("button", { name: "Add a port" }));
      await userEvent.type(screen.getByLabelText("ADB port"), port);
      await userEvent.click(screen.getByRole("button", { name: "Add" }));
      await userEvent.click(await screen.findByRole("checkbox", { name: port }));
    }
    expect(within(row("16384")).getByText("MuMu")).toBeInTheDocument();
    expect(within(row("5555")).getByText("BlueStacks")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(puts(calls)).toHaveLength(1);
    });
    expect(puts(calls)[0].instances).toEqual([
      { name: "16384", emulator: "mumu", adb_port: 16384, player_tag: "" },
      { name: "5555", emulator: "bluestacks", adb_port: 5555, player_tag: "" },
    ]);
  });

  it("labels a scanned MuMu row and writes it as MuMu", async () => {
    const { calls } = server({
      scan: {
        ...TWO,
        mumu_found: true,
        instances: [
          ...TWO.instances,
          {
            name: "MuMu0",
            emulator: "mumu",
            display_name: "MuMu 0",
            adb_port: 16384,
            width: 1600,
            height: 900,
            dpi: 240,
            online: true,
          },
        ],
      },
    });
    await landOnInstances();
    expect(await screen.findByText("MuMu0")).toBeInTheDocument();
    expect(within(row("MuMu0")).getByText("MuMu")).toBeInTheDocument();
    expect(within(row("Pie64")).getByText("BlueStacks")).toBeInTheDocument();

    await userEvent.click(within(row("MuMu0")).getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(puts(calls)).toHaveLength(1);
    });
    expect(puts(calls)[0].instances).toEqual([
      { name: "MuMu0", emulator: "mumu", adb_port: 16384, player_tag: "" },
    ]);
  });

  it("names only the emulator that was found when its table is empty", async () => {
    server({ scan: { ...NONE, mumu_found: true } });
    await landOnInstances();
    expect(
      await screen.findByText("No instances found. Start a MuMu instance, then Scan again."),
    ).toBeInTheDocument();
  });

  it("keeps Continue shut until a row is ticked, then writes the ticked rows", async () => {
    const { calls, current } = server();
    await landOnInstances();
    expect(await screen.findByText("Pie64")).toBeInTheDocument();
    const forward = screen.getByRole("button", { name: "Continue" });
    expect(forward).toBeDisabled();
    expect(forward).toHaveAttribute("title", "Select at least one instance");

    await userEvent.click(within(row("Pie64")).getByRole("checkbox"));
    await userEvent.click(within(row("Pie64_3")).getByRole("checkbox"));
    expect(forward).toBeEnabled();
    await userEvent.click(forward);
    await waitFor(() => {
      expect(puts(calls)).toHaveLength(1);
    });
    expect(puts(calls)[0].instances).toEqual([
      { name: "Pie64", emulator: "bluestacks", adb_port: 5555, player_tag: "" },
      { name: "Pie64_3", emulator: "bluestacks", adb_port: 5585, player_tag: "" },
    ]);
    expect(current().instances).toHaveLength(2);
    await waitFor(() => {
      expect(toastMessages()).toEqual(["Saved to config.toml"]);
    });
    // And it moved on: step 3 is on screen.
    expect(await screen.findByRole("heading", { name: "Display" })).toBeInTheDocument();
  });

  it("re-scans on demand and goes back a step", async () => {
    const { calls } = server();
    await landOnInstances();
    expect(await screen.findByText("Pie64")).toBeInTheDocument();
    expect(calls.filter((call) => call.url === SCAN)).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Scan again" }));
    await waitFor(() => {
      expect(calls.filter((call) => call.url === SCAN)).toHaveLength(2);
    });

    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(
      await screen.findByText("brawlfarm talks to BlueStacks or MuMu through adb."),
    ).toBeInTheDocument();
  });
});
