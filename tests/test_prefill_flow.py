"""Use HA's real config flow manager and native HTTP form endpoints."""

from asyncio import Event, create_task
from datetime import timedelta
from uuid import uuid4

import pytest
from aiohttp.test_utils import TestClient, TestServer
from homeassistant import auth, bootstrap, loader
from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_USER
from homeassistant.components.config import config_entries as config_api
from homeassistant.config_entries import SOURCE_USER, ConfigEntries, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import UnknownFlow
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from test_entry import pill

import custom_components.fermentation as fermentation
from custom_components.fermentation.config_flow import PREFILL_SOURCE
from custom_components.fermentation.const import DOMAIN

FLOW_URL = "/api/config/config_entries/flow"


async def start(hass, user, proposal):
    return await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": PREFILL_SOURCE, "user_id": user.id}, data=proposal
    )


async def credentials(hass, user):
    token = await hass.auth.async_create_refresh_token(user, "http://localhost/")
    return {"Authorization": f"Bearer {hass.auth.async_create_access_token(token)}"}


@pytest.mark.parametrize(
    ("suggested_description", "description_input", "expected_description"),
    [
        pytest.param(None, {}, None, id="legacy"),
        pytest.param(
            "Сладкий стаут\n\nОбъём 14 л",
            {"description": "Edited description"},
            "Edited description",
            id="edited",
        ),
        pytest.param("Prefilled description", {"description": ""}, "", id="cleared"),
        pytest.param("Prefilled description", {}, None, id="cleared-omitted"),
    ],
)
async def test_native_prefill_cancel_sources_and_recover(
    hass, monkeypatch, suggested_description, description_input, expected_description
):
    assert await async_setup_component(hass, DOMAIN, {})
    config_api.async_setup(hass)
    admin = await hass.auth.async_create_user("Admin", group_ids=[GROUP_ID_ADMIN])
    other_admin = await hass.auth.async_create_user("Other admin", group_ids=[GROUP_ID_ADMIN])
    viewer = await hass.auth.async_create_user("Viewer", group_ids=[GROUP_ID_USER])
    admin_headers = await credentials(hass, admin)
    viewer_headers = await credentials(hass, viewer)
    device = await pill(hass)
    registry = er.async_get(hass)
    sg, other_sg = [
        registry.async_get_or_create(
            "sensor", "rapt_ble", f"{i}-specific_gravity", device_id=device.id
        )
        for i in range(2)
    ]
    proposal = {
        "batch_id": str(uuid4()),
        "name": "Proposed name",
        "initial_sg": 1.061234,
        "initial_refractometer": 14.5,
        "wcf": 1.06,
        "start_delay_minutes": 10,
    }
    if suggested_description is not None:
        proposal["description"] = suggested_description
    assert (await start(hass, viewer, proposal))["reason"] == "not_allowed"
    assert (await start(hass, admin, {**proposal, "pill": device.id}))[
        "reason"
    ] == "invalid_prefill"
    for invalid_description in (None, 42, False, ["text"], {"text": "value"}):
        invalid = await start(hass, admin, {**proposal, "description": invalid_description})
        assert invalid["reason"] == "invalid_prefill"
    now = dt_util.utcnow()
    monkeypatch.setattr(dt_util, "utcnow", lambda: now)
    async with TestClient(TestServer(hass.http.app)) as client:
        assert (
            await client.post(FLOW_URL, json={"handler": DOMAIN}, headers=viewer_headers)
        ).status == 401
        # Open the native form and lose the entire first response.
        await start(hass, admin, proposal)
        resumed = await start(
            hass, admin, {**proposal, "name": "Too early to replace", "description": "Replacement"}
        )
        assert (resumed["type"], resumed["reason"]) == ("abort", "already_in_progress")
        active_id = resumed["description_placeholders"]["active_flow_id"]
        assert resumed["flow_id"] != active_id
        for user, reason in ((viewer, "not_allowed"), (other_admin, "already_in_progress")):
            denied = await start(hass, user, {"batch_id": proposal["batch_id"]})
            assert denied["reason"] == reason
            assert not denied.get("description_placeholders")
        # Even a matching UUID and user in a different flow source must not resolve.
        other_uuid = str(uuid4())
        standalone = await hass.config_entries.flow.async_init(
            DOMAIN,
            context={"source": SOURCE_USER, "user_id": admin.id, "unique_id": other_uuid},
        )
        standalone_id = standalone["flow_id"]
        denied = await start(hass, admin, {"batch_id": other_uuid})
        assert denied["reason"] == "already_in_progress"
        assert not denied.get("description_placeholders")
        url = f"{FLOW_URL}/{active_id}"
        assert (await client.get(url, headers=viewer_headers)).status == 401
        response = await client.get(url, headers=admin_headers)
        form = await response.json()
        suggestions = {
            field["name"]: field["description"]["suggested_value"]
            for field in form["data_schema"]
            if "suggested_value" in field.get("description", {})
        }
        assert suggestions == {key: value for key, value in proposal.items() if key != "batch_id"}
        assert next(field for field in form["data_schema"] if field["name"] == "pill")["required"]
        response = await client.delete(url, headers=admin_headers)
        assert response.status == 200
        assert (await client.get(url, headers=admin_headers)).status == 404
        assert not hass.config_entries.async_entries(DOMAIN)

        reopened = await start(hass, admin, {**proposal, "name": "Fresh proposal"})
        url = f"{FLOW_URL}/{reopened['flow_id']}"
        assert reopened["flow_id"] != active_id
        response = await client.get(url, headers=admin_headers)
        form = await response.json()
        name = next(field for field in form["data_schema"] if field["name"] == "name")
        assert name["description"]["suggested_value"] == "Fresh proposal"
        assert (await client.get(f"{FLOW_URL}/{standalone_id}", headers=admin_headers)).ok
        values = {
            **{key: value for key, value in suggestions.items() if key != "description"},
            **description_input,
            "name": "Confirmed name",
            "pill": device.id,
        }
        assert (await client.post(url, json=values, headers=viewer_headers)).status == 401
        response = await client.post(url, json={**values, "initial_sg": 2}, headers=admin_headers)
        assert (await response.json())["errors"] == {"initial_sg": "invalid_sg"}
        response = await client.post(url, json=values, headers=admin_headers)
        assert (await response.json())["step_id"] == "sources"
        assert not hass.config_entries.async_entries(DOMAIN)

        resumed = await start(hass, admin, {"batch_id": proposal["batch_id"]})
        resumed_id = resumed["description_placeholders"]["active_flow_id"]
        assert resumed_id == reopened["flow_id"]
        resumed_url = f"{FLOW_URL}/{resumed_id}"
        response = await client.get(resumed_url, headers=admin_headers)
        assert (await response.json())["step_id"] == "sources"

        now += timedelta(minutes=37)
        # Another session completes the form between resolution and reuse.
        response = await client.post(url, json={"sg": other_sg.entity_id}, headers=admin_headers)
        assert response.ok
        assert (await client.get(resumed_url, headers=admin_headers)).status == 404
        assert (await client.delete(resumed_url, headers=admin_headers)).status == 404
        assert (
            await client.post(url, json={"sg": sg.entity_id}, headers=admin_headers)
        ).status == 404
        (entry,) = hass.config_entries.async_entries(DOMAIN)
        assigned = (now + timedelta(minutes=10)).timestamp()
        assert entry.data["start"] == assigned
        assert entry.data["sg"] == other_sg.id
        assert entry.title == "Confirmed name"
        assert "initial_sample_temperature" not in entry.data
        assert entry.runtime_data.values["og"] == proposal["initial_sg"]
        assert entry.data["wcf"] == proposal["wcf"]
        assert entry.data["initial_refractometer"] == proposal["initial_refractometer"]
        assert entry.data.get("description") == expected_description
        entry.runtime_data.set_field("final_refractometer", 4)
        assert entry.runtime_data.values["fg_source"] == "refractometer"
        entry.runtime_data.set_field("wcf", 1.12)
        assert entry.runtime_data.values["og"] == proposal["initial_sg"]
        assert dr.async_get(hass).async_get_device_by_identifier(
            (DOMAIN, proposal["batch_id"]), entry.entry_id
        )

        now += timedelta(hours=4)
        retry = await start(hass, admin, {"batch_id": proposal["batch_id"]})
        assert retry["reason"] == "already_created"
        assert retry["description_placeholders"] == {
            "batch_id": proposal["batch_id"],
            "entry_id": entry.entry_id,
            "initial_start": str(assigned),
        }

        retry_with_description = await start(hass, admin, {**proposal, "description": "New text"})
        assert retry_with_description["reason"] == "already_created"
        assert (
            retry_with_description["description_placeholders"] == retry["description_placeholders"]
        )
        assert entry.data.get("description") == expected_description

        conflict = await start(hass, admin, {**proposal, "batch_id": str(uuid4())})
        url = f"{FLOW_URL}/{conflict['flow_id']}"
        response = await client.post(url, json=values, headers=admin_headers)
        assert (await response.json())["step_id"] == "sources"
        response = await client.post(url, json={"sg": sg.entity_id}, headers=admin_headers)
        assert (await response.json())["errors"] == {"base": "overlap"}
        assert hass.config_entries.async_entries(DOMAIN) == [entry]


