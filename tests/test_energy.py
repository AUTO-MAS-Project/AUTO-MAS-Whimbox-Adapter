"""beta.1 宿主任务目录、账号覆盖与 3.3.3 一条龙体力配置。"""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from whimbox_adapter import api_service
from whimbox_adapter.plugin import Plugin
from whimbox_adapter.tools import upstream
from whimbox_adapter.tools.energy import ENERGY


@pytest.fixture
def surface(tmp_path):
    s = upstream.WheelAssetsConfigSurface(tmp_path)
    s.assets_dir.mkdir(parents=True)
    s.config_path.parent.mkdir()
    template = {
        upstream.STEPS_SECTION: {"energy": {"value": "true"}},
        upstream.OPTIONS_SECTION: {
            "realm_target": {"value": ["默认"]},
            "monster_target": {"value": "无畏心芒"},
            "auto_close_game": {"value": []},
            "ability_plan": {"value": 1},
        },
        ENERGY: {
            "items": {
                "value": [
                    {
                        "id": "weekly",
                        "type": "weekly",
                        "enabled": True,
                        "target": ["默认"],
                        "count": 1,
                    },
                    {
                        "id": "monster",
                        "type": "monster",
                        "enabled": True,
                        "target": "无畏心芒",
                        "count": 3,
                    },
                    {"id": "zhaoxi", "type": "zhaoxi", "enabled": True},
                    {
                        "id": "custom",
                        "type": "material",
                        "enabled": True,
                        "target": "泡泡",
                        "count": "remaining",
                    },
                ]
            },
            "double_priority": {"value": "true"},
            "default_monster": {"value": "无畏心芒"},
            "default_bless": {"value": "理想之城"},
            "material_cost": {"value": "数量最多的材料"},
        },
    }
    for name, obj in {
        upstream.TEMPLATE_FILE: template,
        upstream.SETTING_OPTIONS_FILE: {
            "realm_target": ["默认", "卷卷", "奇格格达"],
            "monster_target": ["不做", "无畏心芒", "蓄势"],
            "bless_target": ["理想之城"],
            "jihua_target": ["泡泡"],
        },
        upstream.MATERIAL_FILE: {"材料": {"jihua": True}},
    }.items():
        (s.assets_dir / name).write_text(json.dumps(obj), encoding="utf8")
    template[ENERGY]["items"]["value"][0]["target"] = ["卷卷"]
    template[upstream.OPTIONS_SECTION]["ability_plan"]["value"] = 4
    s.config_path.write_bytes(json.dumps(template).encode())
    return s


async def test_legacy_task_catalog_tracks_native_settings(surface, monkeypatch):
    app = FastAPI()
    app.include_router(Plugin.api_router)
    (surface.root_path / upstream.APP_EXE_NAME).touch()
    (surface.root_path / upstream.REL_PYTHON_EXE).touch()
    script = SimpleNamespace(Info=SimpleNamespace(RootPath=surface.root_path))
    monkeypatch.setattr(api_service, "_whimbox_script_config", lambda script_id: script)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        route = "/api/scripts/whimbox/task-catalog?scriptId=test"
        result = (await client.get(route)).json()
        options = {o["key"]: o for o in result["data"]["options"]}
        assert options["realm_target"]["field_type"] == "multi_select"
        assert options["realm_target"]["default"] == ["卷卷"]
        assert options["ability_plan"]["default"] == 4
        assert options["monster_target"]["options"] == ["无畏心芒", "蓄势"]
        assert options["monster_count"]["default"] == "3 次"
        assert options["plan_monster"]["field_type"] == "bool"
        assert options["plan_energy.material.637573746f6d_enabled"]["default"] is True
        assert options["daily_wishes"]["default"] is True
        assert options["daily_double"]["default"] is True
        assert options["energy.material.637573746f6d_count"]["default"] == "剩余体力"
        config = json.loads(surface.config_path.read_bytes())
        config[ENERGY]["items"]["value"][0]["target"] = []
        surface.config_path.write_bytes(json.dumps(config).encode())
        result = (await client.get(route)).json()
        assert (
            next(o for o in result["data"]["options"] if o["key"] == "realm_target")[
                "default"
            ]
            == []
        )
        surface.config_path.unlink()
        assert (await client.get(route)).json()["code"] == 400


async def test_overlay_and_restore(surface, monkeypatch):
    original = surface.config_path.read_bytes()
    catalog = surface.read_catalog()
    count = next(
        o.key
        for o in catalog.options
        if o.key.startswith("energy.") and o.key.endswith("_count")
    )
    surface.materialize_overrides(
        {"energy": False},
        {
            "realm_target": [],
            "monster_target": "蓄势",
            "monster_count": "5",
            "preference_double_priority": False,
            "preference_material_cost": "材料",
            count: "2",
        },
        run_all_accounts=False,
    )
    data = json.loads(surface.config_path.read_bytes())
    assert data[upstream.STEPS_SECTION]["energy"]["value"] == "false"
    assert data["OneDragon"]["realm_target"]["value"] == ["默认"]
    assert data["OneDragon"]["auto_close_game"]["value"] == ["关闭游戏"]
    items = data[ENERGY]["items"]["value"]
    assert items[0]["target"] == []
    assert items[1]["target"] == "蓄势" and items[1]["count"] == 5
    assert items[-1]["count"] == 2
    assert data[ENERGY]["double_priority"]["value"] == "false"
    assert data[ENERGY]["material_cost"]["value"] == "材料"
    assert surface.read_catalog() == catalog
    monkeypatch.setattr(
        upstream.process_tools, "is_process_stopped", AsyncMock(return_value=True)
    )
    await surface.restore_pending_overlay(finishing_run=True)
    assert surface.config_path.read_bytes() == original
    assert not surface.has_pending_overlay()


