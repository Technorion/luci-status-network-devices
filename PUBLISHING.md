# Публикация на GitHub

## Что нужно заранее

1. Установить Git на Windows.
2. Создать пустой репозиторий на GitHub.
3. Решить, будет репозиторий публичным или приватным.
4. Решить, будете ли вы хранить `.ipk` в репозитории или только в GitHub Releases.

Рекомендуемый вариант:
- исходники хранить в репозитории;
- `.ipk` выкладывать как Releases.

## Минимальный сценарий

Открыть терминал в корне этой папки и выполнить:

```powershell
git init
git add .
git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/<USERNAME>/<REPO>.git
git push -u origin main
```

## Если нужен новый релиз

1. Поднять `DEFAULT_VERSION` в `packaging/build_ipk.py`.
2. Собрать пакет:

```powershell
python .\packaging\build_ipk.py
```

3. Проверить пакет.
4. Закоммитить изменения.
5. Создать tag и push:

```powershell
git add .
git commit -m "Release <version>"
git tag v<version>
git push
git push origin v<version>
```

6. На GitHub создать Release и приложить:
- `.ipk`
- `.ipk.sha256`

## Что не стоит делать

- не публиковать репозиторий без проверки лицензии;
- не коммитить в репозиторий временные файлы и локальные кэши;
- не выкладывать `.ipk` со старой версией, если содержимое уже изменилось.
