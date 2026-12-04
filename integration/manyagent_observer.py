"""按派单观察客户端协议，保持派工器的最终答复格式。"""
import hashlib
import json
import os
import re
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from agy_generation import generation_metadata


def clean_effort(value):
    """强度只是客户端的短元数据；不接受思考正文、多行文本或任意长字符串。"""
    if isinstance(value, dict):
        value = value.get("level") or value.get("value")
    if not isinstance(value, str):
        return ""
    value = value.strip(" ")
    if not value or len(value) > 32 or not value.isprintable():
        return ""
    return value


def dispatch_brief(agent, prompt):
    if agent != "agy":
        return prompt
    # 同一观测模块也可能接到旧派工器；具体的提问协议由派工器写入简报。
    head, separator, body = prompt.partition("\n\n")
    note = ("这是无人值守的派单。材料足够时直接完成并返回正文；需要查看或编辑文件时，"
            "按授权范围使用文件工具，必要时运行验证。若工具拒绝导致工作无法完成，返回操作和实际错误。")
    return head + "\n" + note + separator + body


def registry():
    if custom := os.environ.get("MANYAGENT_HOME"):
        return Path(custom) / "sources"
    if sys.platform == "win32":
        base = Path(os.environ["APPDATA"])
    elif sys.platform == "darwin":
        base = Path.home() / "Library/Application Support"
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    return base / "ManyAgent" / "sources"


def announce(parent):
    path = str(parent.resolve())
    key = hashlib.sha256(os.path.normcase(path).encode()).hexdigest()[:24]
    directory = registry()
    directory.mkdir(parents=True, exist_ok=True)
    dest = directory / (key + ".json")
    if dest.exists():
        return
    name = parent.parent.name if parent.name == "jobs" else parent.name
    part = directory / (uuid.uuid4().hex + ".tmp")
    part.write_text(json.dumps(dict(name=name, path=path), ensure_ascii=False), encoding="utf-8")
    os.replace(part, dest)


def tool_step(event):
    step = event.get("step_update", {})
    if not step.get("tool_name"):
        return None
    info = step.get("tool_info") or {}
    # 只采集公开工具交互，忽略模型思考、文本增量和初始化时列出的可用工具。
    fields = {k: v for k, v in info.items() if k != "name"}
    if "tool_result" in step:
        fields["tool_result"] = step["tool_result"]
    return dict(label=step["tool_name"], state=step.get("state", ""), call=str(step.get("step_index", "")), data=json.dumps(fields, ensure_ascii=False, indent=2) if fields else "")


# v4 会话 ID 带 session- 前缀；未迁移的 v3 日志用裸 UUID，目录也随 ID 命名。
DSH_SESSION = re.compile(r"(?:session-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
DSH_LOG = re.compile(r"session\.v([34])\.jsonl(\.zstd)?")


def _dsh_lines(path):
    """逐行读取单次会话。正在追加的压缩尾帧不影响已经交付的完整行。"""
    opener = open
    errors = (OSError, EOFError)
    if path.suffix == ".zstd":
        try:
            from compression.zstd import ZstdError, open as opener
        except ImportError:
            try:
                from zstandard import ZstdError, open as opener
            except ImportError:
                return
        errors += (ZstdError,)
    try:
        with opener(path, "rt", encoding="utf-8-sig", errors="replace") as stream:
            yield from stream
    except errors:
        return


def _same_session(value, session):
    if not isinstance(value, str):
        return False
    return value == session or value.removeprefix("session-") == session.removeprefix("session-")


def _dsh_paths(root, session):
    """优先当前 v4，再读未迁移的 v3；同一代优先压缩文件。"""
    names = [session]
    if session.startswith("session-"):
        names.append(session[8:])
    found = {}
    for name in names:
        for path in root.glob("*/" + name + "/session.v*.jsonl*"):
            match = DSH_LOG.fullmatch(path.name)
            if match:
                found[path] = (int(match.group(1)), bool(match.group(2)))
    return [path for path, _ in sorted(found.items(), key=lambda item: (item[1][0], item[1][1], str(item[0])),
                                       reverse=True)]


def _dsh_model_name(value):
    model = value.strip() if isinstance(value, str) else ""
    return model if model.isprintable() and model != "<synthetic>" else ""


def _scan_dsh_file(path, session):
    """返回 (模型, 强度, 是否为本会话)；只读元数据，不读取消息或思考正文。"""
    lines = _dsh_lines(path)
    try:
        header = json.loads(next(lines, ""))
    except ValueError:
        return "", "", False
    if (not isinstance(header, dict) or not _same_session(header.get("id"), session)
            or header.get("type") not in (None, "session")):
        return "", "", False
    found_model, found_effort = "", ""
    seeded = bool(header.get("isSeeded"))
    for line in lines:
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict) or not isinstance(data := event.get("data"), dict):
            continue
        kind = event.get("type")
        if kind == "session/end-seed":
            seeded = False
            found_model = found_effort = ""
            continue
        # 继承段可能还在写入，先等客户端标记属于本次执行的起点。
        if seeded:
            continue
        if kind == "request/header":
            header = data.get("header")
            config = header.get("config") if isinstance(header, dict) else None
            if not isinstance(config, dict):
                continue
            model = _dsh_model_name(config.get("model"))
            effort = clean_effort(config.get("reasoningEffort") or config.get("reasoning_effort"))
            if model:
                # 一个新请求自带一对运行参数；第一条回答前就可以显示。
                found_model, found_effort = model, effort
            elif effort:
                found_effort = effort
        elif kind == "assistant/message":
            message = data.get("message")
            source = message.get("source") if isinstance(message, dict) else None
            if not isinstance(source, dict) or source.get("kind") not in (None, "model"):
                continue
            model = _dsh_model_name(source.get("model"))
            if model and found_model and model != found_model:
                found_effort = ""
            if model:
                found_model = model
    return found_model, found_effort, True


