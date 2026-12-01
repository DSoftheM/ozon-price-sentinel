# Ozon Price Sentinel

A Chrome Manifest V3 extension that builds a local price history for Ozon products and alerts you when the target price is reached or a product is close to its recorded low.

## Install

1. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
2. Click **Load unpacked** and select this folder.
3. Open an Ozon product page. Once it has loaded, click the blue **Track price** button in the lower-right corner.
4. Click the extension icon to see the watchlist, mini price charts, edit targets, or export CSV. Use **Settings** to set the near-minimum percentage and sound.

## Notes

- Price history is stored locally in Chrome. When Google Drive sync is connected, the extension also stores compressed backups in the application data folder of the selected Google account.
- Ozon regularly changes its page markup. The extractor tries structured product data first and uses visible price elements as a fallback. If it cannot see a price, reload the product page after it finishes loading.
- Chrome service workers cannot silently fetch authenticated/dynamic Ozon prices reliably. The scheduled check refreshes tracked Ozon tabs that are open; visiting any tracked page records its latest price.

## Google Drive на нескольких компьютерах

1. На основном компьютере обновите расширение в той же папке и откройте **Настройки → Google Drive**. Скопируйте адрес перенаправления.
2. В [Google Cloud Console](https://console.cloud.google.com/) выберите проект и включите **Google Drive API**. В Google Auth Platform настройте экран согласия. Для внешнего приложения в режиме Testing добавьте свой Google-аккаунт в Test users.
3. В разделе Clients создайте OAuth-клиент типа **Web application**. Добавьте скопированный адрес в **Authorized redirect URIs**. В расширение вводится только **Client ID**.
4. Нажмите **Подключить Google Диск** и войдите в аккаунт. Проверьте время последней успешной синхронизации. На втором компьютере используйте тот же Client ID и аккаунт. Если адрес перенаправления отличается, добавьте его в тот же OAuth-клиент.
5. После подключения локальные и облачные данные объединяются. Изменения отправляются с небольшой задержкой, проверка других устройств выполняется каждые пять минут, пока работает Chrome. **Синхронизировать сейчас** запускает обмен сразу.
6. **Скачать предыдущие копии** позволяет сохранить одну из пяти последних версий каждого компьютера в JSON. Восстановить её можно через обычный импорт. **Отключить** останавливает обмен на текущем ПК и сохраняет копии на Диске.
