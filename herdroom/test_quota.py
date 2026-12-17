import http.client
import importlib.util
import json
import os
import signal
import sqlite3
import time
import sys
import io
import threading
import tempfile
from unittest.mock import patch
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

MODULE_PATH = Path(__file__).with_name("quota.py")
spec = importlib.util.spec_from_file_location("quota", MODULE_PATH)
assert spec is not None and spec.loader is not None
quota = importlib.util.module_from_spec(spec)
sys.modules["quota"] = quota
spec.loader.exec_module(quota)


def agy_payload():
    return {
        "status": "SUCCESS",
        "command": {
            "data": {
                "groups": [
                    {
                        "name": "Gemini Models",
                        "buckets": [
                            {
                                "id": "gemini-weekly",
                                "window": "weekly",
                                "remaining_fraction": 0.888759,
                                "reset_time": "2026-12-09T08:21:09Z",
                            },
                            {
                                "id": "gemini-5h",
                                "window": "5h",
                                "remaining_fraction": 1,
                                "reset_time": "1970-01-01T00:00:00Z",
                            },
                        ],
                    }
                ]
            }
        },
    }


def codex_result():
    snapshot = {
        "planType": "plus",
        "limitId": "codex",
        "primary": {"usedPercent": 8, "windowDurationMins": 300, "resetsAt": 1792512000},
        "secondary": {"usedPercent": 32, "windowDurationMins": 10080, "resetsAt": 1793116800},
    }
    return {"ordinaryUsageAllowed": True, "rateLimits": snapshot, "rateLimitsByLimitId": {"codex": snapshot}}


