"""渲染插件后端提供的纯文本。前端面板仍使用宿主的实时词表。"""

import json
import locale
import sys
from functools import lru_cache
from pathlib import Path

from auto_mas_core import Config

_ROOT = Path(__file__).parent / "i18n"
_PREFIX = "plugins.whimbox_adapter."


def _normalize(language: str) -> str:
    code, _, region = language.lower().replace("_", "-").partition("-")
    if code == "zh":
        return (
            "zh-TW" if region.split("-")[0] in {"hant", "tw", "hk", "mo"} else "zh-CN"
        )
    return {"ja": "ja-JP", "de": "de-DE", "sv": "sv-SE"}.get(code, "en-US")


@lru_cache(maxsize=1)
def _system_language() -> str:
    if sys.platform == "win32":
        from ctypes import windll

        return locale.windows_locale.get(
            windll.kernel32.GetUserDefaultUILanguage(), "en-US"
        )
    return locale.getlocale()[0] or "en-US"


@lru_cache(maxsize=1)
def _preference(path: Path, mtime_ns: int, size: int) -> str:
    # dev3 没有向标签、预览和通知回调传递界面语言。只缓存语言，不缓存用户配置。
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    value = data.get("language") if isinstance(data, dict) else None
    return value if isinstance(value, str) and value else _system_language()


@lru_cache(maxsize=6)
def _catalog(language: str) -> dict[str, str]:
    data = json.loads((_ROOT / f"{language}.json").read_text(encoding="utf-8"))
    return {key.removeprefix(_PREFIX): value for key, value in data.items()}


def current_language() -> str:
    path = Config.config_path / "frontend_config.json"
    try:
        stat = path.stat()
        language = _preference(path, stat.st_mtime_ns, stat.st_size)
    except (OSError, ValueError):
        # Electron 首次保存前或切换配置文件时，沿用系统语言。
        language = _system_language()
    return _normalize(language)


def messages() -> dict[str, str]:
    return _catalog(current_language())
