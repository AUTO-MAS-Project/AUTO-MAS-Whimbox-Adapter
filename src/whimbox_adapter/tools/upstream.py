#   AUTO-MAS: A Multi-Script, Multi-Config Management and Automation Software
#   Copyright © 2025-2026 AUTO-MAS Team
#
#   This file is part of AUTO-MAS.
#
#   AUTO-MAS is free software: you can redistribute it and/or modify
#   it under the terms of the GNU Affero General Public License as
#   published by the Free Software Foundation, either version 3 of
#   the License, or (at your option) any later version.
#
#   AUTO-MAS is distributed in the hope that it will be useful,
#   but WITHOUT ANY WARRANTY; without even the implied warranty of
#   MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
#   GNU Affero General Public License for more details.
#
#   You should have received a copy of the GNU Affero General Public License
#   along with AUTO-MAS. If not, see <https://www.gnu.org/licenses/>.

"""IUpstreamConfigSurface 默认实现：上游安装目录三件套 + config.json 面。

黑箱边界（值经手、语义不过手）：
- 目录（步骤/字段/值域）从上游三件套**机械转换**——display=模板 description、
  枚举=setting_options/material 原文，MAS 发版永不管理字段定义；
- 物化写入键集派生自当前模板键集（上游加载时会删除模板外未知键，派生键集
  天然落在白名单内）；值按模板默认值类型回写（布尔字符串语义归一）；
- 快照/还原走通用 ``app/utils/config_archive.py`` 文件级原语，单一归档池。

上游配置（Whimbox 3.3.3）：
- 三件套随 wheel 分发于 ``site-packages/whimbox/assets/``：
  ``default_config.json``（叶子形如 {value, description}）、
  ``setting_options.json``（枚举选项）、``material.json``（材料）；
- ``configs/config.json`` 相对安装根，加载时合并新增默认键、删除未知键
  （config/config.py:60-92）——写入方只能写模板中已存在的键；
- 布尔语义键的 value 存字符串 ``"true"/"false"``（get_bool 判真集合
  ``'true','1','yes','on'``）；``ability_plan`` 为 int，
  ``realm_target``/``mira_crown_award_target`` 为原生 list。
"""

from __future__ import annotations

import json
import re
from base64 import b64decode, b64encode
from functools import lru_cache
from hashlib import sha256
from pathlib import Path

from auto_mas_core.host.services import script_install
from auto_mas_core.host.utils import get_logger
from auto_mas_core.host.utils import io as _utils_io
from auto_mas_core.host.utils import process as process_tools
from auto_mas_core.host.utils_common_config import archive as _utils_config_archive

from whimbox_adapter.contracts import (
    WhimboxCatalog,
    WhimboxOptionDecl,
    WhimboxTaskDecl,
)
from whimbox_adapter.localization import messages

atomic_write = _utils_io.atomic_write

logger = get_logger("奇想盒 上游配置面")

# ── 上游安装布局（相对安装根；发行版目录结构属「允许依赖」白名单） ─────────

APP_EXE_NAME = "whimbox_app.exe"
"""奇想盒 Electron 壳主程序名（安装根哨兵之一）"""

REL_PYTHON_EXE = "python-embedded/python.exe"
"""后端嵌入式 Python 解释器（app 的 backend-manager 以它拉起后端）"""

REL_SITE_PACKAGES = "python-embedded/Lib/site-packages"
REL_ASSETS_DIR = "whimbox/assets"
REL_CONFIG_FILE = "configs/config.json"

TEMPLATE_FILE = "default_config.json"
SETTING_OPTIONS_FILE = "setting_options.json"
MATERIAL_FILE = "material.json"

STEPS_SECTION = "OneDragonDefaultSteps"
OPTIONS_SECTION = "OneDragon"

ENERGY = "OneDragonEnergyAllocation"
FLOW_SECTIONS = ("OneDragonPreCustomSteps", "OneDragonPostCustomSteps")
TARGET_KEYS = {
    "weekly": "realm_target",
    "monster": "monster_target",
    "bless": "bless_target",
    "material": "jihua_target",
}
# 新版一条龙将目标直接传给子任务。旧的单项默认值仅适用于单独执行。
_LEGACY_TARGETS = {"energy_cost", *TARGET_KEYS.values()}


