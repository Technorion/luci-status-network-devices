# Установка на OpenWrt 25.12+ (APK)

Нужны два файла:

- `technorion@luci-status-network-devices-20260422.rsa.pub`
- `luci-status-network-devices-1.0.2-r2.apk`

## Шаг 1. Добавить доверенный ключ

Скопируйте файл `technorion@luci-status-network-devices-20260422.rsa.pub` на роутер в каталог:

`/etc/apk/keys/`

Пример через SSH/SCP:

```sh
scp technorion@luci-status-network-devices-20260422.rsa.pub root@192.168.1.1:/etc/apk/keys/
```

## Шаг 2. Установить пакет

После этого пакет можно ставить обычным способом через LuCI:

- `Система -> Программное обеспечение -> Установить пакет`
- выбрать файл `luci-status-network-devices-1.0.2-r2.apk`

Или через SSH:

```sh
apk add /tmp/luci-status-network-devices-1.0.2-r2.apk
```

Если пакет уже загружен в `/tmp`.

## Важно

Если не добавить `.rsa.pub` в `/etc/apk/keys/`, установка через LuCI завершится ошибкой:

`UNTRUSTED signature`
