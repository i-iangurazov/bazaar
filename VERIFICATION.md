# Проверка Bazaar POS 1.1.0

Все записи в PostgreSQL, локальная авторизация и StoreKit Testing используют синтетические данные. Внешних записей, отправок на review и загрузок в Apple не было. Файлы проверки: `.local/qa-110/`.

## Подписанный кандидат и подготовка отправки

- `ios-111128-signing.log`: `ARCHIVE SUCCEEDED`, `EXPORT SUCCEEDED`. `ipa-111128-verified.json`: ZIP, `codesign --verify --deep --strict`, App Store provisioning и entitlements подтверждены для `1.1.0/111128`, arm64, iOS 15+. IPA — `artifacts/mobile-release-1.1.0-111128-app-review/export/App.ipa`.
- С одобренной 111127 сравнены git-источник `1cb58182`, архив и отдельно локальные изменения того сборочного checkout. В 1.1.0 восстановлен review-only маршрут для отдельной Sandbox-сессии по тому же origin. Production web `e0e3f8b7` уже включает серверные Sandbox-ограничения. Выпуск iOS не меняет платежные API, тарифы или миграции относительно текущего web.
- `ios-111128-review-regression.log`: 508/508 тестов в 41 файле; `apple-111128-integration.log`: 190/190 тестов в 9 файлах на изолированной PostgreSQL. Swift-политика — 62 проверки App Review, по 55 staging и Debug. Повторный отдельный `pnpm typecheck`, lint изменённых файлов, i18n и валидация mobile прошли; ошибка типов была только в дубле `Element.animate` и исправлена без изменения проверок.
- Public production и изолированный web-кандидат проверены для User-Agent 1.0.0 и 1.1.0: `compatibility-client-110.log`, текущий Vercel alias и `release-gate` записаны. Реальная покупка не проводилась. `StoreKit-control-111127.xcresult` воспроизвел `notEntitled` до транзакции на обычном Simulator при параметрах 1.0.0/111127; это контроль упомянутой ошибки, не тест экспортированного production IPA.
- IAP: `.local/qa-110/iap-release-111128/readback-summary.json`, точные TSV, независимая текущая цена KGZ для прерванного `ATTACH` и неизменные исторические цены 931 позиции. [Согласование и откат](docs/bazaar-ios-1.1.0-release-approval.md).

## Повторная приёмка 1.1.0 (111128)

**Заголовки iOS.** На исходном кандидате WKWebView после смены темы и языка сохранил `env(safe-area-inset-top) = 62px`, но серверный ответ заменил `<html class>` на `dark`, потеряв `native-app native-ios`. Полноэкранные модальные окна и другие области с общими iOS-правилами переставали учитывать системную строку. Сервер теперь сохраняет эти классы для запросов от iOS-оболочки в каждой теме. `tests/unit/mobile-root-layout.test.tsx` воспроизвёл отсутствие классов до исправления и прошёл после него; отдельно проверены веб и Android. `https-wk-baseline.log` и `https-wk-candidate.log` содержат фактические классы и координаты.

**«Товары» на iPhone 17 Pro Max, iOS 26.5.** Измерение в WKWebView от события доверенного касания нижней вкладки до кадра с видимой карточкой. 1 первое открытие и 12 тёплых повторов на прогон, на тех же 30 синтетических товарах и локальном HTTPS. Второй прогон кандидата начат после перезапуска приложения. p95 — ближайший ранг (`ceil(0,95 × n)`); это лабораторная проверка, без оценки офлайн-режима или задержки внешней сети.

| WKWebView | Первое открытие, мс | Тёплый p50 / p95, мс | Каркас в тёплых повторах | Flight на касание |
| --- | ---: | ---: | ---: | ---: |
| `a70c8b1d` | 474 | 426 / 599 | 10 из 12 | 12 из 12 |
| Кандидат, прогон 1 | 207 | 116 / 175 | 0 из 12 | 0 из 12 |
| Кандидат, прогон 2 | 193 | 99 / 114 | 0 из 12 | 0 из 12 |