def _native_value(config: dict, template: dict, section: str, key: str, fallback=None):
    default = template[section][key]
    item = config.get(section, {}).get(key, default)
    if not isinstance(item, dict) or ("value" not in item and "value" in default):
        raise ValueError(
            messages()["configError.invalid"].format(field=f"{section}.{key}")
        )
    return item.get("value", fallback)


@lru_cache(maxsize=512)
def _script_header(path: Path, mtime: int, size: int) -> tuple[str, str] | None:
    # 仅缓存脚本头，不把录制内容带入账号快照。
    info = json.loads(path.read_text(encoding="utf-8-sig"))["info"]
    name, kind = info["name"], info["type"]
    if kind == "乐谱" or not isinstance(name, str) or not name.strip():
        return None
    return ("macro" if kind == "宏" else "path", name)


def _scripts(directory: Path) -> dict[str, list[str]]:
    names = {"path": set(), "macro": set()}
    for path in directory.rglob("*.json"):
        try:
            stat = path.stat()
            header = _script_header(path, stat.st_mtime_ns, stat.st_size)
        except (OSError, ValueError, TypeError, KeyError) as error:
            logger.warning(f"无法读取奇想盒脚本 {path.name}: {error}")
            continue
        if header:
            kind, name = header
            names[kind].add(name)
    return {kind: sorted(values) for kind, values in names.items()}


def _check_items(items: object, section: str, targets: dict) -> None:
    # 3.3.3 遇到无效清单会直接跑默认任务。写入前拦截，避免意外消耗体力。
    if not isinstance(items, list):
        raise ValueError(
            messages()["configError.invalid"].format(field=f"{section}.items")
        )
    fixed = ("weekly", "monster", "zhaoxi")
    if section == ENERGY and len(items) < len(fixed):
        raise ValueError(messages()["energy.invalidFixed"])
    seen = set()
    for index, item in enumerate(items):
        if (
            not isinstance(item, dict)
            or not isinstance(item.get("enabled"), bool)
            or not isinstance(item.get("type"), str)
        ):
            raise ValueError(messages()["energy.invalidRow"].format(index=index + 1))
        kind = item["type"]
        # 与上游 normalize_energy_items 一致。只对比规范化 ID，不改写用户清单。
        raw_id = item.get("id")
        name = raw_id.strip() if isinstance(raw_id, str) else ""
        if not name or name in seen:
            raise ValueError(messages()["energy.invalidId"].format(index=index + 1))
        seen.add(name)
        if section != ENERGY:
            script = item.get("script_name")
            if (
                kind not in ("macro", "path")
                or not isinstance(script, str)
                or not script.strip()
            ):
                raise ValueError(messages()["configError.flow"])
            continue
        if index < len(fixed) and (kind != fixed[index] or name != kind):
            raise ValueError(messages()["energy.invalidFixed"])
        if index == 2:
            continue
        target, count = item.get("target"), item.get("count")
        if kind == "weekly":
            goals = [target] if isinstance(target, str) else target
            if (
                not isinstance(goals, list)
                or type(count) is not int
                or count != 1
                or any(goal not in targets["weekly"] for goal in goals)
            ):
                raise ValueError(messages()["energy.invalidWeekly"])
            continue
        if (
            kind not in targets
            or not isinstance(target, str)
            or target not in targets[kind]
        ):
            raise ValueError(messages()["energy.invalidRow"].format(index=index + 1))
        if count == "remaining" and index == len(items) - 1:
            continue
        if type(count) is not int or not 1 <= count <= 99:
            raise ValueError(messages()["energy.invalidCount"])
        if kind == "monster" and target == "无畏心芒" and count > 3:
            raise ValueError(messages()["energy.limit"])


def _material_names(material: dict) -> tuple[str, ...]:
    return tuple(
        sorted(
            name
            for name, meta in material.items()
            if isinstance(meta, dict) and meta.get("jihua") is True
        )
    )


