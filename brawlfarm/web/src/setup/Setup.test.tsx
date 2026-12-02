/** The wizard's own frame: a slim top bar with the wordmark and a way out, and the step
 * rail beside the step. */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Setup } from "./Setup";
import type { ScanResponse } from "../api/types";
import { makeSettings } from "../test/fixtures";
import { jsonResponse, stubFetch } from "../test/http";
import { renderWithProviders } from "../test/renderWithProviders";

const FOUND: ScanResponse = {
  adb_path: "C:\\Program Files\\BlueStacks_nxt\\HD-Adb.exe",
  adb_found: true,
  conf_found: true,
  mumu_found: false,
  instances: [],
};

function server() {
  const settings = makeSettings({ instances: [] });
  settings.connection.adb_path = FOUND.adb_path ?? "";
  stubFetch((url) => {
    if (url === "/api/setup/scan") return jsonResponse(FOUND);
    if (url === "/api/settings") return jsonResponse(settings);
    throw new Error(`unstubbed request: ${url}`);
  });
}

function mount() {
  return renderWithProviders(
    <Routes>
      <Route path="/setup" element={<Setup />} />
      <Route path="/" element={<p>Panel home</p>} />
    </Routes>,
    { route: "/setup" },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Setup", () => {
  it("renders the top bar with the wordmark, Leave setup and the step rail", async () => {
    server();
    mount();
    const bar = screen.getByTestId("setup-bar");
    expect(within(bar).getByText("brawlfarm")).toBeInTheDocument();
    expect(within(bar).getByRole("link", { name: "Leave setup" })).toHaveAttribute("href", "/");
    const steps = screen.getAllByRole("listitem");
    expect(steps).toHaveLength(5);
    expect(screen.getByRole("button", { name: /Emulator/ })).toHaveAttribute("aria-current", "step");
    expect(await screen.findByRole("heading", { level: 1, name: "Emulator" })).toBeInTheDocument();
  });

  it("goes back to the panel from Leave setup", async () => {
    server();
    mount();
    await userEvent.click(screen.getByRole("link", { name: "Leave setup" }));
    expect(await screen.findByText("Panel home")).toBeInTheDocument();
  });
});