Полная предзагрузка iOS-маршрута «Товары» загружает оболочку без строк каталога. Авторизованный запрос каталога сохраняет существующую область, фильтры и обновление данных. Артефакты: `wk-products-summary.json`, `wk-before.mov`, `wk-after-light.mov`, `wk-after-repeat.mov`.

**Регрессии и архив.** Production build завершился успешно (`web-build-followup.log`). В реальном WKWebView после переключения KG → EN → RU и светлой/тёмной темы головная область приложения осталась от 62 px; заголовок полноэкранного журнала — от 78 px, кнопка «Закрыть» сработала. Проверены «Главная», товары, продажи, профиль, касса, запасы и оприходование. Повторены продажа `S-000003` на 100 KGS и сверка одной наличной оплаты и остатка 7 (`wk-candidate-sale-db.log`). Видео: `wk-candidate-workflows.mov`; снимки `wk-candidate-{journal,pos,sales,inventory,receiving}.png`. Playwright desktop/mobile: 7 маршрутов менеджера, переключение магазина и темы, сбой чтения и Retry, RU/KG/EN, выход и ограничение кассира (`web-regression-followup.log`). Целевой Vitest: 63/63 в 14 файлах (`vitest-followup.log`); lint, i18n и mobile validation прошли. `pnpm mobile:release ios unsigned production` выполнил `ARCHIVE SUCCEEDED`: `artifacts/mobile-release-1.1.0-111128/Bazaar-unsigned.xcarchive`; проверены arm64, `kg.bazaar.app`, 111128, iOS 15.0 и production origin.

Повтор `sh .local/qa-110/isolated-db-tests.sh`: 40/40 в пяти файлах на отдельной PostgreSQL (`integration-followup.log`). SHA-256 исполняемого файла `App`: `edc88ccf37434ccb2ab7d0f0d5f9a996161db1722a8216bd040737c7c744459f`.

**App Store Connect.** Официальный Playwright MCP прочитал одну вкладку, выбранную владельцем. iOS 1.0 `Ready for Distribution`, последняя видимая загрузка 1.0.0/111127, 111128 отсутствует. В `Non-Renewing Subscriptions` видны 931 черновая и 4 одобренные позиции; Product ID всех четырёх совпали с первой отправкой. Один iOS-черновик содержит ровно 36 Apple ID из первого пакета; 164 ещё не привязаны. Сверка: `asc-build-numbers.txt`, `asc-approved-items.txt`, `asc-first-batch-reconciled.json`. Записей и отправок не было.

**StoreKit Testing.** Повтор с номером 111128: 7/11 на iPhone 17e, iOS 26.5. Четыре сценария покупки снова остановились до транзакции. `storekitd` получил запросы к тестовой службе Xcode; вызовы `SKTestSession` вернули `SKInternalErrorDomain Code=3`, а покупка — `notEntitled`. Логи и результат: `storekit-followup-111128.log`, `storekit-followup-daemon.log`, `StoreKit-followup-111128.xcresult`. Apple зафиксировала исправление связи с тестовым окружением в 26.6 (`FB22500243`). Каталог Xcode на этом Mac не предлагает 26.6: `xcodebuild -downloadPlatform iOS -buildVersion 26.6` завершился с кодом 70 как с `arm64`, так и без него. Альтернативные образы 26.4 (8,46 GB) и 17.5 (7,34 GB) превышали доступное место; пробные загрузки остановлены. Тесты покупок и проверка подтверждения транзакций не ослаблялись.

## Исходная приёмка

