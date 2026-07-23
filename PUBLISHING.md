# Публикация

## Что публиковать

В репозитории хранятся исходники и сборочные скрипты. Готовые IPK лучше прикладывать к GitHub Releases, а не коммитить в репозиторий постоянно.

## Версия

Актуальный путь выпуска:

1. Поднять `DEFAULT_VERSION` в `packaging/build_ipk.py`.
2. Убедиться, что SDK-layout синхронизируется через `packaging/export_sdk_package.py`.
3. Собрать IPK.
4. Проверить синтаксис, metadata и payload.
5. Проверить `opkg --noaction install` на целевом роутере.

Для R31 версия: `1.0.4-r31`.

## Сборка

```powershell
node --check .\src\network_devices.js
python .\packaging\build_ipk.py --version 1.0.4-r31
```

Ожидаемые артефакты:
- `dist/luci-status-network-devices_1.0.4-r31_all.ipk`
- `dist/luci-status-network-devices_1.0.4-r31_all.ipk.sha256`

## Проверка пакета

Проверить верхний контейнер:

```powershell
tar -tf .\dist\luci-status-network-devices_1.0.4-r31_all.ipk
```

Ожидается:
- `./debian-binary`
- `./data.tar.gz`
- `./control.tar.gz`

В `control` должна быть версия `1.0.4-r31`, а payload должен содержать LuCI JS, helper-скрипты, ACL/menu JSON, init script и `tailscale.svg`.

## Важно

- APK-сборка для этого модуля отключена. Не публиковать APK-артефакты.
- Не добавлять `/etc/config/network_devices` в conffiles/payload.
- Не возвращать пароли репитеров в UI/cache/debug.
- Не делать безусловный `rpcd/uhttpd restart` для обычного обновления JS/helper-файлов.
