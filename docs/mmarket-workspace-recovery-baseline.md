# Исходные сбои тестов MMarket

Оба сбоя воспроизведены на исходном коммите `e0e3f8b75cedf7fff53a2bb154a9004b10ffc8b4` в отдельной копии исходников, без доступа к данным продавцов и без запросов к MMarket. Команда: `pnpm exec vitest run tests/unit/integration-workspace-recovery.test.tsx`. Результат: 60 прошли, 2 не прошли.

| Сценарий | Фактический результат |
| --- | --- |
| `keeps the saved MMarket token out of browser autofill unless replacement is requested` | Кнопка `mMarketSettings.connection.editSavedToken` отсутствует в тестовом дереве доступности. |
| `integration workspace recovery > recovers M-market products using only its failed read query` | Тест не нашёл `role="alert"` после ошибки запроса товаров. |

Сырые результаты локального прогона: `.local/qa-110/vitest-mmarket-baseline.log`. Это отдельные сбои тестового сценария интеграции; причина в рабочем интерфейсе MMarket по этому прогону не установлена.
