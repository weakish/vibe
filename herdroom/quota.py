#!/usr/bin/env python3
"""Summarize plan quotas from grok, agy, codex, and opencode-go.

Grok's plan limit is queried with `grok usage --json` first, which works on
the unified Grok CLI (where Grok's background service answers). On the
unified CLI, a leaderless TUI started with --no-leader prints "Usage limits
are managed by your team." for a personal plan, so real errors from
`grok usage --json` are propagated rather than falling back to the TUI.

Classic Grok CLI does not run that background service: builds from 1.0.75
onward accept `grok usage --json` in the CLI parser but refuse plan usage
and tell you to run /usage inside grok, while older classic builds only
support `grok usage <session-id>` for persisted session cost. When
`grok usage --json` reports that plan usage is unavailable or unsupported,
the plan is read from /usage in a throwaway pane. A detached tmux session is
used when tmux is installed; tmux starts its own server. Otherwise Herdr is
used. A running Herdr server gets only a tab, which is closed afterwards. A
stopped server gets a private named session whose pane is at least 120x40,
which is stopped and deleted after the read. Neither host requires this
process to already be inside that multiplexer. Grok is started with
--no-leader and a private leader socket so this run does not join or leave
~/.grok/leader.sock.
"""

from __future__ import annotations

import fcntl
import http.client
import json
import os
import pty
import queue
import re
import shutil
import signal
import sqlite3
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
AGENT_ORDER = ("grok", "agy", "codex", "opencode-go")
CODEX_TIMEOUT_SECONDS = 30
OPENCODE_GO_USAGE_URL = "https://opencode.ai/inference/go/v1/usage"
OPENCODE_GO_TIMEOUT_SECONDS = 30
# Welcome screen draws ❯ once the composer can take keys. Inside tmux the
# shortcuts bar is absent there, and when it does show it advertises Ctrl+X
# or ? rather than Ctrl+., so the chord text is not a readiness signal.
GROK_READY_MATCH = "❯"
GROK_TRUST_PROMPT = "Do you trust the contents of this directory?"
GROK_TEAM_LIMIT = "Usage limits are managed by your team."
# Classic Grok CLI lacks the background service required by `grok usage --json`
# (1.0.75+ refuses plan usage and directs users to /usage in the TUI; older
# classic builds reject `--json` or require `<SESSION_ID>`).
GROK_USAGE_UNAVAILABLE_MARKERS = (
    "can't show your plan's usage here yet",
    "unexpected argument '--json'",
    "found argument '--json' which wasn't expected",
    "unrecognized subcommand 'usage'",
)
GROK_PANE_COLUMNS = 120
GROK_PANE_ROWS = 40
# Outer borders use up to two cells on each axis, and the scrollbar uses a column.
HERDR_MIN_SURFACE_COLUMNS = GROK_PANE_COLUMNS + 3
HERDR_MIN_SURFACE_ROWS = GROK_PANE_ROWS + 2
# The client window also includes the sidebar and tab row.
HERDR_CLIENT_COLUMNS = HERDR_MIN_SURFACE_COLUMNS + 39
HERDR_CLIENT_ROWS = 48


class QuotaError(Exception):
    """A quota command was available and failed."""


@dataclass(frozen=True)
class QuotaRow:
    agent: str
    window: str
    remaining: float | None
    resets_at: datetime | None
    detail: str
    pool: str = ""
    peak: bool | None = None


def command_is_installed(name: str) -> bool:
    return shutil.which(name) is not None


def herdr_server_is_running() -> bool:
    if not command_is_installed("herdr"):
        return False
    result = run_command(["herdr", "status", "server", "--json"], timeout=5)
    # A stopped server exits 0 with "running": false. A nonzero status is a
    # failed probe (timeouts raise from run_command), not a stopped server.
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        message = f"herdr status server --json exited {result.returncode}"
        if detail:
            message = f"{message}: {detail}"
        raise QuotaError(message)
    running = json_value_at_path(result.stdout, "running")
    if not isinstance(running, bool):
        raise QuotaError("herdr server status running is not a boolean")
    return running


def grok_host(installed: set[str]) -> str | None:
    if "tmux" in installed:
        return "tmux"
    if "herdr" in installed:
        return "herdr"
    return None


def installed_commands() -> set[str]:
    return {name for name in ("agy", "codex", "grok", "herdr", "tmux") if command_is_installed(name)}


def parse_iso_timestamp(value: object) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment


def parse_unix_seconds(value: object) -> datetime | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return datetime.fromtimestamp(value, timezone.utc)


def window_label_from_minutes(minutes: object) -> str:
    if isinstance(minutes, bool) or not isinstance(minutes, int):
        return ""
    if minutes == 300:
        return "5h"
    if minutes == 10080:
        return "weekly"
    if minutes % 1440 == 0 and minutes > 0:
        days = minutes // 1440
        return "1d" if days == 1 else f"{days}d"
    if minutes % 60 == 0 and minutes > 0:
        return f"{minutes // 60}h"
    return f"{minutes}m"


def rows_from_agy_usage_payload(payload: dict) -> list[QuotaRow]:
    status = payload.get("status")
    if status not in (None, "SUCCESS"):
        raise QuotaError(f"agy usage status {status}")
    data = payload.get("command", {}).get("data") if isinstance(payload.get("command"), dict) else None
    groups = data.get("groups") if isinstance(data, dict) else None
    if not isinstance(groups, list):
        raise QuotaError("agy usage JSON has no groups")
    rows: list[QuotaRow] = []
    for group in groups:
        if not isinstance(group, dict):
            raise QuotaError("agy usage group was not an object")
        detail = str(group.get("name") or "")
        buckets = group.get("buckets")
        if not isinstance(buckets, list):
            raise QuotaError(f"agy group {detail or '(unnamed)'} has no buckets")
        for bucket in buckets:
            if not isinstance(bucket, dict):
                raise QuotaError("agy usage bucket was not an object")
            fraction = bucket.get("remaining_fraction")
            if isinstance(fraction, bool) or not isinstance(fraction, (int, float)):
                bucket_id = bucket.get("id") or detail or "bucket"
                raise QuotaError(f"agy bucket {bucket_id} has no remaining_fraction")
            rows.append(
                QuotaRow(
                    agent="agy",
                    window=str(bucket.get("window") or ""),
                    remaining=float(fraction),
                    resets_at=parse_iso_timestamp(bucket.get("reset_time")),
                    detail=detail,
                )
            )
    if not rows:
        raise QuotaError("agy usage JSON has no buckets")
    return rows


