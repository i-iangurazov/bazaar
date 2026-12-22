# Передача Bazaar POS iOS 1.1.0

Начните с [STATE.md](STATE.md) и [VERIFICATION.md](VERIFICATION.md). Рабочая ветка: `release/ios-1.1.0`; база: `e0e3f8b75cedf7fff53a2bb154a9004b10ffc8b4`.

## Сборка и откат

- Код навигации живёт в текущем веб-приложении. Существующий IPA 111127 получает совместимые веб-изменения после отдельно утверждённого веб-деплоя. Simulator использует локальный URL, штатный App Store Release — `https://www.bazaar.kg/dashboard`.
- Для локального кандидата выбран `111128`, отсутствующий в прочитанном списке App Store Connect. Перед подписанием снова сверить загрузки и доступность Apple Distribution. Локальная команда подписания и экспорта: `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer MOBILE_APP_VERSION=1.1.0 MOBILE_BUILD_NUMBER=111128 APPLE_TEAM_ID=<team> pnpm mobile:release ios signed production`. У репозиторного скрипта нет отправки.
- Готовый неподписанный архив `artifacts/mobile-release-1.1.0-111128/Bazaar-unsigned.xcarchive` собран командой `MOBILE_APP_VERSION=1.1.0 MOBILE_BUILD_NUMBER=111128 pnpm mobile:release ios unsigned production`. `ReleaseChannel.json` фиксирует production-адрес, номер и `uploadPerformed: false`. В локальной связке ключей есть Apple Development, но не Apple Distribution.
- Откат веба: в рамках отдельно разрешённого деплоя вернуть предыдущий проверенный production deployment, зафиксированный в `STATE.md`. Изменения навигации не требуют миграции БД. До отправки IPA достаточно снять кандидата; после публичного выпуска iOS нельзя понизить установленную сборку через App Store. При необходимости выпускается исправляющая версия с новым build number.
- Для локального воспроизведения используйте изолированные PostgreSQL/Redis и синтетический fixture из `scripts/stabilization/seed.ts`. Команды и результаты браузера, Simulator и Vitest указаны в `VERIFICATION.md`. Рабочие логи и видео хранятся в `.local/qa-110/`; локальный CA и его ключи не входят в релиз.

## App Store Connect

Локально сопоставлены 931 уникальная покупка и 5 пакетов `200/200/200/200/131` по контрольным суммам: 131 тариф и 800 временных апгрейдов, `NON_RENEWING_SUBSCRIPTION`, KGZ/USD; 4 покупки первого review исключены, product IDs и цены не изменялись. Это проверка файлов, не сверка с текущим состоянием Apple.

Исторический манифест и журнал: `~/Commercial/bazaar/.local/ios-release-20261111/review-111127-tariffs-first-20261127/`. Перед любым будущим изменением использовать поштучную сверку ниже и повторно проверить текущий черновик. Отправка на Review и публикация требуют отдельного разрешения.

Через выбранную владельцем вкладку и официальный Playwright MCP прочитаны TestFlight, опубликованный релиз и существующий iOS-черновик. В черновике ровно 36 Apple ID, все сопоставлены с первым пакетом. До его полного состава остаётся 164 позиции. Точный список: `.local/qa-110/asc-first-batch-reconciled.json`. Локальный журнал `ATTACH` сохранён как источник; readback не менял записи на стороне Apple.

## Аппаратная приёмка

Проверки на устройстве: камера на реальной этикетке, доставка APNs, системный Share/Files с целевыми приложениями, тактильная отдача и фактическое время переходов. Apple Sandbox (покупка, восстановление и возврат) требует отдельной приёмки. Сам `.storekit` также остаётся открытым: повторить `AppStoreKitTests` на runtime iOS 26.6 или новее и сохранить `.xcresult`. Локальный `.storekit` не создаёт платежей Apple.
