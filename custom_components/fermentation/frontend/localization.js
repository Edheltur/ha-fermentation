const TEXT = {
  ru: {
    scheduled: "Брожение ещё не началось",
    active: (elapsed) => `Брожение идёт ${elapsed}`,
    finished: (elapsed) => `Брожение завершено за ${elapsed}`,
    remaining: (left) => `осталось ${left}`,
    choose: "Выберите ферментацию", empty: "Нет доступных ферментаций",
    delta: "Изменение плотности за 24 часа",
    brix: "Плотность", temperature: "Температура", chartAbv: "Алкоголь",
    period: "Период графика", fullHistory: "Полная история", loading: "Загрузка истории…",
    noHistory: "Нет записанной истории",
    apex: "Установите и загрузите ресурс apexcharts-card для просмотра графика.",
    error: "Не удалось загрузить данные", historyError: "Не удалось загрузить историю",
    start: "Старт", finish: "Финиш", setStart: "Указать старт", setFinish: "Указать финиш",
    samples: "Ручные пробы", hydrometer: "АС-3, °Bx", sample_temperature: "Температура пробы, °C",
    refractometer: "Рефрактометр, °Bx", ph: "pH", clear: "Очистить значение",
    confirmClear: "Очистить это значение пробы?", clearError: "Не удалось очистить значение пробы",
    outsideTable: "Вне таблицы поправок АС-3", attenuation: "Видимая степень сбраживания",
    final_abv: "Итоговый алкоголь", refractometer_abv: "Алкоголь по рефрактометру",
    ogSource: "Источник OG", fgSource: "Источник FG", workingWcf: "Рабочий WCF",
    sampleWcf: "WCF по начальной пробе", hydrometerSource: "АС-3",
    normalizedSgSource: "Нормализованный SG",
    refractometerSource: "Рефрактометр", device: "Устройство ферментации", pill: "Устройство Pill",
    pending: "Загрузка ферментаций…", save: "Сохранить", cancel: "Отмена",
    dateError: "Не удалось сохранить дату",
  },
  en: {
    scheduled: "Fermentation has not started",
    active: (elapsed) => `Fermenting for ${elapsed}`,
    finished: (elapsed) => `Fermentation completed in ${elapsed}`,
    remaining: (left) => `${left} left`,
    choose: "Select a fermentation", empty: "No available fermentations",
    delta: "Gravity change over 24 hours",
    brix: "Gravity", temperature: "Temperature", chartAbv: "ABV",
    period: "Chart period", fullHistory: "Full history", loading: "Loading history…",
    noHistory: "No recorded history",
    apex: "Install and load the apexcharts-card resource to view the chart.",
    error: "Could not load data", historyError: "Could not load history",
    start: "Start", finish: "Finish", setStart: "Set start", setFinish: "Set finish",
    samples: "Manual samples", hydrometer: "AS-3, °Bx", sample_temperature: "Sample temperature, °C",
    refractometer: "Refractometer, °Bx", ph: "pH", clear: "Clear value",
    confirmClear: "Clear this sample value?", clearError: "Could not clear the sample value",
    outsideTable: "Outside the AS-3 correction table", attenuation: "Apparent attenuation",
    final_abv: "Final ABV", refractometer_abv: "Refractometer ABV",
    ogSource: "OG source", fgSource: "FG source", workingWcf: "Working WCF",
    sampleWcf: "WCF from initial sample", hydrometerSource: "AS-3",
    normalizedSgSource: "Normalized SG",
    refractometerSource: "Refractometer", device: "Fermentation device", pill: "Pill device",
    pending: "Loading fermentations…", save: "Save", cancel: "Cancel",
    dateError: "Could not save the date",
  },
};

const ABV_RU = "% об.";

export function durationText(seconds, locale, style = "long") {
  const totalHours = Math.max(0, Math.floor(seconds / 3600));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (Intl.DurationFormat) {
    return new Intl.DurationFormat(locale, { style, hoursDisplay: days ? "auto" : "always" })
      .format({ days, hours });
  }

  const unitText = (value, unit) => new Intl.NumberFormat(locale, {
    style: "unit", unit, unitDisplay: style,
  }).format(value);
  const parts = [];
  if (days) parts.push(unitText(days, "day"));
  if (hours || !days) parts.push(unitText(hours, "hour"));
  return new Intl.ListFormat(locale, { style, type: "unit" }).format(parts);
}

export function fermentationStatus(batch, status, now, t, locale) {
  if (status === "scheduled") return t.scheduled;

  const compact = (seconds) => durationText(seconds, locale, "narrow").replace("д.", "д");
  if (status === "finished") return t.finished(compact(batch.end - batch.start));

  const elapsed = t.active(compact(now - batch.start));
  return batch.end == null ? elapsed : `${elapsed}, ${t.remaining(compact(batch.end - now))}`;
}

export function textFor(locale) {
  return locale.split("-")[0] === "ru" ? TEXT.ru : TEXT.en;
}

export function abvUnit(locale) {
  return locale.split("-")[0] === "ru" ? ABV_RU : "%";
}

export function formatNumber(value, locale, precision = 0, unit = "", sign = "auto") {
  if (value == null) return "—";
  const digits = new Intl.NumberFormat(locale, {
    minimumFractionDigits: precision, maximumFractionDigits: precision, signDisplay: sign,
  }).format(value);
  return unit ? `${digits} ${unit}` : digits;
}

export function formatDate(timestamp, locale, timeZone) {
  return new Intl.DateTimeFormat(locale, {
    timeZone, dateStyle: "medium",
  }).format(timestamp * 1000);
}

export function formatBadgeDate(timestamp, now, locale, timeZone) {
  const value = timestamp * 1000;
  const dateOptions = { timeZone, day: "numeric", month: "short" };
  const dateWithYear = new Intl.DateTimeFormat(locale, { ...dateOptions, year: "numeric" });
  const year = (parts) => parts.find(({ type }) => type === "year" || type === "relatedYear")?.value;
  const parts = dateWithYear.formatToParts(value);
  if (parts.at(-2)?.type === "year" && parts.at(-1).type === "literal") parts.pop();
  const date = year(parts) === year(dateWithYear.formatToParts(now))
    ? new Intl.DateTimeFormat(locale, dateOptions).format(value)
    : parts.map(({ value: part }) => part).join("");
  const time = new Intl.DateTimeFormat(locale, { timeZone, timeStyle: "short" }).format(value);
  return `${date} ${time}`;
}
