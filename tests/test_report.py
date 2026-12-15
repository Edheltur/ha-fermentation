"""Report formatting regressions independent of the Home Assistant runtime."""

import pytest

from custom_components.fermentation.calculation import gravity_results
from custom_components.fermentation.report import Report, duration_text


@pytest.mark.parametrize(
    ("language", "expected"),
    [
        (
            "ru-RU",
            "Test batch\nФерментация · 1–2 января 2024 · 1 день 2 ч\n\n"
            "Note\n\nНачальная проба\nТемпература пробы: 21,5 °C\npH: 0,00\n\n"
            "Конечная проба не внесена",
        ),
        (
            "en",
            "Test batch\nFermentation · 1–2 January 2024 · 1 day 2 h\n\n"
            "Note\n\nInitial sample\nSample temperature: 21.5 °C\npH: 0.00\n\n"
            "Final sample not entered",
        ),
    ],
)
def test_report_formatting(language: str, expected: str) -> None:
    start = 1704067200
    end = start + 26 * 3600
    data = {
        "start": start,
        "end": end,
        "description": "Note",
        "initial_sample_temperature": 21.5,
        "initial_ph": 0,
    }
    assert (
        Report("Test batch", data, end, "UTC", language, gravity_results(data)).render() == expected
    )


@pytest.mark.parametrize(
    ("seconds", "russian", "expected"),
    [
        (0, True, "0 ч"),
        (2 * 3600, False, "2 h"),
        (2 * 86400, True, "2 дня"),
        (11 * 86400, True, "11 дней"),
        (21 * 86400, True, "21 день"),
        (2 * 86400, False, "2 days"),
    ],
)
def test_duration_formatting(seconds: int, russian: bool, expected: str) -> None:
    assert duration_text(seconds, russian) == expected
