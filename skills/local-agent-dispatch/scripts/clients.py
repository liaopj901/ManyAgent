"""在指定的工作目录启动客户端，按其原生协议提取最终答复。"""

import json
import os
import re
import shutil
import signal
import subprocess
import tempfile
import time
from pathlib import Path
from threading import Thread
from urllib.request import getproxies


NAMES = ("agy", "claude", "codex", "deepseek")


class ClientFailed(ValueError):
    """客户端结束后报告了明确的失败终态。"""


class JobCancelled(InterruptedError):
    """负责人在本单发出了停止请求。"""


def entry(name):
    """优先用已安装的原生入口，保留机器迁移时的路径覆盖。"""
    if name not in NAMES:
        raise ValueError(f"未配置客户端 {name}")
    if name == "deepseek":
        # 新变量名更贴近 dsh 命令；保留旧变量，避免已有机器失效。
        override = os.getenv("TEAM_DSH_BIN") or os.getenv("TEAM_DEEPSEEK_BIN")
        hint = "TEAM_DSH_BIN 或 TEAM_DEEPSEEK_BIN"
    else:
        override = os.getenv(f"TEAM_{name.upper()}_BIN")
        hint = f"TEAM_{name.upper()}_BIN"
    if override:
        path = Path(override)
    else:
        path = default_entry(name)
    if not path or not path.is_file():
        raise ValueError(
            f"找不到 {name}，请将它加入 PATH 或设置 {hint}"
        )
    if path.suffix.lower() in {".mjs", ".js"}:
        return [shutil.which("node") or "node", str(path)]
    return [str(path)]


def find_windows_dsh():
    """在 Windows 卸载注册表中查找已安装的 DeepSeek Harness CLI。"""
    if os.name != "nt":
        return None
    import winreg
    subkeys = (
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
        r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
    )
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for subkey in subkeys:
            try:
                with winreg.OpenKey(hive, subkey) as root:
                    count = winreg.QueryInfoKey(root)[0]
                    for i in range(count):
                        try:
                            name = winreg.EnumKey(root, i)
                            with winreg.OpenKey(root, name) as item:
                                display, _ = winreg.QueryValueEx(item, "DisplayName")
                                if "deepseek harness" not in str(display).casefold():
                                    continue
                                location, _ = winreg.QueryValueEx(item, "InstallLocation")
                                candidate = Path(str(location)) / "resources/runtime/cli/bin/dsh.cmd"
                                if candidate.is_file():
                                    return candidate
                        except OSError:
                            continue
            except OSError:
                continue
    return None


def find_git_bash(env):
    """在 Windows 下为 Claude Code 解析可用的 Git Bash，避免宿主覆盖 PATH 后 Bash 工具被静默移除。"""
    if os.name != "nt":
        return None
    candidates = []
    git_exe = shutil.which("git", path=env.get("PATH"))
    if git_exe:
        git_path = Path(git_exe)
        candidates.extend([
            git_path.parent.parent / "bin/bash.exe",
            git_path.parent.parent / "usr/bin/bash.exe",
            git_path.parent / "bash.exe",
        ])
    codebuddy_bash = env.get("CODEBUDDY_CODE_GIT_BASH_PATH")
    if codebuddy_bash:
        candidates.append(Path(codebuddy_bash))
    for base_key, rel in (
        ("ProgramFiles", "Git/bin/bash.exe"),
        ("ProgramFiles(x86)", "Git/bin/bash.exe"),
        ("LOCALAPPDATA", "Programs/Git/bin/bash.exe"),
    ):
        base = env.get(base_key)
        if base:
            candidates.append(Path(base) / rel)
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def find_windows_binary(name):
    """在 Windows 默认安装位置或卸载注册表中查找不在裁剪后 PATH 内的客户端入口。"""
    if os.name != "nt":
        return None
    if name == "deepseek":
        return find_windows_dsh()
    local_app_data = os.getenv("LOCALAPPDATA")
    home = Path.home()
    if name == "agy":
        if local_app_data:
            candidate = Path(local_app_data) / "agy/bin/agy.exe"
            if candidate.is_file():
                return candidate
        return None
    if name == "claude":
        for candidate in (home / ".local/bin/claude.exe", home / ".claude/bin/claude.exe"):
            if candidate.is_file():
                return candidate
        return None
    if name == "codex":
        if local_app_data:
            bin_root = Path(local_app_data) / "OpenAI/Codex/bin"
            if bin_root.is_dir():
                matches = sorted(
                    bin_root.glob("*/codex.exe"),
                    key=lambda p: p.stat().st_mtime,
                    reverse=True,
                )
                if matches:
                    return matches[0]
        return None
    return None