def dsh_metadata(session, root=None):
    """读取本次 session 的模型和请求头强度；只取元数据，不读取消息或思考正文。"""
    if not isinstance(session, str) or not DSH_SESSION.fullmatch(session):
        return "", ""
    base = Path(root) if root is not None else Path(os.environ.get("DSH_HOME", Path.home() / ".dsh")) / "sessions"
    try:
        paths = _dsh_paths(base, session)
    except OSError:
        return "", ""
    for path in paths:
        model, effort, valid = _scan_dsh_file(path, session)
        # 当前代文件有效但尚无元数据时保持空值，不能回退到旧代的历史记录。
        if valid:
            return model, effort
    return "", ""


def dsh_model(session, root=None):
    """保留旧入口：只返回模型，强度由 dsh_metadata 一并读取。"""
    return dsh_metadata(session, root)[0]


class Journal:
    """状态仅属于一个进程的派单，异步观察者是唯一写入者。"""

    def __init__(self, job, agent):
        self.path = job / "events.jsonl"  # 单任务日志，兼容原始工具流。
        self.agent = agent              # 决定信任哪个客户端协议。
        self.session = ""               # 从当前 stdout 获得的会话 ID。
        self.model = ""                 # 相邻相同的模型事件合并。
        self.effort = ""                # 本次运行明确上报的思考强度，绝不猜默认值。
        self.next_metadata_check = 0.0   # 会话日志异步落盘；限制运行时重读频率。
        self.header = False             # Codex 的启动横幅可能跨多次读取。
        self.header_done = False        # 正文里可能包含另一份横幅。
        self.tools = {}                 # 当前进程的调用 ID 与对应工具名。
        self.denial = ""                # 空回执时使用这次执行实际发生的权限错误。

    def write(self, event):
        event["time"] = datetime.now(timezone.utc).isoformat()
        with self.path.open("a", encoding="utf-8") as output:
            output.write(json.dumps(event, ensure_ascii=False) + "\n")

    def report(self, model, effort=None):
        """只写客户端明确给出的模型/强度；强度变化也单独落盘。"""
        if isinstance(model, str):
            model = model.strip()
            if not model or not model.isprintable() or model == "<synthetic>":
                model = ""
        else:
            model = ""
        effort = clean_effort(effort)
        # 强度行晚于模型行时，把已知模型一起带上；早到时仍先保留强度证据。
        if not model and effort:
            model = self.model
        if not model and not effort:
            return
        if model == self.model and (not effort or effort == self.effort):
            return
        event = dict(state="reported", data="")
        if model:
            event["model"] = model
            event["label"] = model
        else:
            event["label"] = "思考强度"
        if effort:
            event["effort"] = effort
        self.write(event)
        # dsh 切换模型后清除旧强度，以便后续同名强度也能单独落盘。
        if self.agent == "deepseek" and self.model and model != self.model:
            self.effort = ""
        if model:
            self.model = model
        if effort:
            self.effort = effort

    def codex_header(self, line):
        # 只在启动横幅中的键值段取值。stderr 后半段也会回显用户输入、命令及模型答复。
        if self.header_done:
            return
        if line in ("user", "assistant", "codex"):
            self.header_done = True
            return
        if not self.header:
            self.header = line.startswith("OpenAI Codex v")
            return
        key, separator, value = line.partition(":")
        key = key.strip().lower()
        if not separator:
            return
        if key == "model":
            self.report(value.strip())
        elif key in ("reasoning effort", "reasoning_effort"):
            self.report("", value.strip())
        elif key == "session id":
            # 横幅字段已经读完；后续正文即使出现 model: 也不能覆盖本次证据。
            self.header_done = True

    def consume(self, line):
        if self.agent == "codex":
            self.codex_header(line)
            return
        item = json.loads(line)
        if not isinstance(item, dict):
            return
        if self.agent == "deepseek" and item.get("type") == "session":
            session = item.get("sessionId")
            if session != self.session:
                self.session = session
                # 会话刚登记时立刻读一次，不等下一个轮询周期。
                self.next_metadata_check = 0.0
        if self.agent == "deepseek" and item.get("type") in ("tool_call", "tool_result"):
            self.tool(item.get("callId"), item.get("tool"), "ACTIVE" if item["type"] == "tool_call" else
                      ("ERROR" if item.get("status") == "error" else "DONE"))
        if self.agent == "claude" and not item.get("parent_tool_use_id"):
            if item.get("type") == "system" and item.get("subtype") == "init":
                self.report(item.get("model"), item.get("effort"))
            if item.get("type") == "assistant":
                self.report(item["message"].get("model"))
            if item.get("type") in ("assistant", "user"):
                self.claude_tools(item["message"].get("content", []))
        if self.agent != "agy":
            return
        if item.get("event") == "init":
            init = item.get("init") or {}
            self.session = item.get("conversation_id")
            self.report(init.get("model"), init.get("effort") or init.get("reasoning_effort") or item.get("effort") or item.get("reasoning_effort"))
        if not self.model and self.session and item.get("step_update", {}).get("usage"):
            model, effort = generation_metadata(self.session)
            self.report(model, effort)
        step = tool_step(item)
        if step:
            self.write(step)
            info = item["step_update"].get("tool_info") or {}
            error = (info.get("error") or {}).get("message", "")
            if step["state"] == "ERROR" and "denied permission" in error.lower():
                self.denial = f'{step["label"]} 需要交互确认，agy 在非交互派单中拒绝了该工具'

    def tool(self, call, name, state):
        if not call:
            return
        if name:
            self.tools[call] = name
        self.write(dict(label=self.tools.get(call, "工具调用"), state=state, call=call))

    def claude_tools(self, blocks):
        if not isinstance(blocks, list):
            return
        for block in blocks:
            if block.get("type") == "tool_result":
                self.tool(block.get("tool_use_id"), None, "ERROR" if block.get("is_error") else "DONE")
            if block.get("type") != "tool_use":
                continue
            self.tool(block.get("id"), block.get("name"), "ACTIVE")
            todos = block.get("input", {}).get("todos") if block.get("name") == "TodoWrite" else None
            if isinstance(todos, list) and todos and all(isinstance(x, dict) for x in todos):
                current = next((t.get("activeForm") or t.get("content") for t in todos if t.get("status") == "in_progress"), None)
                self.write(dict(label=current or "任务计划", state="plan", total=len(todos),
                                done=sum(t.get("status") == "completed" for t in todos)))

    def poll_dsh(self):
        if self.agent != "deepseek" or not self.session:
            return
        now = time.monotonic()
        if now < self.next_metadata_check:
            return
        # 压缩日志可能还在追加。本次没读全时下次再取，公开工具事件继续照常入库。
        # 已取到模型和强度后仍要低频重读：运行中可能切换模型，不能停在第一对证据上。
        self.next_metadata_check = now + (15 if self.model and self.effort else 5 if self.model or self.effort else 2)
        try:
            self.report(*dsh_metadata(self.session))
        except (OSError, EOFError, ValueError, KeyError, TypeError, AttributeError):
            pass

    def finish(self):
        if self.agent == "agy" and self.session:
            model, effort = generation_metadata(self.session)
            self.report(model, effort)
        if self.agent == "deepseek":
            model, effort = dsh_metadata(self.session)
            self.report(model, effort)


