import { defaultLocale, normalizeLocale } from "@/lib/locales";

const installation = {
  ru: {
    title: "Установить Bazaar",
    choose: "Выберите устройство",
    browser: "Установить из браузера",
    installed: "Bazaar уже установлен",
    open: "Открыть Bazaar",
    store: "Открыть в App Store",
    files: {
      Android: "Android · 1.0.1 · 25 МБ",
      macOS: "Apple silicon · macOS 13+ · 113 МБ",
      Windows: "Windows x64 · 111 МБ",
    },
    dmg: "Скачать DMG",
    exe: "Скачать EXE",
    apk: "Скачать APK",
    Windows: "В Chrome или Edge откройте меню ⋯ и выберите установку Bazaar как приложения.",
    macOS: "В Safari выберите «Файл» → «Добавить в Dock». Нужна macOS 14 или новее.",
    Android:
      "Откройте bazaar.kg в Chrome на Android. В меню ⋮ выберите «Добавить на главный экран», затем «Установить».",
  },
  kg: {
    title: "Bazaar’ды орнотуу",
    choose: "Түзмөктү тандаңыз",
    browser: "Браузерден орнотуу",
    installed: "Bazaar орнотулган",
    open: "Bazaar’ды ачуу",
    store: "App Store’дон ачуу",
    files: {
      Android: "Android · 1.0.1 · 25 МБ",
      macOS: "Apple silicon · macOS 13+ · 113 МБ",
      Windows: "Windows x64 · 111 МБ",
    },
    dmg: "DMG жүктөп алуу",
    exe: "EXE жүктөп алуу",
    apk: "APK жүктөп алуу",
    Windows:
      "Chrome же Edge браузеринде ⋯ менюсун ачып, Bazaar’ды колдонмо катары орнотууну тандаңыз.",
    macOS:
      "Safari браузеринде «Файл» → «Добавить в Dock» тандаңыз. macOS 14 же андан жаңы версия керек.",
    Android:
      "Android түзмөгүндө bazaar.kg сайтын Chrome аркылуу ачыңыз. ⋮ менюсунан «Башкы экранга кошуу», анан «Орнотуу» дегенди тандаңыз.",
  },
  en: {
    title: "Install Bazaar",
    choose: "Choose your device",
    browser: "Install from browser",
    installed: "Bazaar is already installed",
    open: "Open Bazaar",
    store: "View on the App Store",
    files: {
      Android: "Android · 1.0.1 · 25 MB",
      macOS: "Apple silicon · macOS 13+ · 113 MB",
      Windows: "Windows x64 · 111 MB",
    },
    dmg: "Download DMG",
    exe: "Download EXE",
    apk: "Download APK",
    Windows: "Open the Chrome or Edge menu and choose to install Bazaar as an app.",
    macOS: "In Safari, choose File → Add to Dock. Requires macOS 14 or later.",
    Android: "Open bazaar.kg in Chrome on Android. Tap ⋮, then Add to Home screen and Install.",
  },
};

export const getInstallCopy = (locale: string) =>
  installation[normalizeLocale(locale) ?? defaultLocale];