def ensure_windows_path(env):
    """补全 Windows 系统终端目录，避免宿主覆盖 PATH 后 agy/dsh/cc/codex 找不到 pwsh 或 powershell。"""
    if os.name != "nt":
        return
    current = env.get("PATH", "")
    existing = {os.path.normcase(os.path.normpath(p)) for p in current.split(os.pathsep) if p}
    extras = []
    program_files = env.get("ProgramFiles")
    system_root = env.get("SystemRoot") or r"C:\Windows"
    candidates = []
    if program_files:
        candidates.append(Path(program_files) / "PowerShell/7")
    candidates.extend([
        Path(system_root) / "System32/WindowsPowerShell/v1.0",
        Path(system_root) / "System32",
    ])
    for directory in candidates:
        if not directory.is_dir():
            continue
        key = os.path.normcase(os.path.normpath(str(directory)))
        if key not in existing:
            extras.append(str(directory))
            existing.add(key)
    if extras:
        env["PATH"] = (current + os.pathsep if current else "") + os.pathsep.join(extras)


def default_entry(name):
    executable = "dsh" if name == "deepseek" else name
    found = shutil.which(executable)
    if not found:
        return find_windows_binary(name)
    path = Path(found)
    # npm 的 cmd 转发器会重新解析参数，原生二进制能正确保留空的 --tools 参数。
    if name == "claude" and path.suffix.lower() == ".cmd":
        native = path.parent / "node_modules/@anthropic-ai/claude-code/bin/claude.exe"
        if native.is_file():
            return native
    if name == "codex" and path.suffix.lower() == ".cmd":
        script = path.parent / "node_modules/@openai/codex/bin/codex.js"
        if script.is_file():
            return script
    return path


def dsh_options(tmp):
    override = os.getenv("TEAM_DSH_PATCH")
    if override:
        return ["--patch", str(Path(override).resolve(strict=True))]
    if os.getenv("DEEPSEEK_API_KEY") or os.getenv("TEAM_DSH_PROFILE") == "headless":
        return []
    # headless 默认关闭本地凭据服务。只复用桌面模型路由，让 Harness 自己从服务取凭据。
    home = Path(os.getenv("DSH_HOME", Path.home() / ".dsh"))
    profile = home / "profiles/desktop/cordis.patch.yml"
    if not profile.is_file():
        return []
    source = profile.read_text(encoding="utf-8-sig")
    blocks = re.findall(r"(?ms)^- id: (?:llm-pi-ai|agent-default-model)[ \t]*\n.*?(?=^\S|\Z)", source)
    if len(blocks) != 2:
        return []
    patch = "- id: credentials\n  disabled: false\n" + "".join(blocks)
    if re.search(r"(?im)^\s*(apiKey|token|password|headers|authorization):", patch):
        raise ValueError("桌面模型配置含内联认证字段，请用 TEAM_DSH_PATCH 指定自己的 headless 配置")
    path = tmp / "model-routing.yml"
    path.write_text(patch, encoding="utf-8")
    return ["--patch", str(path)]


