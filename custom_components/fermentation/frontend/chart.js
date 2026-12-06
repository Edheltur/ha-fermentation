import { historyWindow, loadHistory, SERIES } from "./history.js";

export const MIN_CHART_HEIGHT = 260;
const Y_AXIS_TICKS = 4;
const MIN_Y_SPAN = { brix: 2, temperature: 4, abv: 2 };

function chartSeriesName(t, role) {
  return role === "abv" ? t.chartAbv : t[role];
}

function minimumAxisBounds({ role, points }) {
  let low = Infinity;
  let high = -Infinity;
  for (const [, value] of points) {
    if (!Number.isFinite(value)) continue;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }

  const span = MIN_Y_SPAN[role];
  if (low === Infinity || high - low >= span) return { min: undefined, max: undefined };

  const step = span / Y_AXIS_TICKS;
  const min = Math.floor((low + (high - low - span) / 2) / step) * step;
  return { min, max: Math.max(min + span, Math.ceil(high / step) * step) };
}

function chartConfig(series, start, end, t, locale, timeZone, period, active, height) {
  // Anchor span.offset to a calendar boundary so a finished chart does not drift.
  const base = new Date(new Date().getFullYear(), 0, 1).getTime();
  const offset = start - base;
  // ApexCharts Card serializes its configuration and evaluates EVAL formatters after loading it.
  const dateFormat = (options) => `new Intl.DateTimeFormat(${JSON.stringify(locale)},
    ${JSON.stringify({ timeZone, ...options })}).format`;
  const numberOptions = (precision) => ({
    minimumFractionDigits: precision, maximumFractionDigits: precision,
  });
  const numberFormat = (precision, options = numberOptions(precision)) => `new Intl.NumberFormat(${JSON.stringify(locale)},
    ${JSON.stringify(options)}).format`;
  const date = { day: "numeric", month: "short" };
  const time = { hour: "2-digit", minute: "2-digit" };
  // Keep the end labels inside the chart even when all Y axes are hidden.
  const axisPadding = 17;
  const seriesUnits = series.map(({ unit }) => unit);
  const seriesNumberOptions = series.map(({ precision }) => numberOptions(precision));
  return {
    type: "custom:apexcharts-card",
    graph_span: `${end - start}ms`,
    span: { start: "year", offset: `${offset >= 0 ? "+" : ""}${offset}ms` },
    header: { show: false },
    series: series.map(({ role, entity, color, precision }) => ({
      entity, name: chartSeriesName(t, role), color, float_precision: precision,
      stroke_width: 1.5, stroke_dash: role === "abv" ? 5 : 0, curve: "smooth",
      extend_to: false, data_generator: "return entity.attributes.fermentation_points;",
    })),
    apex_config: {
      stroke: { lineCap: "round" },
      chart: {
        height, toolbar: { show: false }, zoom: { enabled: false }, animations: { enabled: false },
        events: {
          updated: `EVAL:function(chart) {
            chart.el.dispatchEvent(new CustomEvent("fermentation-chart-ready", {
              detail: chart, bubbles: true, composed: true
            }));
          }`,
        },
      },
      grid: {
        borderColor: "color-mix(in srgb, var(--primary-text-color) 25%, transparent)",
        padding: { left: axisPadding, right: axisPadding },
      },
      yaxis: series.map(({ role, color, precision, points }) => ({
        ...minimumAxisBounds({ role, points }),
        seriesName: chartSeriesName(t, role), opposite: role !== "brix",
        showAlways: false, decimalsInFloat: precision, tickAmount: Y_AXIS_TICKS,
        labels: {
          // A positive offset moves the right-side labels toward the plot.
          offsetX: role === "abv" ? 14 : 0,
          style: { colors: color },
          formatter: `EVAL:${numberFormat(precision, { maximumFractionDigits: precision })}`,
        },
      })),
      legend: {
        show: true, position: "bottom", onItemClick: { toggleDataSeries: true },
        formatter: `EVAL:function(name, { seriesIndex, w }) {
          const unit = ${JSON.stringify(seriesUnits)}[seriesIndex];
          const point = w.config.series[seriesIndex]?.data?.at(-1);
          const value = Array.isArray(point) ? point[1] : point?.y;
          if (!${active}) return name + ' · ' + unit;
          const options = ${JSON.stringify(seriesNumberOptions)}[seriesIndex];
          const formatted = Number.isFinite(value)
            ? new Intl.NumberFormat(${JSON.stringify(locale)}, options).format(value) : '—';
          return name + ': ' + formatted + ' ' + unit;
        }`,
      },
      xaxis: {
        axisBorder: { color: "var(--secondary-text-color)" },
        axisTicks: { color: "var(--secondary-text-color)" },
        labels: {
          rotate: 0, showDuplicates: false, hideOverlappingLabels: true,
          formatter: `EVAL:function(_value, timestamp) {
            const format = ${dateFormat(period === 1 ? time : { ...date, month: "numeric" })};
            return Number.isFinite(timestamp) ? format(timestamp) : '';
          }`,
        },
      },
      tooltip: {
        shared: true, intersect: false, hideEmptySeries: false,
        x: { formatter: `EVAL:${dateFormat({ ...date, ...time })}` },
        y: series.map(({ unit, precision }) => ({
          formatter: `EVAL:function(value) {
            return Number.isFinite(value)
              ? (${numberFormat(precision)})(value) + ${JSON.stringify(` ${unit}`)}
              : '—';
          }`,
        })),
      },
    },
  };
}

