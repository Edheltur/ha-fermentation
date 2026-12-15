import { batchStatus, defaultBatch, historyWindow, number } from "./history.js";
import { FermentationChart, MIN_CHART_HEIGHT } from "./chart.js";
import {
  abvUnit, durationText, fermentationStatus, formatBadgeDate, formatDate, formatNumber, textFor,
} from "./localization.js";

const PROBES = ["hydrometer", "sample_temperature", "refractometer", "ph"];
const STATUS_ICONS = {
  scheduled: "mdi:clock-outline",
  active: "mdi:flask",
  finished: "mdi:check-circle-outline",
};
const PERIODS = [1, 3, 10, null];
const REFRESH = 60_000;

function node(tag, text = null, className = "") {
  const el = document.createElement(tag);
  if (text !== null) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function button(text, action, disabled = false) {
  const el = node("button", text);
  el.type = "button";
  el.disabled = disabled;
  el.addEventListener("click", action);
  return el;
}

function actionBadge(text, action) {
  const badge = node("ha-badge", text);
  if (!action) return badge;

  badge.type = "button";
  badge.addEventListener("click", action);
  badge.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (!event.repeat) badge.click();
  });
  return badge;
}

class FermentationCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.batches = [];
    const style = node("style");
    style.textContent = `
      :host { display: block; min-width: 0; }
      ha-card { display: block; padding: 16px; overflow: hidden; }
      h2 { margin: 0; font-size: 1.25rem; overflow-wrap: anywhere; }
      p { margin: 8px 0; }
      p[role="status"]:empty { margin: 0; }
      button { font: inherit; color: inherit;
        border: 1px solid var(--ha-color-border-neutral-quiet, var(--divider-color));
        border-radius: 8px; background: var(--ha-color-form-background, transparent);
        padding: 5px 7px; min-height: 36px; cursor: pointer; }
      button:disabled { opacity: .5; cursor: default; }
      ha-control-select-menu { display: block; }
      .batch-status:not([hidden]) { display: flex; align-items: center; gap: 6px; }
      .batch-status ha-state-icon { flex: none; --mdc-icon-size: 20px; }
      .batch-status[data-status="active"] ha-state-icon { color: var(--primary-color); }
      .muted, small { color: var(--secondary-text-color); }
      .metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 78px), 1fr));
        gap: 6px; margin: 14px 0; }
      .metric { display: grid; gap: 4px; align-content: start; padding: 8px 6px; text-align: center;
        background: var(--secondary-background-color); border-radius: 8px; overflow-wrap: anywhere; }
      .metric strong { font-size: 1.05rem; }
      .chart-frame, .batches-pending { height: max(${MIN_CHART_HEIGHT}px, 50vh); }
      .batches-pending { display: grid; place-items: center; }
      .chart-frame { position: relative; }
      .chart-frame:has(.history-status:not(:empty)) .chart { visibility: hidden; }
      .history-status:not(:empty) { position: absolute; inset: 0; display: grid; place-items: center; text-align: center; margin: 0; }
      .chart { min-width: 0; margin-inline: -14px; }
      .dates {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr));
        gap: 6px;
        margin: 12px 0;
        --ha-badge-size: 44px;
      }
      ha-expansion-panel {
        --input-fill-color: transparent;
        --expansion-panel-summary-padding: 0;
        --expansion-panel-content-padding: 0;
        margin-top: 4px;
      }
      .samples-table, .samples-table thead, .samples-table tbody {
        display: grid;
        gap: 6px;
      }
      .samples-table tr {
        display: grid;
        grid-template-columns: minmax(0, 1.1fr) repeat(2, minmax(0, 1fr));
        align-items: start;
        gap: 6px;
      }
      .samples-table th, .samples-table td {
        min-width: 0;
        text-align: start;
        overflow-wrap: anywhere;
      }
      .samples-table tbody th { align-self: center; }
      .samples-table td { container-type: inline-size; }
      .sample-actions {
        display: grid;
        justify-items: start;
        gap: 4px;
      }
      @container (min-width: 96px) {
        .sample-actions {
          grid-template-columns: fit-content(100%) auto;
          justify-content: start;
          align-items: center;
        }
      }
      .visually-hidden {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      footer { margin-top: 12px; color: var(--secondary-text-color); }
      footer .links { display: flex; flex-wrap: wrap; gap: 4px 12px; }
      footer .links:not(:empty) { margin-top: 4px; }
      a { color: var(--primary-color); }
      dialog { box-sizing: border-box; width: min(360px, calc(100vw - 32px)); padding: 16px;
        border: 1px solid var(--divider-color); border-radius: 12px; color: var(--primary-text-color);
        background: var(--card-background-color); }
      dialog::backdrop { background: rgb(0 0 0 / 45%); }
      dialog form { display: grid; gap: 12px; }
      dialog input { box-sizing: border-box; width: 100%; margin-top: 4px; font: inherit; }
      .dialog-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
      [hidden] { display: none !important; }
    `;
    const card = node("ha-card");
    this.statusLabel = node("p", null, "batch-status muted");
    this.statusIcon = node("ha-state-icon");
    this.statusIcon.setAttribute("aria-hidden", "true");
    this.statusText = node("span");
    this.statusLabel.append(this.statusIcon, this.statusText);
    this.densityChange = node("p", null, "muted");
    this.picker = node("ha-control-select-menu");
    this.picker.showArrow = true;
    this.picker.addEventListener("wa-select", (event) => this.selectBatch(event.detail.item.value));
    this.message = node("p", null, "muted");
    this.summary = node("section", null, "metrics");
    this.graph = node("section");
    this.periodControl = node("ha-control-select");
    this.periodControl.addEventListener("value-changed", (event) => {
      const { value } = event.detail;
      this.period = value === "all" ? null : Number(value);
      this.render();
    });
    const historyMessage = node("div", null, "history-status muted");
    const historySpinner = node("ha-spinner");
    historySpinner.size = "small";
    historyMessage.setAttribute("role", "status");
    const chart = node("div", null, "chart");
    const chartFrame = node("div", null, "chart-frame");
    chartFrame.append(chart, historyMessage);
    this.graph.append(this.periodControl, chartFrame);
    this.chartController = new FermentationChart(
      { chart, chartFrame, historyMessage, historySpinner },
      () => ({
        connected: this.isConnected, batch: this.batch, status: this.chartStatus,
        period: this.period, hass: this._hass, locale: this.locale, t: this.t, coverage: this.coverage,
      }),
    );
    this.results = node("section", null, "metrics");
    this.dates = node("section", null, "dates");
    this.samples = node("ha-expansion-panel");
    this.sampleValues = node("div");
    this.samples.append(this.sampleValues);
    const footer = node("footer");
    this.diagnostic = node("div");
    this.editError = node("p");
    this.editError.setAttribute("role", "alert");
    this.links = node("div", null, "links");
    footer.append(this.diagnostic, this.links);
    this.sections = node("div");
    this.sections.append(this.summary, this.graph, this.results, this.dates, this.samples,
      this.editError, footer);
    card.append(this.picker, this.statusLabel, this.densityChange, this.message, this.sections);
    this.shadowRoot.append(style, card);
  }

  setConfig(_config) {}

  getCardSize() { return 7; }

  connectedCallback() {
    this.watchConnection();
    this.refreshBatches();
    this.timer = setInterval(() => this.refreshBatches(true), REFRESH);
    this.chartController.connect();
  }

  disconnectedCallback() {
    this.chartController.disconnect();
    clearInterval(this.timer);
    clearTimeout(this.registryTimer);
    this.watchConnection(null);
    this.dateDialog?.close();
  }

  set hass(hass) {
    const previous = this._hass;
    this._hass = hass;
    const connectionChanged = previous?.connection !== hass.connection;
    if (connectionChanged) {
      this.batchRequest = null;
      this.coverage = undefined;
      this.batches = [];
      this.batchesError = false;
      this.chartController.reset();
    }
    if (!this.isConnected) return;
    if (connectionChanged) {
      this.watchConnection();
      this.refreshBatches();
    }
    if (previous?.devices !== hass.devices || previous?.entities !== hass.entities) {
      clearTimeout(this.registryTimer);
      this.registryTimer = setTimeout(() => this.refreshBatches(), 250);
    }
    const batch = this.batch;
    const inputsChanged = batch && Object.values(batch.roles).some(
      (id) => previous?.states[id] !== hass.states[id],
    );
    if (connectionChanged || inputsChanged || previous?.locale !== hass.locale
        || previous?.config.time_zone !== hass.config.time_zone) this.render();
  }

  watchConnection(connection = this._hass?.connection) {
    if (connection === this.connection) return;
    this.onConnectionReady ??= () => {
      this.batchRequest = null;
      this.chartController.reset();
      this.refreshBatches();
    };
    this.connection?.removeEventListener?.("ready", this.onConnectionReady);
    this.batchRequest = null;
    this.connection = connection;
    connection?.addEventListener?.("ready", this.onConnectionReady);
  }

  get locale() {
    return this._hass?.locale?.language ?? this._hass?.language ?? "en";
  }

  get t() { return textFor(this.locale); }

  get abvUnit() { return abvUnit(this.locale); }

  get batch() {
    return this.currentDates(this.batches.find(({ id }) => id === this.selected));
  }

  currentDates(batch) {
    if (!batch) return undefined;
    const time = (role) => Date.parse(this.state(batch, role)?.state) / 1000;
    const start = time("start");
    const end = time("end");
    return { ...batch, start: Number.isFinite(start) ? start : batch.start,
      end: Number.isFinite(end) ? end : batch.end };
  }

  state(batch, role) { return this._hass?.states[batch.roles[role]]; }

  value(batch, role) {
    const state = this.state(batch, role);
    return number(state?.state);
  }

  format(value, precision, unit, sign) {
    return formatNumber(value, this.locale, precision, unit, sign);
  }

  formatDate(timestamp) {
    return formatDate(timestamp, this.locale, this._hass.config.time_zone);
  }

  formatBadgeDate(timestamp, now) {
    return formatBadgeDate(timestamp, now, this.locale, this._hass.config.time_zone);
  }

  async refreshBatches(forceGraph = false) {
    if (!this._hass || !this.isConnected) return;
    if (this.batchRequest) {
      this.batchRequest.forceGraph ||= forceGraph;
      return;
    }
    const request = this.batchRequest = { forceGraph };
    try {
      const coverage = await this._hass.callWS({ type: "fermentation/batches" });
      if (this.batchRequest !== request) return;
      this.coverage = coverage;
      this.batches = coverage.batches;
      this.batchesError = false;
      if (!this.batch) this.selectBatch(defaultBatch(this.batches, Date.now())?.id, false);
      this.render();
      if (request.forceGraph && this.chartStatus === "active") this.chartController.refresh(true);
    } catch {
      if (this.batchRequest !== request) return;
      this.batchesError = true;
      this.render();
    } finally {
      if (this.batchRequest === request) this.batchRequest = null;
    }
  }

  selectBatch(id, render = true) {
    if (this.selected !== id) {
      this.selected = id;
      this.chartStatus = null;
      this.chartController.reset();
      this.editError.textContent = "";
      this.dateDialog?.close();
    }
    if (render) this.render();
  }

  updateSection(target, key, render) {
    // Keep focus in date/sample controls when unrelated entity states change.
    const signature = JSON.stringify([this.selected, this.locale, key]);
    if (target.signature === signature) return;
    target.signature = signature;
    target.replaceChildren(...render());
  }

  render() {
    if (!this.isConnected || !this._hass) return;
    const { t, batch } = this;
    const now = Date.now();
    const status = batch && batchStatus(batch, now);
    this.statusLabel.dataset.status = status ?? "";
    this.statusIcon.hass = this._hass;
    this.statusIcon.stateObj = batch ? this.state(batch, "active") : undefined;
    this.statusIcon.icon = STATUS_ICONS[status];
    this.statusText.textContent = status
      ? fermentationStatus(batch, status, now / 1000, t, this.locale) : "";
    this.statusLabel.hidden = !status;
    const delta = status === "active" ? this.value(batch, "delta") : null;
    this.densityChange.hidden = delta === null;
    this.densityChange.textContent = delta === null
      ? "" : `${t.delta}: ${this.format(delta, 2, "°Bx", "exceptZero")}`;
    this.picker.hidden = !this.batches.length;
    this.picker.label = t.choose;
    this.picker.hideLabel = !!batch;
    this.picker.options = this.batches.map((entry) => {
      const { id, name, start } = this.currentDates(entry);
      return { value: id, label: start == null ? name : `${name} · ${this.formatDate(start)}` };
    });
    this.picker.value = batch?.id;
    this.message.textContent = this.batchesError ? t.error
      : !this.coverage ? t.pending : this.batches.length ? "" : t.empty;
    this.message.hidden = !this.message.textContent;
    this.message.classList.toggle("batches-pending", !this.coverage && !this.batchesError);
    this.sections.hidden = !batch;
    if (!batch) {
      this.chartController.reset();
      return;
    }
    if (status !== this.chartStatus) {
      this.period = status === "finished" ? null : 1;
      if (!this.chartStatus || status === "finished") this.samples.expanded = status !== "active";
      this.chartStatus = status;
      this.chartController.reset();
    }
    this.renderSummary(batch, status);
    this.renderControls(batch, status, now);
    this.renderSamples(batch, now);
    this.renderDetails(batch);
    this.chartController.refresh();
  }

  renderSummary(batch, status) {
    const { t } = this;
    const sg = (role) => this.format(this.value(batch, role), 4, "SG");
    const telemetry = status === "active"
      ? []
      : status === "finished"
        ? [["OG", sg("og")], ["FG", sg("fg")]]
        : [["OG", sg("og")]];
    const results = status === "finished"
      ? [[t.attenuation, this.format(this.value(batch, "attenuation"), 0, "%")],
        ...["final_abv", "refractometer_abv"].map((role) => [
          t[role], this.format(this.value(batch, role), 1, this.abvUnit),
        ])] : [];
    const tiles = (items) => items.map(([label, value]) => {
      const box = node("div", null, "metric");
      box.append(node("small", label), node("strong", value));
      return box;
    });
    this.summary.hidden = !telemetry.length;
    this.updateSection(this.summary, telemetry, () => tiles(telemetry));
    this.updateSection(this.results, results, () => tiles(results));
    this.results.hidden = !results.length;
  }

  renderControls(batch, status, now) {
    this.graph.hidden = status === "scheduled";
    if (this.graph.hidden) return;

    const [start, end] = historyWindow(batch, null, now);
    const fullDays = Math.max(1, Math.ceil((end - start) / 86_400_000));
    this.periodControl.label = this.t.period;
    this.periodControl.options = PERIODS.map((days) => {
      const label = durationText((days ?? fullDays) * 86400, this.locale);
      return {
        value: String(days ?? "all"),
        label,
        ariaLabel: days === null ? `${this.t.fullHistory}, ${label}` : label,
      };
    });
    this.periodControl.value = String(this.period ?? "all");
  }

  moreInfo(id) {
    this.dispatchEvent(new CustomEvent("hass-more-info", {
      detail: { entityId: id }, bubbles: true, composed: true,
    }));
  }

  renderSamples(batch, now) {
    const { t } = this;
    this.samples.header = t.samples;
    const dates = [
      [t.start, batch.start, t.setStart, batch.roles.start, false],
      [t.finish, batch.end, t.setFinish, batch.roles.end, batch.start == null],
    ].map(([title, value, prompt, id, disabled]) => ({
      title, value, prompt, id, disabled,
      label: value == null ? prompt : this.formatBadgeDate(value, now),
    }));
    this.updateSection(this.dates, dates, () => dates.map(
      ({ title, value, prompt, id, disabled, label }) => {
        const action = id && !disabled
          ? () => value == null ? this.setInitialDate(id, prompt) : this.moreInfo(id)
          : null;
        const badge = actionBadge(label, action);
        badge.label = title;
        return badge;
      },
    ));
    const probes = PROBES.map((key) => ["initial", "final"].map((stage) => {
      const role = `${stage}_${key}`;
      return [batch.roles[role], this.value(batch, role), key === "ph" ? 2 : 1,
        !!this.state(batch, role)?.attributes.outside_correction_table];
    }));
    this.updateSection(this.sampleValues, probes, () => {
      const table = node("table", null, "samples-table");
      table.setAttribute("role", "table");
      const head = table.createTHead();
      head.setAttribute("role", "rowgroup");
      const header = head.insertRow();
      header.setAttribute("role", "row");
      for (const label of ["", t.start, t.finish]) {
        const cell = node("th", label);
        cell.scope = "col";
        cell.setAttribute("role", "columnheader");
        header.append(cell);
      }
      const body = table.createTBody();
      body.setAttribute("role", "rowgroup");
      probes.forEach((values, index) => {
        const row = body.insertRow();
        row.setAttribute("role", "row");
        const title = t[PROBES[index]];
        const heading = node("th", title);
        heading.scope = "row";
        heading.setAttribute("role", "rowheader");
        row.append(heading);
        values.forEach(([id, value, precision, warning], column) => {
          const cell = row.insertCell();
          cell.setAttribute("role", "cell");
          const actions = node("div", null, "sample-actions");
          const reading = this.format(value, precision);
          const stage = column === 0 ? t.start : t.finish;
          const edit = actionBadge(reading, id ? () => this.moreInfo(id) : null);
          if (id) edit.prepend(node("span", `${stage} · ${title} · `, "visually-hidden"));
          actions.append(edit);
          if (id && value !== null) {
            const clear = node("ha-button", "×");
            clear.size = "s";
            clear.appearance = "plain";
            clear.variant = "neutral";
            clear.addEventListener("click", () => this.clearSample(id, clear));
            clear.title = t.clear;
            clear.setAttribute("aria-label", `${t.clear} · ${stage} · ${title}`);
            actions.append(clear);
          }
          cell.append(actions);
          if (warning) cell.append(node("small", t.outsideTable));
        });
      });
      return [table];
    });
  }

  setInitialDate(id, title) {
    // Home Assistant 2026.11 more-info cannot save a datetime whose state is unknown.
    const dialog = this.dateDialog = node("dialog");
    const form = node("form");
    const heading = node("h2", title);
    heading.id = "fermentation-date-heading";
    dialog.setAttribute("aria-labelledby", heading.id);
    const label = node("label", Intl.DateTimeFormat().resolvedOptions().timeZone);
    const input = node("input");
    input.type = "datetime-local";
    input.required = true;
    const now = new Date();
    input.value = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    label.append(input);
    const error = node("div");
    error.setAttribute("role", "alert");
    const actions = node("div", null, "dialog-actions");
    const cancel = button(this.t.cancel, () => dialog.close());
    const save = node("button", this.t.save);
    save.type = "submit";
    actions.append(cancel, save);
    form.append(heading, label, error, actions);
    dialog.append(form);
    this.shadowRoot.append(dialog);
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (this.dateDialog === dialog) this.dateDialog = null;
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      error.textContent = "";
      try {
        const datetime = new Date(input.value).toISOString();
        await this._hass.callService("datetime", "set_value", { datetime }, { entity_id: id });
        dialog.close();
      } catch (failure) {
        error.textContent = failure?.message || this.t.dateError;
      } finally {
        save.disabled = false;
      }
    });
    dialog.showModal();
  }

  async clearSample(id, control) {
    if (!window.confirm(this.t.confirmClear)) return;
    control.disabled = true;
    this.editError.textContent = "";
    const selected = this.selected;
    try {
      await this._hass.callService("fermentation", "clear_sample", {}, { entity_id: id });
    } catch {
      if (selected === this.selected) this.editError.textContent = this.t.clearError;
    } finally {
      control.disabled = false;
    }
  }

  renderDetails(batch) {
    const { t } = this;
    const sources = {
      hydrometer: t.hydrometerSource,
      refractometer: t.refractometerSource,
      normalized_sg: t.normalizedSgSource,
      pill: "RAPT Pill",
    };
    const diagnostics = [
      [t.ogSource, sources[this.state(batch, "og")?.attributes.og_source] ?? "—"],
      [t.fgSource, sources[this.state(batch, "fg")?.attributes.fg_source] ?? "—"],
      [t.workingWcf, this.format(batch.wcf, 3)],
      [t.sampleWcf, this.format(this.value(batch, "sample_wcf"), 3)],
    ];
    this.updateSection(this.diagnostic, diagnostics, () => [
      diagnostics.map(([label, value]) => `${label}: ${value}`).join(". ") + ".",
    ]);
    this.updateSection(this.links, [batch.device, batch.pill], () => [
      [batch.device, t.device], [batch.pill, t.pill],
    ].filter(([id]) => id).map(([id, label]) => {
      const link = node("a", label);
      link.href = `/config/devices/device/${encodeURIComponent(id)}`;
      return link;
    }));
  }
}

if (!customElements.get("fermentation-card")) {
  customElements.define("fermentation-card", FermentationCard);
  window.customCards ??= [];
  window.customCards.push({
    type: "fermentation-card",
    name: "Fermentation",
    description: "Show fermentation history and manage batch samples.",
    documentationURL: "https://github.com/Edheltur/ha-fermentation#дашборд",
  });
}
