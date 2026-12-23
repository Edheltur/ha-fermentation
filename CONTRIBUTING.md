# Разработка ha-fermentation

[Описание продукта и установка](README.md) · [Контракт для внешних интеграций](docs/config-flow.md).

## Окружение и проверки

В окружении с Python 3.14 установите зависимости из [requirements-dev.txt](requirements-dev.txt). Для проверки JavaScript требуется Node.js 22+.

Из корня репозитория:

```sh
python -m pip install -r requirements-dev.txt
ruff check .
ruff format --check .
python -m pytest
node --test tests/test_dashboard.mjs
```

Последняя команда проверяет подготовку данных графика. Настройки Ruff и pytest находятся в [pyproject.toml](pyproject.toml).

[Workflow Checks](.github/workflows/checks.yml) выполняет эти же проверки на Python 3.14 и Node.js 22 при PR и push в main.

## Структура репозитория

- [custom_components/fermentation/](custom_components/fermentation/) — интеграция Home Assistant: создание партий, сущности, расчёты, отчёты и локализация.
- [custom_components/fermentation/frontend/](custom_components/fermentation/frontend/) — карточка, графики и обработка истории.
- [tests/](tests/) — проверки Python и JavaScript.
- [docs/config-flow.md](docs/config-flow.md) — контракт создания партии и чтения её показателей другими интеграциями.

## Совместимость

Минимальная версия Home Assistant указана в [hacs.json](hacs.json), версия интеграции — в [manifest.json](custom_components/fermentation/manifest.json). Тестовая версия Home Assistant и инструменты разработки закреплены в requirements-dev.txt.