| Проверка | Результат |
| --- | --- |
| `git fetch origin main` + `git rev-parse origin/main FETCH_HEAD` | Оба `e0e3f8b75cedf7fff53a2bb154a9004b10ffc8b4`. |
| `vercel inspect https://www.bazaar.kg` и `vercel api /v13/deployments/dpl_HQVuRU8PXArfwemaH4DxcTTRz7x6 --scope ilyas0707s-projects` | Production `READY`, тот же SHA; `/dashboard` без сессии возвращает 307 на login. |
| `shasum -a 256` + `Info.plist` / `capacitor.config.json` из IPA 111127 | SHA совпадает с исторической записью; 1.0.0, iOS 15, production origin и 11 Capacitor-плагинов. Исторический IPA также разрешает старый Apple review preview; новый Release сохраняет правило `www` из main. |
| `pnpm install --frozen-lockfile --prefer-offline --child-concurrency=1` | Node 22.23.4, pnpm 10.13.1; локальный `COREPACK_HOME`, lockfile неизменён. |
| `pnpm prisma:generate && pnpm prisma:migrate && pnpm test:stabilization:seed` | 170 миграций на новом локальном PostgreSQL, синтетические пользователи четырёх ролей, два магазина и 30 товаров. |
| `sh .local/qa-110/web-env.sh nice -n 10 pnpm build` (без изменений приложения) | Exit 0, 154 статические страницы. Лог `web-build-before.log`. |
| `pnpm exec cap sync ios` и `git diff --exit-code -- ios/App/CapApp-SPM/Package.swift` | До исправления sync создавал `.iOS(.v17)`; после исправления остаётся `.iOS(.v15)`. `plutil -lint` проходит. |
| `xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug -destination 'generic/platform=iOS Simulator' -derivedDataPath ios/DerivedData -jobs 2 CODE_SIGNING_ALLOWED=NO MARKETING_VERSION=1.1.0 build` | `BUILD SUCCEEDED`, Xcode 26.6, `MinimumOSVersion=15.0`; проверен локальный хост и канал `development`. |
| `pnpm exec vitest run tests/unit/mobile-route-motion.test.tsx tests/unit/mobile-more-menu-focus.test.tsx tests/unit/mobile-shell-source.test.ts` | Сначала 2 ожидаемых отказа для анимаций; после изменения 12/12 в трёх файлах, до добавления настройки предзагрузки. |
| `sh .local/qa-110/web-env.sh nice -n 10 pnpm build` (кандидат) | Exit 0, типы и lint в production build, 154 статические страницы. Лог `web-build-release.log`. |
| `pnpm i18n:check`, `pnpm mobile:validate`, `plutil -lint`, `git diff --check` | Прошли; mobile validate подтвердил production origin и 11 плагинов. |
| `sh .local/qa-110/isolated-db-tests.sh` | 40/40 в 5 файлах на отдельной PostgreSQL: проведение и возврат продажи, идемпотентность смены и кассовых движений, восстановление после ошибок фискализации с локальным mock, права, транспорт каталога. Лог `integration-release.log`. |
| `node .local/qa-110/web-regression.mjs` | 7 маршрутов менеджера на desktop 1440×900 и mobile 320×568; нет горизонтального overflow и необработанных ошибок JS. Переключение двух выданных магазинов, пустое состояние, сбой чтения и Retry, RU/KG/EN, светлая/тёмная темы и выход. Кассир перенаправляется с `/reports`. Лог `web-regression-acceptance.log`. |
| Полный `pnpm exec vitest run` | 5 620 passed, 4 failed, 1 854 skipped; один дополнительный файл не загрузился без Redis. Лог `vitest-release.log`. После удаления комментария из `.pbxproj` прошла совместимость с парсером Capacitor. `admin-access` 2/2 с изолированной БД; `loyalty-email-delivery` с Redis загрузился, но DB-сценарии в этом повторе пропущены. [Отдельная сверка MMarket](docs/mmarket-workspace-recovery-baseline.md). |
| Повторный целевой Vitest и `pnpm exec cap sync ios` после исправления `.pbxproj` | 42/42 в 11 файлах, включая доступ, навигацию и парсер Xcode-проекта. Sync прошёл и сохранил `.iOS(.v15)` без изменения `Package.swift`. Логи `vitest-release-targeted-final.log` и `cap-sync-final.log`. |

