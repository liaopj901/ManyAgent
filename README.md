# ManyAgent Windows 桌面工作台

双击 `ManyAgent-desktop.exe` 打开最大化的 Windows 工作台。界面使用 React、Ant Design 和 AntV G6，并由内嵌 WebView2 离线加载；工作流记录和派单仍由 Go 读取与处理。关闭窗口会退出工作台。

可以在 Antigravity、Codex、Claude Code 或 DeepSeek Harness 的交互对话里点名执行者，由发起对话派单、跟进并验收。可复制的指令、桌面截图和记录管理方法见[中文使用指南](docs/使用指南.md)。

## 查看复杂工作流

- 每次派单单独占一个节点。主图显示任务、回执、异常和输入文件，依赖链向右延伸。点击节点或连线可以查看原文，点「收起」将空间还给画布。
- 拖动平移，普通滚轮上下滚动画布且倍率不变，按住 Ctrl+滚轮以鼠标位置为中心缩放；离开画布后历史、详情等区域继续使用自身滚动。切换对话会在本次运行内记住各自的倍率和位置。点击事件、搜索定位或展开详情都会保留当前倍率。「适应」重新取景。
- 连线沿列间空隙转弯。悬停或选中节点可以追踪它的关联线，点击连线可打开交互详情。右下角的小地图可以跳转。搜索框按任务名、客户端、模型、工具名或状态定位，再按回车切换到下一个匹配项。
- 选中任务，点击「执行记录」可查看这张派单的工具明细。定位事件时仅展开选中项，已有节点保留坐标。实时轮询仅在数据变化时更新拓扑。运行节点的入线上有沿箭头方向移动的光点，卡片左上角显示转动的状态环。暂停回放或关闭 Windows 动画效果后切换为静态标志。手动缩放和平移后可以继续跟进同一节点。
- 「时间线」按时间列出派发、交接和结果，双击一行可以定位。「回放」按记录推进，支持暂停、拖动和返回实时。

任务卡分开展示模型和思考强度，长模型名可点击查看全名。没有本次强度记录时显示「强度未上报」。卡片同时显示当前阶段和已结束的工具调用数。详情显示运行时长，收到计划总数时显示已完成项及进度条。Markdown 回执、简报与事件支持Markdown 预览，可切换原文或复制。

## 派发与跟进

「新建派单」调用当前用户已安装的 `local-agent-dispatch/scripts/dispatch.py`。选择执行者，填入工作区和简报，可以勾选当前工作流中的多份成功回执。写入工作区需要勾选相应权限。每次提交创建一个新的任务目录，派工器沿用客户端自己的模型与账号。派单没有执行时长上限。子进程运行期间，即使长时间没有输出或某次工具调用出错，任务仍显示「执行中」。子进程退出并报告任务失败后，工作台才显示「失败」。缺少最终回执或进程异常中断时显示「已中断」。

派工器仍接受旧命令中的 `--timeout 1200`，该数值对新派单和续单均无效。

任务执行中可以停止。成功回执的「交给下游」会预选该份材料。失败任务可打开原始错误和简报，修改说明再派一单。「已交回」表示客户端返回了答复，验收仍由负责人完成。

## 接入聊天派工

本项目随附完整的 [local-agent-dispatch 技能](skills/local-agent-dispatch/SKILL.md)，包含派工脚本和 ManyAgent 观测模块。它按聊天里指定的分工调用 agy、Claude Code、Codex CLI 或 DeepSeek Harness，并把上游回执传给下游。

在新电脑上装好 Python 和要使用的客户端，完成客户端登录或凭据配置后，从项目根目录运行一次以下命令，将项目副本同步到四个客户端的用户技能目录。安装后打开新的交互对话。

```powershell
python -B integration/install_skill.py
```

DeepSeek Harness 的派工入口需要能被系统发现。把 `dsh` 所在目录加入 `PATH`，或者在每台机器上设置 `TEAM_DSH_BIN` 指向实际入口文件。派工器不会依赖其他机器的安装路径。旧配置中的 `TEAM_DEEPSEEK_BIN` 仍然受支持。

```powershell
# 当前 PowerShell 会话
$env:TEAM_DSH_BIN = 'C:\Tools\dsh\dsh.cmd'

# 持久保存到当前用户环境变量
[Environment]::SetEnvironmentVariable('TEAM_DSH_BIN', 'C:\Tools\dsh\dsh.cmd', 'User')
```

