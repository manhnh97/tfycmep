from __future__ import annotations

import argparse
import os
from dataclasses import dataclass
from pathlib import Path


DEFAULT_ENV_PATH = Path(".env")
DEFAULT_SESSION_FILE = "tfycmep_bot.session"
DEFAULT_LOG_LEVEL = "WARNING"


def load_dotenv(path: Path = DEFAULT_ENV_PATH) -> None:
    if not path.is_file():
        return

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue

        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip("'").strip('"')
        os.environ.setdefault(key, value)


@dataclass(frozen=True)
class Settings:
    api_id: int
    api_hash: str
    bot_token: str
    session_file: str
    log_level: str

    @classmethod
    def from_sources(cls) -> "Settings":
        load_dotenv()
        parser = argparse.ArgumentParser(
            prog="python -m tfycmep",
            description="Reply to incoming messages with custom emoji ids and Telegram HTML.",
        )
        parser.add_argument("--api-id", type=int, default=_env_int("API_ID"))
        parser.add_argument("--api-hash", default=os.getenv("API_HASH"))
        parser.add_argument("--bot-token", default=os.getenv("BOT_TOKEN"))
        parser.add_argument("--session-file", default=os.getenv("SESSION_FILE", DEFAULT_SESSION_FILE))
        parser.add_argument("--log-level", default=os.getenv("LOG_LEVEL", DEFAULT_LOG_LEVEL))
        args = parser.parse_args()

        missing = []
        if args.api_id is None:
            missing.append("API_ID / --api-id")
        if not args.api_hash:
            missing.append("API_HASH / --api-hash")
        if not args.bot_token:
            missing.append("BOT_TOKEN / --bot-token")

        if missing:
            details = ", ".join(missing)
            raise SystemExit(f"Missing required configuration: {details}")

        return cls(
            api_id=args.api_id,
            api_hash=args.api_hash,
            bot_token=args.bot_token,
            session_file=args.session_file,
            log_level=str(args.log_level).upper(),
        )


def _env_int(name: str) -> int | None:
    value = os.getenv(name)
    return int(value) if value else None
