// @vitest-environment jsdom

import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useIOSRouteMotion } from "@/lib/native/use-ios-route-motion";

const device = vi.hoisted(() => ({ platform: "ios" }));
vi.mock("@/lib/native/platform", () => ({ getNativePlatform: () => device.platform }));

const motion = vi.fn<HTMLElement["animate"]>(() => {
  const animation: Pick<Animation, "cancel"> = { cancel: vi.fn() };
  return animation as Animation;
});
const preferences = { reduced: false };

beforeEach(() => {
  device.platform = "ios";
  preferences.reduced = false;
  motion.mockClear();
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? preferences.reduced : true,
  })));
});

function screenAt(pathname: string) {
  return <MotionSurface pathname={pathname} />;
}

function MotionSurface({ pathname }: { pathname: string }) {
  const surfaceRef = useIOSRouteMotion(pathname);
  return (
    <div ref={surfaceRef} data-app-page>
      <header data-page-header>Stock operations</header>
      <input aria-label="Filter" defaultValue="Test product" />
    </div>
  );
}

describe("iOS route motion", () => {
  it("uses opposite directional cues for push and pop without remounting controls", () => {
    const { container, rerender, getByRole } = render(screenAt("/inventory/counts"));
    const input = getByRole("textbox");
    const content = container.querySelector("[data-app-page]") as HTMLElement;
    const header = content.querySelector("header") as HTMLElement;
    content.animate = motion;
    header.animate = motion;

    rerender(screenAt("/inventory/counts/record-id"));
    expect(motion.mock.calls).toContainEqual([
      [{ translate: "12px" }, { translate: "0px" }],
      expect.objectContaining({ duration: 220 }),
    ]);
    expect(getByRole("textbox")).toBe(input);

    motion.mockClear();
    rerender(screenAt("/inventory/counts"));
    expect(motion.mock.calls).toContainEqual([
      [{ translate: "-12px" }, { translate: "0px" }],
      expect.objectContaining({ duration: 220 }),
    ]);
  });

  it("uses a short fade between tabs, and skips motion on Android and with Reduce Motion", () => {
    const { container, rerender } = render(screenAt("/products"));
    const content = container.querySelector("[data-app-page]") as HTMLElement;
    content.animate = motion;
    (content.querySelector("header") as HTMLElement).animate = motion;

    rerender(screenAt("/dashboard"));
    expect(motion.mock.calls).toEqual([
      [[{ opacity: 0.86 }, { opacity: 1 }], expect.objectContaining({ duration: 180 })],
    ]);

    motion.mockClear();
    preferences.reduced = true;
    rerender(screenAt("/pos"));
    preferences.reduced = false;
    device.platform = "android";
    rerender(screenAt("/products"));
    expect(motion).not.toHaveBeenCalled();
  });
});
