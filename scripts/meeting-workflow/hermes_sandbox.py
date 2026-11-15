"""App-owned, loopback-only Hermes API server runtime for the meeting workflow.

This does NOT touch the user's live Hermes gateway, profiles, memory, skills or config.
It creates a separate HERMES_HOME (and a separate HOME / XDG_STATE_HOME / lock dir so the
machine-wide gateway host lock and rendezvous records of the live gateway are never seen),
writes a minimal config that:

  * reuses ONLY the already-configured model provider block (no API keys are copied; a provider
    block containing secret-looking fields is refused),
  * gives the API-server agent the terminal, file and skills toolsets plus the user's ``filldoc`` skill
    (linked from ~/.hermes/skills/filldoc); the app only sends file/template/output paths and Hermes
    runs the ``filldoc`` CLI itself (no web, no browser, no memory tool, no MCP),
  * disables built-in memory + user profile and the skills curator,
  * binds the official Hermes API server (``gateway/platforms/api_server.py``) to 127.0.0.1 only,

and then runs the official ``hermes gateway run`` entry point in the foreground (never with
``--replace``). The bearer key is random, generated here, and only written with mode 0600 into the
runtime directory (``hermes-home/.env`` and ``app-api-key``); it is never printed.

Usage (run with the Hermes venv interpreter so PyYAML is available; -I -B keeps the Hermes
checkout free of bytecode writes):

  $HERMES_VENV_PY -I -B scripts/meeting-workflow/hermes_sandbox.py prepare --runtime DIR --port 18642
  $HERMES_VENV_PY -I -B scripts/meeting-workflow/hermes_sandbox.py run --runtime DIR

Exit codes: 0 ok, 2 usage/config refusal.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import stat
import sys
from pathlib import Path

HERMES_AGENT_ROOT = Path(os.environ.get("MW_HERMES_AGENT_ROOT", "/home/whyun/.hermes/hermes-agent"))
USER_HERMES_CONFIG = Path(os.environ.get("MW_HERMES_SOURCE_CONFIG", str(Path.home() / ".hermes" / "config.yaml")))
SECRET_KEY_RE = re.compile(r"(api[_-]?key|secret|token|password|passwd|authorization|bearer)$", re.I)


def _die(msg: str) -> None:
    sys.stderr.write(f"hermes_sandbox: {msg}\n")
    sys.exit(2)


def _write_private(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)


def _find_secret_fields(value, prefix="") -> list[str]:
    found: list[str] = []
    if isinstance(value, dict):
        for k, v in value.items():
            p = f"{prefix}.{k}" if prefix else str(k)
            if SECRET_KEY_RE.search(str(k)) and v not in (None, "", [], {}):
                found.append(p)
            found.extend(_find_secret_fields(v, p))
    elif isinstance(value, list):
        for i, v in enumerate(value):
            found.extend(_find_secret_fields(v, f"{prefix}[{i}]"))
    return found


def _paths(runtime: Path) -> dict[str, Path]:
    return {
        "runtime": runtime,
        "home": runtime / "home",
        "state": runtime / "state",
        "locks": runtime / "locks",
        "work": runtime / "work",
        "hermes_home": runtime / "hermes-home",
        "app_key": runtime / "app-api-key",
        "meta": runtime / "sandbox.json",
    }


TOOLSETS = ["terminal", "file", "skills"]
FILLDOC_SKILL = Path(os.environ.get("MW_FILLDOC_SKILL", str(Path.home() / ".hermes" / "skills" / "filldoc")))
FILLDOC_BIN = Path(os.environ.get("MW_FILLDOC_BIN_DIR", str(Path.home() / ".npm-global" / "bin")))


def prepare(runtime: Path, port: int, node: str) -> None:
    import yaml  # provided by the Hermes venv

    if not Path(node).is_file():
        _die("node executable not found")
    if not (FILLDOC_SKILL / "SKILL.md").is_file():
        _die(f"filldoc skill not found: {FILLDOC_SKILL}")
    if not (FILLDOC_BIN / "filldoc").exists():
        _die(f"filldoc CLI not found in {FILLDOC_BIN}")

    if not (1024 < port < 65536):
        _die("port must be 1025-65535")
    p = _paths(runtime)
    for key in ("runtime", "home", "state", "locks", "work", "hermes_home"):
        p[key].mkdir(parents=True, exist_ok=True)
        os.chmod(p[key], 0o700)

    src = yaml.safe_load(USER_HERMES_CONFIG.read_text(encoding="utf-8")) or {}
    model = src.get("model") or {}
    provider = model.get("provider")
    default_model = model.get("default")
    if not provider or not default_model:
        _die("source config has no model.provider/model.default")
    providers = src.get("providers") or {}
    block = providers.get(provider)
    model_cfg: dict = {"provider": provider, "default": default_model}
    if isinstance(model.get("max_tokens"), int):
        model_cfg["max_tokens"] = model["max_tokens"]
    cfg: dict = {
        "model": model_cfg,
        # The API-server agent writes documents with the filldoc skill: terminal + file + skills only.
        "platform_toolsets": {"api_server": TOOLSETS},
        "toolsets": [],
        "terminal": {"backend": "local", "cwd": str(p["work"]), "timeout": 180, "persistent_shell": True},
        "memory": {"memory_enabled": False, "user_profile_enabled": False, "provider": ""},
        "curator": {"enabled": False},
        "skills": {"external_dirs": [], "inline_shell": False},
        "agent": {"max_turns": 60, "disabled_toolsets": []},
        "display": {"interim_assistant_messages": False},
        "gateway": {"multiplex_profiles": False},
    }
    if isinstance(block, dict):
        secret_fields = _find_secret_fields(block)
        if secret_fields:
            _die(f"provider block '{provider}' contains secret-looking fields {secret_fields}; refusing to copy secrets to disk")
        if block.get("key_env"):
            _die(f"provider '{provider}' needs env credential {block['key_env']}; pass it at launch time instead (not implemented)")
        cfg["providers"] = {provider: block}
    elif block is not None:
        _die("unexpected provider block type")

    skills = p["hermes_home"] / "skills"
    skills.mkdir(parents=True, exist_ok=True)
    link = skills / "filldoc"
    if link.is_symlink() or link.exists():
        link.unlink()
    link.symlink_to(FILLDOC_SKILL, target_is_directory=True)
    (p["hermes_home"] / ".node-bin").write_text(f"{Path(node).parent}:{FILLDOC_BIN}\n")
    _write_private(p["hermes_home"] / "config.yaml", yaml.safe_dump(cfg, sort_keys=True, allow_unicode=True))
    key = p["app_key"].read_text().strip() if p["app_key"].exists() else ""
    if not re.fullmatch(r"[A-Za-z0-9_-]{40,}", key):
        key = secrets.token_urlsafe(36)
        _write_private(p["app_key"], key + "\n")
    env_text = "\n".join([
        "API_SERVER_ENABLED=true",
        "API_SERVER_HOST=127.0.0.1",
        f"API_SERVER_PORT={port}",
        f"API_SERVER_KEY={key}",
        "API_SERVER_MODEL_NAME=meeting-workflow-sandbox",
        "",
    ])
    _write_private(p["hermes_home"] / ".env", env_text)
    meta = {
        "kind": "meeting-workflow app-owned Hermes API server sandbox",
        "base_url": f"http://127.0.0.1:{port}",
        "provider": provider,
        "model": default_model,
        "toolsets": f"platform_toolsets.api_server = {TOOLSETS} + filldoc skill ({FILLDOC_SKILL})",
        "memory": "memory_enabled=false, user_profile_enabled=false",
        "hermes_home": str(p["hermes_home"]),
        "key_file": str(p["app_key"]),
    }
    _write_private(p["meta"], json.dumps(meta, indent=2) + "\n")
    print(json.dumps({k: v for k, v in meta.items() if k != "key_file"} | {"key_file": "(written, 0600)"}, indent=2))


def run(runtime: Path) -> None:
    p = _paths(runtime)
    if not (p["hermes_home"] / "config.yaml").exists():
        _die("run 'prepare' first")
    env = {
        "PATH": f"{(p['hermes_home'] / '.node-bin').read_text().strip()}:/usr/bin:/bin" if (p["hermes_home"] / ".node-bin").exists() else "/usr/bin:/bin",
        "HOME": str(p["home"]),
        "XDG_STATE_HOME": str(p["state"]),
        "HERMES_GATEWAY_LOCK_DIR": str(p["locks"]),
        "HERMES_HOME": str(p["hermes_home"]),
        "LANG": "C.UTF-8",
        "TMPDIR": os.environ.get("TMPDIR", str(p["runtime"] / "tmp")),
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    os.chdir(p["work"])
    code = (
        "import sys; sys.dont_write_bytecode=True; "
        f"sys.path.insert(0, {str(HERMES_AGENT_ROOT)!r}); sys._hermes_pin_default_home=True; "
        "from hermes_cli.main import main; sys.argv=['hermes','gateway','run']; sys.exit(main())"
    )
    os.execve(sys.executable, [sys.executable, "-I", "-B", "-c", code], env)


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("prepare")
    a.add_argument("--runtime", required=True)
    a.add_argument("--port", type=int, default=18642)
    a.add_argument("--node", required=True)
    b = sub.add_parser("run")
    b.add_argument("--runtime", required=True)
    args = ap.parse_args()
    runtime = Path(args.runtime).resolve()
    if args.cmd == "prepare":
        prepare(runtime, args.port, args.node)
    else:
        run(runtime)


if __name__ == "__main__":
    main()
