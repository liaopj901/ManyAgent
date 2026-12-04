"""把项目内的聊天派工技能安装到各本机客户端的用户技能目录。"""
import os
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile


SKILL = "local-agent-dispatch"
SOURCE = Path(__file__).resolve().parents[1] / "skills" / SKILL


def skill_roots():
    home = Path.home()
    roots = {
        "Codex / ManyAgent": Path(os.getenv("CODEX_HOME") or home / ".codex") / "skills",
        "Antigravity": home / ".gemini" / "config" / "skills",
        "Claude Code": Path(os.getenv("CLAUDE_CONFIG_DIR") or home / ".claude") / "skills",
        "DeepSeek Harness": Path(os.getenv("DSH_HOME") or home / ".dsh") / "skills",
    }
    workbuddy = home / ".workbuddy"
    if workbuddy.is_dir():
        roots["WorkBuddy"] = workbuddy / "skills"
    return roots


def publish(src, dest):
    content = src.read_bytes()
    if dest.is_file() and dest.read_bytes() == content:
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    # 运行中的客户端可能同时发现技能；每个文件写完再替换，保留用户目录中的其他文件。
    with NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
        staged = Path(tmp.name)
    try:
        staged.write_bytes(content)
        os.replace(staged, dest)
    finally:
        staged.unlink(missing_ok=True)


def main():
    scripts = sorted((SOURCE / "scripts").glob("*.py"))
    for host, root in skill_roots().items():
        dest = root / SKILL
        for src in [*scripts, SOURCE / "SKILL.md"]:
            publish(src, dest / src.relative_to(SOURCE))
        print(f"{host}: {dest}")


if __name__ == "__main__":
    try:
        main()
    except OSError as err:
        sys.exit(str(err))