def codex_result_or_error(message: dict) -> dict:
    if "error" in message:
        err = message["error"]
        text = err.get("message") if isinstance(err, dict) else str(err)
        raise QuotaError(text or "codex rate limits read failed")
    result = message.get("result")
    if not isinstance(result, dict):
        raise QuotaError("codex rate limits response has no result")
    return result


def rows_from_codex_snapshot(snapshot: dict, limit_id: str, detail: str) -> list[QuotaRow]:
    rows: list[QuotaRow] = []
    for key in ("primary", "secondary"):
        window = snapshot.get(key)
        if window is None:
            continue
        if not isinstance(window, dict):
            raise QuotaError(f"codex {key} window was not an object")
        used = window.get("usedPercent")
        if isinstance(used, bool) or not isinstance(used, (int, float)):
            raise QuotaError(f"codex {key} window has no usedPercent")
        rows.append(
            QuotaRow(
                agent="codex",
                window=window_label_from_minutes(window.get("windowDurationMins")),
                remaining=(100 - float(used)) / 100,
                resets_at=parse_unix_seconds(window.get("resetsAt")),
                detail=detail,
                pool=limit_id or "codex",
            )
        )
    return rows


def codex_snapshot_detail(limit_id: str, snapshot: dict, several_limits: bool) -> str:
    plan = snapshot.get("planType")
    plan_text = plan if isinstance(plan, str) else ""
    if several_limits and limit_id:
        return f"{limit_id} {plan_text}".strip()
    return plan_text or limit_id


def rows_from_codex_rate_limits(result: dict) -> list[QuotaRow]:
    by_id = result.get("rateLimitsByLimitId")
    snapshots: list[tuple[str, dict]] = []
    if isinstance(by_id, dict) and by_id:
        for limit_id, snapshot in by_id.items():
            if not isinstance(snapshot, dict):
                raise QuotaError(f"codex limit {limit_id} was not an object")
            snapshots.append((str(limit_id), snapshot))
    else:
        snapshot = result.get("rateLimits")
        if isinstance(snapshot, dict):
            limit_id = snapshot.get("limitId")
            snapshots.append((limit_id if isinstance(limit_id, str) else "", snapshot))
    several_limits = len(snapshots) > 1
    rows: list[QuotaRow] = []
    for limit_id, snapshot in snapshots:
        detail = codex_snapshot_detail(limit_id, snapshot, several_limits)
        rows.extend(rows_from_codex_snapshot(snapshot, limit_id, detail))
    if result.get("ordinaryUsageAllowed") is False:
        rows.append(
            QuotaRow(
                agent="codex",
                window="",
                remaining=None,
                resets_at=None,
                detail="ordinary usage blocked",
            )
        )
    if not rows:
        raise QuotaError("codex rate limits have no windows")
    return rows


def lines_inside_usage_modal(screen: str) -> list[str]:
    lines = screen.splitlines()
    try:
        start = next(index for index, line in enumerate(lines) if "┌" in line)
        end = next(index for index, line in enumerate(lines) if index > start and "└" in line)
    except StopIteration as exc:
        raise QuotaError("usage modal frame not found") from exc
    body: list[str] = []
    for line in lines[start + 1 : end]:
        if "│" not in line:
            continue
        inner = line.split("│", 1)[1]
        if "│" in inner:
            inner = inner.rsplit("│", 1)[0]
        inner = inner.strip()
        if not inner or set(inner) <= set("─ "):
            continue
        if inner.startswith("Tab switch"):
            continue
        # The modal's first row is the tab strip, not a quota.
        if " ".join(inner.split()).lower() == "context usage usage limit session info":
            continue
        body.append(inner)
    if not body:
        raise QuotaError("usage modal was empty")
    return body


def grok_limit_fields(line: str) -> tuple[str, str] | None:
    for label, window in (("Weekly limit", "weekly"), ("Monthly limit", "monthly")):
        if line == label:
            return window, ""
        prefix = f"{label} ("
        if line.startswith(prefix) and line.endswith(")") and "(" not in line[len(prefix) : -1]:
            return window, line[len(prefix) : -1]
    return None


def grok_used_percent_text(line: str) -> str | None:
    if not line.endswith("%"):
        return None
    head = line[:-1].rstrip()
    split = len(head)
    while split > 0 and (head[split - 1].isdigit() or head[split - 1] == "."):
        split -= 1
    number = head[split:]
    if not number or number.count(".") > 1 or number[0] == "." or number[-1] == ".":
        return None
    if not any(ch.isdigit() for ch in number):
        return None
    body = head[:split]
    if any(not (ch.isspace() or "\u2580" <= ch <= "\u259f") for ch in body):
        return None
    return number


def remaining_fraction_from_used_text(number: str) -> float:
    if "." in number:
        whole, frac = number.split(".", 1)
        scale = 10 ** len(frac)
        used = int(whole) * scale + int(frac)
        return (100 * scale - used) / (100 * scale)
    return (100 - int(number)) / 100


def month_number(name: str) -> int | None:
    for fmt in ("%B %d %Y", "%b %d %Y"):
        try:
            return datetime.strptime(f"{name} 1 2000", fmt).month
        except ValueError:
            continue
    return None


def grok_reset_datetime(year: int, month: int, day: int, hour: int, minute: int, now: datetime) -> datetime:
    moment = datetime(year, month, day, hour, minute, tzinfo=now.tzinfo)
    return moment.astimezone() if now.tzinfo is None else moment


def grok_reset_candidates(month: int, day: int, hour: int, minute: int, now: datetime) -> list[datetime]:
    found: list[datetime] = []
    for year in (now.year - 1, now.year, now.year + 1):
        try:
            found.append(grok_reset_datetime(year, month, day, hour, minute, now))
        except ValueError:
            continue
    return found


def parse_grok_reset(text: str, now: datetime) -> datetime:
    pieces = [part.strip() for part in text.split(",")]
    year_in_text = len(pieces) == 3 and pieces[1].isdigit()
    if year_in_text:
        month_day, year_text, clock = pieces
    elif len(pieces) == 2:
        month_day, clock = pieces
    else:
        raise QuotaError(f"unrecognized grok reset {text}")
    month_and_day = month_day.split()
    clock_parts = clock.split(":")
    if len(month_and_day) != 2 or len(clock_parts) != 2:
        raise QuotaError(f"unrecognized grok reset {text}")
    month = month_number(month_and_day[0])
    if month is None or not month_and_day[1].isdigit():
        raise QuotaError(f"unrecognized grok reset {text}")
    if not clock_parts[0].isdigit() or not clock_parts[1].isdigit():
        raise QuotaError(f"unrecognized grok reset {text}")
    day = int(month_and_day[1])
    hour = int(clock_parts[0])
    minute = int(clock_parts[1])
    if year_in_text:
        try:
            return grok_reset_datetime(int(year_text), month, day, hour, minute, now)
        except ValueError as exc:
            raise QuotaError(f"unrecognized grok reset {text}") from exc
    candidates = grok_reset_candidates(month, day, hour, minute, now)
    if not candidates:
        raise QuotaError(f"unrecognized grok reset {text}")
    return min(candidates, key=lambda moment: abs(moment - (now.astimezone() if now.tzinfo is None else now)))


