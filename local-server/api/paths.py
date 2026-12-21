from pathlib import Path

LOCAL_SERVER_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = LOCAL_SERVER_DIR.parent
DATA_DIR = REPO_ROOT / "data"
PROJECTS_DIR = DATA_DIR / "projects"
SHARED_DIR = DATA_DIR / "shared"
CHECKPOINTS_DIR = SHARED_DIR / "checkpoints"
DRAFTS_DIR = SHARED_DIR / "drafts"
LEXICON_DIR = SHARED_DIR / "lexicon"
LOGS_DIR = SHARED_DIR / "logs"
PROFILES_DIR = SHARED_DIR / "profiles"
SCRIPTS_DIR = SHARED_DIR / "scripts"
STATIC_OUT_DIR = REPO_ROOT / "out"
ENV_LOCAL_PATH = REPO_ROOT / ".env.local"


def ensure_data_dirs() -> None:
    for d in (
        DATA_DIR,
        PROJECTS_DIR,
        SHARED_DIR,
        CHECKPOINTS_DIR,
        DRAFTS_DIR,
        LEXICON_DIR,
        LOGS_DIR,
        PROFILES_DIR,
        SCRIPTS_DIR,
    ):
        d.mkdir(parents=True, exist_ok=True)

import os
import secrets
import threading
import time

_FILE_IO_LOCK = threading.RLock()


def atomic_write_bytes(path: Path, data: bytes, retries: int = 10) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with _FILE_IO_LOCK:
        tmp = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.{secrets.token_hex(3)}.tmp")
        try:
            tmp.write_bytes(data)
            for attempt in range(retries):
                try:
                    os.replace(tmp, path)
                    return
                except PermissionError:
                    time.sleep(0.015 * (attempt + 1))
            # Fallback when Windows reader/AV holds FILE_SHARE_READ without delete sharing
            path.write_bytes(data)
        finally:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass


def atomic_write_text(path: Path, content: str, retries: int = 10) -> None:
    atomic_write_bytes(path, content.encode("utf-8"), retries=retries)
