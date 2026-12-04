"""验证不同客户端的真实协议边界与回执兼容性。"""
import json
import os
import sqlite3
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from manyagent_observer import Journal, dsh_metadata, observed_execute


def event_rows(journal):
    return [json.loads(line) for line in journal.path.read_text(encoding="utf8").splitlines()]


try:
    import compression.zstd  # noqa: F401
    ZSTD = True
except ImportError:
    try:
        import zstandard  # noqa: F401
        ZSTD = True
    except ImportError:
        ZSTD = False


def dsh_request(model, effort=None):
    config = dict(provider="test", model=model)
    if effort is not None:
        config["reasoningEffort"] = effort
    return {"type": "request/header", "data": {"reason": "initial", "header": {"config": config}}}


def dsh_message(model, kind="model"):
    return {"type": "assistant/message",
            "data": {"message": {"source": {"kind": kind, "provider": "test", "model": model}}}}


def zstd_frames(lines):
    try:
        from compression.zstd import compress
    except ImportError:
        from zstandard import ZstdCompressor
        compress = ZstdCompressor().compress
    return b"".join(compress((line + "\n").encode("utf8")) for line in lines)


def write_dsh(root, session, events, version=4, compressed=False, folder=None, seeded=False):
    folder = Path(root) / "workspace" / (folder or session)
    folder.mkdir(parents=True, exist_ok=True)
    bare = session[8:] if session.startswith("session-") else session
    header = {"type": "session", "version": version, "isSeeded": seeded,
              "id": session if version == 4 else bare}
    lines = [json.dumps(header)] + [json.dumps(event, ensure_ascii=False) for event in events]
    path = folder / (f"session.v{version}.jsonl" + (".zstd" if compressed else ""))
    if compressed:
        path.write_bytes(zstd_frames(lines))
    else:
        path.write_text("\n".join(lines) + "\n", encoding="utf8")
    return path


