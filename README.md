# LuCI Status Network Devices

Кастомная вкладка `Статус -> Устройства в сети` для OpenWrt/Routerich.

Пакет добавляет:
- список устройств с именем, IPv4, MAC и типом подключения;
- определение `LAN / Wi-Fi / via <mesh/downstream node>`;
- отдельную вкладку `Узлы mesh-сети`;
- переименование и удаление через `Постоянную аренду`;
- быстрый маршрут устройства через существующие секции ZeroBlock;
- историю трафика по окнам `1 час / 24 часа / 7 дней`;
- показ offline-устройств только из статических DHCP-записей.

## Содержимое репозитория

- `src/` — исходники пакета;
- `packaging/build_ipk.py` — сборка `.ipk`;
- `dist/` — готовые пакеты после сборки.

## Зависимости на роутере

Пакет рассчитывает на наличие:
- `luci-base`
- `rpcd`
- `rpcd-mod-file`
- `iwinfo`
- `uclient-fetch`

## Сборка пакета

Требования на машине сборки:
- Python 3

Команда:

```powershell
python .\packaging\build_ipk.py
```

Результат:
- `dist/luci-status-network-devices_<version>_all.ipk`
- `dist/luci-status-network-devices_<version>_all.ipk.sha256`

## Установка на роутер

Через LuCI:
1. `Система -> Программное обеспечение`
2. `Установить пакет`
3. выбрать `.ipk`

Через shell:

```sh
opkg install /tmp/luci-status-network-devices_<version>_all.ipk
```

## Важные замечания

- Shell-файлы должны оставаться в LF, не в CRLF.
- Перед публичной публикацией определитесь с лицензией и добавьте её в репозиторий.
- Если вы меняете функционал вкладки, пересобирайте `.ipk` с новой версией.

## Проверка пакета

Минимальная локальная проверка:

```powershell
tar -tf .\dist\luci-status-network-devices_<version>_all.ipk
```

Ожидается:
- `./debian-binary`
- `./data.tar.gz`
- `./control.tar.gz`

Проверка на роутере:

```sh
opkg install --noaction /tmp/luci-status-network-devices_<version>_all.ipk
```
