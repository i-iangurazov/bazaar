const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { base, verifyWindows, stageWindows, verifyFile, readFeed } = require("./update-policy.cjs");

const messages = {
  ru: [
    "Bazaar готов к обновлению",
    "Сохраните работу перед перезапуском.",
    "Обновить и перезапустить",
    "Позже",
    "Не удалось запустить обновление. Повторим позже.",
  ],
  ky: [
    "Bazaar жаңыртууга даяр",
    "Кайра иштетүүдөн мурун ишиңизди сактаңыз.",
    "Жаңыртып, кайра иштетүү",
    "Кийин",
    "Жаңыртуу башталган жок. Кийин кайра аракет кылабыз.",
  ],
  en: [
    "Bazaar is ready to update",
    "Save your work before restarting.",
    "Update and restart",
    "Later",
    "Could not start the update. We'll try again later.",
  ],
};
const interval = 6 * 60 * 60 * 1000;

function startUpdates(
  { app, autoUpdater, BrowserWindow, dialog },
  platform = process.platform,
  arch = process.arch,
) {
  const mac = platform === "darwin" && arch === "arm64";
  if (!app.isPackaged || (!mac && !(platform === "win32" && arch === "x64"))) return;
  if (
    mac &&
    (process.execPath.startsWith("/Volumes/") || process.execPath.includes("/AppTranslocation/"))
  )
    return;
  const t = messages[app.getLocale().split("-")[0]] || messages.en;
  const dir = path.join(app.getPath("userData"), "updates");
  let busy = false,
    pending = null,
    prompting = false,
    deferredUntil = 0,
    configured = false;
  async function offer() {
    const parent = BrowserWindow.getFocusedWindow();
    if (
      !pending ||
      prompting ||
      Date.now() < deferredUntil ||
      !parent ||
      parent.getParentWindow() ||
      BrowserWindow.getAllWindows().length !== 1
    )
      return;
    prompting = true;
    try {
      const { response } = await dialog.showMessageBox(parent, {
        type: "info",
        title: "Bazaar",
        message: t[0],
        detail: t[1],
        buttons: [t[2], t[3]],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (response !== 0 || parent.isDestroyed() || BrowserWindow.getAllWindows().length !== 1) {
        deferredUntil = Date.now() + interval;
        return;
      }
      if (mac) autoUpdater.quitAndInstall();
      else {
        const { file, asset } = pending;
        if (!(await verifyFile(file, asset))) throw Error("Invalid staged update");
        if (parent.isDestroyed() || BrowserWindow.getAllWindows().length !== 1) return;
        const child = spawn(file, ["/BAZAARUPDATE=" + process.pid], {
          detached: true,
          stdio: "ignore",
          cwd: dir,
          windowsHide: false,
        });
        await new Promise((resolve, reject) => {
          child.once("error", reject);
          child.once("spawn", resolve);
        });
        child.unref();
        app.quit();
      }
    } catch {
      pending = null;
      deferredUntil = Date.now() + interval;
      if (!parent.isDestroyed())
        await dialog.showMessageBox(parent, { type: "warning", message: t[4] });
    } finally {
      prompting = false;
    }
  }
  const show = () => {
    void offer().catch(() => {});
  };
  if (mac) {
    autoUpdater.on("error", () => {
      busy = false;
    });
    autoUpdater.on("update-not-available", () => {
      busy = false;
    });
    autoUpdater.on("update-downloaded", () => {
      busy = false;
      pending = {};
      show();
    });
  }
  async function check() {
    if (busy) return;
    if (pending) return show();
    busy = true;
    try {
      if (mac) {
        if (!configured) {
          autoUpdater.setFeedURL({ url: base + "macos.json", serverType: "json" });
          configured = true;
        }
        autoUpdater.checkForUpdates();
        return;
      }
      const asset = verifyWindows(await readFeed(), app.getVersion());
      if (asset) {
        const file = await stageWindows(asset, dir);
        pending = { file, asset };
        show();
      }
      busy = false;
    } catch {
      busy = false;
    }
  }
  if (!mac) {
    // Only remove this updater's old files, never user documents.
    fs.readdir(dir)
      .then((names) =>
        Promise.all(
          names
            .filter(
              (name) =>
                /^Bazaar-\d+\.\d+\.\d+-x64\.exe(\.part)?$/.test(name) &&
                (name.endsWith(".part") || name === "Bazaar-" + app.getVersion() + "-x64.exe"),
            )
            .map((name) => fs.rm(path.join(dir, name), { force: true })),
        ),
      )
      .catch(() => {});
  }
  app.on("browser-window-focus", show);
  setTimeout(check, 15000).unref();
  setInterval(check, interval).unref();
  return check;
}
module.exports = { startUpdates };
