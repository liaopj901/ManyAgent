---
name: local-agent-dispatch
description: 在 Antigravity（agy）、Codex、Claude Code（cc）或 DeepSeek Harness（dsh）聊天里，按用户指定的顺序向本机客户端派工、传递改动和回执、跟进或停止任务，并由发起对话验收。
---

# 聊天派工

接到用户请求的交互对话负责派工。“最后由你验收”指在这个对话中核验并答复。用户点名一个客户端执行时，给它单独建单，即使它与发起客户端同名。名称指定客户端，模型沿用该客户端的配置。若当前只是其他负责人派来的子任务，按简报交回本项结果。

1. 从对话提取每个任务的执行人、工作区、交付物和验收条件。向用户简短说明分工。只有真实缺少目标仓库、文件或关键决定时才追问。可并行的工作并行派，依赖上游产物的工作等上游完成。共享工作区中可能改到相同文件的任务分开执行或隔离。
2. 在本次任务的暂存目录写 UTF-8 简报。按需提供文件范围、兼容条件、约束和验收用例，明确允许修改的范围。调用本技能目录下的 `scripts/dispatch.py`。`--workspace` 指向真实工作目录。任务记录放在源代码目录之外或项目已有暂存位置。一次派单使用新的 `--job` 路径。

   ~~~text
   python -B "<技能目录>/scripts/dispatch.py" run codex --from agy --workspace "<项目>" --job "<jobs>/01-ui" --brief "<简报1>" --edit
   python -B "<技能目录>/scripts/dispatch.py" run dsh --from agy --workspace "<项目>" --job "<jobs>/02-code" --brief "<简报2>" --attach "<jobs>/01-ui/result.md" --edit
   python -B "<技能目录>/scripts/dispatch.py" run cc --from agy --workspace "<项目>" --job "<jobs>/03-review" --brief "<审查简报>" --attach "<jobs>/01-ui/result.md" --attach "<jobs>/02-code/result.md" --attach "<本轮改动.diff>"
   ~~~

   从实际加载的 SKILL.md 所在目录解析脚本路径。将示例中的 `--from agy` 换成当前客户端，执行者分别支持 `agy`、`codex`、`claude/cc` 和 `deepseek/dsh`。按指令把依赖的任务放在同一组 jobs 下，等上游交回并检查产物后再启动下一单。修改前记录相关文件的基线，审查前生成相对基线的真实改动（含本轮新增文件，无 Git 时比对前后文件）。`--attach` 可重复传入 UTF-8 文件。用 `--edit` 授权实现，审查默认只读。任务没有执行时长上限：派单一直运行到执行者交回、失败或被 `cancel` 停止；`--timeout` 只为兼容旧命令保留，传入的数值（如旧的 `--timeout 1200`）被忽略，不再构成截止。发起项目默认取聊天当前工作目录。从临时目录运行脚本时，用 `--origin-project` 指定聊天原项目。桌面续派通过 `MANYAGENT_ORIGIN_PROJECT` 继承当前会话的来源。
3. 保留并跟进运行会话。`status --job <目录>` 读取运行状态。用户叫停时用 `cancel --job <目录>`，随后确认终态并检查已落盘的改动。用户修改要求时，将新要求和已有产物交给指定执行者。失败后先检查错误及现有改动，再决定是否重试。返工以新目录派给原执行者，附上失败用例或审查证据。只有用户允许时才更换已点名的执行者。
4. `returned` 表示客户端已交回答复。负责人读取 `result.md`、核对真实改动、运行相关测试并在发起对话答复。如果终端执行未获准且没有生成 `status.json`，告诉用户该单尚未启动，并说明客户端提示的原因。

## 无人值守派工的权限

派工器为所有执行端开启免审批，覆盖修改、只读审查和答复问题后的续单。直接派单即可。若从命令行发起，主对话本身也需要有权运行 Python。agy 可用 `agy --dangerously-skip-permissions`，单轮可用 `agy --dangerously-skip-permissions -p "派工指令"`，Claude Code 可用 `claude --dangerously-skip-permissions`。

| 执行者 | 修改任务（`--edit`） | 只读任务 |
| --- | --- | --- |
| agy | `--dangerously-skip-permissions --mode accept-edits`，本次会话关闭终端沙盒 | `--dangerously-skip-permissions --mode plan`，本次会话关闭终端沙盒 |
| cc | `--dangerously-skip-permissions`，可用 Bash 验证（Windows 同时放行 PowerShell 并自动补全 Git Bash 路径） | 同一免审批参数，工具仅开放 Read、Glob、Grep |
| Codex | `-a never`（Windows 用 `-s danger-full-access` 绕开独立沙盒账号导致的文件 ACL/断网问题，其他平台用 `workspace-write`） | `-a never`，只读沙箱（`read-only`） |
| dsh | `--approval-policy never`（Windows 用 `danger-full-access` 绕开受限令牌沙盒，其他平台用 `workspace-write`） | 同一审批策略，只读权限（`read-only`） |

在 Windows 上，派工器还会自动补齐缺失的 PowerShell / System32 终端目录到子进程 `PATH`，并在 `PATH` 被外部宿主（如 WorkBuddy 沙盒）裁剪时按标准安装位置/卸载注册表回退查找客户端入口。旧命令中的 `--approval auto` 和 `--approval skip` 都按免审批执行。读写范围由 `--edit` 决定。若操作仍被拒绝，核对客户端原始错误、系统权限和任务范围；缺少业务决定时按下节交回主 agent。

## 子任务提问与续办

1. 子 agent 遇到影响交付的决定时，先查简报、附件和项目。仍有缺口，在最终答复首行单独写 `MANYAGENT_NEEDS_INPUT`，正文列出问题、已查证的事实、建议和已有改动。执行被工具权限阻塞时按简报报告操作和原始错误。
2. 主 agent 收到 `needs_input`（退出码 3）后读 `question.md`，或执行 `status --job "<原单>"` 查看问题。暂停依赖这份结果的下游，独立任务可继续。主 agent 先核对用户原话、项目约定、上游回执和已有授权，能判断就直接决定。只有仍缺少会改变交付的事实、偏好或授权时，才在发起对话向用户集中询问，并等待回答。若子 agent 忘记标记、把阻塞问题写进普通回执，验收时同样拦下，按上述规则决定后带上原单材料重派。
3. 将决定写入 UTF-8 文件并运行下列命令。派工器在同组 `<原单名>-reply` 新开一次原客户端执行，沿用工作区、权限、原简报和附件快照，带上问题和决定。继续跟进这张续单；重复答复同一张原单时，查看已有续单。拿到并核验续单的 `result.md` 后再派依赖它的任务。

   ~~~text
   python -B "<技能目录>/scripts/dispatch.py" respond --job "<原单>" --decision "<主 agent 的决定.md>"
   ~~~
