"""给已安装的派工器添加可撤销的观测钩子；保留本地客户端设置。"""
import argparse
import os
import uuid
from pathlib import Path


def replace(path, body):
    tmp = path.with_name("." + uuid.uuid4().hex + ".tmp")
    tmp.write_bytes(body)
    os.replace(tmp, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--remove", action="store_true")
    parser.add_argument("--scripts", type=Path, default=Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")) / "skills/local-agent-dispatch/scripts")
    args = parser.parse_args()
    target = args.scripts / "clients.py"
    raw = target.read_bytes()
    newline = b"\r\n" if b"\r\n" in raw else b"\n"
    anchor = b'    with output.open("wb") as out, errors.open("wb") as err:'
    hook = newline.join([b"    from manyagent_observer import observe", b'    with observe(cancel, command, output), output.open("wb") as out, errors.open("wb") as err:'])
    # 先规范化旧版或新版钩子，使安装、升级和卸载共用一次入口验证。
    call = b"    code, stdout, stderr = execute(cmd, prompt, workspace, env, tmp, timeout, cancel)"
    linked = newline.join([b"    from manyagent_observer import observed_execute",
                           call.replace(b"= execute(cmd,", b"= observed_execute(execute, name, cmd,")])
    clean = raw.replace(hook, anchor).replace(linked, call)
    if clean.count(call) != 1 or clean.count(anchor) != 1:
        parser.error("派工器版本与观测入口不匹配，保留原文件")
    modules = [args.scripts / name for name in ("agy_generation.py", "manyagent_observer.py")]
    dispatch = args.scripts / "dispatch.py"
    previous = dispatch.read_bytes()
    compose = b"    prompt = compose(args)"
    linebreak = b"\r\n" if b"\r\n" in previous else b"\n"
    prepared = linebreak.join([b"    from manyagent_observer import dispatch_brief",
                               b"    prompt = dispatch_brief(args.agent, compose(args))"])
    original = previous.replace(prepared, compose)
    if original.count(compose) != 1:
        parser.error("派工器简报入口版本不匹配")
    if args.remove:
        if previous != original:
            replace(dispatch, original)
        if raw != clean:
            replace(target, clean)
        for module in modules:
            module.unlink(missing_ok=True)
        return
    for module in modules:
        replace(module, Path(__file__).with_name(module.name).read_bytes())
    updated = clean.replace(call, linked)
    if updated != raw:
        replace(target, updated)
    if prepared not in previous:
        replace(dispatch, original.replace(compose, prepared))


if __name__ == "__main__":
    main()
