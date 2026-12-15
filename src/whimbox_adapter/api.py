#   AUTO-MAS: A Multi-Script, Multi-Config Management and Automation Software
#   Copyright © 2024-2025 DLmaster361
#   Copyright © 2025 MoeSnowyFox
#   Copyright © 2025-2026 AUTO-MAS Team
#   This file is part of AUTO-MAS.
#   AUTO-MAS is free software: you can redistribute it and/or modify
#   it under the terms of the GNU Affero General Public License as
#   published by the Free Software Foundation, either version 3 of
#   the License, or (at your option) any later version.
#   AUTO-MAS is distributed in the hope that it will be useful,
#   but WITHOUT ANY WARRANTY; without even the implied warranty
#   of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See
#   the GNU Affero General Public License for more details.
#   You should have received a copy of the GNU Affero General Public License
#   along with AUTO-MAS. If not, see <https://www.gnu.org/licenses/>.
#   Contact: DLmaster_361@163.com
"""托管管理：奇想盒 路由与端点专用模型。"""

from uuid import UUID

from auto_mas_core.host.models_schema import (
    OutBase,
)
from auto_mas_core.host.utils import get_logger
from fastapi import APIRouter
from pydantic import (
    BaseModel,
    Field,
)

from whimbox_adapter.localization import messages


class WhimboxTaskCatalogItem(BaseModel):
    """任务目录条目：一条龙步骤开关（上游三件套机械转换）"""

    enabled: bool = True

    key: str = Field(default=..., description="上游配置键")
    display: str = Field(default=..., description="显示名（上游模板 description）")
    section: str = Field(default=..., description="上游配置节")


class WhimboxOptionCatalogItem(BaseModel):
    """任务目录条目：一条龙目标/参数字段（上游三件套机械转换）"""

    key: str = Field(default=..., description="上游配置键")
    display: str = Field(default=..., description="显示名（上游模板 description）")
    section: str = Field(default=..., description="上游配置节")
    field_type: str = Field(
        default=..., description="控件类型：bool/int/select/multi_select/text"
    )
    options: list[str] = Field(default_factory=list, description="值域候选")
    default: bool | int | float | str | list[str] | None = Field(
        default=None, description="未覆盖时的原生值（缺省取模板值）"
    )


class WhimboxTaskCatalogData(BaseModel):
    """任务目录数据：步骤开关 + 参数字段 + 上游版本提示"""

    steps: list[WhimboxTaskCatalogItem] = Field(
        default_factory=list, description="一条龙步骤开关（键集与顺序来自上游模板）"
    )
    options: list[WhimboxOptionCatalogItem] = Field(
        default_factory=list, description="一条龙目标/参数字段"
    )
    run_all_accounts: bool = False
    energy: dict = Field(default_factory=dict)
    scripts: dict[str, list[str]] = Field(default_factory=dict)
    flows: dict[str, list[dict]] = Field(default_factory=dict)
    upstream_version: str = Field(default="", description="奇想盒后端版本（dist-info）")


class WhimboxTaskCatalogOut(OutBase):
    """任务目录响应"""

    data: WhimboxTaskCatalogData = Field(default_factory=WhimboxTaskCatalogData)


class WhimboxInstallPathIn(BaseModel):
    scriptId: UUID
    path: str = Field(min_length=1, max_length=32767)


router = APIRouter()
logger = get_logger("托管管理 API")


@router.post("/whimbox/validate-install-path", response_model=OutBase)
async def validate_install_path(body: WhimboxInstallPathIn) -> OutBase:
    """目录选择与手输共用写入前校验，避免宿主把无效路径归一化为空。"""
    from whimbox_adapter.api_service import check_install_path

    try:
        check_install_path(body.scriptId, body.path)
    except (KeyError, TypeError, ValueError) as error:
        return OutBase(code=400, status="error", message=str(error))
    return OutBase()


@router.get(
    "/whimbox/task-catalog",
    tags=["Whimbox"],
    summary="获取奇想盒一条龙任务目录",
    operation_id="get_whimbox_task_catalog_api_api_scripts_whimbox_task_catalog_get",
    openapi_extra={"x-auto-mas-mcp": True},
    response_model=WhimboxTaskCatalogOut,
    status_code=200,
)
async def get_whimbox_task_catalog_api(
    scriptId: str | None = None,
) -> WhimboxTaskCatalogOut:
    """下发一条龙任务目录（步骤开关 + 目标/参数字段）。

    字段定义与值域从上游安装目录三件套（default_config / setting_options /
    material）运行时机械转换，MAS 发版不管理；上游升级后下次读取自动生效。
    """

    try:
        if not scriptId:
            return WhimboxTaskCatalogOut(
                code=400, status="error", message=messages()["configError.script"]
            )
        from whimbox_adapter import api_service as whimbox_api

        try:
            catalog = whimbox_api.read_task_catalog(scriptId)
        except whimbox_api.WhimboxInstallError as e:
            return WhimboxTaskCatalogOut(code=400, status="error", message=str(e))

        data = WhimboxTaskCatalogData(
            steps=[
                WhimboxTaskCatalogItem(
                    key=s.key, display=s.display, section=s.section, enabled=s.enabled
                )
                for s in catalog.steps
            ],
            options=[
                WhimboxOptionCatalogItem(
                    key=o.key,
                    display=o.display,
                    section=o.section,
                    field_type=o.field_type,
                    options=list(o.options),
                    default=o.default,
                )
                for o in catalog.options
            ],
            run_all_accounts=catalog.run_all_accounts,
            energy=catalog.energy,
            flows=catalog.flows,
            scripts=catalog.scripts,
            upstream_version=catalog.upstream_version,
        )
        return WhimboxTaskCatalogOut(
            message="",
            data=data,
        )
    except Exception as e:
        logger.opt(exception=True).warning(
            f"get_whimbox_task_catalog_api失败: {type(e).__name__}: {e}"
        )
        return WhimboxTaskCatalogOut(
            code=400
            if isinstance(e, (ValueError, KeyError, TypeError, RuntimeError))
            else 500,
            status="error",
            message=f"{type(e).__name__}: {e!s}",
        )
