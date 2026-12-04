"""覆盖无人值守的启动参数，以及决策回执与成功交付的边界。"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/local-agent-dispatch/scripts"))
import clients
import dispatch


class DispatchTests(unittest.TestCase):
    def test_deepseek_uses_explicit_bin_override(self):
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / "dsh.cmd"
            binary.write_text("", encoding="utf-8")
            with patch.dict(clients.os.environ, {
                    "TEAM_DSH_BIN": str(binary), "TEAM_DEEPSEEK_BIN": ""}):
                self.assertEqual(clients.entry("deepseek"), [str(binary)])

    def test_missing_deepseek_reports_portable_configuration(self):
        with patch.dict(clients.os.environ, {
                "TEAM_DSH_BIN": "", "TEAM_DEEPSEEK_BIN": ""}), patch.object(
                clients.shutil, "which", return_value=None), patch.object(
                clients, "find_windows_dsh", return_value=None):
            with self.assertRaisesRegex(ValueError, "PATH 或设置 TEAM_DSH_BIN"):
                clients.entry("deepseek")

    def test_deepseek_falls_back_to_windows_registry_lookup(self):
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / "dsh.cmd"
            binary.write_text("", encoding="utf-8")
            with patch.dict(clients.os.environ, {
                    "TEAM_DSH_BIN": "", "TEAM_DEEPSEEK_BIN": ""}), patch.object(
                    clients.shutil, "which", return_value=None), patch.object(
                    clients, "find_windows_dsh", return_value=binary):
                self.assertEqual(clients.entry("deepseek"), [str(binary)])

    def test_origin_precedence(self):
        with tempfile.TemporaryDirectory() as tmp:
            origin = Path(tmp)
            with patch.dict(dispatch.os.environ, MANYAGENT_ORIGIN_PROJECT=""):
                self.assertEqual(dispatch.resolve_origin(None), Path.cwd())
            with patch.dict(dispatch.os.environ, MANYAGENT_ORIGIN_PROJECT=str(origin)):
                self.assertEqual(dispatch.resolve_origin(None), origin)
                self.assertEqual(dispatch.resolve_origin(origin / "explicit"), origin / "explicit")

    def test_client_permissions(self):
        # 同时核对审批开关和工具范围，避免只读审查因跳过审批而拿到写工具。
        claude_write = ("Read,Glob,Grep,Edit,Write,Bash,PowerShell"
                        if clients.os.name == "nt" else "Read,Glob,Grep,Edit,Write,Bash")
        win_write = "danger-full-access" if clients.os.name == "nt" else "workspace-write"
        cases = {
            "agy": (["--dangerously-skip-permissions"], "--mode", "plan", "accept-edits"),
            "claude": (["--dangerously-skip-permissions"], "--tools", "Read,Glob,Grep", claude_write),
            "deepseek": (["--approval-policy", "never"], "--permission-mode", "read-only", win_write),
            "codex": (["-a", "never", "exec"], "-s", "read-only", win_write),
        }
        with tempfile.TemporaryDirectory() as tmp, patch.object(clients, "dsh_options", return_value=[]):
            for agent, (expected, flag, read, write) in cases.items():
                for edit, scope in ((False, read), (True, write)):
                    self.assert_command(agent, edit, Path(tmp), expected, flag, scope)

    def test_windows_path_restores_powershell_directories_when_stripped(self):
        if clients.os.name != "nt":
            self.skipTest("Windows-only PATH restoration")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ps7 = root / "ProgramFiles/PowerShell/7"
            winps = root / "Windows/System32/WindowsPowerShell/v1.0"
            sys32 = root / "Windows/System32"
            for d in (ps7, winps, sys32):
                d.mkdir(parents=True, exist_ok=True)
            env = {
                "PATH": str(root / "PortableGit/bin"),
                "ProgramFiles": str(root / "ProgramFiles"),
                "SystemRoot": str(root / "Windows"),
            }
            clients.ensure_windows_path(env)
            entries = env["PATH"].split(clients.os.pathsep)
            self.assertEqual(entries[0], str(root / "PortableGit/bin"))
            for expected in (str(ps7), str(winps), str(sys32)):
                self.assertIn(expected, entries)

    def test_windows_binary_fallbacks_find_agy_and_codex(self):
        if clients.os.name != "nt":
            self.skipTest("Windows-only binary discovery")
        with tempfile.TemporaryDirectory() as tmp:
            local = Path(tmp)
            agy_exe = local / "agy/bin/agy.exe"
            agy_exe.parent.mkdir(parents=True)
            agy_exe.write_text("", encoding="utf-8")
            codex_exe = local / "OpenAI/Codex/bin/v2/codex.exe"
            codex_exe.parent.mkdir(parents=True)
            codex_exe.write_text("", encoding="utf-8")
            with patch.dict(clients.os.environ, {
                    "LOCALAPPDATA": str(local), "TEAM_AGY_BIN": "", "TEAM_CODEX_BIN": ""}), \
                    patch.object(clients.shutil, "which", return_value=None):
                self.assertEqual(clients.entry("agy"), [str(agy_exe)])
                self.assertEqual(clients.entry("codex"), [str(codex_exe)])

    def test_claude_windows_sets_git_bash_from_codebuddy_fallback(self):
        if clients.os.name != "nt":
            self.skipTest("Windows-only Git Bash resolution")
        with tempfile.TemporaryDirectory() as tmp:
            fake_bash = Path(tmp) / "bash.exe"
            fake_bash.write_text("", encoding="utf-8")
            env_patch = {
                "CLAUDE_CODE_GIT_BASH_PATH": "",
                "CODEBUDDY_CODE_GIT_BASH_PATH": str(fake_bash),
                "PATH": tmp,
            }
            with patch.dict(clients.os.environ, env_patch, clear=False), \
                    patch.object(clients.shutil, "which", return_value=None), \
                    patch.object(clients, "entry", return_value=["claude"]), \
                    patch("manyagent_observer.observed_execute", return_value=(1, "", "test stop")) as run:
                with self.assertRaisesRegex(ValueError, "test stop"):
                    clients.invoke("claude", "task", 20, Path(tmp), Path(tmp), True, None)
            called_env = run.call_args.args[5]
            self.assertEqual(called_env.get("CLAUDE_CODE_GIT_BASH_PATH"), str(fake_bash))

    def assert_command(self, agent, edit, tmp, expected, flag, scope):
        with self.subTest(agent=agent, edit=edit):
            with patch.object(clients, "entry", return_value=[agent]), patch(
                    "manyagent_observer.observed_execute", return_value=(1, "", "test stop")) as run:
                with self.assertRaisesRegex(ValueError, "test stop"):
                    clients.invoke(agent, "task", 20, tmp, tmp, edit, None)
            cmd = run.call_args.args[2]
            index = cmd.index(expected[0])
            self.assertEqual(cmd[index:index + len(expected)], expected)
            self.assertEqual(cmd[cmd.index(flag) + 1], scope)
            if agent == "agy":
                settings = json.loads(cmd[cmd.index("--settings") + 1])
                self.assertIs(settings["enableTerminalSandbox"], False)
                self.assertNotIn("--sandbox", cmd)
                # 本机 agy --help 核实：--print-timeout 缺省 0 即等待本轮完成。
                self.assertNotIn("--print-timeout", cmd)

    def test_question_and_continuation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "first"
            # 旧记录带着当时的 timeout 落盘；续办不再继承它，也不会按它设墙钟。
            meta = dict(agent="deepseek", coordinator="claude", edit=True, approval="auto", timeout=30,
                        workspace=tmp, origin_project=tmp)
            with patch.object(dispatch, "answer", return_value=dispatch.QUESTION + "\nWhich format?"):
                self.assertEqual(dispatch.execute_job(root, meta, "header\n\noriginal snapshot"), 3)
            self.assertEqual(dispatch.inspect(root)["status"], "needs_input")
            self.assertFalse((root / "result.md").exists())
            # 模拟升级前等待答复的派单。续办时只改新单策略，原始记录保留。
            legacy = dispatch.inspect(root)
            legacy["approval"] = "auto"
            dispatch.write(root / "status.json", json.dumps(legacy))
            decision = Path(tmp) / "decision.md"
            decision.write_text("Use JSON", encoding="utf-8")
            with patch.object(dispatch, "answer", return_value="Done. Any questions?") as child:
                self.assertEqual(dispatch.respond(root, decision), 0)
                with self.assertRaises(FileExistsError):
                    dispatch.respond(root, decision)
                child.assert_called_once()
                agent, brief, timeout, workspace, edit, _ = child.call_args.args
                # 续单没有执行时长上限：旧单的 timeout 不被继承为上限，只作占位参数。
                self.assertIsNone(timeout)
                self.assertEqual((agent, str(workspace), edit), ("deepseek", tmp, True))
                for text in ("original snapshot", "Which format?", "Use JSON"):
                    self.assertIn(text, brief)
            follow = root.with_name("first-reply")
            self.assertEqual(dispatch.inspect(follow)["status"], "returned")
            self.assertEqual(dispatch.inspect(follow)["approval"], "skip")
            self.assertEqual(dispatch.inspect(root)["approval"], "auto")
            self.assertEqual(dispatch.inspect(follow)["coordinator"], "claude")
            self.assertTrue((follow / "result.md").is_file())
            self.assertNotIn("timeout", dispatch.inspect(follow))

    def test_permission_failure_is_not_a_question(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "denied"
            meta = dict(agent="agy", edit=True, approval="auto", timeout=30, workspace=tmp)
            with patch.object(dispatch, "answer", return_value=dispatch.DENIED + "\nBash denied"):
                self.assertEqual(dispatch.execute_job(root, meta, "task"), 1)
            status = dispatch.inspect(root)
            self.assertEqual(status["status"], "failed")
            self.assertIn("Bash denied", status["detail"])
            self.assertFalse((root / "question.md").exists())
            self.assertFalse((root / "result.md").exists())


class JobLifecycleTests(unittest.TestCase):
    def test_wait_for_accepts_a_long_silent_run_and_later_cancel(self):
        proc = Mock()
        proc.poll.side_effect = [None, None, 0]
        with tempfile.TemporaryDirectory() as tmp:
            cancel = Path(tmp) / "cancel"
            # 进程在第三次轮询时才退出。模拟跨过旧的 1200 秒边界，无需真实等待。
            with patch.object(clients.time, "monotonic", side_effect=[0, 3600, 7200]), \
                    patch.object(clients.time, "sleep") as sleep:
                clients.wait_for(proc, cancel)
            self.assertEqual(sleep.call_count, 2)
            proc.poll.side_effect = [None, None]
            with patch.object(clients.time, "sleep", side_effect=lambda _: cancel.touch()):
                with self.assertRaises(clients.JobCancelled):
                    clients.wait_for(proc, cancel)

    def test_legacy_timeout_cli_starts_an_unlimited_job(self):
        with tempfile.TemporaryDirectory() as tmp:
            brief, job = Path(tmp) / "brief.md", Path(tmp) / "job"
            brief.write_text("task", encoding="utf-8")
            argv = ["dispatch.py", "run", "cc", "--workspace", tmp, "--job", str(job),
                    "--brief", str(brief), "--timeout", "1200"]
            with patch.object(sys, "argv", argv), patch.object(dispatch, "answer", return_value="done") as child:
                self.assertEqual(dispatch.main(), 0)
            self.assertIsNone(child.call_args.args[2])
            self.assertNotIn("timeout", dispatch.inspect(job))

    def test_terminal_status_requires_evidence(self):
        # 保留真实的观测和回执解析，只替换子进程的输出与退出码。
        claude_error = json.dumps(dict(type="result", subtype="error_during_execution", result="failed"))
        cases = [
            ("claude", 0, claude_error, "failed"),
            ("claude", 0, '{"type":"user","message":{"content":[]}}', "interrupted"),
            ("claude", 0, '{"type":"result","subtype":"future"}', "interrupted"),
            ("agy", 0, '{"event":"result","result":{"status":"ERROR","error":"failed"}}', "failed"),
            ("agy", 0, '{"event":"init","init":{}}', "interrupted"),
            ("codex", 0, "started, no final file", "interrupted"),
            ("deepseek", 0, '{"type":"tool_result","status":"error"}', "interrupted"),
            ("deepseek", 0, '{"type":"final","text":"done"}', "returned"),
            ("deepseek", 7, "", "failed"),
            ("codex", -15, "", "interrupted"),
        ]
        if clients.os.name == "nt":
            cases.append(("codex", 0xC000013A, "", "interrupted"))  # Windows Ctrl+C。
        for agent, code, stdout, expected in cases:
            with self.subTest(agent=agent, code=code, expected=expected):
                self.assert_terminal_status(agent, code, stdout, expected)

    def assert_terminal_status(self, agent, code, stdout, expected):
        with tempfile.TemporaryDirectory() as tmp:
            job = Path(tmp) / "job"
            meta = dict(agent=agent, workspace=tmp, edit=False)
            with patch.dict(clients.os.environ, MANYAGENT_HOME=tmp), \
                    patch.object(clients, "entry", return_value=[agent]), \
                    patch.object(clients, "dsh_options", return_value=[]), \
                    patch.object(clients, "execute", return_value=(code, stdout, "")):
                dispatch.execute_job(job, meta, "task")
            status = dispatch.inspect(job)
            self.assertEqual(status["status"], expected)
            if expected in ("failed", "interrupted"):
                self.assertTrue(status["detail"])
                self.assertFalse((job / "result.md").exists())

    def test_user_cancel_has_its_own_status(self):
        with tempfile.TemporaryDirectory() as tmp:
            job = Path(tmp) / "job"
            meta = dict(agent="codex", workspace=tmp, edit=False)
            with patch.object(dispatch, "answer", side_effect=clients.JobCancelled()):
                self.assertEqual(dispatch.execute_job(job, meta, "task"), 2)
            self.assertEqual(dispatch.inspect(job)["status"], "cancelled")
