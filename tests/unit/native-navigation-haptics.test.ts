import { beforeEach, describe, expect, it, vi } from "vitest";

const plugin = vi.hoisted(() => ({ available: true, impact: vi.fn(), selectionChanged: vi.fn() }));
vi.mock("@capacitor/haptics", () => ({
  Haptics: { impact: plugin.impact, selectionChanged: plugin.selectionChanged },
  ImpactStyle: { Light: "LIGHT" },
}));
vi.mock("@/lib/native/platform", () => ({ isPluginAvailable: () => plugin.available }));

import { nativeHaptics } from "@/lib/native/haptics";

describe("iOS navigation haptics", () => {
  beforeEach(() => {
    plugin.available = true;
    plugin.impact.mockReset();
    plugin.selectionChanged.mockReset();
  });

  it("requests one light impact without relying on an ongoing selection gesture", async () => {
    await nativeHaptics.navigation();
    expect(plugin.impact).toHaveBeenCalledExactlyOnceWith({ style: "LIGHT" });
    expect(plugin.selectionChanged).not.toHaveBeenCalled();
  });

  it("still completes when the optional bridge method fails", async () => {
    plugin.impact.mockRejectedValueOnce(new Error("Unavailable"));
    await expect(nativeHaptics.navigation()).resolves.toBeUndefined();
    expect(plugin.impact).toHaveBeenCalledOnce();
  });
});
