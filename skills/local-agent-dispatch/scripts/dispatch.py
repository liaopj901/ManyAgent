"""供当前对话派发、检查和停止点名的本机客户端任务。"""

import argparse
import json
import os
import sys
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from clients import NAMES, ClientFailed, JobCancelled, answer


ALIASES = {"antigravity": "agy", "cc": "claude", "claude code": "claude",
           "codex cli": "codex", "dsh": "deepseek", "deepseek harness": "deepseek"}
QUESTION = "MANYAGENT_NEEDS_INPUT"
DENIED = "MANYAGENT_PERMISSION_DENIED"


def client_id(value):
    # 状态文件和观测器始终使用原有四个标识，不把 cc/dsh 写成新执行者。
    key = " ".join(value.casefold().split())
    return ALIASES.get(key, key)


def write(path, value):
    part = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    part.write_text(value, encoding="utf-8")
    os.replace(part, path)


def record(root, meta, status, detail=""):
    data = dict(meta, status=status, updated=datetime.now(timezone.utc).isoformat(), detail=detail)
    write(root / "status.json", json.dumps(data, ensure_ascii=False, indent=2))
    print(f"{meta['agent']} {status}  {root}", flush=True)


@contextmanager
def owner(root):
    # 系统锁随进程退出释放，负责人重开对话也能识别上次意外中断。
    with (root / ".owner").open("a+b") as f:
        f.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def inspect(root):
    meta = json.loads((root / "status.json").read_text(encoding="utf-8"))
    if meta["status"] != "running":
        return meta
    try:
        with owner(root):
            meta = json.loads((root / "status.json").read_text(encoding="utf-8"))
            if meta["status"] == "running":
                meta["status"] = "interrupted"
    except (BlockingIOError, PermissionError):
        pass
    return meta


def compose(args):
    brief = args.brief.read_text(encoding="utf-8-sig").strip()
    if not brief:
        raise ValueError("委派任务为空")
    limits = "在指定工作区完成授权修改。" if args.edit else "本项为只读任务，请在答复中交付。"
    sender = f"\n发起客户端：{args.coordinator}" if args.coordinator else ""
    parts = ["你是当前对话点名的执行者。独立完成下面的子任务，"
             "遵守项目约定，返回实际产物和验证依据。不要再向其他 agent 转派。\n" + limits + sender +
             "\n这是非交互执行。先查简报、附件和工作区。仅在缺少决定且影响交付时，"
             f"结束本次执行，在最终答复首行单独写 {QUESTION}（纯文本），后续写给主 agent："
             "需要决定什么、已查证什么、建议及已完成的改动。不要调用交互提问工具或直接询问用户。"
             f"若阻塞原因是工具被拒绝，首行改为 {DENIED}，并附操作和原始错误。"
             "正常交付直接返回结果。", brief]
    for path in args.attach:
        parts.append(f"上游材料 {path.parent.name}/{path.name}（供核查）\n{path.read_text(encoding='utf-8-sig')}")
    return "\n\n".join(parts)


def resolve_origin(explicit):
    # 来源项目独立于 workspace：工作区可能是临时目录（如审查生成 diff）或被审项目，
    # 不能拿它当归属。优先级：显式参数 > MANYAGENT_ORIGIN_PROJECT（桌面继承来源会话）
    # > Path.cwd()（发起派工的聊天所在项目）。续单沿用原单记录，不重新推导。
    if explicit is not None:
        return Path(explicit)
    env = os.environ.get("MANYAGENT_ORIGIN_PROJECT")
    if env:
        return Path(env)
    return Path.cwd()


def run(args, root):
    workspace = args.workspace.resolve(strict=True)
    if not workspace.is_dir():
        raise ValueError("请指定有效的工作目录")
    from manyagent_observer import dispatch_brief
    prompt = dispatch_brief(args.agent, compose(args))
    meta = dict(agent=args.agent, workspace=str(workspace), edit=args.edit)
    if args.coordinator:
        meta["coordinator"] = args.coordinator
    # origin_project 记录任务真实项目，供桌面端按项目分组；缺省时按上面的优先链推导。
    meta["origin_project"] = str(resolve_origin(args.origin_project).resolve())
    return execute_job(root, meta, prompt)