export class FermentationChart {
  constructor({ chart, chartFrame, historyMessage, historySpinner }, context) {
    this.chart = chart;
    this.chartFrame = chartFrame;
    this.historyMessage = historyMessage;
    this.historySpinner = historySpinner;
    this.context = context;
  }

  connect() {
    window.addEventListener("resize", this.resizeChart);
    customElements.whenDefined("apexcharts-card").then(() => this.refresh(true));
  }

  disconnect() {
    window.removeEventListener("resize", this.resizeChart);
    this.pendingChart = null;
  }

  invalidate() {
    this.chartKey = null;
  }

  reset() {
    this.pendingChart = null;
    this.chartKey = null;
    this.historySnapshot = null;
  }

  clearSelection() {
    this.pendingChart = null;
    this.clearChart();
  }

  resizeChart = () => {
    const height = this.chartFrame.clientHeight;
    if (height && this.apexChart && this.chartHeight !== height) {
      this.chartHeight = height;
      this.apexChart.updateOptions({ chart: { height } }, false, false);
    }
  };

  mountChart(series, start, end) {
    const { hass, t, locale, period, status } = this.context();
    this.chartHeight = this.chartFrame.clientHeight || MIN_CHART_HEIGHT;
    const apex = document.createElement("apexcharts-card");
    apex.setConfig(chartConfig(series, start, end, t, locale,
      hass.config.time_zone, period, status === "active", this.chartHeight));
    const states = { ...hass.states };
    for (const { entity, points } of series) {
      states[entity] = { ...states[entity],
        attributes: { ...states[entity]?.attributes, fermentation_points: points } };
    }
    apex.hass = { ...hass, states, locale: { ...hass.locale, time_zone: "local" } };
    apex.addEventListener("fermentation-chart-ready", ({ detail }) => {
      if (this.chart.firstChild !== apex) return;
      this.historyMessage.replaceChildren();
      this.apexChart = detail;
      this.resizeChart();
    }, { once: true });
    this.chart.replaceChildren(apex);
    // The embedded chart uses the Fermentation card as its surface.
    const style = document.createElement("style");
    style.textContent = `
      ha-card {
        background: transparent !important;
        border: 0 !important;
        box-shadow: none !important;
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
      }
      ha-card::before, ha-card::after { content: none !important; }
    `;
    apex.shadowRoot?.append(style);
  }

  clearChart() {
    this.apexChart?.destroy();
    this.apexChart = null;
    this.chartSeries = null;
    this.chart.replaceChildren();
  }

  async refresh(force = false) {
    const { connected, batch, status, period, hass, locale, t, coverage } = this.context();
    if (!connected || !batch || status === "scheduled") {
      this.reset();
      this.clearChart();
      return;
    }
    const [start, end] = historyWindow(batch, period, Date.now());
    const series = SERIES.filter(({ role }) => batch.roles[role])
      .map((item) => ({ ...item, entity: batch.roles[item.role] }));
    const key = JSON.stringify([batch.id, batch.start, batch.end, status, period,
      series, locale, hass.config.time_zone,
      coverage?.recorder, start < coverage?.oldest * 1000]);
    if (this.pendingChart?.key === key || (key === this.chartKey && !force)) return;
    if (key !== this.chartKey) {
      this.historySnapshot = null;
      this.clearChart();
      this.historySpinner.setAttribute("aria-label", t.loading);
      this.historyMessage.replaceChildren(this.historySpinner);
    }
    this.chartKey = key;
    if (!customElements.get("apexcharts-card")) {
      this.pendingChart = null;
      this.historyMessage.textContent = t.apex;
      return;
    }
    const request = { key };
    this.pendingChart = request;
    try {
      const result = await loadHistory(hass, series, start, end, coverage, this.historySnapshot);
      if (this.pendingChart !== request) return;
      this.historySnapshot = result.snapshot;
      if (!result.series.length) {
        this.clearChart();
        this.historyMessage.textContent = this.context().t.noHistory;
        return;
      }
      const chartSeries = result.series.map(({ entity }) => entity).join(",");
      if (this.apexChart && this.chartSeries === chartSeries) {
        await this.apexChart.updateOptions({
          xaxis: { min: start, max: end },
          // ApexCharts replaces the axis array, so keep the existing formatters and styles.
          yaxis: this.apexChart.w.config.yaxis.map((axis, index) => ({
            ...axis, ...minimumAxisBounds(result.series[index]),
          })),
          series: result.series.map(({ role, points }) => ({ name: chartSeriesName(this.context().t, role), data: points })),
        }, false, false);
      } else {
        this.mountChart(result.series, start, end);
        this.chartSeries = chartSeries;
      }
      if (this.pendingChart === request && this.apexChart) this.historyMessage.replaceChildren();
    } catch {
      if (this.pendingChart !== request) return;
      this.chartKey = null;
      this.historyMessage.textContent = this.context().t.historyError;
    } finally {
      if (this.pendingChart === request) this.pendingChart = null;
    }
  }
}