def _energy_config(
    config: dict, template: dict, setting_options: dict, materials: tuple[str, ...]
) -> dict:
    if ENERGY not in template:
        return {}
    if not all(
        isinstance(setting_options.get(key), list)
        and all(isinstance(v, str) and v.strip() for v in setting_options[key])
        for key in TARGET_KEYS.values()
    ):
        raise ValueError(messages()["configError.assets"])
    targets = {
        kind: [v for v in setting_options[key] if not v.startswith("不做")]
        for kind, key in TARGET_KEYS.items()
    }
    values = {}
    for key, field in template[ENERGY].items():
        value = _native_value(config, template, ENERGY, key)
        if (
            key == "double_priority"
            and not isinstance(value, bool)
            and not (
                isinstance(value, str)
                and value.lower() in (*_TRUE_STRINGS, "false", "0", "no", "off")
            )
        ):
            raise ValueError(messages()["energy.invalidPriority"])
        values[key] = (
            _normalize_bool(value)
            if _is_bool_string_template(field["value"])
            else value
        )
    _check_items(values["items"], ENERGY, targets)
    return {
        "values": values,
        "targets": targets,
        "preferences": {
            "material_cost": list(
                dict.fromkeys(
                    ["不做", template[ENERGY]["material_cost"]["value"], *materials]
                )
            ),
            "default_monster": ["不做", *targets["monster"]],
            "default_bless": ["不做", *targets["bless"]],
        },
    }


# 上游 OneDragon 节中不由目录动态托管的键（MAS 静态字段物化或 app 专属）：
#   auto_start       仅 app 拉起场景消费，无头 CLI 不需要，MAS 永不写入；
#   change_account   由静态字段 OneDragon.IfRunAllAccounts 物化；
#   auto_close_game  由适配层要求关闭游戏（关闭游戏是后续脚本流程的前提，不设开关）。
_UNMANAGED_ONE_DRAGON_KEYS = frozenset(
    {"auto_start", "change_account", "auto_close_game"}
)

# 值域来自 material.json 的键（激化幻境消耗材料；材料条目 jihua=True 者可选）
_MATERIAL_DOMAIN_KEYS = ("jihua_cost", "jihua_cost_2", "jihua_cost_3")

# 上游 get_bool 判真集合（写入侧只产生 "true"/"false" 两种）
_TRUE_STRINGS = ("true", "1", "yes", "on")


def parse_override_map(raw: object) -> dict:
    """把覆盖集 JSON（字符串或已解对象）安全解为 dict（损坏按空集）。

    覆盖集以 map 为最小语义单元（单键粒度无意义），损坏值按空集处理而不抛错：
    读侧（物化、展示快照）遇到坏值走「没有覆盖」，不该被它拦下。这是 MAS 侧
    自己的存储（非上游文件），但静默丢配置同样不可接受——损坏必须留痕。
    """

    if isinstance(raw, dict):
        return raw
    try:
        data = json.loads(str(raw or "{}"))
    except json.JSONDecodeError:
        logger.warning(f"奇想盒覆盖集 JSON 损坏，按空集处理: {str(raw)[:200]}")
        return {}
    if not isinstance(data, dict):
        logger.warning(f"奇想盒覆盖集 JSON 非映射，按空集处理: {str(raw)[:200]}")
        return {}
    return data


def _is_bool_string_template(default: object) -> bool:
    """模板默认值是否为布尔语义（bool 原生或 "true"/"false" 字符串）。"""

    if isinstance(default, bool):
        return True
    return isinstance(default, str) and default.strip().lower() in ("true", "false")


def _normalize_bool(default: object) -> bool:
    """把模板布尔语义默认值归一为 bool。"""

    if isinstance(default, bool):
        return default
    return str(default).strip().lower() in _TRUE_STRINGS


def _coerce_value(value: object, default: object) -> object:
    """把用户值按模板默认值类型回写（布尔字符串语义归一，其余原样透传）。"""

    if _is_bool_string_template(default):
        return "true" if bool(value) else "false"
    if isinstance(default, bool):
        return bool(value)
    return value


def _infer_field_type(default: object, options: tuple[str, ...]) -> str:
    """由模板默认值类型 + 值域有无机械推断前端控件类型。"""

    if _is_bool_string_template(default) or isinstance(default, bool):
        return "bool"
    if isinstance(default, list):
        return "multi_select"
    if isinstance(default, int) and not isinstance(default, bool):
        return "int"
    return "select" if options else "text"


