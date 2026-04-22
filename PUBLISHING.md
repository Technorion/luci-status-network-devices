# Публикация на GitHub

## Что публиковать

В репозитории хранятся:
- исходники вкладки;
- сборщики `build_ipk.py` и `build_apk.py`;
- инструкции.

Готовые пакеты лучше выкладывать как GitHub Releases, а не коммитить в репозиторий постоянно.

## Базовый цикл

```powershell
git add .
git commit -m "Update package"
git push
```

## Если меняется версия пакета

1. Поднять `DEFAULT_VERSION` в нужном сборщике:
   - `packaging/build_ipk.py`
   - `packaging/build_apk.py`
2. Пересобрать пакет.
3. Проверить структуру.
4. Закоммитить и запушить.

## Сборка релиза

### Для OpenWrt 24.10 и старше

```powershell
python .\packaging\build_ipk.py
```

### Для OpenWrt 25.12 и новее

```powershell
python .\packaging\build_apk.py --sign-key <private-key> --pubkey-name <name>.rsa.pub --pubkey-out .\dist\<name>.rsa.pub
```

## Release на GitHub

1. Создать tag:

```powershell
git tag v<version>
git push origin v<version>
```

2. Создать Release на GitHub.
3. Приложить нужные артефакты:
   - `.ipk` и `.ipk.sha256` для 24.x
   - `.apk`, `.apk.sha256` и `.rsa.pub` для 25.x

## Важно

- для `.apk` через LuCI нужен доверенный ключ в `/etc/apk/keys/`
- unsigned `.apk` через LuCI не установится
- не публикуйте приватный signing key в репозитории
