# LuCI Status Network Devices

Кастомная вкладка `Статус -> Устройства в сети` для OpenWrt/RouteRich.

Пакет добавляет:
- список сетевых устройств с именем, IP, MAC, регистрацией и типом подключения;
- определение `LAN`, `Wi-Fi`, `Tailscale` и `via <repeater>`;
- вкладку `Репитеры` с сохранением узлов, проверкой авторизации и опросом topology data;
- управление постоянной DHCP-арендой и именем устройства;
- быстрый доступ к правилам контроля доступа;
- назначение маршрута устройства через существующие секции ZeroBlock;
- приоритет трафика, если на роутере установлен `qosify`;
- историю трафика за `1 час / 24 часа / 7 дней`;
- переключатели показа отключённых и Tailscale-устройств;
- отладочный лог для диагностики работы страницы.

## Структура

- `src/` - исходники LuCI-страницы, helper-скриптов и ACL/menu.
- `packaging/build_ipk.py` - актуальная сборка OpenWrt IPK.
- `packaging/export_sdk_package.py` - экспорт `src/` в SDK-layout.
- `packaging/release_manifest.py` - единая ревизия и манифест состава.
- `packaging/verify_release.py` - сверка исходников и готового IPK.
- `sdk/luci-status-network-devices/` - SDK-layout для совместимости.
- `release/` - каноническая версия, зарегистрированные отпечатки и сгенерированный манифест.
- `dist/` - готовые локальные артефакты сборки.

APK-сборка для этого модуля отключена. Файл `packaging/build_apk.py` оставлен только как явная защита от случайного запуска старого пути.

## Зависимости

Обязательные:
- `luci-base`
- `rpcd`
- `rpcd-mod-file`
- `iwinfo`
- `uclient-fetch`
- `lua`

Опциональные:
- `qosify` - включает управление приоритетом трафика.
- `luci.blockusers` - даёт live speed и источник для истории трафика; без него трафик и скорость отображаются как недоступные/нулевые.

## Сборка

Требования: Python 3 и зафиксированные build-зависимости.

```powershell
python -m pip install --target .\tmp\pydeps -r .\requirements-build.txt
```

```powershell
python .\packaging\build_ipk.py
```

Результат:
- `dist/luci-status-network-devices_<version>_all.ipk`
- `dist/luci-status-network-devices_<version>_all.ipk.sha256`

Текущая ревизия берётся только из `release/revision.json`. Для текущего набора файлов это R54 (`1.0.4-r54`); перед сборкой Python-сборщик проверяет, что этому номеру соответствует зарегистрированный отпечаток.

При изменении устанавливаемых файлов:

1. увеличить номер в `release/revision.json`;
2. выполнить `python .\packaging\release_manifest.py --write`;
3. выполнить `python .\packaging\release_manifest.py` и тесты;
4. только после этого собирать IPK.

Повторное использование существующей ревизии для другого набора файлов и присвоение одного набора двум ревизиям блокируются.

Полная локальная проверка:

```powershell
python .\tests\run_all.py
```

На OpenWrt реальное время холодного и тёплого снимка, объединение параллельных запросов и очистка временных файлов проверяются отдельно:

```sh
sh /tmp/test_topology_runtime_openwrt.sh
```

## Установка

Через LuCI:
1. `Система -> Программное обеспечение`
2. `Установить пакет`
3. выбрать `.ipk`

Через shell:

```sh
opkg install /tmp/luci-status-network-devices_<version>_all.ipk
```

## Проверка

Быстрая локальная проверка перед передачей пакета:

```powershell
node --check .\src\network_devices.js
python .\packaging\release_manifest.py
python .\packaging\verify_release.py
python .\tests\run_all.py
```

Функциональная проверка истории трафика выполняется на OpenWrt, где доступны
`lua` и `luci.jsonc`:

```sh
sh /tmp/test_traffic_history_openwrt.sh /usr/libexec/network-devices/traffic_history.sh
```

Проверка уже собранного пакета:

```powershell
python .\packaging\verify_release.py --ipk .\dist\luci-status-network-devices_<version>_all.ipk
```

Проверка установленного набора на роутере:

```sh
/usr/libexec/network-devices/release.sh status
```

## Примечания

- shell-файлы должны оставаться в LF;
- `/etc/config/network_devices` не поставляется как conffile и не должен затираться установщиком;
- обычные JS/helper-обновления не должны безусловно перезапускать `rpcd/uhttpd`;
- секреты репитеров не должны возвращаться в probe JSON, cache или frontend.