def execute_job(root, meta, prompt):
    # 原单和续单都独占目录；重复处理同一问题时，第二次创建会在启动客户端前失败。
    root.mkdir(parents=True, exist_ok=False)
    # 新单和续单共用启动策略，旧任务里的 auto 仅描述当时那次执行。
    meta["approval"] = "skip"
    meta["started"] = datetime.now(timezone.utc).isoformat()
    with owner(root):
        write(root / "brief.md", prompt)
        record(root, meta, "running")
        try:
            # 旧记录里的 timeout 只描述当时那次执行的墙钟，不再读作本次上限；
            # 任务没有执行时长上限，只有进程结束或 cancel 才产生终态。
            reply = answer(meta["agent"], prompt, None, Path(meta["workspace"]),
                           meta["edit"], root / "cancel")
            return save_reply(root, meta, reply)
        except (JobCancelled, KeyboardInterrupt):
            record(root, meta, "cancelled")
            return 2
        except ClientFailed as exc:
            # 只有客户端进程已结束且明确报告任务失败才允许 failed。
            record(root, meta, "failed", str(exc))
            print(str(exc), file=sys.stderr)
            return 1
        except Exception as exc:
            # 观察器或本地错误同样终态未知，保持 interrupted 而不是 failed。
            record(root, meta, "interrupted", str(exc))
            print(str(exc), file=sys.stderr)
            return 4


def save_reply(root, meta, reply):
    # 只解释独占首行的控制标记；审查报告中的问号或协议示例属于普通回执。
    first, _, body = reply.partition("\n")
    if first.strip() == DENIED:
        # 子任务自己带回了权限拒绝标记，属于客户端明确报告的失败。
        raise ClientFailed("工具权限不足：" + (body.strip() or "客户端未附错误详情"))
    if first.strip() == QUESTION:
        if not body.strip():
            raise ValueError("子任务返回提问标记但缺少问题正文")
        write(root / "question.md", body.strip() + "\n")
        record(root, meta, "needs_input")
        return 3
    write(root / "result.md", reply + "\n")
    record(root, meta, "returned")
    return 0


def respond(root, decision_path):
    previous = inspect(root)
    if previous["status"] != "needs_input":
        raise ValueError("只能答复等待主 agent 决定的任务")
    decision = decision_path.read_text(encoding="utf-8-sig").strip()
    if not decision:
        raise ValueError("主 agent 的决定为空")
    question = (root / "question.md").read_text(encoding="utf-8")
    brief = (root / "brief.md").read_text(encoding="utf-8")
    # 旧简报含当时的附件快照；续单直接继承，源文件随后修改或删除也能续办。
    head, _, task = brief.partition("\n\n")
    prompt = (f"{head}\n\n主 agent 最新决定（据此继续原任务，先核对已有改动）：\n{decision}\n\n"
              f"{task}\n\n上游材料 {root.name}/question.md（供核查）\n{question}")
    # timeout 不再继承：旧记录中的值只描述当时那次执行，续办同样没有执行时长上限。
    meta = {k: previous[k] for k in ("agent", "workspace", "edit",
                                      "origin_project", "coordinator") if k in previous}
    return execute_job(root.with_name(root.name + "-reply"), meta, prompt)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    cmds = p.add_subparsers(dest="action", required=True)
    send = cmds.add_parser("run")
    send.add_argument("agent", type=client_id, choices=NAMES,
                      help="执行客户端，可用 cc、dsh、Antigravity 等别名")
    send.add_argument("--from", dest="coordinator", type=client_id, choices=NAMES,
                      help="发起派工的对话客户端")
    send.add_argument("--job", required=True, type=Path)
    send.add_argument("--workspace", required=True, type=Path)
    send.add_argument("--origin-project", type=Path, default=None,
                      help="发起项目目录，默认取 MANYAGENT_ORIGIN_PROJECT 或当前工作目录")
    send.add_argument("--brief", required=True, type=Path)
    send.add_argument("--attach", type=Path, action="append", default=[])
    send.add_argument("--edit", action="store_true")
    send.add_argument("--approval", choices=("auto", "skip"),
                      help="兼容旧命令；所有客户端统一免审批，auto 和 skip 均按 skip 派工")
    send.add_argument("--timeout", type=int,
                      help="兼容旧命令；任务没有执行时长上限，任务在执行者交回、失败或被停止时结束。"
                           "旧命令（含旧的 1200 秒上限习惯）继续可用，数值被忽略")
    resume = cmds.add_parser("respond", help="将主 agent 的决定交还原执行者续办")
    resume.add_argument("--job", required=True, type=Path)
    resume.add_argument("--decision", required=True, type=Path, help="UTF-8 决定文件")
    for command in ("status", "cancel"):
        cmds.add_parser(command).add_argument("--job", required=True, type=Path)
    args = p.parse_args()
    root = args.job.resolve()
    if args.action == "run":
        return run(args, root)
    if args.action == "respond":
        return respond(root, args.decision)
    meta = inspect(root)
    if meta["status"] == "needs_input":
        meta["question"] = (root / "question.md").read_text(encoding="utf-8").strip()
    if args.action == "cancel" and meta["status"] == "running":
        (root / "cancel").touch()
        print("已发出停止请求")
    print(json.dumps(meta, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError) as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