def capture(path, journal, stop):
    offset, pending = 0, b""
    try:
        while True:
            finished = stop.wait(.2)
            if path.exists():
                with path.open("rb") as stream:
                    stream.seek(offset)
                    block = pending + stream.read()
                    offset = stream.tell()
                lines = block.split(b"\n")
                pending = lines.pop()
                if finished and pending:
                    lines.append(pending)
                for raw in lines:
                    try:
                        journal.consume(raw.decode("utf-8-sig", "replace").strip())
                    except (ValueError, KeyError, TypeError, AttributeError):
                        continue
                if journal.agent == "codex" and journal.header_done:
                    return
            if not finished:
                journal.poll_dsh()
            if finished:
                journal.finish()
                return
    except (OSError, ValueError, KeyError, TypeError, AttributeError, EOFError):
        return


@contextmanager
def observe(cancel, command, output):
    """兼容升级过程中已加载旧入口的派工器，继续登记其派单。"""
    try:
        if cancel is not None:
            announce(cancel.parent.parent)
    except (OSError, ValueError, KeyError):
        pass
    yield


def observed_execute(execute, name, command, body, workspace, env, tmp, timeout, cancel):
    # timeout 仅保留给旧调用方（旧派工器、connect.py 钩子和既有测试）的签名占位；
    # 观测按事件流跟随执行者，任务没有执行时长上限。
    if cancel is None:
        return execute(command, body, workspace, env, tmp, timeout, cancel)
    # 两个客户端的事件模式都保留独立的最终回执。传回派工器时恢复它原来读取的格式。
    cmd = list(command)
    if name == "claude":
        cmd[cmd.index("--output-format") + 1] = "stream-json"
        cmd.append("--verbose")
    if name == "deepseek":
        # --patch 属于启动器；--json 属于 headless 应用，应放在启动器参数之后。
        cmd.insert(-1, "--json")  # 末尾的 "-" 从 stdin 读取任务。
    journal = Journal(cancel.parent, name)
    path = tmp / ("stderr" if name == "codex" else "stdout")
    stop = threading.Event()
    worker = threading.Thread(target=capture, args=(path, journal, stop), daemon=True)
    try:
        announce(cancel.parent.parent)
    except (OSError, ValueError, KeyError):
        pass
    try:
        worker.start()
    except RuntimeError:
        # 无法启动监视线程时按派工器原协议执行，该单仍可正常交付。
        return execute(command, body, workspace, env, tmp, timeout, cancel)
    try:
        code, stdout, stderr = execute(cmd, body, workspace, env, tmp, timeout, cancel)
    finally:
        stop.set()
        worker.join()
    if name == "agy" and journal.denial and not code:
        # 附带工具失败的任务也可能有效交付，只在原客户端回执确实为空时解释原因。
        # 这里是观察器对空回执的解释，不是协议里的明确失败终态，交由派工器记 interrupted。
        for line in reversed(stdout.split("\n")):
            try:
                packet = json.loads(line)
            except ValueError:
                continue
            if packet.get("event") == "result":
                result = packet.get("result") or {}
                if result.get("status") == "SUCCESS" and not (result.get("response") or "").strip():
                    raise ValueError(journal.denial)
                break
    if code or name not in ("claude", "deepseek"):
        return code, stdout, stderr
    kind = "result" if name == "claude" else "final"
    # U+2028 和 U+2029 可合法地出现在 JSON 字符串内，只有 LF 才能分帧。
    for line in reversed(stdout.split("\n")):
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict) and event.get("type") == kind:
            result = line if name == "claude" else event["text"]
            return code, result, stderr
    # 进程以 0 结束但没有 result/final 帧：缺少成功终态，不能断言任务失败，
    # 交由派工器按中断处理保留现场。
    raise ValueError(f"{name} 缺少最终回执")