async def test_duplicate_submit_setup_failure_and_restart(hass, monkeypatch):
    admin = await hass.auth.async_create_user("Admin", group_ids=[GROUP_ID_ADMIN])
    device = await pill(hass)
    er.async_get(hass).async_get_or_create(
        "sensor", "rapt_ble", "test-specific_gravity", device_id=device.id
    )
    setup_started, release = Event(), Event()

    async def fail_setup(hass, entry):
        setup_started.set()
        await release.wait()
        return False

    monkeypatch.setattr(fermentation, "async_setup_entry", fail_setup)
    proposal = {"batch_id": str(uuid4()), "name": "Retry batch", "start_delay_minutes": 10}
    opened = await start(hass, admin, proposal)
    values = {"pill": device.id, "name": "Retry batch", "start_delay_minutes": 10}
    flow = hass.config_entries.flow
    task = create_task(flow.async_configure(opened["flow_id"], values))
    await setup_started.wait()
    try:
        retry = await start(hass, admin, proposal)
        assert retry["reason"] == "already_created"
        with pytest.raises(UnknownFlow):
            await flow.async_configure(opened["flow_id"], values)
    finally:
        release.set()
        result = await task
    (entry,) = hass.config_entries.async_entries(DOMAIN)
    assert result["result"] is entry
    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert not dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, proposal["batch_id"]), entry.entry_id
    )
    # Flush HA's real storage and load it with a new Core and flow manager.
    await hass.async_stop(force=True)
    restarted = HomeAssistant(hass.config.config_dir)
    try:
        loader.async_setup(restarted)
        restarted.config.skip_pip = True
        restarted.config_entries = ConfigEntries(restarted, {})
        await restarted.config_entries.async_initialize()
        await loader.async_get_custom_components(restarted)
        assert await bootstrap.async_load_base_functionality(restarted)
        restarted.auth = await auth.auth_manager_from_config(restarted, [], [])
        after_restart = await start(restarted, admin, {"batch_id": proposal["batch_id"]})
        assert after_restart["reason"] == "already_created"
        assert after_restart["description_placeholders"] == retry["description_placeholders"]
        assert len(restarted.config_entries.async_entries(DOMAIN)) == 1
    finally:
        await restarted.async_stop()


async def test_initial_data_cannot_confirm_user_form(hass):
    device = await pill(hass)
    er.async_get(hass).async_get_or_create(
        "sensor", "rapt_ble", "test-specific_gravity", device_id=device.id
    )
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}, data={"pill": device.id, "name": "Batch"}
    )
    assert result["type"] == "form"
    assert not hass.config_entries.async_entries(DOMAIN)