class ModelCaptureTests(unittest.TestCase):
    def test_claude_ignores_children_and_preserves_final_json(self):
        with tempfile.TemporaryDirectory() as directory:
            job = Path(directory) / "job"
            job.mkdir()
            frames = [
                {"type": "system", "subtype": "init", "model": "model-a"},
                {"type": "assistant", "parent_tool_use_id": "child", "message": {"model": "child-model"}},
                {"type": "assistant", "message": {"model": "model-b"}},
                {"type": "assistant", "message": {"model": "<synthetic>"}},
                {"type": "result", "subtype": "success", "result": "多行\u2028\u2029\nmodel: bogus"},
            ]
            def execute(cmd, body, workspace, env, tmp, timeout, cancel):
                self.assertIn("stream-json", cmd)
                output = "\n".join(json.dumps(f, ensure_ascii=False) for f in frames)
                (tmp / "stdout").write_text(output, encoding="utf8")
                return 0, output, ""
            with patch.dict(os.environ, MANYAGENT_HOME=directory):
                _, result, _ = observed_execute(execute, "claude", ["claude", "--output-format", "json"],
                                                "", job, {}, job, 5, job / "cancel")
            self.assertEqual(json.loads(result), frames[-1])
            self.assertEqual([json.loads(s)["model"] for s in (job / "events.jsonl").read_text(encoding="utf8").splitlines()],
                             ["model-a", "model-b"])

    def test_codex_requires_header(self):
        with tempfile.TemporaryDirectory() as directory:
            journal = Journal(Path(directory), "codex")
            for line in ("model: bogus", "OpenAI Codex v1.0", "--------", "model: actual", "user", "model: bogus"):
                journal.consume(line)
            self.assertEqual(journal.model, "actual")

    def test_dsh_preserves_final_text(self):
        with tempfile.TemporaryDirectory() as directory:
            job = Path(directory)
            body = "原始回执\u2028\u2029\nmodel: bogus\n第二行"
            def execute(cmd, *args):
                self.assertEqual(cmd, ["dsh", "headless", "--patch", "routing.yml", "--json", "-"])
                return 0, json.dumps(dict(type="final", text=body), ensure_ascii=False), ""
            with patch.dict(os.environ, MANYAGENT_HOME=directory):
                _, result, _ = observed_execute(execute, "deepseek", ["dsh", "headless", "--patch", "routing.yml", "-"],
                                                "", job, {}, job, 5, job / "cancel")
            self.assertEqual(result, body)
            self.assertFalse((job / "events.jsonl").exists())

    def test_pasted_codex_banner_and_long_model(self):
        with tempfile.TemporaryDirectory() as directory:
            journal = Journal(Path(directory), "codex")
            for line in ("user", "OpenAI Codex v2", "model: pasted_model"):
                journal.consume(line)
            self.assertEqual(journal.model, "")
            long_name = "provider/" + "long" * 128
            journal = Journal(Path(directory), "claude")
            journal.consume(json.dumps({"type": "system", "subtype": "init", "model": long_name}))
            self.assertEqual(journal.model, long_name)
    def test_claude_effort_keeps_long_model_and_ignores_later_same_model(self):
        with tempfile.TemporaryDirectory() as directory:
            job = Path(directory)
            long_name = "provider/" + "long" * 128
            journal = Journal(job, "claude")
            journal.consume(json.dumps({"type": "system", "subtype": "init", "model": long_name, "effort": "high"}))
            journal.consume(json.dumps({"type": "assistant", "message": {"model": long_name}}))
            rows = event_rows(journal)
            self.assertEqual(len(rows), 1)
            self.assertEqual((rows[0]["model"], rows[0]["effort"]), (long_name, "high"))

    def test_codex_header_reads_reasoning_effort_before_pasted_banner(self):
        with tempfile.TemporaryDirectory() as directory:
            journal = Journal(Path(directory), "codex")
            for line in ("OpenAI Codex v2", "--------", "model: actual", "reasoning effort: xhigh",
                         "session id: hidden", "user", "model: bogus", "reasoning effort: low"):
                journal.consume(line)
            rows = event_rows(journal)
            self.assertEqual(rows[-1]["model"], "actual")
            self.assertEqual(rows[-1]["effort"], "xhigh")
            journal.consume("OpenAI Codex v3")
            self.assertEqual(len(event_rows(journal)), len(rows))

    def test_agy_init_effort_and_unknown_when_absent(self):
        with tempfile.TemporaryDirectory() as directory:
            journal = Journal(Path(directory), "agy")
            journal.consume(json.dumps({"event": "init", "conversation_id": "",
                                        "init": {"model": "gemini-4-neon", "effort": "high"}}))
            rows = event_rows(journal)
            self.assertEqual((rows[-1]["model"], rows[-1]["effort"]), ("gemini-4-neon", "high"))
            legacy = Journal(Path(directory) / "legacy", "agy")
            legacy.path.parent.mkdir()
            legacy.consume(json.dumps({"event": "init", "conversation_id": "",
                                       "init": {"model": "gemini-4-neon"}}))
            self.assertNotIn("effort", event_rows(legacy)[-1])

    def test_dsh_live_effort_survives_partial_log(self):
        with tempfile.TemporaryDirectory() as directory:
            journal = Journal(Path(directory), "deepseek")
            journal.session = "session-" + str(uuid.uuid4())
            with patch("manyagent_observer.dsh_metadata", side_effect=[EOFError(), ("worker-model", "high")]):
                journal.poll_dsh()
                journal.next_metadata_check = 0
                journal.poll_dsh()
            self.assertEqual((journal.model, journal.effort), ("worker-model", "high"))

    def test_dsh_request_header_effort_not_title_request(self):
        session = "session-" + str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory) / "workspace" / session
            folder.mkdir(parents=True)
            lines = [
                {"id": session},
                {"type": "assistant/message", "data": {"message": {"source": {"model": "deepseek-v4.1-flash"}}}},
                {"type": "request/header", "data": {"header": {"config": {"reasoningEffort": "high"}}}},
                {"type": "session/title-llm-request", "data": {"reasoningEffort": "off"}},
            ]
            (folder / "session.v4.jsonl").write_text(
                "\n".join(json.dumps(line) for line in lines) + "\n", encoding="utf8")
            self.assertEqual(dsh_metadata(session, Path(directory)), ("deepseek-v4.1-flash", "high"))
            self.assertEqual(dsh_metadata("session-not-a-uuid", Path(directory)), ("", ""))

    def test_dsh_header_pair_is_used_before_first_assistant(self):
        session = "session-" + str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as directory:
            # 首个 assistant 尚未落盘时，请求头里的模型不能丢。
            write_dsh(directory, session, [dsh_request("model-a", "high")])
            self.assertEqual(dsh_metadata(session, Path(directory)), ("model-a", "high"))
            write_dsh(directory, session, [dsh_request("model-a", "high"), dsh_message("model-a")])
            self.assertEqual(dsh_metadata(session, Path(directory)), ("model-a", "high"))

    def test_dsh_model_switch_replaces_pair_without_mixing(self):
        session = "session-" + str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as directory:
            events = [dsh_request("model-a", "high"), dsh_message("model-a"),
                      dsh_request("model-b", "low"), dsh_message("model-b")]
            write_dsh(directory, session, events)
            self.assertEqual(dsh_metadata(session, Path(directory)), ("model-b", "low"))
            # 新请求头还没等到 assistant 时也按新模型+新强度上报。
            write_dsh(directory, session, events + [dsh_request("model-c", "xhigh")])
            self.assertEqual(dsh_metadata(session, Path(directory)), ("model-c", "xhigh"))
            # 新模型没有强度时不能沿用上一个模型的值。
            write_dsh(directory, session, events + [dsh_request("model-c")])
            self.assertEqual(dsh_metadata(session, Path(directory)), ("model-c", ""))

    def test_dsh_inherited_history_is_not_this_run(self):
        session = "session-" + str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as directory:
            inherited = [dsh_request("old-model", "low"), dsh_message("old-model"),
                         {"type": "session/end-seed", "data": {"inherited": True}}]
            write_dsh(directory, session, inherited)
            self.assertEqual(dsh_metadata(session, Path(directory)), ("", ""))
            write_dsh(directory, session, inherited + [dsh_request("new-model", "high"), dsh_message("new-model")])
            self.assertEqual(dsh_metadata(session, Path(directory)), ("new-model", "high"))

    def test_dsh_seeded_header_waits_for_boundary(self):
        session = "session-" + str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as directory:
            inherited = [dsh_request("old-model", "low"), dsh_message("old-model")]
            # 种子段还没写完结束标记时，整段继承历史都不能当作本次运行。
            write_dsh(directory, session, inherited, seeded=True)
            self.assertEqual(dsh_metadata(session, Path(directory)), ("", ""))
            write_dsh(directory, session, inherited + [
                {"type": "session/end-seed", "data": {"inherited": True}},
                dsh_request("new-model", "high"),
            ], seeded=True)
            self.assertEqual(dsh_metadata(session, Path(directory)), ("new-model", "high"))

    def test_dsh_reads_v3_and_partial_plain_logs(self):
        session = "session-" + str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as directory:
            # v3 目录和 header 使用裸 UUID，事件字段与 v4 相同。
            write_dsh(directory, session, [dsh_request("legacy-model", "medium")], version=3,
                      folder=session[8:])
            self.assertEqual(dsh_metadata(session, Path(directory)), ("legacy-model", "medium"))
        with tempfile.TemporaryDirectory() as directory:
            path = write_dsh(directory, session, [dsh_request("model-a", "high")])
            with path.open("a", encoding="utf8") as stream:
                stream.write('{"type":"assistant/message"')  # 写到一半的末行
            self.assertEqual(dsh_metadata(session, Path(directory)), ("model-a", "high"))

    @unittest.skipUnless(ZSTD, "需要 zstandard 才能还原压缩会话")
    def test_dsh_torn_zstd_tail_keeps_complete_frames(self):
        session = "session-" + str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as directory:
            path = write_dsh(directory, session, [
                dsh_request("model-a", "high"), dsh_message("model-a"),
                dsh_request("model-b", "low"), dsh_message("model-b"),
                {"type": "tool/call", "data": {"arguments": "x" * 800}},
            ], compressed=True)
            raw = path.read_bytes()
            path.write_bytes(raw[:-40])  # 最后一帧未写完
            self.assertEqual(dsh_metadata(session, Path(directory)), ("model-b", "low"))

    def test_dsh_switched_model_late_effort_is_recorded(self):
        with tempfile.TemporaryDirectory() as directory:
            journal = Journal(Path(directory), "deepseek")
            journal.report("model-a", "high")
            journal.report("model-b")
            journal.report("model-b", "high")
            self.assertEqual([(r["model"], r.get("effort")) for r in event_rows(journal)],
                             [("model-a", "high"), ("model-b", None), ("model-b", "high")])

    def test_dsh_poll_keeps_watching_after_first_pair(self):
        session = "session-" + str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as directory:
            journal = Journal(Path(directory), "deepseek")
            journal.session = session
            with patch("manyagent_observer.dsh_metadata", side_effect=[("model-a", "high"), ("model-b", "low")]):
                journal.poll_dsh()
                journal.next_metadata_check = 0
                journal.poll_dsh()
            self.assertEqual((journal.model, journal.effort), ("model-b", "low"))
            rows = event_rows(journal)
            self.assertEqual([(row.get("model"), row.get("effort")) for row in rows],
                             [("model-a", "high"), ("model-b", "low")])

    def test_tool_progress_and_confirmation_error(self):
        with tempfile.TemporaryDirectory() as directory:
            job = Path(directory)
            journal = Journal(job, "claude")
            journal.consume(json.dumps({"type":"assistant","message":{"content":[{"type":"tool_use","id":"p1","name":"TodoWrite","input":{"todos":[{"status":"completed"},{"status":"in_progress","activeForm":"验收"}]}}]}}))
            journal.consume(json.dumps({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"p1"}]}}))
            events = [json.loads(line) for line in journal.path.read_text(encoding="utf8").splitlines()]
            self.assertEqual((events[1]["done"],events[1]["total"],events[-1]["state"]),(1,2,"DONE"))
            agy = Journal(job,"agy")
            agy.consume(json.dumps({"event":"step_update","step_update":{"tool_name":"run_command","state":"ERROR","tool_info":{"error":{"message":"user denied permission to run command"}}}}))
            self.assertIn("非交互",agy.denial)