class QuotaParsers(unittest.TestCase):
    def test_agy_rows_keep_group_order_and_fraction(self):
        rows = quota.rows_from_agy_usage_payload(agy_payload())
        self.assertEqual([row.window for row in rows], ["weekly", "5h"])
        self.assertAlmostEqual(rows[0].remaining, 0.888759)
        self.assertEqual(rows[0].detail, "Gemini Models")
        self.assertEqual(rows[0].resets_at, datetime(2026, 12, 9, 8, 21, 9, tzinfo=timezone.utc))

    def test_agy_rejects_a_failed_status_and_a_missing_fraction(self):
        with self.assertRaises(quota.QuotaError):
            quota.rows_from_agy_usage_payload({"status": "ERROR", "command": {"data": {"groups": []}}})
        payload = agy_payload()
        del payload["command"]["data"]["groups"][0]["buckets"][0]["remaining_fraction"]
        with self.assertRaises(quota.QuotaError):
            quota.rows_from_agy_usage_payload(payload)

    def test_codex_uses_limit_map_without_duplicating_the_snapshot(self):
        rows = quota.rows_from_codex_rate_limits(codex_result())
        self.assertEqual([(row.window, row.detail) for row in rows], [("5h", "plus"), ("weekly", "plus")])
        self.assertEqual(rows[0].remaining, 0.92)
        self.assertEqual(rows[1].remaining, 0.68)
        self.assertEqual(json.dumps(rows[1].remaining), "0.68")
        self.assertEqual(rows[0].resets_at, datetime.fromtimestamp(1792512000, timezone.utc))

    def test_codex_names_each_limit_when_several_are_present(self):
        weekly = {"planType": "plus", "secondary": {"usedPercent": 0, "windowDurationMins": 10080, "resetsAt": 10}}
        result = {"rateLimitsByLimitId": {"codex": weekly, "other": weekly}}
        rows = quota.rows_from_codex_rate_limits(result)
        self.assertEqual([row.detail for row in rows], ["codex plus", "other plus"])
        self.assertEqual([record["pool"] for record in quota.quota_summary_records(rows)], ["codex", "other"])

    def test_codex_reports_blocked_ordinary_usage_and_rpc_errors(self):
        result = codex_result()
        result["ordinaryUsageAllowed"] = False
        rows = quota.rows_from_codex_rate_limits(result)
        self.assertEqual(rows[-1].detail, "ordinary usage blocked")
        with self.assertRaises(quota.QuotaError):
            quota.codex_result_or_error({"id": 2, "error": {"message": "not signed in"}})

    def test_codex_stops_after_initialization_error(self):
        class Process:
            stdin = io.StringIO()
            stdout = io.StringIO('{"id":1,"error":{"message":"initialization rejected"}}\n')
            stderr = io.StringIO()

        proc = Process()
        with patch.object(quota.subprocess, "Popen", return_value=proc), \
             patch.object(quota, "stop_process"):
            with self.assertRaisesRegex(quota.QuotaError, "initialization rejected"):
                quota.query_codex_quota()
        self.assertEqual(len(proc.stdin.getvalue().splitlines()), 1)

    def test_usage_modal_keeps_inner_text(self):
        screen = "\n".join(
            [
                "prompt quotai$",
                "┌──────────────┐",
                "│ Context usage  Usage limit  Session info │",
                "│ Usage limit  │",
                "│ ──────────── │",
                "│ weekly 10%   │",
                "│ Tab switch   │",
                "└──────────────┘",
            ]
        )
        self.assertEqual(
            quota.lines_inside_usage_modal(screen),
            ["Usage limit", "weekly 10%"],
        )

    def test_usage_modal_rejects_a_missing_frame(self):
        with self.assertRaises(quota.QuotaError):
            quota.lines_inside_usage_modal("no modal\n")

    def test_summary_hides_an_epoch_reset(self):
        rows = quota.rows_from_agy_usage_payload(agy_payload())
        text = quota.format_quota_summary(rows)
        self.assertIn("88.9%", text)
        self.assertIn("100%", text)
        self.assertIn("2026-12-09T08:21:09Z", text)
        self.assertNotIn("1970", text)
        self.assertIn("—", text)

    def grok_modal(self, *body):
        frame = [
            "prompt quotai$",
            "┌──────────────┐",
            "│ Context usage  Usage limit  Session info │",
            *body,
            "└──────────────┘",
        ]
        return "\n".join(frame)

    def test_grok_summary_reads_the_weekly_limit(self):
        bar = "█" * 27 + "░" * 3 + "  89%"
        screen = self.grok_modal(
            "│ Weekly limit (SuperGrok) │",
            f"│ {bar} │",
            "│ Resets: December 6, 08:53 │",
            "│ Session usage: no model calls yet in this session. │",
        )
        now = datetime(2026, 12, 6, 5, 17, tzinfo=timezone.utc)
        rows = quota.rows_from_grok_usage_screen(screen, now=now)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0].window, "weekly")
        self.assertEqual(rows[0].remaining, 0.11)
        self.assertEqual(rows[0].resets_at, datetime(2026, 12, 6, 8, 53, tzinfo=timezone.utc))
        self.assertEqual(rows[0].detail, "SuperGrok")
        text = quota.format_quota_summary(rows)
        self.assertIn("11%", text)
        self.assertIn("2026-12-06T08:53:00Z", text)
        self.assertNotIn("Session usage", text)
        self.assertNotIn("█", text)

    def test_grok_monthly_limit_uses_the_decimal_percent_left(self):
        screen = self.grok_modal("│ Monthly limit │", "│ 88.9% │")
        rows = quota.rows_from_grok_usage_screen(screen, now=datetime(2026, 12, 6, tzinfo=timezone.utc))
        self.assertEqual(rows[0].window, "monthly")
        self.assertEqual(rows[0].detail, "")
        self.assertEqual(rows[0].remaining, 0.111)
        self.assertIsNone(rows[0].resets_at)

    @unittest.skipUnless(hasattr(time, "tzset"), "requires tzset")
    def test_grok_reset_uses_offset_at_reset_date(self):
        previous_tz = os.environ.get("TZ")
        try:
            os.environ["TZ"] = "EST5EDT,M3.2.0,M11.1.0"
            time.tzset()
            screen = self.grok_modal("│ Weekly limit │", "│ 10% │", "│ Resets: March 9, 12:00 │")
            rows = quota.rows_from_grok_usage_screen(screen, now=datetime(2026, 3, 7, 12))
            self.assertEqual(quota.format_reset(rows[0].resets_at), "2026-03-09T16:00:00Z")
        finally:
            if previous_tz is None:
                os.environ.pop("TZ", None)
            else:
                os.environ["TZ"] = previous_tz
            time.tzset()

    def test_grok_reports_a_failed_usage_modal(self):
        screen = self.grok_modal("│ Couldn't load usage │")
        with self.assertRaisesRegex(quota.QuotaError, "Couldn't load usage"):
            quota.rows_from_grok_usage_screen(screen)
        team = self.grok_modal("│ Usage limits are managed by your team. │")
        rows = quota.rows_from_grok_usage_screen(team)
        self.assertEqual(rows[0].detail, "Usage limits are managed by your team.")
        self.assertIsNone(rows[0].remaining)

    def test_grok_waits_for_usage_after_the_modal_heading(self):
        loading = self.grok_modal("│ Loading usage... │")
        ready = self.grok_modal("│ Weekly limit │", "│ 89% │")
        screens = iter([loading, ready])
        with patch.object(quota.time, "sleep") as sleep:
            rows = quota.read_grok_quota_when_ready(lambda: next(screens), timeout=30)
        self.assertEqual(rows[0].remaining, 0.11)
        sleep.assert_called_once()

    def test_summary_is_json_when_stdout_is_not_a_terminal(self):
        rows = quota.rows_from_agy_usage_payload(agy_payload())
        buf = io.StringIO()
        self.assertFalse(buf.isatty())
        quota.write_quota_summary(rows, buf)
        payload = json.loads(buf.getvalue())
        self.assertEqual(payload[0]["agent"], "agy")
        self.assertEqual(payload[0]["window"], "weekly")
        self.assertEqual(payload[0]["remaining"], 0.888759)
        self.assertEqual(payload[0]["resets"], "2026-12-09T08:21:09Z")
        self.assertEqual(payload[0]["detail"], "Gemini Models")
        self.assertIsNone(payload[1]["resets"])
        self.assertEqual(payload[1]["remaining"], 1)

    def test_summary_stays_a_table_on_a_terminal(self):
        class Tty(io.StringIO):
            def isatty(self):
                return True

        rows = quota.rows_from_agy_usage_payload(agy_payload())
        buf = Tty()
        quota.write_quota_summary(rows, buf)
        self.assertIn("88.9%", buf.getvalue())
        self.assertNotIn("{", buf.getvalue())

    def test_window_labels(self):
        self.assertEqual(quota.window_label_from_minutes(300), "5h")
        self.assertEqual(quota.window_label_from_minutes(10080), "weekly")
        self.assertEqual(quota.window_label_from_minutes(1440), "1d")
        self.assertEqual(quota.window_label_from_minutes(90), "90m")
        self.assertEqual(quota.window_label_from_minutes(None), "")

    def test_main_queries_grok_without_a_multiplexer(self):
        row = quota.QuotaRow("grok", "weekly", 0.7, None, "Plus")
        stdout = io.StringIO()
        stderr = io.StringIO()
        with patch.object(quota, "installed_commands", return_value={"grok"}), \
             patch.object(quota, "opencode_go_api_key", return_value=None), \
             patch.object(quota, "query_grok_quota", return_value=[row]) as grok_query, \
             patch.object(quota.sys, "stdout", stdout), \
             patch.object(quota.sys, "stderr", stderr):
            self.assertEqual(quota.main(), 0)
        grok_query.assert_called_once_with()
        self.assertEqual(json.loads(stdout.getvalue())[0]["detail"], "Plus")
        self.assertEqual(stderr.getvalue(), "")

    def test_grok_host_prefers_tmux_when_it_is_installed(self):
        def fail_probe():
            raise AssertionError("host selection probed herdr")

        with patch.object(quota, "herdr_server_is_running", side_effect=fail_probe):
            self.assertEqual(quota.grok_host({"grok", "herdr", "tmux"}), "tmux")
            self.assertEqual(quota.grok_host({"grok", "herdr"}), "herdr")
            self.assertEqual(quota.grok_host({"tmux"}), "tmux")
            self.assertIsNone(quota.grok_host({"grok"}))

    def test_herdr_server_status_reads_running(self):
        running = quota.subprocess.CompletedProcess(args=[], returncode=0, stdout='{"running":true}\n', stderr="")
        stopped = quota.subprocess.CompletedProcess(
            args=[],
            returncode=0,
            stdout='{"status":"not_running","running":false}\n',
            stderr="",
        )
        failed = quota.subprocess.CompletedProcess(args=[], returncode=1, stdout="", stderr="connection reset")
        with patch.object(quota, "command_is_installed", return_value=True), \
             patch.object(quota, "run_command", return_value=running):
            self.assertTrue(quota.herdr_server_is_running())
        with patch.object(quota, "command_is_installed", return_value=True), \
             patch.object(quota, "run_command", return_value=stopped):
            self.assertFalse(quota.herdr_server_is_running())
        with patch.object(quota, "command_is_installed", return_value=True), \
             patch.object(quota, "run_command", return_value=failed):
            with self.assertRaisesRegex(quota.QuotaError, "connection reset"):
                quota.herdr_server_is_running()

    def test_grok_usage_failure_is_reported(self):
        row = quota.QuotaRow("agy", "weekly", 1.0, None, "")
        stderr = io.StringIO()
        with patch.object(quota, "installed_commands", return_value={"agy", "grok"}), \
             patch.object(quota, "opencode_go_api_key", return_value=None), \
             patch.object(quota, "query_agy_quota", return_value=[row]), \
             patch.object(quota, "query_grok_quota", side_effect=quota.QuotaError("not signed in")), \
             patch.object(quota.sys, "stdout", io.StringIO()), \
             patch.object(quota.sys, "stderr", stderr):
            self.assertEqual(quota.main(), 1)
        self.assertIn("grok: not signed in", stderr.getvalue())
        self.assertNotIn("skip grok", stderr.getvalue())

    def test_invalid_server_status_is_an_error(self):
        invalid = quota.subprocess.CompletedProcess(args=[], returncode=0, stdout="{}", stderr="")
        with patch.object(quota, "command_is_installed", return_value=True), \
             patch.object(quota, "run_command", return_value=invalid):
            with self.assertRaises(quota.QuotaError):
                quota.herdr_server_is_running()

    def test_main_silently_skips_missing_agents_when_a_host_exists(self):
        row = quota.QuotaRow("agy", "weekly", 1.0, None, "")
        for host in ("tmux", "herdr"):
            stderr = io.StringIO()
            with self.subTest(host=host), \
                 patch.object(quota, "installed_commands", return_value={"agy", host}), \
                 patch.object(quota, "opencode_go_api_key", return_value=None), \
                 patch.object(quota, "herdr_server_is_running", return_value=True), \
                 patch.object(quota, "query_agy_quota", return_value=[row]), \
                 patch.object(quota, "query_grok_quota") as grok_query, \
                 patch.object(quota.sys, "stdout", io.StringIO()), \
                 patch.object(quota.sys, "stderr", stderr):
                self.assertEqual(quota.main(), 0)
                grok_query.assert_not_called()
                self.assertEqual(stderr.getvalue(), "")

    def test_private_herdr_client_size_is_read_from_the_server_log(self):
        with tempfile.TemporaryDirectory() as config_dir, \
             patch.object(quota, "herdr_config_dir", return_value=Path(config_dir)):
            self.assertFalse(quota.private_herdr_client_is_sized("quotai-usage-test"))
            log = Path(config_dir) / "sessions/quotai-usage-test/herdr-server.log"
            log.parent.mkdir(parents=True)
            log.write_text("client connected client_id=2 cols=80 rows=24\n")
            self.assertFalse(quota.private_herdr_client_is_sized("quotai-usage-test"))
            log.write_text(
                "updated geometry with no attached clients cols=160 rows=48\n"
                "herdr::server::headless: terminal attach client connected client_id=2 cols=160 rows=48\n"
                "herdr::server::headless: client connected client_id=3 cols=122 rows=48\n"
                "herdr::server::headless: client connected client_id=4 cols=160 rows=41\n"
            )
            self.assertFalse(quota.private_herdr_client_is_sized("quotai-usage-test"))
            log.write_text(
                "herdr::server::headless: client connected client_id=2 cols=123 rows=42 cell_width_px=8\n"
            )
            self.assertTrue(quota.private_herdr_client_is_sized("quotai-usage-test"))
            log.write_text("client connected client_id=2 cols=160 rows=48\n")
            self.assertTrue(quota.private_herdr_client_is_sized("quotai-usage-test"))

    def test_herdr_config_dir_follows_xdg_and_ignores_the_config_file(self):
        with patch.dict(
            quota.os.environ,
            {"XDG_CONFIG_HOME": "/xdg/root", "HERDR_CONFIG_PATH": "/custom/config.toml"},
        ):
            self.assertEqual(quota.herdr_config_dir(), Path("/xdg/root/herdr"))
        env = quota.os.environ.copy()
        env.pop("XDG_CONFIG_HOME", None)
        env["HOME"] = "/home/me"
        env["HERDR_CONFIG_PATH"] = "/custom/config.toml"
        with patch.dict(quota.os.environ, env, clear=True):
            self.assertEqual(quota.herdr_config_dir(), Path("/home/me/.config/herdr"))

    def test_private_herdr_wait_retries_a_status_timeout(self):
        calls = []

        def fake_command(argv, timeout):
            calls.append(argv)
            if len(calls) == 1:
                raise quota.QuotaError("herdr timed out after 5s")
            return quota.subprocess.CompletedProcess(argv, 0, '{"running":true}\n', "")

        with patch.object(quota.os, "waitpid", return_value=(0, 0)), \
             patch.object(quota, "run_command", side_effect=fake_command), \
             patch.object(quota, "private_herdr_client_is_sized", return_value=True), \
             patch.object(quota.time, "monotonic", return_value=0), \
             patch.object(quota.time, "sleep"):
            quota.wait_for_private_herdr_server("quotai-usage-test", 4321, timeout=20)
        self.assertEqual(len(calls), 2)

    def test_herdr_agent_start_retries_a_busy_shell(self):
        busy = quota.subprocess.CompletedProcess([], 1, "", '{"error":{"code":"agent_pane_busy"}}')
        started = quota.subprocess.CompletedProcess([], 0, "started", "")
        with patch.object(quota, "run_command", side_effect=[busy, started]) as run, \
             patch.object(quota.time, "monotonic", return_value=0), \
             patch.object(quota.time, "sleep"):
            result = quota.run_herdr(["agent", "start"], timeout=200, shell_ready_timeout=15)
        self.assertEqual(result, "started")
        self.assertEqual(run.call_count, 2)

    def test_herdr_agent_start_propagates_busy_timeout_and_other_failures(self):
        for detail, elapsed in (
            ('{"error":{"code":"agent_pane_busy"}}', 15),
            ('{"error":{"code":"agent_not_ready"}}', 0),
            ("transport closed", 0),
        ):
            failed = quota.subprocess.CompletedProcess([], 1, "", detail)
            with self.subTest(detail=detail), \
                 patch.object(quota, "run_command", return_value=failed) as run, \
                 patch.object(quota.time, "monotonic", side_effect=[0, elapsed]), \
                 patch.object(quota.time, "sleep") as sleep:
                with self.assertRaises(quota.QuotaError) as error:
                    quota.run_herdr(["agent", "start"], timeout=200, shell_ready_timeout=15)
                self.assertIn(detail, str(error.exception))
                run.assert_called_once()
                sleep.assert_not_called()

    def test_private_herdr_cleanup_joins_the_pty_drain_before_delete(self):
        class Drain(threading.Thread):
            def __init__(self):
                super().__init__(target=lambda: None)
                self.joined = False
                self.start()
                super().join()

            def join(self, timeout=None):
                self.joined = True
                super().join(timeout=timeout)

        drain = Drain()
        stop_drain = threading.Event()
        order = []

        def fake_close(fd):
            self.assertTrue(stop_drain.is_set())
            self.assertTrue(drain.joined)
            order.append("close")

        def fake_reap(pid):
            order.append("reap")

        def fake_run(argv, **kwargs):
            if argv[:3] == ["herdr", "session", "delete"]:
                self.assertTrue(drain.joined)
                order.append("delete")
            return quota.subprocess.CompletedProcess(argv, 0, "", "")

        with patch.object(quota.os, "close", side_effect=fake_close), \
             patch.object(quota.subprocess, "run", side_effect=fake_run), \
             patch.object(quota, "reap_herdr_client", side_effect=fake_reap):
            quota.close_private_grok_session(
                "/tmp/quotai-grok-test/leader.sock",
                "/tmp/quotai-grok-test",
                herdr_session="quotai-usage-test",
                herdr_client_pid=4321,
                herdr_client_fd=7,
                herdr_client_drain=drain,
                herdr_stop_drain=stop_drain,
            )
        self.assertTrue(drain.joined)
        self.assertEqual(order, ["close", "reap", "delete"])

    def test_private_herdr_cleanup_reports_errors_and_attempts_every_step(self):
        actions = []

        def fail_cleanup(args, timeout, session=""):
            actions.append((args[1], timeout))
            raise quota.QuotaError(f"{args[1]} failed")

        with patch.object(quota, "run_herdr", side_effect=fail_cleanup), \
             patch.object(quota, "reap_herdr_client") as reap, \
             patch.object(quota.subprocess, "run") as run, \
             patch.object(quota.shutil, "rmtree") as remove:
            with self.assertRaisesRegex(quota.QuotaError, "stop failed; delete failed"):
                quota.close_private_grok_session(
                    "/tmp/quotai-grok-test/leader.sock",
                    "/tmp/quotai-grok-test",
                    herdr_session="quotai-usage-test",
                    herdr_client_pid=4321,
                )
        self.assertEqual(actions, [("stop", 15), ("delete", 15)])
        reap.assert_called_once_with(4321)
        run.assert_called_once()
        remove.assert_called_once()

    def test_pty_drain_stops_before_its_descriptor_is_closed(self):
        read_fd, write_fd = os.pipe()
        os.set_blocking(read_fd, False)
        stop = threading.Event()
        drain = threading.Thread(target=quota.drain_pty_master, args=(read_fd, stop))
        drain.start()
        try:
            stop.set()
            drain.join(timeout=1)
            self.assertFalse(drain.is_alive())
        finally:
            os.close(read_fd)
            os.close(write_fd)
            drain.join()

    def test_reap_kills_a_client_that_ignores_sigterm(self):
        read_fd, write_fd = os.pipe()
        pid = os.fork()
        if pid == 0:
            os.close(read_fd)
            try:
                signal.signal(signal.SIGTERM, signal.SIG_IGN)
                os.write(write_fd, b"\n")
                signal.pause()
            finally:
                os._exit(0)
        os.close(write_fd)
        try:
            self.assertEqual(os.read(read_fd, 1), b"\n")
            started = time.monotonic()
            quota.reap_herdr_client(pid)
            self.assertGreaterEqual(time.monotonic() - started, 0.5)
            self.assertLess(time.monotonic() - started, 2)
            with self.assertRaises(ChildProcessError):
                os.waitpid(pid, os.WNOHANG)
        finally:
            os.close(read_fd)
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
            try:
                os.waitpid(pid, 0)
            except ChildProcessError:
                pass

    def test_private_herdr_sizing_failure_cleans_up_client_and_session(self):
        order = []

        def fake_close(fd):
            order.append(("close", fd))

        def fake_reap(pid):
            order.append(("reap", pid))

        with patch.object(quota, "herdr_server_is_running", return_value=False), \
             patch.object(quota, "grok_working_dir", return_value=Path("/trusted/work")), \
             patch.object(quota.tempfile, "mkdtemp", return_value="/tmp/quotai-grok-test"), \
             patch.object(quota.pty, "fork", return_value=(4321, 7)), \
             patch.object(quota.fcntl, "ioctl", side_effect=OSError("size failed")), \
             patch.object(quota, "reap_herdr_client", side_effect=fake_reap), \
             patch.object(quota.os, "close", side_effect=fake_close), \
             patch.object(quota.subprocess, "run") as run, \
             patch.object(quota.shutil, "rmtree"):
            with self.assertRaisesRegex(quota.QuotaError, "size failed"):
                quota.query_grok_quota_via_herdr()
        self.assertEqual(order, [("close", 7), ("reap", 4321), ("reap", 0)])
        commands = [call.args[0] for call in run.call_args_list]
        self.assertIn(["herdr", "session", "stop", "quotai-usage-test"], commands)
        self.assertIn(["herdr", "session", "delete", "quotai-usage-test"], commands)

    def test_stopped_herdr_server_uses_a_private_session(self):
        bar = "█" * 27 + "░" * 3 + "  89%"
        modal = self.grok_modal(
            "│ Weekly limit (SuperGrok) │",
            f"│ {bar} │",
            "│ Resets: December 6, 08:53 │",
        )
        screens = iter(["❯", modal])
        herdr_calls = []
        commands = []

        def fake_herdr(args, timeout, session="", *, shell_ready_timeout=0):
            herdr_calls.append((session, args))
            if args[:2] == ["tab", "create"]:
                return '{"result":{"tab":{"tab_id":"w9:t1"},"root_pane":{"pane_id":"w9:p1"}}}'
            if args[:2] == ["agent", "start"]:
                self.assertEqual(shell_ready_timeout, 15)
            if args[:2] == ["pane", "read"]:
                return next(screens)
            return ""

        def fake_command(argv, timeout):
            commands.append(argv)
            return quota.subprocess.CompletedProcess(argv, 0, "", "")

        def fake_run(argv, **kwargs):
            commands.append(argv)
            return quota.subprocess.CompletedProcess(argv, 0, "", "")

        with patch.object(quota, "herdr_server_is_running", return_value=False), \
             patch.object(quota, "grok_working_dir", return_value=Path("/trusted/work")), \
             patch.object(quota.tempfile, "mkdtemp", return_value="/tmp/quotai-grok-test"), \
             patch.object(quota, "start_private_herdr_server", return_value=(4321, 7, None, None)) as start, \
             patch.object(quota, "wait_for_private_herdr_server") as wait, \
             patch.object(quota, "run_herdr", side_effect=fake_herdr), \
             patch.object(quota, "run_command", side_effect=fake_command), \
             patch.object(quota.subprocess, "run", side_effect=fake_run), \
             patch.object(quota, "reap_herdr_client") as reap, \
             patch.object(quota.os, "close") as close_fd, \
             patch.object(quota.shutil, "rmtree"):
            rows = quota.query_grok_quota_via_herdr()
        self.assertEqual(rows[0].window, "weekly")
        start.assert_called_once_with("quotai-usage-test")
        wait.assert_called_once_with("quotai-usage-test", 4321)
        self.assertEqual([args[:2] for _, args in herdr_calls[:2]], [["tab", "create"], ["agent", "start"]])
        self.assertTrue(all(session == "quotai-usage-test" for session, args in herdr_calls if args[0] != "session"))
        self.assertIn(
            ["herdr", "--session", "quotai-usage-test", "pane", "wait-output", "w9:p1",
             "--source", "visible", "--match", "Usage limit", "--timeout", "30000"],
            commands,
        )
        self.assertIn(("", ["session", "stop", "quotai-usage-test"]), herdr_calls)
        self.assertIn(("", ["session", "delete", "quotai-usage-test"]), herdr_calls)
        self.assertNotIn(["herdr", "tab", "close", "w9:t1"], commands)
        reap.assert_called_once_with(4321)
        close_fd.assert_called_once_with(7)

    def test_running_herdr_server_closes_only_its_tab(self):
        herdr_calls = []
        commands = []

        def fake_herdr(args, timeout, session="", *, shell_ready_timeout=0):
            herdr_calls.append((session, args))
            if args[:2] == ["tab", "create"]:
                return '{"result":{"tab":{"tab_id":"w1:t9"},"root_pane":{"pane_id":"w1:p9"}}}'
            if args[:2] == ["pane", "read"]:
                return "❯"
            return ""

        def fake_command(argv, timeout):
            commands.append(argv)
            return quota.subprocess.CompletedProcess(argv, 1, "", "missing")

        def fake_run(argv, **kwargs):
            commands.append(argv)
            return quota.subprocess.CompletedProcess(argv, 0, "", "")

        with patch.object(quota, "herdr_server_is_running", return_value=True), \
             patch.object(quota, "grok_working_dir", return_value=Path("/trusted/work")), \
             patch.object(quota.tempfile, "mkdtemp", return_value="/tmp/quotai-grok-test"), \
             patch.object(quota, "start_private_herdr_server") as start, \
             patch.object(quota, "run_herdr", side_effect=fake_herdr), \
             patch.object(quota, "run_command", side_effect=fake_command), \
             patch.object(quota.subprocess, "run", side_effect=fake_run), \
             patch.object(quota.shutil, "rmtree"):
            with self.assertRaisesRegex(quota.QuotaError, "usage modal"):
                quota.query_grok_quota_via_herdr()
        start.assert_not_called()
        self.assertTrue(all(session == "" for session, _args in herdr_calls))
        self.assertIn(["herdr", "tab", "close", "w1:t9"], commands)
        self.assertFalse(any(cmd[1:3] == ["session", "stop"] for cmd in commands if cmd[0] == "herdr"))

    def test_query_grok_quota_reads_plan_json(self):
        payload = json.dumps(
            {
                "status": "ok",
                "plan": "Plus",
                "period": "weekly",
                "usedPercent": 29.9,
                "resetsAt": "2026-12-20T08:53:12Z",
                "payAsYouGo": {"mode": "unlimited", "usedCents": 0},
                "partialFailure": None,
            }
        )
        completed = quota.subprocess.CompletedProcess(["grok", "usage", "--json"], 0, payload + "\n", "")
        with patch.object(quota, "run_command", return_value=completed) as run:
            rows = quota.query_grok_quota()
        self.assertEqual(run.call_args.args[0], ["grok", "usage", "--json"])
        self.assertEqual(rows[0].window, "weekly")
        self.assertEqual(rows[0].detail, "Plus")
        self.assertEqual(rows[0].remaining, 0.701)
        self.assertEqual(rows[0].resets_at, datetime(2026, 12, 20, 8, 53, 12, tzinfo=timezone.utc))

    def test_grok_plan_json_handles_null_used_percent(self):
        team_rows = quota.rows_from_grok_usage_payload(
            {"status": "ok", "usedPercent": None, "message": quota.GROK_TEAM_LIMIT}
        )
        self.assertEqual(team_rows, [quota.grok_team_limit_row()])
        with self.assertRaisesRegex(quota.QuotaError, "upstream failed"):
            quota.rows_from_grok_usage_payload(
                {"status": "ok", "usedPercent": None, "partialFailure": "upstream failed"}
            )

    def test_grok_team_notice_does_not_mask_failures(self):
        failed = quota.subprocess.CompletedProcess([], 1, quota.GROK_TEAM_LIMIT, "not signed in")
        with patch.object(quota, "run_command", return_value=failed), \
             patch.object(quota, "query_grok_quota_from_tui") as tui:
            with self.assertRaisesRegex(quota.QuotaError, "not signed in"):
                quota.query_grok_quota()
        tui.assert_not_called()
        with self.assertRaisesRegex(quota.QuotaError, "upstream failed"):
            quota.rows_from_grok_usage_payload(
                {"status": "ok", "message": quota.GROK_TEAM_LIMIT, "partialFailure": "upstream failed"}
            )

    def test_grok_plan_json_rejects_a_percent_outside_0_100(self):
        with self.assertRaisesRegex(quota.QuotaError, "outside 0-100"):
            quota.rows_from_grok_usage_payload(
                {"status": "ok", "plan": "Plus", "period": "weekly", "usedPercent": 101}
            )

    def test_grok_usage_text_reports_a_team_metered_deployment(self):
        completed = quota.subprocess.CompletedProcess(
            ["grok", "usage", "--json"],
            0,
            "Usage limits are managed by your team.\n",
            "",
        )
        with patch.object(quota, "run_command", return_value=completed):
            rows = quota.query_grok_quota()
        self.assertEqual(rows[0].detail, "Usage limits are managed by your team.")
        self.assertIsNone(rows[0].remaining)

    def test_classic_grok_usage_refusal_and_unsupported_flags_fall_back_to_the_tui(self):
        cases = (
            "Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead.",
            "error: unexpected argument '--json' found\n\nUsage: grok usage <SESSION_ID> [TURN]",
            "error: Found argument '--json' which wasn't expected, or isn't valid in this context",
            "error: the following required arguments were not provided:\n  <SESSION_ID>",
            "error: unrecognized subcommand 'usage'",
        )
        for message in cases:
            with self.subTest(message=message), \
                 patch.object(quota, "query_grok_plan_json", side_effect=quota.QuotaError(message)), \
                 patch.object(quota, "query_grok_quota_from_tui", return_value=[quota.grok_team_limit_row()]) as tui:
                rows = quota.query_grok_quota()
            tui.assert_called_once_with()
            self.assertEqual(rows, [quota.grok_team_limit_row()])

    def test_grok_plan_json_real_errors_do_not_fall_back_to_the_tui(self):
        for message in ("not signed in", "grok timed out after 30s", "upstream failed"):
            with self.subTest(message=message), \
                 patch.object(quota, "query_grok_plan_json", side_effect=quota.QuotaError(message)), \
                 patch.object(quota, "query_grok_quota_from_tui") as tui:
                with self.assertRaisesRegex(quota.QuotaError, message):
                    quota.query_grok_quota()
            tui.assert_not_called()

    def test_tui_fallback_prefers_tmux(self):
        with patch.object(quota, "installed_commands", return_value={"grok", "tmux", "herdr"}), \
             patch.object(quota, "query_grok_quota_via_tmux", return_value=[]) as tmux, \
             patch.object(quota, "query_grok_quota_via_herdr") as herdr:
            quota.query_grok_quota_from_tui()
        tmux.assert_called_once_with()
        herdr.assert_not_called()

    def test_tmux_query_reads_the_usage_modal(self):
        bar = "█" * 27 + "░" * 3 + "  89%"
        modal = self.grok_modal(
            "│ Weekly limit (SuperGrok) │",
            f"│ {bar} │",
            "│ Resets: December 6, 08:53 │",
        )
        self.assertEqual(quota.GROK_READY_MATCH, "❯")
        ready = "│ ❯ │\n"
        screens = iter([ready, modal, modal])
        calls = []

        def fake_tmux(args, timeout):
            calls.append(args)
            if args[0] == "capture-pane":
                return next(screens)
            return ""

        with patch.object(quota, "run_tmux", side_effect=fake_tmux), \
             patch.object(quota, "grok_working_dir", return_value=Path("/trusted/work")), \
             patch.object(quota.time, "monotonic", return_value=0), \
             patch.object(quota.tempfile, "mkdtemp", return_value="/tmp/quotai-grok-test"), \
             patch.object(quota.shutil, "which", return_value="/usr/bin/grok"), \
             patch.object(quota.shutil, "rmtree") as remove_dir, \
             patch.object(quota.subprocess, "run") as run:
            rows = quota.query_grok_quota_via_tmux()
        self.assertEqual(rows[0].window, "weekly")
        self.assertEqual(rows[0].remaining, 0.11)
        self.assertEqual(rows[0].detail, "SuperGrok")
        self.assertEqual(
            calls[0],
            [
                "new-session",
                "-d",
                "-s",
                "quotai-usage-test",
                "-c",
                "/trusted/work",
                "-x",
                "120",
                "-y",
                "40",
                "--",
                "/usr/bin/grok",
                "--no-leader",
                "--leader-socket",
                "/tmp/quotai-grok-test/leader.sock",
                "--no-auto-update",
            ],
        )
        self.assertIn(["send-keys", "-t", "quotai-usage-test", "-l", "/usage"], calls)
        self.assertIn(["send-keys", "-t", "quotai-usage-test", "Enter"], calls)
        self.assertIn(["capture-pane", "-p", "-J", "-t", "quotai-usage-test"], calls)
        commands = [call.args[0] for call in run.call_args_list]
        self.assertIn(["tmux", "kill-session", "-t", "quotai-usage-test"], commands)
        self.assertIn(
            ["grok", "leader", "kill", "--leader-socket", "/tmp/quotai-grok-test/leader.sock"],
            commands,
        )
        remove_dir.assert_called_once_with("/tmp/quotai-grok-test", ignore_errors=True)

    def test_opencode_go_rows_parse_all_three_windows(self):
        payload = {
            "usage": {
                "rolling": {"status": "ok", "percent": 30, "resetsAt": "2026-11-21T15:00:00.000Z"},
                "weekly": {"status": "rate-limited", "percent": 100, "resetsAt": "2026-11-23T00:00:00.000Z"},
                "monthly": {"status": "ok", "percent": 50, "resetsAt": "2026-12-01T00:00:00.000Z"},
            }
        }
        peak_time = datetime(2026, 12, 17, 2, 0, 0, tzinfo=timezone.utc)
        rows = quota.rows_from_opencode_go_usage(payload, now=peak_time)
        self.assertEqual([row.agent for row in rows], ["opencode-go", "opencode-go", "opencode-go"])
        self.assertEqual([row.window for row in rows], ["5h", "weekly", "monthly"])
        self.assertEqual([row.remaining for row in rows], [0.7, 0.0, 0.5])
        self.assertEqual([row.detail for row in rows], ["", "rate-limited", ""])
        self.assertEqual([row.peak for row in rows], [True, True, True])
        self.assertEqual(rows[0].resets_at, datetime(2026, 11, 21, 15, 0, 0, tzinfo=timezone.utc))

        off_peak_time = datetime(2026, 12, 17, 4, 0, 0, tzinfo=timezone.utc)
        off_peak_rows = quota.rows_from_opencode_go_usage(payload, now=off_peak_time)
        self.assertEqual([row.peak for row in off_peak_rows], [False, False, False])

    def test_opencode_go_peak_hours_follow_weekday_utc_windows(self):
        # Thursday 2026-12-17
        self.assertFalse(quota.is_opencode_go_peak_hour(datetime(2026, 12, 17, 0, 59, 59, tzinfo=timezone.utc)))
        self.assertTrue(quota.is_opencode_go_peak_hour(datetime(2026, 12, 17, 1, 0, 0, tzinfo=timezone.utc)))
        self.assertTrue(quota.is_opencode_go_peak_hour(datetime(2026, 12, 17, 3, 59, 59, tzinfo=timezone.utc)))
        self.assertFalse(quota.is_opencode_go_peak_hour(datetime(2026, 12, 17, 4, 0, 0, tzinfo=timezone.utc)))
        self.assertFalse(quota.is_opencode_go_peak_hour(datetime(2026, 12, 17, 5, 59, 59, tzinfo=timezone.utc)))
        self.assertTrue(quota.is_opencode_go_peak_hour(datetime(2026, 12, 17, 6, 0, 0, tzinfo=timezone.utc)))
        self.assertTrue(quota.is_opencode_go_peak_hour(datetime(2026, 12, 17, 9, 59, 59, tzinfo=timezone.utc)))
        self.assertFalse(quota.is_opencode_go_peak_hour(datetime(2026, 12, 17, 10, 0, 0, tzinfo=timezone.utc)))
        # Saturday 2026-12-19 and Sunday 2026-12-20 are always off-peak
        self.assertFalse(quota.is_opencode_go_peak_hour(datetime(2026, 12, 19, 2, 0, 0, tzinfo=timezone.utc)))
        self.assertFalse(quota.is_opencode_go_peak_hour(datetime(2026, 12, 20, 7, 0, 0, tzinfo=timezone.utc)))
        # Non-UTC offset converts to UTC before checking windows
        utc_plus_8 = timezone(timedelta(hours=8))
        self.assertTrue(quota.is_opencode_go_peak_hour(datetime(2026, 12, 17, 9, 0, 0, tzinfo=utc_plus_8)))
        self.assertFalse(quota.is_opencode_go_peak_hour(datetime(2026, 12, 17, 12, 0, 0, tzinfo=utc_plus_8)))

    def test_summary_reports_peak_in_table_and_json_only_when_present(self):
        codex_row = quota.QuotaRow("codex", "weekly", 0.68, None, "plus", pool="codex")
        without_peak = quota.format_quota_summary([codex_row])
        self.assertNotIn("peak", without_peak.splitlines()[0])
        self.assertNotIn("peak", quota.quota_summary_records([codex_row])[0])

        peak_row = quota.QuotaRow("opencode-go", "5h", 0.7, None, "", peak=True)
        off_peak_row = quota.QuotaRow("opencode-go", "weekly", 0.5, None, "rate-limited", peak=False)
        rows = [codex_row, peak_row, off_peak_row]

        table_lines = quota.format_quota_summary(rows).splitlines()
        self.assertEqual(table_lines[0].split(), ["agent", "window", "remaining", "resets", "peak", "detail"])
        self.assertEqual(table_lines[1].split(), ["codex", "weekly", "68%", "—", "—", "plus"])
        self.assertEqual(table_lines[2].split(), ["opencode-go", "5h", "70%", "—", "yes"])
        self.assertEqual(table_lines[3].split(), ["opencode-go", "weekly", "50%", "—", "no", "rate-limited"])

        records = quota.quota_summary_records(rows)
        self.assertNotIn("peak", records[0])
        self.assertIs(records[1]["peak"], True)
        self.assertIs(records[2]["peak"], False)

    def test_opencode_go_rejects_bad_payloads(self):
        for bad in (
            {},
            {"usage": {}},
            {"usage": {"rolling": {"percent": True}}},
            {"usage": {"rolling": {"percent": 101}}},
            {"usage": {"rolling": {"percent": float("nan")}}},
        ):
            with self.subTest(bad=bad), self.assertRaises(quota.QuotaError):
                quota.rows_from_opencode_go_usage(bad)

    def test_opencode_go_api_key_lookup_order(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root) / "home"
            xdg_config = Path(root) / "xdg-config"
            xdg_data = Path(root) / "xdg-data"
            pi_auth = home / ".pi" / "agent" / "auth.json"
            pi_auth.parent.mkdir(parents=True)
            pi_auth.write_text(json.dumps({"opencode-go": {"type": "api_key", "key": "pi-key"}}))

            opencode_auth = xdg_data / "opencode" / "auth.json"
            opencode_auth.parent.mkdir(parents=True)
            opencode_auth.write_text(json.dumps({"opencode": {"type": "api", "key": "oc-key"}}))

            herdroom_key = xdg_config / "herdroom" / "opencode-go.key"
            herdroom_key.parent.mkdir(parents=True)
            herdroom_key.write_text("\n  stored-key  \n")

            base_env = {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(xdg_config),
                "XDG_DATA_HOME": str(xdg_data),
            }

            with patch.dict(quota.os.environ, {**base_env, "OPENCODE_GO_API_KEY": "go-env", "OPENCODE_API_KEY": "oc-env"}, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "go-env")
            with patch.dict(quota.os.environ, {**base_env, "OPENCODE_API_KEY": "oc-env"}, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "oc-env")
            with patch.dict(quota.os.environ, base_env, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "stored-key")

            herdroom_key.unlink()
            with patch.dict(quota.os.environ, base_env, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "oc-key")

            opencode_auth.write_text(
                json.dumps(
                    {
                        "opencode": {"type": "api", "key": "oc-key"},
                        "opencode-go": {"type": "api", "key": "oc-go-key"},
                    }
                )
            )
            with patch.dict(quota.os.environ, base_env, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "oc-go-key")

            opencode_auth.unlink()
            with patch.dict(quota.os.environ, base_env, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "pi-key")

            pi_auth.unlink()
            with patch.dict(quota.os.environ, base_env, clear=True):
                self.assertIsNone(quota.opencode_go_api_key())

    def test_opencode_go_reads_opencode_db_and_console_credentials(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root) / "home"
            xdg_config = Path(root) / "xdg-config"
            xdg_data = Path(root) / "xdg-data"
            env = {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(xdg_config),
                "XDG_DATA_HOME": str(xdg_data),
            }
            future_ms = int((time.time() + 3600) * 1000)
            past_ms = int((time.time() - 3600) * 1000)

            db_path = xdg_data / "opencode" / "opencode.db"
            db_path.parent.mkdir(parents=True)
            conn = sqlite3.connect(db_path)
            try:
                conn.execute(
                    """
                    CREATE TABLE credential (
                        id TEXT PRIMARY KEY,
                        integration_id TEXT NOT NULL,
                        value TEXT NOT NULL,
                        active INTEGER NOT NULL,
                        time_updated INTEGER NOT NULL
                    )
                    """
                )
                conn.execute(
                    "INSERT INTO credential VALUES (?, ?, ?, ?, ?)",
                    ("c1", "opencode", json.dumps({"type": "oauth", "access": "inactive-tok", "expires": future_ms}), 0, 200),
                )
                conn.execute(
                    "INSERT INTO credential VALUES (?, ?, ?, ?, ?)",
                    ("c2", "opencode", json.dumps({"type": "oauth", "access": "db-old-tok", "expires": future_ms}), 1, 100),
                )
                conn.execute(
                    "INSERT INTO credential VALUES (?, ?, ?, ?, ?)",
                    ("c3", "opencode", json.dumps({"type": "oauth", "access": "db-new-tok", "expires": future_ms}), 1, 150),
                )
                conn.commit()
            finally:
                conn.close()

            console_cred = xdg_data / "opencode-console" / "credential.json"
            console_cred.parent.mkdir(parents=True)
            console_cred.write_text(
                json.dumps({"type": "oauth", "access": "console-tok", "expires": future_ms})
            )

            with patch.dict(quota.os.environ, env, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "db-new-tok")

            # opencode-go takes precedence over opencode in opencode.db.
            conn = sqlite3.connect(db_path)
            try:
                conn.execute(
                    "INSERT INTO credential VALUES (?, ?, ?, ?, ?)",
                    ("c4", "opencode-go", json.dumps({"type": "api", "key": "db-go-key"}), 1, 50),
                )
                conn.commit()
            finally:
                conn.close()
            with patch.dict(quota.os.environ, env, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "db-go-key")

            # Expired db token falls through to a fresh console token.
            conn = sqlite3.connect(db_path)
            try:
                conn.execute("DELETE FROM credential")
                conn.execute(
                    "INSERT INTO credential VALUES (?, ?, ?, ?, ?)",
                    ("c5", "opencode", json.dumps({"type": "oauth", "access": "db-expired", "expires": past_ms}), 1, 100),
                )
                conn.commit()
            finally:
                conn.close()
            with patch.dict(quota.os.environ, env, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "console-tok")

            # When all tokens are expired, still return the first expired token so 401 surfaces.
            console_cred.unlink()
            with patch.dict(quota.os.environ, env, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "db-expired")

            # Corrupt opencode.db falls through to console key credential.
            db_path.write_bytes(b"not a sqlite database")
            console_cred.write_text(json.dumps({"type": "key", "key": "console-api-key"}))
            with patch.dict(quota.os.environ, env, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "console-api-key")

    def test_opencode_go_skips_non_utf8_key_files(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root) / "home"
            xdg_config = Path(root) / "xdg-config"
            xdg_data = Path(root) / "xdg-data"

            herdroom_key = xdg_config / "herdroom" / "opencode-go.key"
            herdroom_key.parent.mkdir(parents=True)
            herdroom_key.write_bytes(b"\xff")

            opencode_auth = xdg_data / "opencode" / "auth.json"
            opencode_auth.parent.mkdir(parents=True)
            opencode_auth.write_bytes(b"\xff")

            pi_auth = home / ".pi" / "agent" / "auth.json"
            pi_auth.parent.mkdir(parents=True)
            pi_auth.write_text(json.dumps({"opencode-go": {"type": "api_key", "key": "pi-key"}}))

            env = {
                "HOME": str(home),
                "XDG_CONFIG_HOME": str(xdg_config),
                "XDG_DATA_HOME": str(xdg_data),
            }
            with patch.dict(quota.os.environ, env, clear=True):
                self.assertEqual(quota.opencode_go_api_key(), "pi-key")

    def test_query_opencode_go_quota_reads_http_and_reports_errors(self):
        class FakeResponse:
            def __init__(self, body: str):
                self._body = body.encode("utf-8")

            def read(self):
                return self._body

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        body = json.dumps(
            {"usage": {"rolling": {"status": "ok", "percent": 25, "resetsAt": "2026-12-16T22:00:00Z"}}}
        )
        seen = {}

        def fake_urlopen(req, timeout=0):
            seen["url"] = req.full_url
            seen["auth"] = req.get_header("Authorization")
            seen["timeout"] = timeout
            return FakeResponse(body)

        with patch.object(quota.urllib.request, "urlopen", side_effect=fake_urlopen):
            rows = quota.query_opencode_go_quota("secret-key")
        self.assertEqual(seen["url"], quota.OPENCODE_GO_USAGE_URL)
        self.assertEqual(seen["auth"], "Bearer secret-key")
        self.assertEqual(rows[0].remaining, 0.75)

        http_err = quota.urllib.error.HTTPError(
            quota.OPENCODE_GO_USAGE_URL,
            403,
            "Forbidden",
            {},
            io.BytesIO(b'{"type":"error","error":{"message":"OpenCode Go subscription required."}}'),
        )
        with patch.object(quota.urllib.request, "urlopen", side_effect=http_err):
            with self.assertRaisesRegex(quota.QuotaError, "HTTP 403: OpenCode Go subscription required."):
                quota.query_opencode_go_quota("secret-key")

        with patch.object(quota.urllib.request, "urlopen", side_effect=quota.urllib.error.URLError("dns failed")):
            with self.assertRaisesRegex(quota.QuotaError, "dns failed"):
                quota.query_opencode_go_quota("secret-key")

        long_html = "<html>\n  <body>" + ("x" * 250) + "</body>\n</html>"
        compact = quota.opencode_go_error_message(long_html)
        self.assertNotIn("\n", compact)
        self.assertEqual(len(compact), 200)
        self.assertTrue(compact.endswith("…"))

    def test_query_opencode_go_quota_reports_http_client_errors(self):
        with patch.object(
            quota.urllib.request, "urlopen", side_effect=http.client.IncompleteRead(b"partial")
        ):
            with self.assertRaisesRegex(quota.QuotaError, "IncompleteRead"):
                quota.query_opencode_go_quota("secret-key")

        class BrokenBody(io.BytesIO):
            def read(self, *args):
                raise http.client.IncompleteRead(b"")

        http_err = quota.urllib.error.HTTPError(
            quota.OPENCODE_GO_USAGE_URL, 403, "Forbidden", {}, BrokenBody()
        )
        with patch.object(quota.urllib.request, "urlopen", side_effect=http_err):
            with self.assertRaisesRegex(quota.QuotaError, r"^HTTP 403$"):
                quota.query_opencode_go_quota("secret-key")

    def test_query_opencode_go_quota_rejects_unencodable_or_multiline_keys(self):
        for bad_key in ("sk-…", "bad\nkey"):
            with self.subTest(bad_key=bad_key), self.assertRaises(quota.QuotaError) as error:
                quota.query_opencode_go_quota(bad_key)
            self.assertNotIn(bad_key, str(error.exception))

    def test_main_queries_opencode_go_when_key_is_present(self):
        row = quota.QuotaRow("opencode-go", "weekly", 0.6, None, "")
        stdout = io.StringIO()
        stderr = io.StringIO()
        with patch.object(quota, "installed_commands", return_value=set()), \
             patch.object(quota, "opencode_go_api_key", return_value="secret"), \
             patch.object(quota, "query_opencode_go_quota", return_value=[row]) as query_go, \
             patch.object(quota.sys, "stdout", stdout), \
             patch.object(quota.sys, "stderr", stderr):
            self.assertEqual(quota.main(), 0)
        query_go.assert_called_once_with("secret")
        self.assertEqual(json.loads(stdout.getvalue())[0]["agent"], "opencode-go")
        self.assertEqual(stderr.getvalue(), "")

    def test_tmux_query_kills_the_session_when_grok_never_becomes_ready(self):
        calls = []

        def fake_tmux(args, timeout):
            calls.append(args)
            if args[0] == "capture-pane":
                return "still starting\n"
            return ""

        stderr = io.StringIO()
        with patch.object(quota, "run_tmux", side_effect=fake_tmux), \
             patch.object(quota, "grok_working_dir", return_value=Path("/trusted/work")), \
             patch.object(quota.time, "monotonic", side_effect=[0, 1000]), \
             patch.object(quota.time, "sleep"), \
             patch.object(quota.tempfile, "mkdtemp", return_value="/tmp/quotai-grok-test"), \
             patch.object(quota.shutil, "which", return_value="/usr/bin/grok"), \
             patch.object(quota.shutil, "rmtree"), \
             patch.object(quota.subprocess, "run") as run, \
             patch.object(quota.sys, "stderr", stderr):
            with self.assertRaisesRegex(quota.QuotaError, "grok did not become ready"):
                quota.query_grok_quota_via_tmux()
        self.assertIn("still starting", stderr.getvalue())
        self.assertTrue(any(args[0] == "new-session" for args in calls))
        commands = [call.args[0] for call in run.call_args_list]
        self.assertIn(["tmux", "kill-session", "-t", "quotai-usage-test"], commands)

    def test_tmux_query_aborts_immediately_on_grok_trust_prompt(self):
        prompt = "Do you trust the contents of this directory?\n/usr/local/bin\n❯\n"
        stderr = io.StringIO()
        with patch.object(quota, "run_tmux", side_effect=["", prompt]), \
             patch.object(quota, "grok_working_dir", return_value=Path("/usr/local/bin")), \
             patch.object(quota.time, "monotonic", return_value=0), \
             patch.object(quota.time, "sleep") as sleep, \
             patch.object(quota.tempfile, "mkdtemp", return_value="/tmp/quotai-grok-test"), \
             patch.object(quota.shutil, "which", return_value="/usr/bin/grok"), \
             patch.object(quota.shutil, "rmtree"), \
             patch.object(quota.subprocess, "run") as run, \
             patch.object(quota.sys, "stderr", stderr):
            with self.assertRaisesRegex(quota.QuotaError, r"grok requires trusting /usr/local/bin"):
                quota.query_grok_quota_via_tmux()
        sleep.assert_not_called()
        self.assertIn("Do you trust the contents of this directory?", stderr.getvalue())
        commands = [call.args[0] for call in run.call_args_list]
        self.assertIn(["tmux", "kill-session", "-t", "quotai-usage-test"], commands)

    def test_tmux_query_reports_grok_trust_prompt_when_modal_fails(self):
        prompt = "Do you trust the contents of this directory?\n/usr/local/bin\n❯\n"
        stderr = io.StringIO()
        with patch.object(quota, "run_tmux", side_effect=["", "❯", "", "", prompt]), \
             patch.object(quota, "grok_working_dir", return_value=Path("/usr/local/bin")), \
             patch.object(quota.time, "monotonic", return_value=0), \
             patch.object(quota.time, "sleep") as sleep, \
             patch.object(quota.tempfile, "mkdtemp", return_value="/tmp/quotai-grok-test"), \
             patch.object(quota.shutil, "which", return_value="/usr/bin/grok"), \
             patch.object(quota.shutil, "rmtree"), \
             patch.object(quota.subprocess, "run") as run, \
             patch.object(quota.sys, "stderr", stderr):
            with self.assertRaisesRegex(quota.QuotaError, r"grok requires trusting /usr/local/bin"):
                quota.query_grok_quota_via_tmux()
        sleep.assert_not_called()
        self.assertIn("Do you trust the contents of this directory?", stderr.getvalue())
        commands = [call.args[0] for call in run.call_args_list]
        self.assertIn(["tmux", "kill-session", "-t", "quotai-usage-test"], commands)

    def test_grok_working_dir_skips_an_overlong_trusted_path(self):
        with tempfile.TemporaryDirectory() as root:
            base = Path(root).resolve()
            entries = [(base / ("x" * 5000), True), (base, True)]
            with patch.object(quota, "grok_trusted_folder_entries", return_value=entries), \
                 patch.object(quota.Path, "cwd", return_value=base.parent), \
                 patch.object(quota.Path, "home", return_value=base / "home"):
                self.assertEqual(quota.grok_working_dir(), base)

    def test_grok_working_dir_prefers_trusted_folders(self):
        with tempfile.TemporaryDirectory() as root:
            base = Path(root).resolve()
            grok_home = base / "grok-home"
            grok_home.mkdir()
            home_dir = base / "home"
            home_child = home_dir / "project"
            trusted_root = base / "trusted"
            trusted_child = trusted_root / "project"
            untrusted_child = trusted_root / "untrusted-sub"
            other_dir = base / "elsewhere"
            missing_dir = base / "missing"
            for directory in (home_child, trusted_child, untrusted_child, other_dir):
                directory.mkdir(parents=True)
            # Folder trust covers subdirectories only inside the same repository.
            (trusted_root / ".git").mkdir()

            (grok_home / "trusted_folders.toml").write_text(
                '[folders."/bad\\u0000path"]\n'
                "trusted = true\n\n"
                f'[folders."{missing_dir}"]\n'
                "trusted = true\n\n"
                f'[folders."{trusted_root}"]\n'
                "trusted = true\n\n"
                f'[folders."{untrusted_child}"]\n'
                "trusted = false\n",
                encoding="utf-8",
            )

            with patch.dict(quota.os.environ, {"GROK_HOME": str(grok_home)}), \
                 patch.object(quota.Path, "home", return_value=home_dir):
                with patch.object(quota.Path, "cwd", return_value=trusted_child):
                    self.assertEqual(quota.grok_working_dir(), trusted_child)
                with patch.object(quota.Path, "cwd", return_value=other_dir):
                    self.assertEqual(quota.grok_working_dir(), trusted_root)
                with patch.object(quota.Path, "cwd", return_value=untrusted_child):
                    self.assertEqual(quota.grok_working_dir(), trusted_root)

            (grok_home / "trusted_folders.toml").unlink()
            with patch.dict(quota.os.environ, {"GROK_HOME": str(grok_home)}), \
                 patch.object(quota.Path, "home", return_value=home_dir), \
                 patch.object(quota.Path, "cwd", return_value=other_dir):
                self.assertEqual(quota.grok_working_dir(), home_dir)
            with patch.dict(quota.os.environ, {"GROK_HOME": str(grok_home)}), \
                 patch.object(quota.Path, "home", return_value=home_dir), \
                 patch.object(quota.Path, "cwd", return_value=home_child):
                self.assertEqual(quota.grok_working_dir(), home_dir)
            with patch.dict(quota.os.environ, {"GROK_HOME": str(grok_home)}), \
                 patch.object(quota.Path, "home", return_value=home_dir), \
                 patch.object(quota.Path, "cwd", side_effect=FileNotFoundError):
                self.assertEqual(quota.grok_working_dir(), home_dir)

            # Empty keys are ignored; later duplicate entries override earlier ones;
            # an explicitly untrusted home is not treated as implicitly trusted.
            (grok_home / "trusted_folders.toml").write_text(
                "[folders.'']\n"
                "trusted = true\n\n"
                '[folders.""]\n'
                "trusted = true\n\n"
                f"[folders.'{trusted_root}']\n"
                "trusted = true\n\n"
                f'[folders."{trusted_root}"]\n'
                "trusted = false\n\n"
                f'[folders."{home_dir}"]\n'
                "trusted = false\n",
                encoding="utf-8",
            )
            with patch.dict(quota.os.environ, {"GROK_HOME": str(grok_home)}), \
                 patch.object(quota.Path, "home", return_value=home_dir), \
                 patch.object(quota.Path, "cwd", return_value=other_dir):
                self.assertEqual(quota.grok_working_dir(), other_dir)

            # Without HOME or GROK_HOME, grok_working_dir falls back cleanly.
            with patch.dict(quota.os.environ, {}, clear=True), \
                 patch.object(quota.Path, "home", side_effect=RuntimeError("no home")), \
                 patch.object(quota.Path, "cwd", return_value=other_dir):
                self.assertEqual(quota.grok_working_dir(), other_dir)

    def test_parse_grok_trusted_folders_handles_comments_and_hashes(self):
        parsed = quota.parse_grok_trusted_folders(
            '[folders."/tmp/dir#1"] # inline comment\n'
            "trusted = true # trailing comment\n"
            "[folders.'/tmp/dir#2'] # single-quoted\n"
            "trusted = false\n"
            "[folders.'/a'.'/b']\n"
            "trusted = true\n"
        )
        self.assertEqual(
            parsed,
            [(Path("/tmp/dir#1"), True), (Path("/tmp/dir#2"), False)],
        )

    def test_grok_trusted_folder_covers_only_the_same_repository(self):
        with tempfile.TemporaryDirectory() as root:
            base = Path(root).resolve()
            grok_home = base / "grok-home"
            grok_home.mkdir()
            plain = base / "plain"
            plain_child = plain / "child"
            repo = base / "repo"
            repo_child = repo / "child"
            nested = repo / "nested"
            nested_child = nested / "child"
            worktree = repo / ".git" / "pingpong-worktrees" / "w1"
            worktree_child = worktree / "child"
            bare_repo = base / "bare.git"
            bare_worktree = base / "bare-worktree"
            for directory in (plain_child, repo_child, nested_child, bare_repo / "worktrees" / "bw1", bare_worktree):
                directory.mkdir(parents=True)
            (repo / ".git").mkdir()
            (nested / ".git").mkdir()
            worktree_child.mkdir(parents=True)
            (worktree / ".git").write_text(
                f"gitdir: {repo}/.git/worktrees/w1\n", encoding="utf-8"
            )
            (bare_worktree / ".git").write_text(
                f"gitdir: {bare_repo}/worktrees/bw1\n", encoding="utf-8"
            )
            entries = {plain: True, repo: True, base: True}
            with patch.dict(quota.os.environ, {"GROK_HOME": str(grok_home)}), \
                 patch.object(quota.Path, "home", return_value=base / "home"):
                self.assertTrue(quota.is_grok_trusted_path(plain, entries))
                self.assertFalse(quota.is_grok_trusted_path(plain_child, entries))
                self.assertTrue(quota.is_grok_trusted_path(repo_child, entries))
                self.assertFalse(quota.is_grok_trusted_path(nested_child, entries))
                self.assertTrue(quota.is_grok_trusted_path(worktree_child, entries))
                self.assertEqual(quota.git_workspace_root(bare_worktree), bare_worktree)
                self.assertFalse(quota.is_grok_trusted_path(bare_worktree, entries))

    def test_herdr_query_never_submits_usage_at_a_trust_prompt(self):
        created = '{"result":{"tab":{"tab_id":"t1"},"root_pane":{"pane_id":"p1"}}}'
        prompt = quota.GROK_TRUST_PROMPT + "\n❯ Yes"
        with patch.object(quota, "herdr_server_is_running", return_value=True), \
             patch.object(quota, "grok_working_dir", return_value=Path("/usr/local/bin")), \
             patch.object(quota, "run_herdr", side_effect=[created, "", prompt]) as run, \
             patch.object(quota.subprocess, "run"), \
             patch.object(quota.sys, "stderr", io.StringIO()):
            with self.assertRaisesRegex(quota.QuotaError, "grok requires trusting"):
                quota.query_grok_quota_via_herdr()
        self.assertEqual(run.call_args.args[0][:2], ["pane", "read"])

    def test_herdr_query_reports_grok_trust_prompt_when_modal_fails(self):
        prompt = "Do you trust the contents of this directory?\n/usr/local/bin\n❯\n"
        stderr = io.StringIO()
        herdr_calls = []

        def fake_herdr(args, timeout, session="", *, shell_ready_timeout=0):
            herdr_calls.append(args)
            if args[:2] == ["tab", "create"]:
                return '{"result":{"tab":{"tab_id":"w1:t9"},"root_pane":{"pane_id":"w1:p9"}}}'
            if args[:2] == ["pane", "read"]:
                return "❯"
            return ""

        def fake_command(argv, timeout):
            if "wait-output" in argv:
                return quota.subprocess.CompletedProcess(argv, 1, "", "timeout")
            if "read" in argv:
                return quota.subprocess.CompletedProcess(argv, 0, prompt, "")
            return quota.subprocess.CompletedProcess(argv, 0, "", "")

        with patch.object(quota, "herdr_server_is_running", return_value=True), \
             patch.object(quota, "grok_working_dir", return_value=Path("/usr/local/bin")), \
             patch.object(quota.tempfile, "mkdtemp", return_value="/tmp/quotai-grok-test"), \
             patch.object(quota, "run_herdr", side_effect=fake_herdr), \
             patch.object(quota, "run_command", side_effect=fake_command), \
             patch.object(quota.subprocess, "run"), \
             patch.object(quota.shutil, "rmtree"), \
             patch.object(quota.sys, "stderr", stderr):
            with self.assertRaisesRegex(quota.QuotaError, r"grok requires trusting /usr/local/bin"):
                quota.query_grok_quota_via_herdr()
        self.assertIn("Do you trust the contents of this directory?", stderr.getvalue())
        self.assertIn(
            ["tab", "create", "--no-focus", "--cwd", "/usr/local/bin", "--label", "quotai-usage"],
            herdr_calls,
        )


if __name__ == "__main__":
    unittest.main()