def clock_for_grok_reset(now: datetime | None) -> datetime:
    return datetime.now() if now is None else now


def rows_from_grok_usage_screen(screen: str, now: datetime | None = None) -> list[QuotaRow]:
    moment = clock_for_grok_reset(now)
    window = ""
    detail = ""
    found_limit = False
    used_text = None
    reset_text = None
    failure = None
    team_managed = False
    for line in lines_inside_usage_modal(screen):
        if line.startswith("Session usage") or line.startswith("Loading "):
            continue
        if line in ("Couldn't load usage", "No billing data available."):
            failure = line
            continue
        if line == GROK_TEAM_LIMIT:
            team_managed = True
            continue
        limit = grok_limit_fields(line)
        if limit is not None:
            found_limit = True
            window, detail = limit
            continue
        if line.startswith("Resets:"):
            reset_text = line.removeprefix("Resets:").strip()
            continue
        percent = grok_used_percent_text(line)
        if percent is not None:
            used_text = percent
    if not found_limit or used_text is None:
        if failure:
            raise QuotaError(failure)
        if team_managed:
            return [grok_team_limit_row()]
        raise QuotaError("grok usage limit not found")
    used = float(used_text)
    if used < 0 or used > 100:
        raise QuotaError(f"grok usage percent {used_text} is outside 0-100")
    # The bar's percent is the share already used.
    return [
        QuotaRow(
            agent="grok",
            window=window,
            remaining=remaining_fraction_from_used_text(used_text),
            resets_at=parse_grok_reset(reset_text, moment) if reset_text else None,
            detail=detail,
        )
    ]


def format_remaining(remaining: float | None) -> str:
    if remaining is None:
        return "—"
    percent = round(remaining * 100, 1)
    if percent == int(percent):
        return f"{int(percent)}%"
    return f"{percent:.1f}%"


def format_reset(moment: datetime | None) -> str:
    # agy uses the unix epoch when a bucket has no reset.
    if moment is None or moment.year < 2000:
        return "—"
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def format_peak(peak: bool | None) -> str:
    if peak is None:
        return "—"
    return "yes" if peak else "no"


def format_quota_summary(rows: list[QuotaRow]) -> str:
    show_peak = any(row.peak is not None for row in rows)
    headers = (
        "agent",
        "window",
        "remaining",
        "resets",
        *(("peak",) if show_peak else ()),
        "detail",
    )
    rendered = [
        (
            row.agent,
            row.window,
            format_remaining(row.remaining),
            format_reset(row.resets_at),
            *((format_peak(row.peak),) if show_peak else ()),
            row.detail,
        )
        for row in rows
    ]
    widths = [len(header) for header in headers]
    for cells in rendered:
        for index, cell in enumerate(cells):
            widths[index] = max(widths[index], len(cell))
    lines = ["  ".join(header.ljust(widths[index]) for index, header in enumerate(headers))]
    for cells in rendered:
        lines.append("  ".join(cell.ljust(widths[index]) for index, cell in enumerate(cells)))
    return "\n".join(lines) + "\n"


def quota_summary_records(rows: list[QuotaRow]) -> list[dict]:
    records = []
    for row in rows:
        reset = format_reset(row.resets_at)
        record = {
            "agent": row.agent,
            "window": row.window,
            "remaining": row.remaining,
            "resets": None if reset == "—" else reset,
            "detail": row.detail,
        }
        if row.pool:
            record["pool"] = row.pool
        if row.peak is not None:
            record["peak"] = row.peak
        records.append(record)
    return records


def write_quota_summary(rows: list[QuotaRow], stdout) -> None:
    if stdout.isatty():
        stdout.write(format_quota_summary(rows))
        return
    json.dump(quota_summary_records(rows), stdout)
    stdout.write("\n")


def run_command(argv: list[str], timeout: float) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            argv,
            text=True,
            encoding="utf-8",
            errors="replace",
            capture_output=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise QuotaError(f"{argv[0]} timed out after {timeout:.0f}s") from exc


def herdr_argv(session: str, args: list[str]) -> list[str]:
    if session:
        return ["herdr", "--session", session, *args]
    return ["herdr", *args]


def herdr_reports_pane_busy(detail: str) -> bool:
    try:
        return json_value_at_path(detail, "error.code") == "agent_pane_busy"
    except QuotaError:
        return False


def run_herdr(
    args: list[str], timeout: float, session: str = "", *, shell_ready_timeout: float = 0
) -> str:
    argv = herdr_argv(session, args)
    deadline = time.monotonic() + shell_ready_timeout
    while True:
        result = run_command(argv, timeout)
        if result.returncode == 0:
            return result.stdout
        detail = (result.stderr or result.stdout or "").strip()
        remaining = deadline - time.monotonic()
        # Herdr reports a busy pane before submitting the launch command.
        if remaining > 0 and herdr_reports_pane_busy(detail):
            time.sleep(min(0.2, remaining))
            if time.monotonic() < deadline:
                continue
        raise QuotaError(f"{' '.join(argv)} exited {result.returncode}: {detail}")


def json_value_at_path(raw: str, path: str):
    start = raw.find("{")
    if start < 0:
        raise QuotaError("command returned no JSON object")
    try:
        current = json.loads(raw[start:])
    except json.JSONDecodeError as exc:
        raise QuotaError("command returned invalid JSON") from exc
    for part in path.split("."):
        if not isinstance(current, dict) or part not in current or current[part] is None:
            raise QuotaError(f"JSON missing {path}")
        current = current[part]
    return current


def herdr_child_env() -> dict[str, str]:
    env = os.environ.copy()
    for key in (
        "HERDR_SOCKET_PATH",
        "HERDR_CLIENT_SOCKET_PATH",
        "HERDR_SESSION",
        "HERDR_ENV",
        "HERDR_WORKSPACE_ID",
        "HERDR_TAB_ID",
        "HERDR_PANE_ID",
    ):
        env.pop(key, None)
    return env


def herdr_session_name(socket_dir: str) -> str:
    suffix = Path(socket_dir).name.removeprefix("quotai-grok-")
    return f"quotai-usage-{suffix}"


