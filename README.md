# LuCI Status Network Devices

Кастомная вкладка `Статус -> Устройства в сети` для OpenWrt/Routerich.

Пакет добавляет:
- список устройств с именем, IPv4, MAC и типом подключения;
- определение `LAN / Wi-Fi / via <mesh/downstream node>`;
- вкладку `Узлы mesh-сети`;
- переименование и удаление через `Постоянную аренду`;
- быстрый маршрут устройства через существующие секции ZeroBlock;
- историю трафика `1 час / 24 часа / 7 дней`;
- показ offline-устройств только из static DHCP.

## Структура репозитория

- `src/` — исходники вкладки
- `packaging/build_ipk.py` — сборка `.ipk` для OpenWrt 24.10 и старше
- `packaging/build_apk.py` — сборка `.apk` для OpenWrt 25.12 и новее
- `APK_INSTALL.md` — короткая инструкция по установке `.apk`

## Зависимости на роутере

- `luci-base`
- `rpcd`
- `rpcd-mod-file`
- `iwinfo`
- `uclient-fetch`

## Сборка пакетов

Требование: Python 3.

### IPK для OpenWrt 24.10 и старше

```powershell
python .\packaging\build_ipk.py
```

Результат:
- `dist/luci-status-network-devices_<version>_all.ipk`
- `dist/luci-status-network-devices_<version>_all.ipk.sha256`

### APK для OpenWrt 25.12 и новее

Unsigned сборка:

```powershell
python .\packaging\build_apk.py
```

Подписанная сборка:

```powershell
python .\packaging\build_apk.py --sign-key <private-key> --pubkey-name <name>.rsa.pub --pubkey-out .\dist\<name>.rsa.pub
```

Результат:
- `dist/luci-status-network-devices-<version>.apk`
- `dist/luci-status-network-devices-<version>.apk.sha256`
- публичный ключ `.rsa.pub`, если указан `--pubkey-out`

## Установка

### OpenWrt 24.10 и старше

Через LuCI:
1. `Система -> Программное обеспечение`
2. `Установить пакет`
3. выбрать `.ipk`

Через shell:

```sh
opkg install /tmp/luci-status-network-devices_<version>_all.ipk
```

### OpenWrt 25.12 и новее

Сначала добавить публичный ключ подписи в:

- `/etc/apk/keys/`

Потом установить `.apk` через LuCI или shell:

```sh
apk add /tmp/luci-status-network-devices-<version>.apk
```

Готовая короткая инструкция лежит в:

- `APK_INSTALL.md`

## Проверка пакетов

### IPK

```powershell
tar -tf .\dist\luci-status-network-devices_<version>_all.ipk
```

Ожидается:
- `./debian-binary`
- `./data.tar.gz`
- `./control.tar.gz`

### APK

```powershell
tar -tf .\dist\luci-status-network-devices-<version>.apk
```

Ожидается:
- `.SIGN.RSA...` для подписанного пакета
- `.PKGINFO`
- `.post-install`
- payload-файлы пакета

## Примечания

- shell-файлы должны оставаться в LF
- при изменении функционала повышайте версию пакета
- для `apk` установка через LuCI требует доверенного ключа в `/etc/apk/keys/`
