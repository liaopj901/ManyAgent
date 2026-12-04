"""读取本次 agy 会话在本地记录的生成模型，仅用于缺少 init.model 的客户端。"""
import re
import sqlite3
from contextlib import closing
from pathlib import Path
from uuid import UUID


def varint(blob, pos):
    value = 0
    for shift in range(0, 70, 7):
        byte = blob[pos]
        pos += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, pos
    raise ValueError("invalid varint")


def byte_fields(blob):
    """跳过无关 protobuf 字段，不解码请求、消息或工具输出。"""
    pos = 0
    while pos < len(blob):
        tag, pos = varint(blob, pos)
        field, wire = divmod(tag, 8)
        if wire == 2:
            size, pos = varint(blob, pos)
            end = pos + size
            if end > len(blob):
                raise ValueError("truncated field")
            yield field, blob[pos:end]
            pos = end
        elif wire == 0:
            _, pos = varint(blob, pos)
        elif wire in (1, 5):
            pos += 8 if wire == 1 else 4
        else:
            raise ValueError("unknown wire type")


# 只从展示名结尾括号取这些已知档位；其他括号文字可能是模型变体名，不能当强度。
EFFORTS = {"low": "low", "medium": "medium", "high": "high", "xhigh": "xhigh", "max": "max"}


def generation_metadata(conversation_id, directory=None):
    """读取本次 agy 会话的模型和明确记录的思考档位，不接触消息正文。"""
    # 当前 CLI 将每次生成使用的后端 ID 存在 gen_metadata 的 1 → 19 字段，
    # 展示名在 21 字段。只允许 init 返回的 UUID 指定数据库，格式改变按缺失处理。
    directory = directory or Path.home() / ".gemini/antigravity-cli/conversations"
    try:
        name = str(UUID(str(conversation_id)))
        if name != conversation_id:
            return "", ""
        uri = (directory / (name + ".db")).as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True, timeout=0.05)) as db:
            row = db.execute("SELECT data FROM gen_metadata WHERE length(data) <= 131072 ORDER BY idx DESC LIMIT 1").fetchone()
        if row is None or not isinstance(row[0], bytes):
            return "", ""
        message = next(value for field, value in byte_fields(row[0]) if field == 1)
        fields = dict(byte_fields(message))
        model = fields.get(19, b"")
        if not re.fullmatch(rb"[a-zA-Z0-9][a-zA-Z0-9_.:/+\-]*", model):
            model = b""
        effort = ""
        label = fields.get(21, b"")
        if isinstance(label, bytes):
            match = re.search(r"\(([^()]+)\)\s*$", label.decode("utf-8", "ignore").strip())
            if match:
                effort = EFFORTS.get(match.group(1).strip().casefold(), "")
        return model.decode("ascii") if model else "", effort
    except (IndexError, OSError, UnicodeError, ValueError, sqlite3.Error, StopIteration):
        return "", ""


def generation_model(conversation_id, directory=None):
    return generation_metadata(conversation_id, directory)[0]