## Навигация: лабораторные замеры

Команда: `PLAYWRIGHT_BROWSERS_PATH="$PWD/.local/playwright" node scripts/qa/ios-navigation.mjs .local/qa-110/before-measured`. Chrome, эмуляция iPhone 15 с iOS User-Agent и без сторонних запросов, production-mode Next.js, локальная БД; без сетевого или CPU throttling. Один отдельный первый переход и восемь повторов каждого. «Отклик» — первое изменение стиля вкладки, её активного состояния или появление каркаса после `click`. «Готовность» — видимый список товаров или ожидаемое пустое/рабочее состояние целевого экрана. Это не замер физического iPhone или полевых пользователей.

| Маршрут | Первый отклик / готовность, мс | Тёплый отклик p50/p95, мс | Тёплая готовность p50/p95, мс |
| --- | ---: | ---: | ---: |
| Товары | 26 / 419 | 73 / 77 | 74 / 407 |
| Касса | 32 / 366 | 32 / 33 | 32 / 33 |
| Продажи | 34 / 65 | 32 / 33 | 32 / 33 |

Два тёплых открытия «Товаров» заняли 406–407 мс при ответе RSC за 29–30 мс. Первый переход в «Товары» загрузил 142 023 байт и 15 ресурсов; первичный сценарий login → Dashboard передал 570 222 байта JS. Замер на синтетическом каталоге без фото не характеризует загрузку фото реального каталога. Исходный JSON, видео и скриншоты — `.local/qa-110/before-measured/`.

Первый вариант с частичным Flight prefetch и отдельными `loading.tsx` дал тёплый p95 готовности 424 мс для «Товаров» и 347 мс для «Кассы», хотя выбранная вкладка менялась за 34 мс или быстрее. Этот вариант отклонён. Логи и видео сохранены в `.local/qa-110/after/` для диагностики; они относятся к промежуточной сборке.

Светлые снимки «Товаров» при одинаковом viewport (`before-measured/products.png` и `release-light/products.png`) визуально совпали; `ffmpeg ... -lavfi ssim` дал `1.000000`. Видео — `navigation.webm` в каждой из этих папок.

Финальный код: `--verify-motion` проверил открытие и закрытие «Ещё», возврат фокуса и отсутствие анимации с Reduce Motion. В повторных прогонах скрипт также проверил видимость карточки в мобильной раскладке и время показа каркаса.

| Маршрут | Первый отклик / готовность, мс, светлая | Тёплый отклик p50/p95, мс, светлая | Тёплая готовность p50/p95, мс, светлая | Тёплая готовность p50/p95, мс, тёмная |
| --- | ---: | ---: | ---: | ---: |
| Товары | 36 / 426 | 89 / 100 | 89 / 100 | 88 / 96 |
| Касса | 31 / 366 | 32 / 32 | 32 / 32 | 32 / 33 |
| Продажи | 37 / 65 | 33 / 34 | 33 / 34 | 34 / 48 |

Результаты из `release-diagnostic-light/` и `release-diagnostic/`; восемь повторов на маршрут. Светлый p95 отклика «Товаров» до округления — 100,2 мс. В обоих прогонах восемь тёплых открытий «Товаров» прошли без каркаса; на первом открытии он был виден примерно 274–276 мс. Первый светлый прогон `release-light/` дал «Товарам» рабочий p95 494 мс при отклике 63 мс. Поэтому целевые показатели подтверждены не во всех прогонах. На первичном login → Dashboard передано 574 539 байт JS (+4 317 байт к базе); ошибок JS в замерах нет.

## iOS Simulator