`DSH_HOME` 只用于定位 dsh 的配置、凭据和会话目录。它与 `TEAM_DSH_BIN` 分别负责配置目录和可执行文件路径。

项目副本已接入观测模块。如果机器上已有较早安装的派工器，可以单独更新其观测模块。

```powershell
python -B integration/connect.py
```

四个客户端通过技能发起的派单都会在启动执行端时自动登记父目录。工作台每秒检查当前工作流及新登记的目录。派发事件的详情显示发起客户端，模型与思考强度证据按执行任务写入 `events.jsonl`。点击节点可阅读完整模型名和强度来源，回放只呈现当时已观测的记录。

- Antigravity 使用本次初始化事件或该会话的本地生成元数据，同时保留公开工具交互。
- Claude Code 使用主会话的结构化事件。Codex CLI 使用本次进程的启动横幅。
- DeepSeek Harness 在运行时按本次会话 ID 读取助手消息的模型和请求头中的思考强度，交回时再次核对。压缩会话需要 Python 3.14 或 Python 的 zstandard 包。
- 强度只取本次运行明确上报的值：Codex 横幅的 `reasoning effort`、Claude Code 初始化帧的 `effort`、agy 初始化事件或生成元数据、DeepSeek Harness 请求头的 `reasoningEffort`。旧记录、协议未提供或不一致时显示「强度未上报」，不按模型名或客户端配置猜默认值，也不读取或展示思考正文。
- 缺少可核对记录的模型显示为「模型未上报」。

左侧「对话历史」按发起项目分组。点击项目标题可以折叠或展开，重启后保留折叠状态。项目和组内会话都按最近派单、执行事件或状态更新时间倒序排列。旧记录按唯一执行工作区归组，涉及多个工作区或缺少路径的各自单列。单击一项即可切换拓扑。选中后可在左下角重命名或移除。移除只影响对话列表，派单文件保留，运行中的任务继续执行。以后通过「＋ 目录」重新选择原文件夹即可恢复。

既有任务通过「＋ 目录」接入。选中包含多个任务子目录的父目录，每个子目录里应有 `status.json`。也可以在启动时传入目录。

```powershell
.\ManyAgent-desktop.exe -jobs 'D:\project\jobs' -name '项目协作'
```

Windows 下数据源登记在 `%APPDATA%\ManyAgent\sources`，默认的「本机派单」记录在 `%APPDATA%\ManyAgent\jobs`。自定义环境变量 `MANYAGENT_HOME` 可切换这两个目录的根位置。复用原派工器需要 PATH 中的 Python 及已配置的本机客户端。安装 WebView2 Runtime 后即可离线查看历史记录。

要移除聊天派工观测模块，在项目根目录运行 `python -B integration/connect.py --remove`。安装脚本支持通过 `--scripts` 指向其他技能脚本目录。

## 整窗工作台

桌面端使用 `ui/` 下的 React + Ant Design 工作台，中央拓扑由 AntV G6 绘制。Go 宿主通过 WebView2 消息桥提供本机记录、派单、停止、目录选择与回放数据，前端资源嵌入 exe，启动不需要 Node、开发服务器或网络。

```powershell
cd ui
npm install          # 首次生成唯一 package-lock.json
npm ci
npm run typecheck
npm test
npm run build        # 输出 ui/dist/
```

前端依赖由 `ui/package-lock.json` 锁定，构建资源全部本地打包，不使用 CDN 或远程字体。组件、宿主接口与键盘约定见 [ui/README.md](ui/README.md)。构建前先生成 `ui/dist/`，Go 编译会将其嵌入 exe。开发模式在普通浏览器中使用样例数据；生产构建缺少本机桥时会显示连接错误，不会展示演示数据。

## 从源码运行

```powershell
go test ./...
go run .
go build -trimpath -ldflags '-H windowsgui' -o ManyAgent-desktop.exe .
```

Go 最低版本为 1.24。构建前结束当前正在运行的同名可执行文件。

桌面宿主和本机业务使用 Go 与 Win32。桌面端需要 Microsoft Edge WebView2 Runtime。缺少运行时或页面启动超时时，窗口会显示启动失败原因。Windows amd64 资源已包含在源码中，更换图标或清单时运行以下命令。

```powershell
go run github.com/akavel/rsrc@v0.10.2 -manifest ManyAgent.manifest -ico ManyAgent.ico -o manyagent_windows_amd64.syso
```