def execute(command, body, workspace, env, tmp, timeout, cancel):
    # 子进程可以保留 cwd。工作区和临时协议文件分开，清理时不会丢掉成功答复。
    # timeout 仅保留给旧调用方（observer、connect.py 钩子和旧测试）的签名占位，不再构成截止。
    output, errors = tmp / "stdout", tmp / "stderr"
    with output.open("wb") as out, errors.open("wb") as err:
        proc = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=out, stderr=err, cwd=workspace,
                                env=env, start_new_session=os.name != "nt")
        # agy 的流式输入需要管道；单独写入以便长简报阻塞时仍能执行取消。
        writer = Thread(target=send_input, args=(proc.stdin, body), daemon=True)
        try:
            writer.start()
            wait_for(proc, cancel)
        except BaseException:
            stop_tree(proc)
            raise
        finally:
            writer.join(timeout=2)
    stdout = output.read_text(encoding="utf-8-sig", errors="replace").strip()
    stderr = errors.read_text(encoding="utf-8-sig", errors="replace").strip()
    return proc.returncode, stdout, stderr


def send_input(pipe, body):
    try:
        with pipe:
            pipe.write((body + "\n").encode("utf-8"))
    except BrokenPipeError:
        pass  # 客户端可以在读参数阶段退出，主线程会记录其退出码和错误消息。


def wait_for(proc, cancel):
    # 任务没有执行时长上限：只要进程仍在运行（包括长时间无输出或临时工具错误），
    # 派工器就一直等待，ManyAgent 相应显示运行中。唯一的退出路径是进程结束或 cancel。
    while proc.poll() is None:
        if cancel is not None and cancel.exists():
            raise JobCancelled("负责人已停止该子任务")
        time.sleep(0.25)


def stop_tree(proc):
    if proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
    else:
        os.killpg(proc.pid, signal.SIGKILL)
    proc.wait()


