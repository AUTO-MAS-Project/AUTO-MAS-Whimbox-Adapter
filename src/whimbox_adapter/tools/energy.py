"""把奇想盒 3.3.3 的体力清单映射到 beta.1 可编辑的标量和多选项。"""

from __future__ import annotations

import re
from collections import Counter

from whimbox_adapter.contracts import WhimboxOptionDecl

ENERGY = "OneDragonEnergyAllocation"
TARGET_KEYS = {
    "weekly": "realm_target",
    "monster": "monster_target",
    "material": "jihua_target",
    "bless": "bless_target",
}
SINGLE_DEFAULTS = {"energy_cost", *TARGET_KEYS.values()}
_FIXED = ("weekly", "monster", "zhaoxi")
_LABELS = {
    "weekly": "挑战周本",
    "monster": "魔物试炼",
    "zhaoxi": "朝夕心愿",
    "material": "素材激化",
    "bless": "祝福闪光",
}
_TARGET_LABELS = {
    "weekly": "周本目标",
    "monster": "魔物目标",
    "material": "激化目标",
    "bless": "祝福目标",
}
_COUNT_LABELS = {"monster": "挑战次数", "material": "激化次数", "bless": "祝福次数"}
_REMAINING = "剩余体力"


def account_energy_options(tasks: dict, options: dict) -> dict:
    """仅沿用旧账号明确关闭周本的选择，旧版开启不能替用户打开原生周本。"""
    if "realm_enabled" not in options and tasks.get("step_weekly_realm") is False:
        return {**options, "realm_enabled": False}
    return options


def _is_removed_item_key(key: str, active_ids: set[str]) -> bool:
    # beta.1 保存整张参数表。仅忽略格式正确、ID 已从有效清单消失的条目。
    match = re.fullmatch(
        r"energy\.(?:monster|material|bless)\.([0-9a-f]+)_(?:enabled|target|count)", key
    )
    if not match:
        return False
    try:
        uid = bytes.fromhex(match[1]).decode("utf-8")
    except ValueError:
        return False
    return uid.isprintable() and uid == uid.strip() and uid not in active_ids


def native_value(config: dict, template: dict, section: str, key: str):
    source = config.get(section, {})
    if not isinstance(source, dict):
        raise ValueError(f"奇想盒配置格式错误：{section}")
    item = source.get(key, template[section][key])
    if not isinstance(item, dict) or "value" not in item:
        raise ValueError(f"奇想盒配置格式错误：{section}.{key}")
    return item["value"]


def _check_items(items, targets):
    # 一条龙遇到无效清单会整个切换到默认周本。写入前按 3.3.3 的判定拦截。
    if not isinstance(items, list) or len(items) < len(_FIXED):
        raise ValueError("体力清单至少需要周本、魔物试炼、朝夕心愿三项")
    seen = set()
    for i, item in enumerate(items):
        if not isinstance(item, dict) or not isinstance(item.get("enabled"), bool):
            raise ValueError(f"体力分配第 {i + 1} 项格式错误")
        raw_id, kind = item.get("id"), item.get("type")
        uid = raw_id.strip() if isinstance(raw_id, str) else ""
        if not uid or uid in seen:
            raise ValueError(f"体力分配第 {i + 1} 项 ID 无效或重复")
        seen.add(uid)
        if i < len(_FIXED):
            if uid != _FIXED[i] or kind != uid:
                raise ValueError("周本、魔物试炼、朝夕心愿的顺序固定")
        elif kind not in ("monster", "bless", "material"):
            raise ValueError("请先在奇想盒保存新版体力清单，周本只能有一行")
        if kind == "zhaoxi":
            continue
        target, count = item.get("target"), item.get("count")
        if kind == "weekly":
            goals = [target] if isinstance(target, str) else target
            if (
                not isinstance(goals, list)
                or any(goal not in targets[kind] for goal in goals)
                or type(count) is not int
                or count != 1
            ):
                raise ValueError("周本目标或次数无效")
            continue
        if not isinstance(target, str) or target not in targets[kind]:
            raise ValueError(f"体力分配第 {i + 1} 项的目标已失效，请重新选择")
        if count == "remaining" and i == len(items) - 1:
            continue
        if type(count) is not int or not 1 <= count <= 99:
            raise ValueError("挑战次数须为 1 到 99，只有最后一项能使用剩余体力")
        if kind == "monster" and target == "无畏心芒" and count > 3:
            raise ValueError("无畏心芒最多挑战 3 次")