def start_private_herdr_server(session: str) -> tuple[int, int, threading.Thread, threading.Event]:
    if not session.startswith("quotai-usage-") or "/" in session:
        raise QuotaError(f"refusing to start herdr session {session}")
    pid, fd = pty.fork()
    if pid == 0:
        try:
            size = struct.pack("HHHH", HERDR_CLIENT_ROWS, HERDR_CLIENT_COLUMNS, 0, 0)
            fcntl.ioctl(0, termios.TIOCSWINSZ, size)
            os.execvpe("herdr", ["herdr", "--session", session], herdr_child_env())
        except OSError:
            os._exit(127)
    try:
        size = struct.pack("HHHH", HERDR_CLIENT_ROWS, HERDR_CLIENT_COLUMNS, 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, size)
        os.set_blocking(fd, False)
    except OSError as exc:
        # Close before reap. The client ignores SIGTERM; dropping the pty ends it.
        os.close(fd)
        reap_herdr_client(pid)
        raise QuotaError(f"could not size herdr session {session}: {exc}") from exc
    # The attached client keeps drawing. An unread pty fills and blocks it.
    stop_drain = threading.Event()
    drain = threading.Thread(target=drain_pty_master, args=(fd, stop_drain), daemon=True)
    drain.start()
    return pid, fd, drain, stop_drain


def herdr_config_dir() -> Path:
    # Session files follow Herdr's config_dir(): $XDG_CONFIG_HOME/herdr, or
    # ~/.config/herdr. HERDR_CONFIG_PATH selects the config file only.
    xdg = os.environ.get("XDG_CONFIG_HOME")
    if xdg is not None:
        return Path(xdg) / "herdr"
    return Path.home() / ".config" / "herdr"


def private_herdr_client_is_sized(session: str) -> bool:
    log = herdr_config_dir() / "sessions" / session / "herdr-server.log"
    try:
        text = log.read_text(errors="replace")
    except OSError:
        return False
    # Herdr 0.9.5 reports the area inside its sidebar and tab row.
    for columns, rows in re.findall(
        r"(?:^|: )client connected client_id=\d+ cols=(\d+) rows=(\d+)\b", text, re.MULTILINE
    ):
        if int(columns) >= HERDR_MIN_SURFACE_COLUMNS and int(rows) >= HERDR_MIN_SURFACE_ROWS:
            return True
    return False


def drain_pty_master(fd: int, stop: threading.Event) -> None:
    while not stop.is_set():
        try:
            chunk = os.read(fd, 4096)
        except BlockingIOError:
            stop.wait(0.1)
            continue
        except OSError:
            return
        if not chunk:
            return


def wait_for_private_herdr_server(session: str, pid: int, timeout: float = 20) -> None:
    deadline = time.monotonic() + timeout
    while True:
        try:
            finished, status = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError as exc:
            raise QuotaError(f"herdr --session {session} exited") from exc
        if finished:
            raise QuotaError(
                f"herdr --session {session} exited {os.waitstatus_to_exitcode(status)}"
            )
        running = False
        try:
            result = run_command(
                ["herdr", "--session", session, "status", "server", "--json"],
                timeout=5,
            )
        except QuotaError:
            result = None
        if result is not None and result.returncode == 0:
            try:
                running = json_value_at_path(result.stdout, "running") is True
            except QuotaError:
                running = False
        # Status flips true before the sizing client attaches. The first
        # pane is then the 80x24 floor. Wait until this client connects.
        if running and private_herdr_client_is_sized(session):
            return
        if time.monotonic() >= deadline:
            raise QuotaError(f"herdr session {session} did not become ready")
        time.sleep(min(0.2, max(0, deadline - time.monotonic())))


def reap_herdr_client(pid: int) -> None:
    if pid <= 0:
        return
    try:
        finished, _status = os.waitpid(pid, os.WNOHANG)
    except ChildProcessError:
        return
    if finished:
        return
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        pass
    # Herdr's client ignores SIGTERM. Callers close its pty first, which ends
    # it within a fraction of a second; this grace collects that exit.
    deadline = time.monotonic() + 0.5
    while time.monotonic() < deadline:
        try:
            finished, _status = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            return
        if finished:
            return
        time.sleep(0.1)
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
    try:
        os.waitpid(pid, 0)
    except ChildProcessError:
        pass


