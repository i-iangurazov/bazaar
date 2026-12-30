const { app, BrowserWindow, dialog, session, shell } = require("electron");
const { home, classify, classifyPopup, allowedPermission } = require("./policy.cjs");

const labels = {
  ru: [
    "Нет соединения с Bazaar",
    "Проверьте подключение к интернету.",
    "Повторить",
    "Закрыть",
    "Открыть в браузере?",
    "Открыть",
    "Отмена",
    "Разрешить доступ к камере или микрофону?",
    "Разрешить",
  ],
  ky: [
    "Bazaar менен байланыш жок",
    "Интернет байланышын текшериңиз.",
    "Кайталоо",
    "Жабуу",
    "Браузерден ачуу керекпи?",
    "Ачуу",
    "Жокко чыгаруу",
    "Камерага же микрофонго уруксат бересизби?",
    "Уруксат берүү",
  ],
  en: [
    "Cannot connect to Bazaar",
    "Check your internet connection.",
    "Retry",
    "Close",
    "Open in browser?",
    "Open",
    "Cancel",
    "Allow camera or microphone access?",
    "Allow",
  ],
};
let t = labels.en;
const prefs = {
  partition: "persist:bazaar",
  sandbox: true,
  nodeIntegration: false,
  contextIsolation: true,
  webSecurity: true,
  webviewTag: false,
  allowRunningInsecureContent: false,
  navigateOnDragDrop: false,
};
function configureSession() {
  const profile = session.fromPartition(prefs.partition);
  profile.setPermissionCheckHandler((web, permission, origin) =>
    allowedPermission(web?.getURL(), origin, permission),
  );
  profile.setPermissionRequestHandler((web, permission, respond, details) => {
    if (!details.isMainFrame || !allowedPermission(web.getURL(), details.requestingUrl, permission))
      return respond(false);
    if (permission !== "media") return respond(true);
    const parent = BrowserWindow.fromWebContents(web);
    if (!parent) return respond(false);
    dialog
      .showMessageBox(parent, { message: t[7], buttons: [t[8], t[6]], defaultId: 1, cancelId: 1 })
      .then(
        ({ response }) =>
          respond(response === 0 && !web.isDestroyed() && classify(web.getURL()) === "app"),
        () => respond(false),
      );
  });
}
function protect(win) {
  const web = win.webContents;
  async function external(url) {
    const result = await dialog.showMessageBox(win, {
      message: t[4],
      detail: new URL(url).origin,
      buttons: [t[5], t[6]],
      defaultId: 1,
      cancelId: 1,
    });
    if (result.response === 0) await shell.openExternal(url);
  }
  web.on("will-navigate", (e) => {
    const url = e.url;
    const kind = classify(url);
    if (kind === "app" || kind === "document") return;
    e.preventDefault();
    if (kind === "external") void external(url).catch(() => {});
  });
  web.on("will-redirect", (event) => {
    if (event.isMainFrame && classify(event.url) !== "app") event.preventDefault();
  });
  web.setWindowOpenHandler((details) => {
    const { url } = details;
    const kind = classifyPopup(web.getURL(), details);
    if (kind === "app" || kind === "document") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: { webPreferences: prefs, autoHideMenuBar: true },
      };
    }
    if (kind === "external") void external(url).catch(() => {});
    return { action: "deny" };
  });
  web.on("did-create-window", (child) => protect(child));
}
function launch() {
  const win = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 800,
    minHeight: 600,
    autoHideMenuBar: true,
    title: "Bazaar",
    webPreferences: prefs,
  });
  protect(win);
  let asking = false;
  async function retry() {
    if (asking || win.isDestroyed()) return;
    asking = true;
    const { response } = await dialog.showMessageBox(win, {
      message: t[0],
      detail: t[1],
      buttons: [t[2], t[3]],
      cancelId: 1,
    });
    asking = false;
    if (win.isDestroyed()) return;
    if (response === 0) void win.loadURL(home).catch(retry);
    else win.close();
  }
  win.webContents.on("did-fail-load", (_, code, _desc, _url, main) => {
    if (main && code !== -3) void retry();
  });
  void win.loadURL(home).catch((e) => {
    if (e.code !== "ERR_ABORTED") void retry();
  });
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.restore();
    win?.focus();
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.whenReady().then(() => {
    t = labels[app.getLocale().split("-")[0]] ?? labels.en;
    configureSession();
    launch();
    require("./updates.cjs").startUpdates(require("electron"));
    app.on("activate", () => {
      if (!BrowserWindow.getAllWindows().length) launch();
    });
  });
}