@pytest.mark.parametrize(
    "edits",
    [
        {"realm_target": "卷卷"},
        {"realm_target": ["无效"]},
        {"realm_enabled": "false"},
        {"monster_count": "4"},
        {"monster_count": "剩余体力"},
        {"monster_count": True},
        {"preference_material_cost": "无效"},
        {"energy.material.00_target": "泡泡"},
        {"energy.bless.637573746f6d_enabled": False},
        {"energy.material.6162_invalid": False},
    ],
)
def test_invalid_edits_never_write(surface, edits):
    original = surface.config_path.read_bytes()
    with pytest.raises(ValueError):
        surface.materialize_overrides({}, edits, run_all_accounts=False)
    assert surface.config_path.read_bytes() == original
    assert not surface.has_pending_overlay()


@pytest.mark.parametrize("bad", [None, [], {"items": {"value": []}}])
def test_missing_native_list_never_runs_template_weekly(surface, bad):
    raw = json.dumps({ENERGY: bad} if bad is not None else {}).encode()
    surface.config_path.write_bytes(raw)
    with pytest.raises(ValueError):
        surface.materialize_overrides({}, {}, run_all_accounts=False)
    assert surface.config_path.read_bytes() == raw
    assert not surface.has_pending_overlay()


@pytest.mark.parametrize(
    ("old", "current", "native", "expected"),
    [
        (False, None, True, False),
        (False, True, False, True),
        (True, False, True, False),
        (True, None, False, False),
        (None, None, True, True),
    ],
)
def test_account_weekly_switch_in_editor_and_run(
    surface, old, current, native, expected
):
    from whimbox_adapter.config import WhimboxUserConfig

    config = json.loads(surface.config_path.read_bytes())
    config[ENERGY]["items"]["value"][0]["enabled"] = native
    surface.config_path.write_bytes(json.dumps(config).encode())
    tasks = {} if old is None else {"step_weekly_realm": old}
    options = {} if current is None else {"realm_enabled": current}
    task = WhimboxUserConfig.TaskFields(
        Tasks=json.dumps(tasks), Options=json.dumps(options)
    )
    panel = json.loads(task.model_dump(context={"audience": "api"})["Options"])
    assert panel.get("realm_enabled", native) is expected
    assert (
        json.loads(task.model_dump(context={"audience": "persist"})["Options"])
        == options
    )

    surface.materialize_overrides(tasks, options, run_all_accounts=False)
    data = json.loads(surface.config_path.read_bytes())
    weekly = data[ENERGY]["items"]["value"][0]
    assert weekly["enabled"] is expected
    assert weekly["target"] == ["卷卷"]
    assert "step_weekly_realm" not in data[upstream.STEPS_SECTION]


def test_removed_energy_item_does_not_block_or_affect_replacement(surface):
    from whimbox_adapter.config import WhimboxUserConfig

    # beta.1 保存整张覆盖表，原生项目删除后看不到的键仍随下次保存传回。
    values = {"enabled": False, "target": "旧目标", "count": "2"}
    removed = {
        option.key: values[option.key.rsplit("_", 1)[1]]
        for option in surface.read_catalog().options
        if option.key.startswith("energy.")
    }
    assert len(removed) == 3
    raw = json.loads(surface.config_path.read_bytes())
    raw[ENERGY]["items"]["value"][-1]["id"] = "replacement"
    surface.config_path.write_bytes(json.dumps(raw).encode())
    task = WhimboxUserConfig.TaskFields(Options=json.dumps(removed))
    panel = json.loads(task.model_dump(context={"audience": "api"})["Options"])
    panel["realm_target"] = []
    panel["monster_target"] = "蓄势"
    task.Options = json.dumps(panel)
    overrides = json.loads(task.Options)
    assert overrides.items() >= removed.items()
    surface.materialize_overrides({}, overrides, run_all_accounts=False)
    items = json.loads(surface.config_path.read_bytes())[ENERGY]["items"]["value"]
    assert items[-1] == raw[ENERGY]["items"]["value"][-1]
    assert items[0]["target"] == []
    assert items[1]["target"] == "蓄势"


def test_deleted_id_does_not_bypass_native_validation(surface):
    data = json.loads(surface.config_path.read_bytes())
    data[ENERGY]["items"]["value"][0]["target"] = ["失效周本"]
    original = json.dumps(data).encode()
    surface.config_path.write_bytes(original)
    with pytest.raises(ValueError, match="周本"):
        surface.materialize_overrides(
            {}, {"energy.material.6162_enabled": False}, run_all_accounts=False
        )
    assert surface.config_path.read_bytes() == original
    assert not surface.has_pending_overlay()