def close_private_grok_session(
    socket_path: str,
    socket_dir: str,
    tab_id: str = "",
    tmux_session: str = "",
    herdr_session: str = "",
    herdr_client_pid: int = 0,
    herdr_client_fd: int = -1,
    herdr_client_drain: threading.Thread | None = None,
    herdr_stop_drain: threading.Event | None = None,
) -> None:
    private_herdr = herdr_session.startswith("quotai-usage-")
    cleanup_errors: list[str] = []

    def clean_herdr_session(action: str) -> None:
        try:
            run_herdr(["session", action, herdr_session], timeout=15)
        except QuotaError as exc:
            cleanup_errors.append(str(exc))

    if tab_id and not private_herdr:
        subprocess.run(
            ["herdr", "tab", "close", tab_id],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    if private_herdr:
        clean_herdr_session("stop")
        if herdr_stop_drain is not None:
            herdr_stop_drain.set()
        if herdr_client_drain is not None:
            herdr_client_drain.join()
        if herdr_client_fd >= 0:
            try:
                os.close(herdr_client_fd)
            except OSError:
                pass
        reap_herdr_client(herdr_client_pid)
        clean_herdr_session("delete")
    if tmux_session.startswith("quotai-usage-"):
        subprocess.run(
            ["tmux", "kill-session", "-t", tmux_session],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    subprocess.run(
        ["grok", "leader", "kill", "--leader-socket", socket_path],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    if socket_dir.startswith("/tmp/quotai-grok-"):
        shutil.rmtree(socket_dir, ignore_errors=True)
    if cleanup_errors:
        original = sys.exc_info()[1]
        detail = "; ".join(cleanup_errors)
        if original is not None:
            detail = f"{original}; cleanup: {detail}"
        raise QuotaError(detail)


def write_terminal_screen(screen: str) -> None:
    sys.stderr.write(screen)
    if screen and not screen.endswith("\n"):
        sys.stderr.write("\n")


def grok_tui_args(socket_path: str) -> list[str]:
    return ["--no-leader", "--leader-socket", socket_path, "--no-auto-update"]


def read_grok_quota_when_ready(read_screen: Callable[[], str], timeout: float) -> list[QuotaRow]:
    deadline = time.monotonic() + timeout
    while True:
        screen = read_screen()
        try:
            return rows_from_grok_usage_screen(screen)
        except QuotaError:
            if time.monotonic() >= deadline or "Couldn't load usage" in screen or "No billing data available." in screen:
                write_terminal_screen(screen)
                raise
        time.sleep(min(0.2, max(0, deadline - time.monotonic())))


def read_herdr_pane(pane_id: str, session: str = "") -> str:
    return run_herdr(
        ["pane", "read", pane_id, "--source", "visible", "--format", "text"],
        timeout=15,
        session=session,
    )


def grok_home_dir() -> Path:
    grok_home = os.environ.get("GROK_HOME")
    if grok_home:
        return Path(grok_home)
    return Path.home() / ".grok"


def strip_toml_comment(line: str) -> str:
    quote: str | None = None
    escaped = False
    for index, ch in enumerate(line):
        if quote == '"':
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                quote = None
        elif quote == "'":
            if ch == "'":
                quote = None
        elif ch in ('"', "'"):
            quote = ch
        elif ch == "#":
            return line[:index].rstrip()
    return line


def parse_grok_trusted_folders(text: str) -> list[tuple[Path, bool]]:
    entries: list[tuple[Path, bool]] = []
    current_path: Path | None = None
    for raw_line in text.splitlines():
        line = strip_toml_comment(raw_line.strip())
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            header = line[1:-1].strip()
            current_path = None
            if header.startswith("folders."):
                key = header.removeprefix("folders.").strip()
                if key.startswith('"') and key.endswith('"'):
                    try:
                        parsed = json.loads(key)
                    except json.JSONDecodeError:
                        parsed = None
                    if isinstance(parsed, str) and parsed:
                        current_path = Path(parsed)
                elif key.startswith("'") and key.endswith("'") and len(key) > 2 and "'" not in key[1:-1]:
                    current_path = Path(key[1:-1])
            continue
        if current_path is not None and "=" in line:
            name, value = line.split("=", 1)
            if name.strip() == "trusted":
                val = value.strip()
                if val == "true":
                    entries.append((current_path, True))
                    current_path = None
                elif val == "false":
                    entries.append((current_path, False))
                    current_path = None
    return entries


def grok_trusted_folder_entries() -> list[tuple[Path, bool]]:
    try:
        path = grok_home_dir() / "trusted_folders.toml"
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError, RuntimeError):
        return []
    return parse_grok_trusted_folders(text)


def resolve_path(path: Path) -> Path | None:
    try:
        return path.resolve()
    except (OSError, ValueError, RuntimeError):
        return None


def git_workspace_root(path: Path) -> Path | None:
    for candidate in (path, *path.parents):
        dot_git = candidate / ".git"
        if dot_git.is_dir():
            return candidate
        if dot_git.is_file():
            try:
                pointer = dot_git.read_text(encoding="utf-8").strip()
            except (OSError, UnicodeDecodeError):
                return candidate
            if not pointer.startswith("gitdir:"):
                return candidate
            gitdir = Path(pointer.removeprefix("gitdir:").strip())
            if not gitdir.is_absolute():
                gitdir = candidate / gitdir
            resolved = resolve_path(gitdir)
            # A linked worktree's .git file points into the main checkout's
            # .git/worktrees/<name>; trust follows the main checkout.
            if (
                resolved is not None
                and resolved.parent.name == "worktrees"
                and resolved.parent.parent.name == ".git"
            ):
                return resolved.parent.parent.parent
            return candidate
    return None


def resolved_home_dir() -> Path | None:
    try:
        return resolve_path(Path.home())
    except RuntimeError:
        return None


def grok_implicitly_trusted(path: Path) -> bool:
    home = resolved_home_dir()
    if home is not None and path == home:
        return True
    return path == Path(path.anchor)


def grok_folder_covers_path(folder: Path, path: Path) -> bool:
    if path == folder:
        return True
    if not path.is_relative_to(folder):
        return False
    folder_root = git_workspace_root(folder)
    return folder_root is not None and folder_root == git_workspace_root(path)


def is_grok_trusted_path(path: Path, resolved_entries: dict[Path, bool]) -> bool:
    matching = [
        (folder, trusted)
        for folder, trusted in resolved_entries.items()
        if grok_folder_covers_path(folder, path)
    ]
    if matching:
        _best_folder, best_trusted = max(matching, key=lambda item: len(item[0].parts))
        return best_trusted
    return grok_implicitly_trusted(path)


def can_enter_directory(path: Path) -> bool:
    return os.path.isdir(path) and os.access(path, os.X_OK)


def grok_working_dir() -> Path:
    resolved_entries: dict[Path, bool] = {}
    for folder, trusted in grok_trusted_folder_entries():
        resolved = resolve_path(folder)
        if resolved is not None:
            resolved_entries[resolved] = trusted
    try:
        cwd = resolve_path(Path.cwd())
    except OSError:
        cwd = None
    if cwd is not None and is_grok_trusted_path(cwd, resolved_entries):
        return cwd
    for folder, trusted in resolved_entries.items():
        if trusted and can_enter_directory(folder):
            return folder
    home = resolved_home_dir()
    if home is not None and can_enter_directory(home) and is_grok_trusted_path(home, resolved_entries):
        return home
    return cwd if cwd is not None else SCRIPT_DIR


def query_grok_quota_via_herdr() -> list[QuotaRow]:
    private = not herdr_server_is_running()
    cwd = grok_working_dir()
    socket_dir = tempfile.mkdtemp(prefix="quotai-grok-", dir="/tmp")
    socket_path = str(Path(socket_dir) / "leader.sock")
    session = herdr_session_name(socket_dir) if private else ""
    client_pid = 0
    client_fd = -1
    client_drain = None
    stop_drain = None
    tab_id = ""
    try:
        if private:
            client_pid, client_fd, client_drain, stop_drain = start_private_herdr_server(session)
            wait_for_private_herdr_server(session, client_pid)
        created = run_herdr(
            ["tab", "create", "--no-focus", "--cwd", str(cwd), "--label", "quotai-usage"],
            timeout=30,
            session=session,
        )
        tab_id = str(json_value_at_path(created, "result.tab.tab_id"))
        pane_id = str(json_value_at_path(created, "result.root_pane.pane_id"))
        run_herdr(
            [
                "agent",
                "start",
                f"quotai-usage-{os.getpid()}",
                "--kind",
                "grok",
                "--pane",
                pane_id,
                "--timeout",
                "180000",
                "--",
                *grok_tui_args(socket_path),
            ],
            timeout=200,
            session=session,
            shell_ready_timeout=15,
        )
        wait_for_grok_composer(lambda: read_herdr_pane(pane_id, session), cwd)
        run_herdr(["pane", "run", pane_id, "/usage"], timeout=30, session=session)
        waited = run_command(
            herdr_argv(
                session,
                [
                    "pane",
                    "wait-output",
                    pane_id,
                    "--source",
                    "visible",
                    "--match",
                    "Usage limit",
                    "--timeout",
                    "30000",
                ],
            ),
            timeout=45,
        )
        if waited.returncode != 0:
            screen = run_command(
                herdr_argv(
                    session,
                    ["pane", "read", pane_id, "--source", "visible", "--format", "text"],
                ),
                timeout=15,
            )
            write_terminal_screen(screen.stdout)
            if GROK_TRUST_PROMPT in screen.stdout:
                raise QuotaError(f"grok requires trusting {cwd}")
            raise QuotaError("the usage modal did not appear")
        return read_grok_quota_when_ready(lambda: read_herdr_pane(pane_id, session), timeout=30)
    finally:
        close_private_grok_session(
            socket_path,
            socket_dir,
            tab_id=tab_id,
            herdr_session=session,
            herdr_client_pid=client_pid,
            herdr_client_fd=client_fd,
            herdr_client_drain=client_drain,
            herdr_stop_drain=stop_drain,
        )


def run_tmux(args: list[str], timeout: float) -> str:
    result = run_command(["tmux", *args], timeout)
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        raise QuotaError(f"tmux {' '.join(args)} exited {result.returncode}: {detail}")
    return result.stdout


def tmux_session_name(socket_dir: str) -> str:
    suffix = Path(socket_dir).name.removeprefix("quotai-grok-")
    return f"quotai-usage-{suffix}"


def read_tmux_pane(session: str) -> str:
    return run_tmux(["capture-pane", "-p", "-J", "-t", session], timeout=15)


def send_tmux_line(session: str, line: str) -> None:
    run_tmux(["send-keys", "-t", session, "-l", line], timeout=15)
    run_tmux(["send-keys", "-t", session, "Enter"], timeout=15)


def wait_for_screen_text(
    read_screen: Callable[[], str],
    match: str,
    timeout: float,
    failure: str,
    *,
    abort_matches: dict[str, str] | None = None,
) -> None:
    deadline = time.monotonic() + timeout
    screen = ""
    while True:
        screen = read_screen()
        if abort_matches:
            for needle, error in abort_matches.items():
                if needle in screen:
                    write_terminal_screen(screen)
                    raise QuotaError(error)
        if match in screen:
            return
        if time.monotonic() >= deadline:
            write_terminal_screen(screen)
            raise QuotaError(failure)
        time.sleep(min(0.2, max(0, deadline - time.monotonic())))


def wait_for_grok_composer(read_screen: Callable[[], str], cwd: Path) -> None:
    wait_for_screen_text(
        read_screen,
        GROK_READY_MATCH,
        timeout=180,
        failure="grok did not become ready",
        abort_matches={GROK_TRUST_PROMPT: f"grok requires trusting {cwd}"},
    )


def query_grok_quota_via_tmux() -> list[QuotaRow]:
    grok_bin = shutil.which("grok")
    if not grok_bin:
        raise QuotaError("grok is not on PATH")
    cwd = grok_working_dir()
    socket_dir = tempfile.mkdtemp(prefix="quotai-grok-", dir="/tmp")
    socket_path = str(Path(socket_dir) / "leader.sock")
    session = tmux_session_name(socket_dir)
    started = False
    try:
        run_tmux(
            [
                "new-session",
                "-d",
                "-s",
                session,
                "-c",
                str(cwd),
                "-x",
                str(GROK_PANE_COLUMNS),
                "-y",
                str(GROK_PANE_ROWS),
                "--",
                grok_bin,
                *grok_tui_args(socket_path),
            ],
            timeout=30,
        )
        started = True
        wait_for_grok_composer(lambda: read_tmux_pane(session), cwd)
        send_tmux_line(session, "/usage")
        wait_for_screen_text(
            lambda: read_tmux_pane(session),
            "Usage limit",
            timeout=30,
            failure="the usage modal did not appear",
            abort_matches={GROK_TRUST_PROMPT: f"grok requires trusting {cwd}"},
        )
        return read_grok_quota_when_ready(lambda: read_tmux_pane(session), timeout=30)
    finally:
        close_private_grok_session(
            socket_path,
            socket_dir,
            tmux_session=session if started else "",
        )


def grok_window_from_period(period: object) -> str:
    if not isinstance(period, str) or not period.strip():
        raise QuotaError("grok usage period is missing")
    label = period.strip().lower()
    if label in ("week", "weekly"):
        return "weekly"
    if label in ("month", "monthly"):
        return "monthly"
    if label in ("5h", "5-hour"):
        return "5h"
    raise QuotaError(f"unrecognized grok usage period {period}")


def remaining_fraction_from_used_percent(used: object) -> float:
    if isinstance(used, bool) or not isinstance(used, (int, float)):
        raise QuotaError("grok usage percent is missing")
    if isinstance(used, float) and used != used:
        raise QuotaError("grok usage percent is missing")
    if used < 0 or used > 100:
        raise QuotaError(f"grok usage percent {used} is outside 0-100")
    return round((100 - float(used)) / 100, 6)


def grok_team_limit_row() -> QuotaRow:
    return QuotaRow(
        agent="grok",
        window="",
        remaining=None,
        resets_at=None,
        detail=GROK_TEAM_LIMIT,
    )


def rows_from_grok_usage_payload(payload: dict) -> list[QuotaRow]:
    status = payload.get("status")
    if status not in (None, "ok") or payload.get("usedPercent") is None:
        failure = payload.get("partialFailure")
        if isinstance(failure, str) and failure.strip():
            raise QuotaError(failure.strip())
        if status not in (None, "ok"):
            raise QuotaError(f"grok usage status {status}")
        message = payload.get("message")
        if isinstance(message, str) and message.strip() == GROK_TEAM_LIMIT:
            return [grok_team_limit_row()]
        raise QuotaError("grok usage percent is missing")
    plan = payload.get("plan")
    detail = plan.strip() if isinstance(plan, str) else ""
    reset = payload.get("resetsAt")
    if reset is None or reset == "":
        resets_at = None
    else:
        resets_at = parse_iso_timestamp(reset)
        if resets_at is None:
            raise QuotaError(f"unrecognized grok reset {reset}")
    return [
        QuotaRow(
            agent="grok",
            window=grok_window_from_period(payload.get("period")),
            remaining=remaining_fraction_from_used_percent(payload.get("usedPercent")),
            resets_at=resets_at,
            detail=detail,
        )
    ]


def grok_usage_json_unavailable(detail: str) -> bool:
    lower = detail.lower()
    if any(marker in lower for marker in GROK_USAGE_UNAVAILABLE_MARKERS):
        return True
    return (
        "the following required arguments were not provided" in lower
        and "<session_id>" in lower
    )


def query_grok_quota_from_tui() -> list[QuotaRow]:
    host = grok_host(installed_commands())
    if host == "tmux":
        return query_grok_quota_via_tmux()
    if host == "herdr":
        return query_grok_quota_via_herdr()
    raise QuotaError("herdr or tmux is required")


def query_grok_plan_json() -> list[QuotaRow]:
    result = run_command(["grok", "usage", "--json"], timeout=30)
    stdout = (result.stdout or "").strip()
    stderr = (result.stderr or "").strip()
    if result.returncode != 0:
        detail = stderr or stdout
        raise QuotaError(detail or f"grok usage exited {result.returncode}")
    if (stdout or stderr) == GROK_TEAM_LIMIT:
        return [grok_team_limit_row()]
    start = stdout.find("{")
    if start < 0:
        raise QuotaError(stderr or stdout or "grok usage returned no JSON object")
    try:
        payload = json.loads(stdout[start:])
    except json.JSONDecodeError as exc:
        raise QuotaError("grok usage returned invalid JSON") from exc
    if not isinstance(payload, dict):
        raise QuotaError("grok usage JSON was not an object")
    return rows_from_grok_usage_payload(payload)


def query_grok_quota() -> list[QuotaRow]:
    try:
        return query_grok_plan_json()
    except QuotaError as exc:
        if not grok_usage_json_unavailable(str(exc)):
            raise
    return query_grok_quota_from_tui()


def query_agy_quota() -> list[QuotaRow]:
    result = run_command(["agy", "-p", "/usage", "--output-format", "json"], timeout=60)
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        raise QuotaError(detail or f"agy usage exited {result.returncode}")
    start = result.stdout.find("{")
    if start < 0:
        raise QuotaError("agy usage returned no JSON object")
    try:
        payload = json.loads(result.stdout[start:])
    except json.JSONDecodeError as exc:
        raise QuotaError("agy usage returned invalid JSON") from exc
    if not isinstance(payload, dict):
        raise QuotaError("agy usage JSON was not an object")
    return rows_from_agy_usage_payload(payload)


def write_codex_message(proc: subprocess.Popen[str], message: dict) -> None:
    if proc.stdin is None:
        raise QuotaError("codex app-server has no stdin")
    try:
        proc.stdin.write(json.dumps(message) + "\n")
        proc.stdin.flush()
    except BrokenPipeError as exc:
        raise QuotaError("codex app-server closed stdin") from exc


def codex_failure_text(reason: str, stderr_parts: list[str]) -> str:
    err = "".join(stderr_parts).strip()
    if not err:
        return f"codex app-server {reason}"
    return f"codex app-server {reason}: {err[:500]}"


def read_codex_response(
    lines: queue.Queue[str | None],
    request_id: int,
    deadline: float,
    stderr_parts: list[str],
) -> dict:
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise QuotaError(codex_failure_text("timed out", stderr_parts))
        try:
            line = lines.get(timeout=remaining)
        except queue.Empty as exc:
            raise QuotaError(codex_failure_text("timed out", stderr_parts)) from exc
        if line is None:
            raise QuotaError(codex_failure_text("closed stdout", stderr_parts))
        stripped = line.strip()
        if not stripped.startswith("{"):
            continue
        try:
            message = json.loads(stripped)
        except json.JSONDecodeError:
            continue
        if message.get("id") == request_id:
            if not isinstance(message, dict):
                raise QuotaError("codex app-server returned a non-object")
            return message


def stop_process(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


def query_codex_quota() -> list[QuotaRow]:
    proc = subprocess.Popen(
        ["codex", "app-server", "--stdio"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    stderr_parts: list[str] = []

    def drain_stderr() -> None:
        if proc.stderr is not None:
            for line in proc.stderr:
                stderr_parts.append(line)

    lines: queue.Queue[str | None] = queue.Queue()

    def read_stdout() -> None:
        if proc.stdout is None:
            lines.put(None)
            return
        for line in proc.stdout:
            lines.put(line)
        lines.put(None)

    threading.Thread(target=drain_stderr, daemon=True).start()
    threading.Thread(target=read_stdout, daemon=True).start()
    try:
        deadline = time.monotonic() + CODEX_TIMEOUT_SECONDS
        write_codex_message(
            proc,
            {"id": 1, "method": "initialize", "params": {"clientInfo": {"name": "herdroom", "version": "0"}}},
        )
        codex_result_or_error(read_codex_response(lines, 1, deadline, stderr_parts))
        write_codex_message(proc, {"method": "initialized"})
        write_codex_message(proc, {"id": 2, "method": "account/rateLimits/read", "params": {}})
        message = read_codex_response(lines, 2, deadline, stderr_parts)
        return rows_from_codex_rate_limits(codex_result_or_error(message))
    finally:
        stop_process(proc)


def opencode_go_error_message(raw: str) -> str:
    message = ""
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        payload = None
    if isinstance(payload, dict):
        err = payload.get("error")
        if isinstance(err, dict) and isinstance(err.get("message"), str) and err["message"].strip():
            message = err["message"]
        elif isinstance(payload.get("message"), str) and payload["message"].strip():
            message = payload["message"]
    if not message:
        message = raw
    compact = " ".join(message.split())
    return compact if len(compact) <= 200 else compact[:199] + "…"


def herdroom_config_dir() -> Path:
    xdg = os.environ.get("XDG_CONFIG_HOME")
    if xdg:
        return Path(xdg) / "herdroom"
    return Path.home() / ".config" / "herdroom"


def xdg_data_dir() -> Path:
    xdg = os.environ.get("XDG_DATA_HOME")
    if xdg:
        return Path(xdg)
    return Path.home() / ".local" / "share"


def opencode_data_dir() -> Path:
    return xdg_data_dir() / "opencode"


def opencode_console_data_dir() -> Path:
    return xdg_data_dir() / "opencode-console"


def read_key_file(path: Path) -> str | None:
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    for line in text.splitlines():
        key = line.strip()
        if key:
            return key
    return None


def extract_auth_token(entry: object) -> str | None:
    if not isinstance(entry, dict):
        return None
    for field in ("key", "access"):
        value = entry.get(field)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def auth_entry_is_expired(entry: object, now_ms: int) -> bool:
    if not isinstance(entry, dict):
        return False
    expires = entry.get("expires")
    if isinstance(expires, bool) or not isinstance(expires, (int, float)):
        return False
    return expires <= now_ms


def read_json_auth_entries(path: Path, sections: tuple[str, ...]) -> list[dict]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return []
    if not isinstance(payload, dict):
        return []
    entries: list[dict] = []
    for section in sections:
        entry = payload.get(section)
        if isinstance(entry, dict):
            entries.append(entry)
    return entries


def read_json_object(path: Path) -> dict | None:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    return payload if isinstance(payload, dict) else None


def read_opencode_db_entries(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    try:
        uri = f"{path.resolve().as_uri()}?mode=ro"
    except OSError:
        return []
    entries: list[dict] = []
    try:
        with closing(sqlite3.connect(uri, uri=True, timeout=1.0)) as conn:
            rows = conn.execute(
                """
                SELECT value FROM credential
                WHERE integration_id IN ('opencode-go', 'opencode') AND active = 1
                ORDER BY CASE integration_id WHEN 'opencode-go' THEN 0 ELSE 1 END, time_updated DESC
                """
            ).fetchall()
    except sqlite3.Error:
        return []
    for (raw,) in rows:
        if not isinstance(raw, str):
            continue
        try:
            entry = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if isinstance(entry, dict):
            entries.append(entry)
    return entries


def opencode_go_api_key() -> str | None:
    for var in ("OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"):
        value = os.environ.get(var, "").strip()
        if value:
            return value
    stored = read_key_file(herdroom_config_dir() / "opencode-go.key")
    if stored:
        return stored
    candidates: list[dict] = []
    candidates.extend(read_json_auth_entries(opencode_data_dir() / "auth.json", ("opencode-go", "opencode")))
    candidates.extend(read_opencode_db_entries(opencode_data_dir() / "opencode.db"))
    console_entry = read_json_object(opencode_console_data_dir() / "credential.json")
    if console_entry is not None:
        candidates.append(console_entry)
    candidates.extend(read_json_auth_entries(Path.home() / ".pi" / "agent" / "auth.json", ("opencode-go",)))
    now_ms = int(time.time() * 1000)
    expired_fallback: str | None = None
    for entry in candidates:
        token = extract_auth_token(entry)
        if not token:
            continue
        if not auth_entry_is_expired(entry, now_ms):
            return token
        if expired_fallback is None:
            expired_fallback = token
    return expired_fallback


def is_opencode_go_peak_hour(now: datetime | None = None) -> bool:
    # DeepSeek models on OpenCode Go apply 2x peak pricing on weekdays
    # 01:00-04:00 UTC and 06:00-10:00 UTC.
    moment = datetime.now(timezone.utc) if now is None else now.astimezone(timezone.utc)
    if moment.weekday() >= 5:
        return False
    return 1 <= moment.hour < 4 or 6 <= moment.hour < 10


def rows_from_opencode_go_usage(payload: dict, now: datetime | None = None) -> list[QuotaRow]:
    usage = payload.get("usage")
    if not isinstance(usage, dict):
        raise QuotaError("opencode-go usage JSON has no usage object")
    peak = is_opencode_go_peak_hour(now)
    rows: list[QuotaRow] = []
    for key, window in (("rolling", "5h"), ("weekly", "weekly"), ("monthly", "monthly")):
        meter = usage.get(key)
        if meter is None:
            continue
        if not isinstance(meter, dict):
            raise QuotaError(f"opencode-go {key} meter was not an object")
        percent = meter.get("percent")
        if isinstance(percent, bool) or not isinstance(percent, (int, float)):
            raise QuotaError(f"opencode-go {key} meter has no percent")
        if not (0 <= percent <= 100):
            raise QuotaError(f"opencode-go {key} percent {percent} is outside 0-100")
        status = meter.get("status")
        detail = status.strip() if isinstance(status, str) and status.strip() and status.strip() != "ok" else ""
        rows.append(
            QuotaRow(
                agent="opencode-go",
                window=window,
                remaining=round((100 - float(percent)) / 100, 6),
                resets_at=parse_iso_timestamp(meter.get("resetsAt")),
                detail=detail,
                peak=peak,
            )
        )
    if not rows:
        raise QuotaError("opencode-go usage JSON has no windows")
    return rows


def query_opencode_go_quota(api_key: str) -> list[QuotaRow]:
    request = urllib.request.Request(
        OPENCODE_GO_USAGE_URL,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Accept": "application/json",
            "User-Agent": "herdroom",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(request, timeout=OPENCODE_GO_TIMEOUT_SECONDS) as response:
            body = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        try:
            body = exc.read().decode("utf-8", errors="replace") if exc.fp is not None else ""
        except (OSError, http.client.HTTPException):
            body = ""
        finally:
            exc.close()
        detail = opencode_go_error_message(body)
        message = f"HTTP {exc.code}: {detail}" if detail else f"HTTP {exc.code}"
        raise QuotaError(message) from exc
    except urllib.error.URLError as exc:
        raise QuotaError(str(exc.reason) or str(exc) or type(exc).__name__) from exc
    except ValueError as exc:
        raise QuotaError("opencode-go API key contains invalid HTTP header characters") from exc
    except (OSError, http.client.HTTPException) as exc:
        raise QuotaError(str(exc) or type(exc).__name__) from exc
    try:
        payload = json.loads(body)
    except json.JSONDecodeError as exc:
        raise QuotaError("opencode-go usage returned invalid JSON") from exc
    if not isinstance(payload, dict):
        raise QuotaError("opencode-go usage JSON was not an object")
    return rows_from_opencode_go_usage(payload)


def ordered_rows(rows: list[QuotaRow]) -> list[QuotaRow]:
    return sorted(rows, key=lambda row: AGENT_ORDER.index(row.agent))


def main() -> int:
    installed = installed_commands()
    errors: list[str] = []
    queries = []
    if "agy" in installed:
        queries.append(("agy", query_agy_quota))
    if "codex" in installed:
        queries.append(("codex", query_codex_quota))
    if "grok" in installed:
        queries.append(("grok", query_grok_quota))
    go_key = opencode_go_api_key()
    if go_key is not None:
        queries.append(("opencode-go", lambda key=go_key: query_opencode_go_quota(key)))
    rows: list[QuotaRow] = []
    for agent, query in queries:
        try:
            rows.extend(query())
        except QuotaError as exc:
            errors.append(f"{agent}: {exc}")
    if rows:
        write_quota_summary(ordered_rows(rows), sys.stdout)
    for error in errors:
        print(error, file=sys.stderr)
    if not rows and not errors:
        print("no quota agents available", file=sys.stderr)
        return 1
    return 1 if errors else 0


def exit_on_signal(signum: int, _frame) -> None:
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    signal.signal(signal.SIGINT, exit_on_signal)
    signal.signal(signal.SIGTERM, exit_on_signal)
    raise SystemExit(main())
