// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const camera = vi.hoisted(() => ({
  nativeAvailable: false,
  loadNative: vi.fn(),
  scanNative: vi.fn(),
  startBrowser: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ toast: camera.toast }) }));
vi.mock("@/lib/native/platform", () => ({ isPluginAvailable: () => camera.nativeAvailable }));
vi.mock("@/lib/native/scanner", () => {
  camera.loadNative();
  return { scanBarcodeNative: camera.scanNative };
});
vi.mock("@/lib/scanning/browser-scanner", () => ({ startBrowserScanner: camera.startBrowser }));

import { CameraScanButton } from "@/components/camera-scan-button";

afterEach(() => {
  cleanup();
  camera.nativeAvailable = false;
});

it("opens the browser camera without loading the Capacitor scanner", async () => {
  const stop = vi.fn();
  camera.startBrowser.mockReturnValueOnce(stop);
  render(<CameraScanButton onScan={vi.fn()} />);

  expect(camera.loadNative).not.toHaveBeenCalled();
  expect(camera.startBrowser).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "scanCamera" }));

  expect(await screen.findByRole("dialog", { name: "scanCamera" })).toBeTruthy();
  await waitFor(() => expect(camera.startBrowser).toHaveBeenCalledOnce());
  expect(camera.loadNative).not.toHaveBeenCalled();
  cleanup();
  expect(stop).toHaveBeenCalledOnce();
});

it("loads the native scanner on demand and returns the scanned value", async () => {
  const onScan = vi.fn();
  camera.nativeAvailable = true;
  camera.scanNative.mockResolvedValueOnce({ status: "scanned", value: "0123456789012" });
  render(<CameraScanButton onScan={onScan} />);

  expect(camera.loadNative).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "scanCamera" }));

  await waitFor(() => expect(onScan).toHaveBeenCalledWith("0123456789012"));
  expect(camera.loadNative).toHaveBeenCalledOnce();
  expect(camera.scanNative).toHaveBeenCalledWith({
    instructions: "scanInstructions",
    cancel: "scanCancel",
    torchOn: "torchOn",
    torchOff: "torchOff",
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});
