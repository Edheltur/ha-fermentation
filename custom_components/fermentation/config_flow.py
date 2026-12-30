"""Set up a fermentation using registered RAPT Bluetooth sensors."""

from uuid import UUID, uuid4

import probatio as vol
from homeassistant.config_entries import ConfigFlow, OptionsFlow
from homeassistant.data_entry_flow import UnknownFlow
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import selector as sel
from homeassistant.util import dt as dt_util

from .batch import interval_error
from .calculation import numeric, sg_reading
from .const import DOMAIN, SAMPLES
from .report import Report

METADATA = {
    vol.Required("name"): str,
    vol.Optional("description"): sel.TextSelector({"multiline": True}),
    vol.Optional("wcf"): sel.NumberSelector({"mode": "box", "step": "any"}),
}

PREFILL_SOURCE = "prefill"
INITIAL = {
    vol.Optional("initial_sg"): sel.NumberSelector({"mode": "box", "step": "any"}),
    vol.Optional("initial_refractometer"): sel.NumberSelector({"mode": "box", "step": "any"}),
    vol.Optional("start_delay_minutes"): sel.NumberSelector({"mode": "box", "step": "any"}),
}
PREFILL_TEXT_FIELDS = {"name", "description"}
PREFILL_FIELDS = {*PREFILL_TEXT_FIELDS, "wcf", *(key.schema for key in INITIAL)}


def initial_errors(data):
    errors = metadata_errors(data)
    if "initial_sg" in data and sg_reading(data["initial_sg"]) is None:
        errors["initial_sg"] = "invalid_sg"
    if "initial_refractometer" in data:
        optical = numeric(data["initial_refractometer"])
        _, _, low, high, _ = SAMPLES["refractometer"]
        if optical is None or not low <= optical <= high:
            errors["initial_refractometer"] = "invalid_optical"
        if "wcf" not in data:
            errors["wcf"] = "invalid_wcf"
    if "start_delay_minutes" in data:
        delay = numeric(data["start_delay_minutes"])
        if delay is None or not 0 <= delay <= 1440:
            errors["start_delay_minutes"] = "invalid_delay"
    return errors


def request_uuid(value):
    try:
        ident = UUID(value)
    except (ValueError, TypeError, AttributeError):
        return None
    return value if ident.version == 4 and str(ident) == value else None


def sources(hass, device):
    candidates = {"sg": [], "temperature": []}
    for entry in er.async_entries_for_device(er.async_get(hass), device):
        if entry.platform != "rapt_ble" or entry.domain != "sensor" or entry.disabled:
            continue
        # RAPT's registry unique ID contains the instrument key, even after renaming.
        if "specific_gravity" in entry.unique_id.split("-"):
            candidates["sg"].append(entry.entity_id)
        elif entry.original_device_class == "temperature":
            candidates["temperature"].append(entry.entity_id)
    return candidates


def metadata_errors(data):
    errors = {}
    if "name" in data and not data["name"].strip():
        errors["name"] = "empty_name"
    if "wcf" in data and (numeric(data["wcf"]) or 0) <= 0:
        errors["wcf"] = "invalid_wcf"
    return errors


class FermentationFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1
    creating = False

    @staticmethod
    def async_get_options_flow(config_entry):
        return FermentationOptionsFlow()

    async def prefill_authorized(self):
        user_id = self.context.get("user_id")
        user = await self.hass.auth.async_get_user(user_id) if user_id else None
        return user is not None and user.is_active and user.is_admin

    async def async_step_prefill(self, data=None):
        """Initialize suggestions only. HA submits the user and sources steps separately."""
        if not await self.prefill_authorized():
            return self.async_abort(reason="not_allowed")
        if not isinstance(data, dict) or not (batch_id := request_uuid(data.get("batch_id"))):
            return self.async_abort(reason="invalid_prefill")
        entry = self.hass.config_entries.async_entry_for_domain_unique_id(DOMAIN, batch_id)
        if entry is not None:
            if entry.source != PREFILL_SOURCE:
                return self.async_abort(reason="invalid_prefill")
            return self.async_abort(
                reason="already_created",
                description_placeholders={
                    "batch_id": batch_id,
                    "entry_id": entry.entry_id,
                    "initial_start": str(entry.data.get("initial_start", "")),
                },
            )
        active = self.hass.config_entries.flow.async_progress_by_handler(
            DOMAIN,
            match_context={
                "source": PREFILL_SOURCE,
                "unique_id": batch_id,
                "user_id": self.context["user_id"],
            },
        )
        if active:
            return self.async_abort(
                reason="already_in_progress",
                translation_domain="homeassistant",
                description_placeholders={"active_flow_id": active[0]["flow_id"]},
            )
        proposed = {key: value for key, value in data.items() if key != "batch_id"}
        if (
            proposed.keys() - PREFILL_FIELDS
            or any(
                not isinstance(proposed[key], str) for key in proposed.keys() & PREFILL_TEXT_FIELDS
            )
            or any(
                type(value) not in (int, float)
                for key, value in proposed.items()
                if key not in PREFILL_TEXT_FIELDS
            )
            or initial_errors(proposed)
        ):
            return self.async_abort(reason="invalid_prefill")
        await self.async_set_unique_id(batch_id)
        return self.user_form(proposed)

    def user_form(self, suggested, errors=None):
        schema = vol.Schema(
            {
                vol.Required("pill"): sel.DeviceSelector({"filter": {"integration": "rapt_ble"}}),
                **METADATA,
                **INITIAL,
            }
        )
        return self.async_show_form(
            step_id="user",
            errors=errors,
            data_schema=self.add_suggested_values_to_schema(schema, suggested),
        )

    async def async_step_user(self, user_input=None):
        if user_input is None and self.cur_step is not None:
            return self.cur_step
        if self.cur_step is None:
            entries = self._async_current_entries()
            last_wcf = entries[-1].data.get("wcf") if entries else 1.04
            return self.user_form({"wcf": last_wcf} if last_wcf else {})
        errors = initial_errors(user_input)
        self.candidates = sources(self.hass, user_input["pill"])
        if not self.candidates["sg"]:
            errors["pill"] = "missing_sg"
        if errors:
            return self.user_form(user_input, errors)
        self.batch = dict(user_input)
        if any(len(ids) > 1 for ids in self.candidates.values()):
            return await self.async_step_sources()
        return await self.finish({})

    async def async_step_sources(self, user_input=None):
        choices = {role: ids for role, ids in self.candidates.items() if len(ids) > 1}
        if user_input is not None:
            return await self.finish(user_input)
        return self.async_show_form(
            step_id="sources",
            data_schema=vol.Schema(
                {
                    vol.Required(role): sel.SelectSelector({"options": ids})
                    for role, ids in choices.items()
                }
            ),
        )

    async def finish(self, chosen):
        prefilled = self.context["source"] == PREFILL_SOURCE
        if prefilled and not await self.prefill_authorized():
            return self.async_abort(reason="not_allowed")
        if self.creating:
            # HA can still receive another submit while it is setting up the entry.
            raise UnknownFlow
        data = dict(self.batch)
        registry = er.async_get(self.hass)
        current = sources(self.hass, data["pill"])
        for role, ids in self.candidates.items():
            if ids:
                selected = chosen.get(role, ids[0])
                if selected not in current[role]:
                    return self.async_abort(reason="sources_changed")
                data[role] = registry.async_get(selected).id
        if "start_delay_minutes" in data:
            data["start"] = dt_util.utcnow().timestamp() + 60 * data.pop("start_delay_minutes")
            if interval_error(self.hass, data):
                return self.user_form(self.batch, {"base": "overlap"})
            if prefilled:
                data["initial_start"] = data["start"]
        if self.unique_id is None:
            await self.async_set_unique_id(str(uuid4()))
        title = data.pop("name").strip()
        self.creating = True
        return self.async_create_entry(title=title, data=data)

    async def async_step_reconfigure(self, user_input=None):
        entry = self._get_reconfigure_entry()
        errors = {}
        if user_input is not None:
            errors = metadata_errors(user_input)
            if not errors:
                data = {
                    **entry.data,
                    "description": user_input.get("description", ""),
                    "wcf": user_input.get("wcf"),
                }
                return self.async_update_reload_and_abort(
                    entry, title=user_input["name"].strip(), data=data
                )
        return self.async_show_form(
            step_id="reconfigure",
            errors=errors,
            data_schema=self.add_suggested_values_to_schema(
                vol.Schema(METADATA),
                user_input
                or {
                    "name": entry.title,
                    **{
                        k: entry.data[k]
                        for k in ("description", "wcf")
                        if entry.data.get(k) is not None
                    },
                },
            ),
        )


class FermentationOptionsFlow(OptionsFlow):
    async def async_step_init(self, user_input=None):
        return self.async_show_menu(step_id="init", menu_options=["report"])

    async def async_step_report(self, user_input=None):
        if user_input is not None:
            # Closing the form must not overwrite the config entry's options.
            return self.async_abort(reason="report_closed")
        entry = self.config_entry
        config = self.hass.config
        report = Report(
            entry.title,
            entry.data,
            dt_util.utcnow().timestamp(),
            config.time_zone,
            config.language,
            entry.runtime_data.values,
        ).render()
        return self.async_show_form(
            step_id="report",
            data_schema=self.add_suggested_values_to_schema(
                vol.Schema({vol.Optional("report"): sel.TextSelector({"multiline": True})}),
                {"report": report},
            ),
        )
