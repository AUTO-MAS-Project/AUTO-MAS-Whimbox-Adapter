"""beta.1 按首个下划线前的字段名分行。仅在页面边界转换，存档保留原键。"""

from __future__ import annotations

import json
from dataclasses import replace

from .contracts import WhimboxCatalog
from .tools.energy import account_energy_options

_PANEL_KEYS = {
    "monster_enabled": "plan_monster",
    "zhaoxi_enabled": "daily_wishes",
    "preference_double_priority": "daily_double",
    "preference_material_cost": "misc_material",
    "start_rhythms": "misc_fishing",
    "persistent_abilities": "ability_persistent",
}
_STORED_KEYS = {value: key for key, value in _PANEL_KEYS.items()}

_LABELS = {
    "persistent_abilities": "常驻能力",
    "ability_plan": "能力方案",
    "start_rhythms": "钓鱼前打窝",
    "get_mira_crown_award": "领取并兑换巅峰赛奖励",
    "mira_crown_award_target": "兑换目标",
}


def _panel_key(key: str) -> str:
    if key.startswith("energy.") and key.endswith("_enabled"):
        return "plan_" + key
    return _PANEL_KEYS.get(key, key)


def _stored_key(key: str) -> str:
    if key.startswith("plan_energy.") and key.endswith("_enabled"):
        return key.removeprefix("plan_")
    return _STORED_KEYS.get(key, key)


def _is_count(key: str) -> bool:
    return key == "monster_count" or (
        key.startswith("energy.") and key.endswith("_count")
    )


def _count_label(value: str) -> str:
    return f"{value} 次" if value.isdecimal() else value


def task_options_json(raw: str, *, for_panel: bool, tasks: dict | None = None) -> str:
    """目录与账号覆盖必须使用同一套键，避免旧选择被原生默认值遮住。"""
    values = json.loads(raw)
    effective = account_energy_options(tasks or {}, values) if for_panel else values
    result = {}
    for key, value in effective.items():
        name = _panel_key(key) if for_panel else _stored_key(key)
        if name in result:
            raise ValueError(f"奇想盒参数重复：{name}")
        if _is_count(key) and isinstance(value, str):
            value = _count_label(value) if for_panel else value.removesuffix(" 次")
        result[name] = value
    return raw if result == values else json.dumps(result, ensure_ascii=False)


def panel_catalog(catalog: WhimboxCatalog) -> WhimboxCatalog:
    """让开关集中显示，每个目标紧邻自己的次数。新增字段仍随上游下发。"""
    fields = []
    for option in catalog.options:
        key = option.key
        if _is_count(key):
            option = replace(
                option,
                options=tuple(_count_label(v) for v in option.options),
                default=_count_label(str(option.default)),
            )
        fields.append(
            replace(
                option, key=_panel_key(key), display=_LABELS.get(key, option.display)
            )
        )
    # 首次出现决定整行位置。朝夕心愿与双倍优先排在所有目标之后，不改变执行顺序。
    order = (
        "realm",
        "plan",
        "monster",
        "energy",
        "daily",
        "preference",
        "misc",
        "ability",
    )

    def row(field):
        prefix = field.key.partition("_")[0].partition(".")[0]
        return order.index(prefix) if prefix in order else len(order)

    return replace(catalog, options=tuple(sorted(fields, key=row)))