def _write_config_or_hint(path: Path, payload: bytes) -> None:
    """原子写上游 config.json；目录不可写时给可操作的报错。

    上游默认装在 ``C:\\Program Files\\...`` 之类的受保护目录，普通用户只读：MAS 自身
    未提权时写 config.json 必然 ``PermissionError``（写临时文件那一步就失败）。这属
    「运行环境没准备好」而不是上游行为变化，报错必须直接给出出路——**脚本设置里的
    「以管理员运行」只提权奇想盒进程，不提权 MAS**，用户在那上面绕不出来。
    """

    try:
        atomic_write(path, payload)
    except PermissionError as e:
        raise RuntimeError(
            messages()["configError.write"].format(path=path.parent)
        ) from e


class WheelAssetsConfigSurface:
    """IUpstreamConfigSurface 默认实现（wheel 安装版资产布局）。

    Args:
        root_path: 奇想盒安装根（whimbox_app.exe 所在目录）。
    """

    def __init__(self, root_path: Path) -> None:
        self.root_path = Path(root_path)
        self.assets_dir = self.root_path / REL_SITE_PACKAGES / REL_ASSETS_DIR
        self.config_path = self.root_path / REL_CONFIG_FILE
        self._overlay_journal = self.config_path.with_name(".mas-overlay-recovery")

    # ── 安装哨兵 ───────────────────────────────────────────────────────

    def check_install(self) -> str | None:
        """安装哨兵三件检查；报错分场景、用户可操作（覆盖首启未完成场景）。"""

        if not self.root_path.is_dir() or not (self.root_path / APP_EXE_NAME).is_file():
            return messages()["install.invalid"]
        if not (self.root_path / REL_PYTHON_EXE).is_file():
            return messages()["install.runtime"]
        if not (self.root_path / REL_SITE_PACKAGES / "whimbox").is_dir():
            return messages()["install.init"]
        return None

    def upstream_version(self) -> str:
        """读 site-packages 的 whimbox-*.dist-info 版本（仅提示用，不做硬门）。"""

        try:
            site_packages = self.root_path / REL_SITE_PACKAGES
            for entry in site_packages.iterdir():
                m = re.match(r"^whimbox-(.+)\.dist-info$", entry.name)
                if entry.is_dir() and m:
                    return m.group(1)
        except OSError as e:
            logger.warning(f"读取奇想盒后端版本失败: {e}")
        return messages()["configError.unknown"]

    # ── 三件套读取与目录转换（机械转换，非自建声明） ───────────────────

    def _read_assets(self) -> tuple[dict, dict, dict] | None:
        """读取三件套；任一缺失/损坏返回 None。"""

        try:
            template = json.loads(
                (self.assets_dir / TEMPLATE_FILE)
                .read_text(encoding="utf-8")
                .removeprefix("\ufeff")
            )
            setting_options = json.loads(
                (self.assets_dir / SETTING_OPTIONS_FILE)
                .read_text(encoding="utf-8")
                .removeprefix("\ufeff")
            )
            material = json.loads(
                (self.assets_dir / MATERIAL_FILE)
                .read_text(encoding="utf-8")
                .removeprefix("\ufeff")
            )
        except (OSError, json.JSONDecodeError) as e:
            logger.warning(f"读取奇想盒配置三件套失败: {e}")
            return None
        return template, setting_options, material

    def read_catalog(self) -> WhimboxCatalog:
        """每次读取原生配置和脚本目录。运行中展示临时覆写前的原始值。"""
        assets = self._read_assets()
        if assets is None:
            # 三件套不可读属内容损坏：响亮失败（不静默返回空目录），由 API 层
            # 转成可操作报错——空目录会把「读不到」伪装成「上游没有这些字段」，
            # 用户在编辑页看不出是坏了。
            raise RuntimeError(messages()["configError.assets"])

        template, setting_options, material = assets

        if self.has_pending_overlay():
            original = _utils_io.read_dict_file(self._overlay_journal, format=".json")[
                "original"
            ]
            config = (
                json.loads(b64decode(original, validate=True)) if original else template
            )
        else:
            config = self._load_current_config(template)
        if not isinstance(config, dict):
            raise ValueError(
                messages()["configError.invalid"].format(field="config.json")
            )
        steps = []
        for key, item in (template.get(STEPS_SECTION) or {}).items():
            if not isinstance(item, dict):
                continue
            steps.append(
                WhimboxTaskDecl(
                    key=key,
                    display=str(item.get("description") or key),
                    section=STEPS_SECTION,
                    enabled=_normalize_bool(
                        _native_value(config, template, STEPS_SECTION, key, True)
                    ),
                )
            )

        # 材料值域：jihua=True 的材料名即显示名（零转换）
        jihua_materials = _material_names(material)

        energy = _energy_config(config, template, setting_options, jihua_materials)
        flows = {}
        for section in FLOW_SECTIONS:
            if section in template:
                items = _native_value(config, template, section, "items")
                _check_items(items, section, {})
                flows[section] = items
        options = []
        for key, item in (template.get(OPTIONS_SECTION) or {}).items():
            if key in _UNMANAGED_ONE_DRAGON_KEYS or not isinstance(item, dict):
                continue
            if energy and key in _LEGACY_TARGETS:
                continue
            default = item.get("value")
            if key in _MATERIAL_DOMAIN_KEYS:
                domain: tuple[str, ...] = jihua_materials
            else:
                raw_domain = setting_options.get(key)
                domain = (
                    tuple(str(v) for v in raw_domain)
                    if isinstance(raw_domain, list)
                    else ()
                )
            value = _native_value(config, template, OPTIONS_SECTION, key)
            normalized_default = (
                _normalize_bool(value) if _is_bool_string_template(default) else value
            )
            options.append(
                WhimboxOptionDecl(
                    key=key,
                    display=str(item.get("description") or key),
                    section=OPTIONS_SECTION,
                    field_type=_infer_field_type(default, domain),
                    options=domain,
                    default=normalized_default,
                )
            )

        return WhimboxCatalog(
            run_all_accounts=_normalize_bool(
                config.get(OPTIONS_SECTION, {})
                .get("change_account", {})
                .get("value", False)
            ),
            energy=energy,
            flows=flows,
            scripts=_scripts(self.root_path / "scripts") if flows else {},
            steps=tuple(steps),
            options=tuple(options),
            upstream_version=self.upstream_version(),
        )

    # ── config.json 读取/物化（透传：值经手、语义不过手） ──────────────

    def _load_current_config(self, template: dict) -> dict:
        """读当前 config.json；文件缺失或内容为空映射时回退整体模板副本。

        解析失败 / 根节点非映射属**内容损坏**：``read_dict_file`` 抛
        ``ConfigCorruptedError``（带文件路径），本层原样上抛——由任务异常路径带
        路径上报（任务状态 + WS 通知），用户可在编辑页用配置恢复还原损坏前的版本。
        静默拿模板副本顶上会把「读到的现场是坏的」伪装成「按默认配置合并」，用户
        看不出上游配置已损坏（读取失败 OSError 同样原样上抛）。

        文件缺失不算损坏：上游首启会从同一模板播种，这里提前按模板播种，保证物化
        写入结构完整；``read_dict_file`` 对缺失与合法空映射 ``{}`` 都返回 ``{}``，
        两者在此同口径处理（空配置本就等价于全默认值）。
        """

        current = _utils_io.read_dict_file(self.config_path)
        if current:
            return current
        return json.loads(json.dumps(template))

    def _read_template_only(self) -> dict | None:
        """只读 default_config.json（目录读取之外的轻量路径）。"""

        try:
            data = json.loads(
                (self.assets_dir / TEMPLATE_FILE)
                .read_text(encoding="utf-8")
                .removeprefix("\ufeff")
            )
        except (OSError, json.JSONDecodeError) as e:
            logger.warning(f"读取奇想盒配置模板失败: {e}")
            return None
        return data if isinstance(data, dict) else None

    def config_file_exists(self) -> bool:
        """上游 config.json 是否存在（运行前快照语义的分叉输入）。"""

        return self.config_path.is_file()

    def _write_item(
        self, config: dict, template: dict, section: str, key: str, value: object
    ) -> None:
        """按模板结构合成 {value, description} 并写入（键必在模板内的白名单）。"""

        section_map = config.setdefault(section, {})
        template_item = (template.get(section) or {}).get(key)
        if not isinstance(template_item, dict):
            # 模板里没有的键：上游加载时会删除未知键，写了也静默失效，直接跳过
            return
        # description 优先沿用现值（上游 set() 同款行为），否则取模板默认
        description = template_item.get("description")
        existing = section_map.get(key)
        if isinstance(existing, dict) and existing.get("description"):
            description = existing["description"]
        default = template_item.get("value")
        section_map[key] = {
            "value": _coerce_value(value, default),
            "description": description,
        }

    def materialize_overrides(
        self,
        tasks: dict[str, bool],
        options: dict[str, object],
        *,
        run_all_accounts: bool,
    ) -> None:
        """把账号覆盖集按当前模板键集过滤后原子合并写入上游 config.json。

        Args:
            tasks: 步骤开关覆盖集 {步骤键: bool}（未知键被模板键集过滤）。
            options: 参数覆盖集 {键: 值}（同上过滤）。
            run_all_accounts: 物化为上游 OneDragon.change_account。
        """

        if self.has_pending_overlay():
            raise script_install.InstallUnsafeError(messages()["configError.pending"])
        template = self._read_template_only()
        if template is None:
            raise RuntimeError(messages()["configError.assets"])

        config = self._load_current_config(template)

        step_keys = {
            key for key in (template.get(STEPS_SECTION) or {}) if isinstance(key, str)
        }
        for key, value in (tasks or {}).items():
            if key in step_keys:
                if not isinstance(value, bool):
                    raise ValueError(
                        messages()["configError.invalid"].format(field=key)
                    )
                self._write_item(config, template, STEPS_SECTION, key, value)

        option_keys = {
            key
            for key in (template.get(OPTIONS_SECTION) or {})
            if isinstance(key, str) and key not in _UNMANAGED_ONE_DRAGON_KEYS
        }
        for key, value in (options or {}).items():
            section, _, field = key.partition(".")
            if section in (ENERGY, *FLOW_SECTIONS):
                if field not in template.get(section, {}) or (
                    section != ENERGY and field != "items"
                ):
                    raise ValueError(
                        messages()["configError.unsupported"].format(field=key)
                    )
                if (
                    section == ENERGY
                    and field == "double_priority"
                    and not isinstance(value, bool)
                ):
                    raise ValueError(messages()["energy.invalidPriority"])
                if field == "items" and section != ENERGY:
                    _check_items(value, section, {})
                    # 与上游保存流程一致，避免清空前后置步骤后又执行旧脚本。
                    if "OneDragonCustomSteps" in template:
                        self._write_item(
                            config, template, "OneDragonCustomSteps", "items", []
                        )
                self._write_item(config, template, section, field, value)
            elif key in option_keys and not (
                ENERGY in template and key in _LEGACY_TARGETS
            ):
                self._write_item(config, template, OPTIONS_SECTION, key, value)

        # 即使总开关关闭，显式写入的清单也不能带入上游的默认回退路径。
        if ENERGY in template and (
            any(key.startswith(f"{ENERGY}.") for key in options or {})
            or _normalize_bool(
                config.get(STEPS_SECTION, {})
                .get("step_energy_allocation", {})
                .get("value", True)
            )
        ):
            assets = self._read_assets()
            if assets is None:
                raise ValueError(messages()["configError.assets"])
            materials = _material_names(assets[2])
            energy = _energy_config(config, template, assets[1], materials)
            for field, choices in energy["preferences"].items():
                if energy["values"][field] not in choices:
                    raise ValueError(
                        messages()["energy.invalidPreference"].format(
                            field=messages()[f"panel.tasks.energy.{field}"]
                        )
                    )

        # 静态语义字段落两个流程级开关（模板键集过滤同款白名单）；
        # 3.3.3 使用动作列表。只关闭游戏，队列的其他收尾动作由宿主负责。
        if "change_account" in (template.get(OPTIONS_SECTION) or {}):
            self._write_item(
                config, template, OPTIONS_SECTION, "change_account", run_all_accounts
            )
        if "auto_close_game" in (template.get(OPTIONS_SECTION) or {}):
            self._write_item(
                config,
                template,
                OPTIONS_SECTION,
                "auto_close_game",
                ["关闭游戏"]
                if isinstance(
                    template[OPTIONS_SECTION]["auto_close_game"]["value"], list
                )
                else True,
            )

        # 恢复记录先落盘，避免异常退出后把临时覆盖误当作原生配置。
        original = self._read_config_bytes()
        overlay = json.dumps(config, ensure_ascii=False, indent=4).encode("utf-8")
        _utils_io.write_file(
            self._overlay_journal,
            {
                "original": b64encode(original).decode("ascii")
                if original is not None
                else None,
                "overlay_digest": sha256(overlay).hexdigest(),
            },
            format=".json",
        )
        _write_config_or_hint(self.config_path, overlay)
        logger.info(
            f"已物化奇想盒一条龙配置: {len(tasks or {})} 个步骤开关, "
            f"{len(options or {})} 个参数覆盖"
        )

    # ── 快照/还原（通用 config_archive 原语，单一归档池） ──────────────

    def backup_root(self) -> Path:
        """归档池根：按 config.json 物理路径指纹分桶（项目级，跨脚本共享同池）。"""

        return (
            Path.cwd()
            / "data"
            / "WhimboxBackups"
            / "native"
            / _utils_config_archive.config_root_key(self.config_path)
        )

    def snapshot_entry(self, force: bool = False) -> str | None:
        """归档当前 config.json；返回新条目时间戳，指纹去重命中返回 None。"""

        if not self.config_file_exists():
            return None
        dest = _utils_config_archive.archive_files(
            {self.config_path.name: self.config_path}, self.backup_root(), force=force
        )
        return dest.name if dest is not None else None

    def _read_config_bytes(self) -> bytes | None:
        try:
            return self.config_path.read_bytes()
        except FileNotFoundError:
            return None

    def has_pending_overlay(self) -> bool:
        """同一安装的恢复记录独立于用户备份池和 MAS 的运行进程。"""
        return self._overlay_journal.exists()

    async def _assert_overlay_writer_stopped(self) -> None:
        # 配置文件跨会话共享；这里只查占用，不扩大启动器的终止范围。
        for executable in (APP_EXE_NAME, REL_PYTHON_EXE):
            if not await process_tools.is_process_stopped(
                self.root_path / executable, all_sessions=True
            ):
                logger.warning(
                    f"无法确认奇想盒安装无跨会话占用，已延后恢复共享配置并保留恢复记录: "
                    f"{self.root_path / executable}"
                )
                raise script_install.InstallUnsafeError(
                    messages()["configError.pending"]
                )

    async def restore_pending_overlay(self, *, finishing_run: bool = False) -> None:
        """持安装锁恢复原配置。自动重试时保留本轮结束后保存的新修改。"""
        if not self.has_pending_overlay():
            return
        await self._assert_overlay_writer_stopped()
        try:
            state = _utils_io.read_dict_file(self._overlay_journal, format=".json")
            encoded = state["original"]
            original = None if encoded is None else b64decode(encoded, validate=True)
            current = self._read_config_bytes()
            if current != original:
                current_digest = (
                    None if current is None else sha256(current).hexdigest()
                )
                if state["overlay_digest"] != current_digest:
                    if not finishing_run:
                        raise script_install.InstallUnsafeError(
                            messages()["configError.modified"]
                        )
                    # 奇想盒可在本轮改写配置，记下退出时的版本供下次重试比对。
                    state["overlay_digest"] = current_digest
                    _utils_io.write_file(self._overlay_journal, state, format=".json")
                if original is None:
                    self.config_path.unlink(missing_ok=True)
                else:
                    atomic_write(self.config_path, original)
            self._overlay_journal.unlink()
        except script_install.InstallUnsafeError:
            raise
        except Exception as error:
            raise script_install.InstallUnsafeError(
                messages()["configError.recovery"].format(error=error)
            ) from error
        logger.info("已还原奇想盒运行前的原生配置")

    # ── 恢复池用的同族函数（供 tools/restore_service.py 复用同池原语） ──

    def backup_dir_files(self, ts: str) -> dict[str, Path]:
        """归档条目内的文件集（预览用；目录式布局同 dir_files）。"""

        backup_dir = _utils_config_archive.get_backup_dir(self.backup_root(), ts)
        if backup_dir is None:
            raise ValueError(messages()["preview.missing"].format(time=ts))
        return _utils_config_archive.dir_files(backup_dir)

    async def restore_entry(self, ts: str) -> None:
        """恢复池 restore 用：先 force 存底再还原（通用组件覆盖前强制归档语义）。"""

        pending = self.has_pending_overlay()
        if pending:
            await self._assert_overlay_writer_stopped()
        self.snapshot_entry(force=True)
        src = self.backup_dir_files(ts).get(self.config_path.name)
        if src is None:
            raise ValueError(
                messages()["preview.missing"].format(
                    time=f"{ts}/{self.config_path.name}"
                )
            )
        _write_config_or_hint(self.config_path, src.read_bytes())
        if pending:
            self._overlay_journal.unlink()