- Xcode 26.6 / iOS 26.5, iPhone 17e: запуск приложения, экран входа, системная клавиатура, вход менеджера через HTTPS с локальным корневым сертификатом только в этом Simulator; сервер подтвердил синтетическую сессию и `runtime_ready`.
- Прогон с промежуточной сборкой веба: главная, карточки товаров, пустая касса, пустой список заказов и возврат на главную. Просмотрены кадры переходов и экран товаров; нижняя навигация оставалась на месте. Длительность видео 14 с (`simulator-tabs.mov`); `simulator-products.png` и `simulator-transitions-contact.png`.
- Финальная сборка веба на iPhone 17 Pro Max: HTTPS-вход, четыре вкладки, меню «Ещё», переключение KG → EN → RU и DARK → LIGHT (сохранение сверено в локальной БД). Видео переходов `simulator-release-tabs.mov`; снимки `simulator-large-products.png`, `simulator-large-language-{KG,EN,RU}.png` и `simulator-large-theme-light-confirmed.png`. Видео Simulator позволяют сравнить переходы, но не дают калиброванного замера p50/p95 в WKWebView.
- На этом же iPhone 17 Pro Max и той же синтетической БД повторён маршрут «Главная → Товары → Касса → Продажи → Главная» для исходного и финального веб-кода. Просмотрены `simulator-{baseline,candidate}-comparison.mov` по кадрам; статичные экраны «Товаров» совпали (`SSIM 1.000000`). Исходная копия скомпилировалась и обслужила сценарий через обычный Next-сервер; финальная упаковка её `standalone` в каталоге временной копии не прошла из-за symlink на `node_modules` за пределами этой копии. Production build кандидата в рабочем каталоге прошёл полностью.
- `bazaar://orders` открыл заказы после системного подтверждения; выход из аккаунта вернул экран входа. Снимки `simulator-large-deeplink-orders.png` и `simulator-large-sign-out.png`.
- Касса: открыта синтетическая смена, выбран товар по 100 KGS, при попытке уйти появился диалог незавершённой продажи; после «Остаться» чек `S-000001` проведён наличными и найден в журнале. Независимая сверка БД: одна завершённая продажа, одна оплата 100 KGS, остаток 10 → 9. `simulator-sale-db.log`, `simulator-sale-navigation-guard.png`, `simulator-sale-completed.png`, `simulator-sale-journal.png`.
- На снимке полноэкранного журнала заголовок пересекается со статус-баром. Такое пересечение уже описано для этого экземпляра журнала в `docs/mobile/IOS_NATIVE_PAGE_QA.md`; успешное проведение продажи его не закрывает.
- Подсказка push отрисовалась; выбран вариант «Не сейчас». Это не тест фактической доставки. Пустые состояния не заменяют проверку кассовой операции.
- `xcodebuild ... -scheme AppStoreKitTests ... test` с `CODE_SIGNING_ALLOWED=NO`: компиляция и запуск тестов состоялись, но Keychain вернул `-34018`. Повтор с обычной локальной ad-hoc подписью (`CODE_SIGN_STYLE=Manual CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=YES CODE_SIGN_IDENTITY=- AD_HOC_CODE_SIGNING_ALLOWED=YES`, без профиля и команды) дал 7 проходов из 11: 6 Keychain-тестов и случай неизвестной транзакции. Четыре собственно покупки завершились `SKInternalErrorDomain Code=3` / `notEntitled` до создания транзакции. Полные результаты: `StoreKit-ad-hoc.xcresult` и `storekit-ad-hoc.log`.
- Apple [описывает и исправляет проблему подключения `SKTestSession`](https://developer.apple.com/documentation/ios-ipados-release-notes/ios-ipados-26_6-release-notes) на iOS 26.6 (`FB22500243`). Установленный runtime — 26.5. Диагноз согласуется с ошибкой, но успешная покупка на 26.6 здесь не проверена.