def invoke(name, prompt, timeout, tmp, workspace, edit, cancel):
    # timeout 是兼容旧调用（旧派工脚本、旧 observer 钩子、既有测试）的保留参数；
    # 任务没有执行时长上限，任何客户端都不再根据它构造墙钟截止。
    env = os.environ.copy()
    ensure_windows_path(env)
    cmd = entry(name)
    final = tmp / "codex-last.txt"
    if name == "agy":
        proxy = getproxies().get("https")
        if proxy:
            env.setdefault("HTTPS_PROXY", proxy)
        env.setdefault("GODEBUG", "tlsmlkem=0")
        # auto 会强制启用终端沙盒；显式指定模式和会话设置，避免继承用户的沙盒配置。
        cmd += ["--input-format", "stream-json", "--output-format", "stream-json",
                "--mode", "accept-edits" if edit else "plan",
                "--settings", '{"enableTerminalSandbox":false}',
                "--dangerously-skip-permissions"]
        prompt = json.dumps({"event": "user", "message": {"content": prompt}})
    elif name == "codex":
        # Windows 下 workspace-write 会启用独立沙盒账号/受限令牌，导致写出的文件对宿主进程报
        # Permission denied、断网且无法在嵌套沙盒宿主中执行；授权修改任务改用 danger-full-access，
        # 只读任务仍保持 read-only。
        sandbox = ("danger-full-access" if os.name == "nt" else "workspace-write") if edit else "read-only"
        cmd += ["-a", "never", "exec", "--skip-git-repo-check", "--ephemeral", "-s",
                sandbox, "-o", str(final), "-"]
    elif name == "deepseek":
        # Windows 下 workspace-write 会启用 windows-acl 受限令牌沙盒，导致 pwsh.exe
        # 在 DLL 初始化阶段崩溃（0xC0000142）或在嵌套沙盒宿主（如 WorkBuddy）中报 exit 5；
        # 授权修改任务改用 danger-full-access，与 agy/cc 的免审批无嵌套沙盒策略对齐，只读任务仍保持 read-only。
        mode = ("danger-full-access" if os.name == "nt" else "workspace-write") if edit else "read-only"
        cmd += ["headless", *dsh_options(tmp), "--permission-mode", mode, "--approval-policy", "never", "-"]
    else:
        if edit:
            # Windows 下宿主（如 WorkBuddy 沙盒）覆盖 PATH 后 Claude 可能找不到 git.exe 而静默移除 Bash；
            # 补设 CLAUDE_CODE_GIT_BASH_PATH 并同时放行 PowerShell，确保授权修改任务始终有可用终端。
            tools = "Read,Glob,Grep,Edit,Write,Bash,PowerShell" if os.name == "nt" else "Read,Glob,Grep,Edit,Write,Bash"
            if os.name == "nt" and not env.get("CLAUDE_CODE_GIT_BASH_PATH"):
                bash = find_git_bash(env)
                if bash:
                    env["CLAUDE_CODE_GIT_BASH_PATH"] = str(bash)
        else:
            tools = "Read,Glob,Grep"
        cmd += ["-p", "--tools", tools, "--strict-mcp-config", "--no-session-persistence",
                "--output-format", "json", "--dangerously-skip-permissions"]
    from manyagent_observer import observed_execute
    code, stdout, stderr = observed_execute(execute, name, cmd, prompt, workspace, env, tmp, timeout, cancel)
    # POSIX 用负数表示信号，Windows 将 Ctrl+C 和崩溃等 NTSTATUS 作为无符号退出码返回。
    if code < 0 or (os.name == "nt" and code & 0xF0000000 == 0xC0000000):
        raise InterruptedError(f"客户端异常终止（退出码 {code}）")
    if code:
        raise ClientFailed((stderr or stdout or f"客户端以退出码 {code} 结束")[-1500:])
    if not stdout and not final.is_file():
        # 进程以 0 结束却没有任何回执：不能当成功，也不能猜成明确失败。
        raise InterruptedError((stderr or f"{name} 正常退出但没有产出任何回执")[-1500:])
    if name == "codex":
        answer_text = final.read_text(encoding="utf-8-sig").strip()
        if not answer_text:
            # -o 指定的回执文件损坏或为空，同样不属于成功终态。
            raise InterruptedError("codex 的最终回执文件为空")
        return answer_text
    if name == "deepseek":
        return stdout
    if name == "agy":
        events = [json.loads(line) for line in stdout.split("\n") if line.strip()]
        result = next((e["result"] for e in reversed(events) if e.get("event") == "result"), None)
        if result is None:
            raise InterruptedError("agy 缺少 result 帧，无法确认终态")
        # 只认协议里的明确失败终态；未知状态值不能当成失败或成功。
        if result.get("status") in ("ERROR", "FAILED"):
            raise ClientFailed(str(result.get("error") or f"agy 报告失败终态 {result.get('status')}"))
        if result.get("status") != "SUCCESS":
            raise InterruptedError(f"agy 返回未知终态 {result.get('status')!r}")
        return result["response"].strip()
    try:
        result = json.loads(stdout)
    except ValueError:
        raise InterruptedError(f"{name} 的最终回执不是合法 JSON，无法确认终态") from None
    if not isinstance(result, dict):
        raise InterruptedError(f"{name} 的最终回执结构无法识别，无法确认终态")
    subtype = result.get("subtype")
    if result.get("is_error") is True or (isinstance(subtype, str) and subtype.startswith("error_")):
        raise ClientFailed(str(result.get("result") or result.get("subtype") or "claude 报告任务失败"))
    if result.get("subtype") != "success":
        raise InterruptedError(f"claude 返回未知终态 {result.get('subtype')!r}")
    return result["result"].strip()


def answer(name, prompt, timeout, workspace, edit=False, cancel=None, approval="skip"):
    # timeout 仅为旧调用签名保留；客户端启动统一免审批，读写范围仍由 edit 决定。
    with tempfile.TemporaryDirectory(prefix=f"agent-team-{name}-") as work:
        result = invoke(name, prompt, timeout, Path(work), workspace, edit, cancel)
    if not result:
        raise ValueError("客户端返回空答案")
    return result

