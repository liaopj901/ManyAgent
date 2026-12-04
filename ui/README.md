# ManyAgent 工作台（ui/）

整窗 WebView2 内的 React + TypeScript + Ant Design 工作台，中央拓扑由 `@antv/g6` 5.x 组件承载。生产产物固定输出到 `ui/dist/`，由 Go 宿主嵌入；运行时不依赖 Node、开发服务器、CDN 或远程字体。

## 状态

这是整窗前端、主题、外壳与集成入口。G6 图组件和详情、回放、派单组件已经接入，装配点只有 `src/app/components.ts`：

| 模块 | 归属 | 集成状态 |
|---|---|---|
| `src/bridge/` | WebView2 传输与开发样例 | `createHost()`、消息校验和样例宿主已接入；Go 宿主嵌入 `ui/dist/` 并承载整窗页面 |
| `src/graph/GraphBoard.tsx` | AntV G6 画布 | `GraphBoardHandle` 通过 ref 接收有序补丁 |
| `src/features/` | 详情、回放与派单 | `DetailPanel` / `ReplayBar` / `DispatchDialog` 已接入 |

`src/app/host.ts` 通过 `src/bridge` 的 `createHost()` 连接 WebView2 消息桥，并保留旧 `window.manyAgentHost` 客户端兼容。开发模式在 WebView2 外使用桥接样例，生产构建缺少宿主时显示连接错误，不会把演示数据当成真实记录。

## 命令

```powershell
cd ui
npm install          # 首次生成唯一 package-lock.json；随后提交该文件
npm ci               # 干净环境复现（必须已有 package-lock.json）
npm run typecheck
npm test
npm run build        # 先 typecheck，再输出 ui/dist/
```

要求在 Node 20.11+、npm 10+ 下执行。`npm run dev` 只用于本机预览；发布构建不读取网络资源。

`package-lock.json` 已生成。验收结果与尚未完成的桌面实测见 [VERIFY.md](VERIFY.md)。

## 目录

```text
ui/
  index.html
  vite.config.ts
  src/
    main.tsx                 唯一渲染入口
    app/
      App.tsx                整窗布局、快捷键、弹窗状态
      components.ts          唯一装配点（图与业务组件在这里导入）
      contracts.ts           页面组件使用的应用级契约
      host.ts                宿主选择点（正式 bridge / 开发样例）
      devHost.ts             可重放的两来源样例
      useWorkbench.ts        订阅、快照、代次、命令、选择去重
      graphIndex.ts          补丁顺序与只读索引
      projects.ts            按项目分组的对话历史
      search.ts              Enter 循环搜索
    shell/
      TopBar.tsx             来源、搜索、缩放、回放、详情、派单入口
      HistoryRail.tsx        项目分组、折叠、重命名、移除、导入
      GraphStage.tsx         画布、空状态、图例、小地图位、回放条位
      DetailDock.tsx         可收放的详情栏
      SourceDialogs.tsx      导入 / 重命名 / 移除
      StatusBar.tsx          连接、摘要、警告、快捷键
      slots.tsx              占位实现已移除，仅保留归属说明
    theme/
      tokens.ts              中文、字号、间距、状态色、画布主题
      antd.ts                Ant Design 变量
      global.css             整窗布局、焦点、窄窗收放、减少动效
```

## 组件契约

### GraphBoard

`src/app/components.ts` 导出：

```ts
<GraphBoard
  ref={graphRef}                 // GraphBoardHandle
  sourceId={sourceId}
  theme={graphTheme}             // 字号与状态色
  reducedMotion={boolean}
  onSelect={(selection) => ...}  // 只上报，不直接调宿主
  onViewport={(scale) => ...}
  onReady={() => ...}            // App 收到后才连接宿主
  onError={(message) => ...}
/>
```

`GraphBoardHandle` 提供 `applyPatch(patch)`、`fit()`、`zoom(factor, anchor?)`、`locate(id)`、`pan(dx,dy)`、`scale()`。补丁必须按到达顺序应用；`reset` 或 `sourceId` 变化时清空旧场景，先删边再删点、先加点再加边。App 只在宿主事件到达时调用 `applyPatch`，不经 React 状态批量合并补丁。

### 详情、回放与派单组件

`DetailPanel` 接收宿主确认后的 `selection`、`host`、`replay` 与 `onClose`，自行用 `detail.get` 按需读取正文；不得依据画布点击参数直接渲染，旧选择的迟到回复必须丢弃。`ReplayBar` 接收 `replay`、`host`、`sourceId` 并调用 `replay.play/pause/seek/exit`。`DispatchDialog` 接收 `open`、`host`、`sourceId`、`canDispatch`、`preset`。

### 协议与代次

- 首次连接：GraphBoard 挂载并 `onReady` → App `connect()` → `subscribe` → `host.connect()` → **一次** `requestSnapshot('initial')`。
- 重连：订阅保持，`connection: ready` 后 `requestSnapshot('reconnect')`；每轮先完整快照，再按序增量。
- 切源：`generation` 自增，所有命令和快照携带它；A→B→A 时旧 A 的快照与详情按代次和 `sourceId` 丢弃。
- 点选：一次命中只发一条 `selection.select`；详情只读宿主确认后的 `selection` 事件。
- 定位：搜索/时间线先 `locate`，宿主投影隐藏步骤并发新图，再由 App 调 `GraphBoardHandle.locate`。
- 视口：普通滚轮上下滚动画布且倍率不变，`Ctrl+滚轮` 围绕鼠标位置缩放，离开画布后历史、详情等区域保持各自滚动；图组件保存各来源倍率与中心；打开/收详情、刷新不重置；只有「适应」主动全图取景。

## 键盘与焦点

- `Enter`：搜索框内循环定位；`Home`：画布或页面焦点下适应全图；`Esc`：依次收起派单弹窗、目录弹窗、详情、移动端历史栏。
- 方向键：仅画布获得焦点时平移；输入框、模态框和画布使用各自的焦点区域，详情关闭后焦点回到画布。
- 所有可点节点/连线有可读 `aria-label`，项目组标题暴露 `aria-expanded`；状态栏用 `aria-live` 汇报连接与定位结果。

## 离线与嵌入

- `base: './'`，`assetsInlineLimit: 0`，构建资源全部落在 `dist/assets/`；不引用远程字体、图标或脚本。
- `index.html` 只加载本地入口；Ant Design 通过 npm 打包，不使用 CDN。
- Go 从 `ui/dist/` 嵌入 `index.html`、JS、CSS、字体与图标，并维持内容类型白名单、拒绝外部来源。启动需要 Microsoft Edge WebView2 Runtime。