def varint(value):
    out = bytearray()
    while value >= 128:
        out.append((value & 127) | 128)
        value >>= 7
    out.append(value)
    return bytes(out)


def field(number, value):
    return varint(number << 3 | 2) + varint(len(value)) + value


class GenerationMetadataTests(unittest.TestCase):
    def test_agy_metadata_reads_model_and_known_display_effort(self):
        with tempfile.TemporaryDirectory() as directory:
            conversation = str(uuid.uuid4())
            message = field(19, b"gemini-4-neon") + field(21, "Gemini 4 Neon (High)".encode())
            record = field(1, message)
            db = sqlite3.connect(Path(directory) / (conversation + ".db"))
            try:
                db.execute("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)")
                db.execute("INSERT INTO gen_metadata (idx, data) VALUES (1, ?)", (record,))
                db.commit()
            finally:
                db.close()
            from agy_generation import generation_metadata
            self.assertEqual(generation_metadata(conversation, Path(directory)), ("gemini-4-neon", "high"))

    def test_agy_metadata_does_not_turn_variant_parentheses_into_effort(self):
        with tempfile.TemporaryDirectory() as directory:
            conversation = str(uuid.uuid4())
            message = field(19, b"gemini-4-neon") + field(21, "Gemini 4 Neon (Preview)".encode())
            record = field(1, message)
            db = sqlite3.connect(Path(directory) / (conversation + ".db"))
            try:
                db.execute("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)")
                db.execute("INSERT INTO gen_metadata (idx, data) VALUES (1, ?)", (record,))
                db.commit()
            finally:
                db.close()
            from agy_generation import generation_metadata
            self.assertEqual(generation_metadata(conversation, Path(directory)), ("gemini-4-neon", ""))


class PackagingTests(unittest.TestCase):
    def test_packaged_observer_matches_integration(self):
        root = Path(__file__).resolve().parents[1]
        packaged = root / "skills/local-agent-dispatch/scripts"
        for name in ("manyagent_observer.py", "agy_generation.py"):
            self.assertEqual((packaged / name).read_bytes(), Path(__file__).with_name(name).read_bytes(), name)