def energy_options(
    config: dict,
    template: dict,
    choices: dict,
    material: dict,
    overrides: dict | None = None,
) -> list[WhimboxOptionDecl]:
    """目录和运行共用同一映射。仅在运行副本上按项覆盖，不改动清单顺序或其他键。"""

    if ENERGY not in template:
        return []
    targets = {}
    for kind, key in TARGET_KEYS.items():
        domain = choices.get(key)
        if not isinstance(domain, list) or not all(
            isinstance(v, str) and v.strip() for v in domain
        ):
            raise ValueError(f"缺少奇想盒目标选项：{key}")
        targets[kind] = tuple(v for v in domain if not v.startswith("不做"))
    # 已启用新版时不能用模板的默认周本替代缺失的用户清单。
    section = config.get(ENERGY)
    if not isinstance(section, dict) or "items" not in section:
        raise ValueError("请先在奇想盒中确认并保存体力分配")
    items = native_value(config, template, ENERGY, "items")
    _check_items(items, targets)
    edits = overrides or {}
    fields = []

    def option(key, label, field_type, default, values=()):
        fields.append(
            WhimboxOptionDecl(
                key=key,
                display=label,
                section=ENERGY,
                field_type=field_type,
                options=tuple(values),
                default=default,
            )
        )
        value = edits.get(key, default)
        if field_type == "bool" and not isinstance(value, bool):
            raise ValueError(f"{label} 必须是开关")
        if field_type == "select" and value not in values:
            raise ValueError(f"{label} 无效，请重新选择")
        return value

    totals = Counter(item["type"] for item in items)
    seen = Counter()
    for i, item in enumerate(items):
        kind = item["type"]
        seen[kind] += 1
        suffix = f" {seen[kind]}" if totals[kind] > 1 else ""
        title = _LABELS[kind] + suffix
        # 旧版账号已有的目标键落到固定项目；可增删的条目按 ID 绑定，移动后仍指向原条目。
        prefix = (
            ("realm", "monster", "zhaoxi")[i]
            if i < 3
            else f"energy.{kind}.{item['id'].strip().encode().hex()}"
        )
        toggle = prefix + "_enabled"
        enabled = option(toggle, title, "bool", item["enabled"])
        if toggle in edits:
            item["enabled"] = enabled
        if kind == "zhaoxi":
            continue
        target_key = prefix + "_target"
        weekly = kind == "weekly"
        current = item["target"]
        if weekly and isinstance(current, str):
            current = [current]
        selected = option(
            target_key,
            _TARGET_LABELS[kind] + suffix,
            "multi_select" if weekly else "select",
            current,
            targets[kind],
        )
        if target_key in edits:
            if weekly and not isinstance(selected, list):
                raise ValueError("周本目标必须是列表")
            item["target"] = selected
        if weekly:
            continue
        count_key = prefix + "_count"
        counts = [str(n) for n in range(1, 100)]
        if i == len(items) - 1:
            counts.append(_REMAINING)
        count = option(
            count_key,
            _COUNT_LABELS[kind] + suffix,
            "select",
            _REMAINING if item["count"] == "remaining" else str(item["count"]),
            counts,
        )
        if count_key in edits:
            item["count"] = "remaining" if count == _REMAINING else int(count)
    _check_items(items, targets)
    if overrides is not None:
        stale = {key for key in edits if key.startswith("energy.")} - {
            f.key for f in fields
        }
        active_ids = {item["id"].strip() for item in items}
        if any(not _is_removed_item_key(key, active_ids) for key in stale):
            raise ValueError(
                "奇想盒体力项目类型已变或账号参数无效，请检查清单或恢复账号配置"
            )
    materials = tuple(
        sorted(
            k
            for k, v in material.items()
            if isinstance(v, dict) and v.get("jihua") is True
        )
    )
    prefs = {
        "double_priority": ("双倍优先（可能追加挑战）", ()),
        "default_monster": (
            "双倍及心愿 · 默认魔物",
            ("不做", *targets["monster"]),
        ),
        "default_bless": ("双倍及心愿 · 默认祝福", ("不做", *targets["bless"])),
        "material_cost": (
            "激化消耗材料",
            ("不做", native_value({}, template, ENERGY, "material_cost"), *materials),
        ),
    }
    for field, (label, domain) in prefs.items():
        key = "preference_" + field
        value = native_value(config, template, ENERGY, field)
        if not domain:
            if not isinstance(value, bool) and str(value).lower() not in (
                "true",
                "false",
                "0",
                "1",
                "yes",
                "no",
                "on",
                "off",
            ):
                raise ValueError("双倍活动优先设置无效")
            value = str(value).lower() in ("true", "1", "yes", "on")
        value = option(key, label, "select" if domain else "bool", value, domain)
        if key in edits:
            section[field] = {
                **section.get(field, template[ENERGY][field]),
                "value": value if domain else str(value).lower(),
            }
    return fields
