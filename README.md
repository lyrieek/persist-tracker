# Persist Tracker

用 **React + visx + Fastify + DuckDB** 重塑 WinDirStat 的**本地优先（Local-First）Web 应用**：
传统工具有限于"一次性扫描 + 静态画图"，而引入 DuckDB 后，磁盘变成了一个可交互的
**文件系统数据仓库**——聚合、排序、过滤下推到列式引擎毫秒级完成。
完整构想见 [PLAN.md](./PLAN.md)；当前代码已完成 PLAN 的**第一、二阶段**。

![Node](https://img.shields.io/badge/Node-%E2%89%A520-5FA04E) ![pnpm](https://img.shields.io/badge/pnpm-12-FF6D4A) ![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6)

## 目录

- [功能概览](#功能概览第一阶段已实现)
- [快速开始](#快速开始)
- [两种运行模式：服务端 vs 静态部署](#两种运行模式服务端-vs-静态部署)
- [操作指南](#操作指南)
- [多皮肤 UI](#多皮肤-ui)
- [多语言](#多语言)
- [Tag 系统](#tag-系统核心能力)
- [快照格式](#快照格式)
- [架构](#架构)
- [服务端 API](#服务端-api)
- [开发指南](#开发指南)
- [路线图](#路线图)
- [已知取舍](#已知取舍与后续阶段)

## 功能概览（第一阶段已实现）

| 能力           | 状态 | 说明                                                                                          |
| -------------- | ---- | --------------------------------------------------------------------------------------------- |
| 三联视图       | ✅   | 虚拟滚动目录树（左）· Squarified Treemap（中）· 扩展名统计 / Tag 表（右），悬停与选中三处联动 |
| Treemap 下钻   | ✅   | 双击目录下钻、面包屑回退、剪枝合并（小文件打包为 "Others"，单屏节点上限可调）                 |
| 着色模式       | ✅   | 按 Tag（子树主导）/ 按扩展名 / 按新旧热力（青→绿→黄→红）/ 按类型分组                          |
| 经典垫片       | ✅   | 可选的 WinDirStat 式 3D 高光阴影质感                                                          |
| 多皮肤 UI      | ✅   | 4 套皮肤（午夜蓝 / 极地白 / 苔藓绿 / 暮紫），即时切换 + 持久化                                |
| 多语言         | ✅   | zh-CN / en-US 完整翻译（含全部 Tag 名），切换即时生效 + 持久化                                |
| Tag 系统       | ✅   | 自动规则打标 + 手动打标 + 自定义 Tag + 忽略 + 变化监听（历史采样 + 差分）                     |
| 静态打包部署   | ✅   | 编译期模式开关：静态产物不含任何扫描/fetch 代码，拖入快照即可分析                             |
| 本地扫描服务   | ✅   | Fastify + 并发目录遍历 + SSE 进度推送 + 取消；结果存 DuckDB（失败自动回退内存）               |
| 快照导入/导出  | ✅   | JSON（可 zip）导出/拖入；手动 Tag 随快照迁移                                                  |
| 压缩包直读     | ✅   | 支持 `.zip`（Central Directory）与 `.tar`（512B 头）零解压读取内部结构，浏览器拖放与 CLI 通用 |
| 系统文件操作   | ✅   | 打开所在位置 / 复制路径 / 移入回收站（白名单校验 + 二次确认 + 增量更新，免重扫）              |
| 扫描体验       | ✅   | 取消保留部分结果、跳过名单（依赖/VCS）、最近路径历史、跳过计数                                |
| 三联全联动     | ✅   | 悬停互高亮（含滚动定位）、扩展名悬停高亮/点击过滤、键盘导航、Esc 返回、面板可拖宽可折叠       |
| CLI 与持续监听 | ✅   | 单命令启动并打开浏览器；`--watch` 服务端定时重扫 + Tag 历史落盘                               |

未在第一、二阶段做的（见路线图）：Parquet 时间机器对比、开发者缓存雷达、
重复文件嗅探、浏览器直读 `.duckdb`/`.parquet`。

## 快速开始

环境要求：**Node ≥ 20**、**pnpm ≥ 12**。

```bash
pnpm install

# 一体化开发（推荐）：@fastify/vite 单进程同时伺服前端(HMR)与 API，无需两个终端
pnpm dev                  # http://127.0.0.1:8787（页面与 /api 同源，扫描即用）

# 纯前端模式（仅演示数据/静态快照，无扫描；静态部署的本地预览等价物）
pnpm dev:ui               # http://localhost:5173

# 生产运行
pnpm build                # 构建前端到 dist/client/（附带 vite.config.json 运行时配置）
pnpm start                # --prod：Fastify + @fastify/vite 托管 API 与构建产物 -> http://127.0.0.1:8787

# CLI 单命令启动：可选传目录或压缩包（.zip / .tar），启动即扫描
pnpm cli -- D:\project                    # 扫描目录并打开 http://127.0.0.1:8787
pnpm cli -- D:\backup.zip --top           # 终端直接输出压缩包内 Top 条目并退出
pnpm cli -- D:\logs.tar --json            # 终端输出 JSON 摘要并退出
pnpm cli -- D:\project --no-open          # 不打开浏览器
pnpm cli -- D:\project --watch=60         # 每 60s 重扫，Tag 历史写 .persist-tracker/server-tag-history.json

# 静态部署构建（产物 dist/ 可丢给任意静态服务器）
pnpm build:static

# 测试 / 类型检查
pnpm test
pnpm typecheck
```

## 两种运行模式：服务端 vs 静态部署

模式是**编译期常量**（`__STATIC_MODE__` 由 Vite 在构建时替换并做死代码消除），
不是运行时判断——静态产物的安全边界由构建结果保证，而非仅 UI 隐藏：

|                      | 服务端模式（`pnpm build`）      | 静态模式（`pnpm build:static`）                           |
| -------------------- | ------------------------------- | --------------------------------------------------------- |
| 扫描磁盘             | Fastify 并发遍历，SSE 推进度    | 无此代码（已验证产物不含 `/api/scan`、`EventSource`）     |
| 数据来源             | 扫描目录或 `.zip`/`.tar` 压缩包 | 拖入 `.json` 快照、`.zip` / `.tar` 压缩包，或载入演示数据 |
| 部署形态             | 单进程本地服务                  | GitHub Pages / CDN / 任意静态文件服务器                   |
| 系统交互（后续阶段） | 打开目录、回收站等桥接接口      | 天然不可用，UI 明确灰显                                   |

**子路径部署**（如 GitHub Pages 项目站 `https://<user>.github.io/<repo>/`）：
设置 `VITE_BASE` 环境变量，资源 URL 会自动带上前缀：

```bash
# PowerShell
$env:VITE_BASE='/<repo>/'; pnpm build:static
# bash
VITE_BASE=/<repo>/ pnpm run build:static
```

典型工作流：在装有服务的机器上扫描 → 导出快照 JSON → 把 `dist/` 部署到静态站点 →
在任何浏览器拖入快照复现同一分析（手动 Tag 一并迁移）。后续阶段将接入浏览器端
DuckDB-WASM，静态頁可直读 `.duckdb` / `.parquet` 文件（前端结构已预留，见
`src/data/snapshot.ts`）。

## 操作指南

- **下钻**：双击 Treemap 目录区块，或双击目录树的目录行；顶部面包屑逐级回退；
  双击 "Others" 区块会放宽单屏节点上限展开细节。
- **选中联动**：点击目录树行、Treemap 区块或扩展名行，三视图同步高亮；左下角
  「选中项」面板显示路径、大小、修改时间与手动 Tag。**悬停同样跨视图联动**
  （树↔Treemap 互相高亮定位；扩展名行悬停高亮同类区块、点击设为持续过滤）。
- **键盘**（目录树聚焦时）：↑↓ 移动选择，←→ 展开/收起，Enter 进入目录；
  全局 Esc 返回上一级目录。左右面板可拖拽改宽、用面板头按钮折叠。
- **文件操作**（服务端模式）：目录树右键菜单或「选中项」按钮可打开所在位置、
  复制路径、移入回收站；仅限扫描根目录内路径（根目录本身受保护），确认后界面
  即时增量更新。静态模式下这些按钮灰显。
- **筛选树**：目录树顶部的路径筛选框按子字符串过滤并按大小排序。
- **拖入数据**：把 `.json` 快照、`.zip` 或 `.tar` 压缩包拖到窗口任意位置松开即载入（全窗口拖放高亮提示）；若 `.zip` 内含 `snapshot.json` 则按快照恢复，否则直接解析压缩包内部文件树。
- **导出**：工具栏「导出快照 JSON」把当前分析（含手动 Tag）下载为文件。

## 多皮肤 UI

四套皮肤，每套由一组 CSS 变量令牌（背景/面板/边框/文字/强调色…）加 Treemap
配色构成，定义在 `src/theme/skins.ts`：

| 皮肤              | 风格     | 默认垫片 |
| ----------------- | -------- | -------- |
| 午夜蓝 `midnight` | 深蓝暗色 | 开       |
| 极地白 `arctic`   | 明亮浅色 | 关       |
| 苔藓绿 `moss`     | 深绿暗色 | 关       |
| 暮紫 `royal`      | 紫调暗色 | 关       |

右上角色板按钮即时切换（悬停看名称），选择持久化在 localStorage
（`persist-tracker:store`）。**Tag 的颜色是语义色**（如视频=红、代码=蓝），
随 Tag 定义而非皮肤变化——换肤不改变数据含义。

## 多语言

i18next + react-i18next（`src/i18n/`）：

- 内置 `zh-CN` / `en-US` 两份完整 locale（全部 UI 文案与内置 Tag 名均走翻译键）。
- 右上角下拉切换即时生效并持久化；首次启动按浏览器语言自动选择。
- 新增语言：增加 `src/i18n/locales/<lang>.json` 并在 `src/i18n/index.ts`
  的 resources 与 `SUPPORTED_LANGS` 中注册即可。

## Tag 系统（核心能力）

`src/domain/tags.ts` 是与 UI 解耦的纯逻辑引擎（有单元测试）；右侧「Tag 表」
即其管理界面。每个条目最终得到一组 Tag（手动 ∪ 自动，按定义优先级排序），
忽略的 Tag 一律排除。

### 自动打标（内置 16 类）

| Tag    | 规则                     | Tag      | 规则                                            |
| ------ | ------------------------ | -------- | ----------------------------------------------- |
| 视频   | 扩展名 mp4/mkv/…         | 依赖目录 | 路径段 = `node_modules`/`.venv`/`__pycache__`/… |
| 音频   | mp3/flac/…               | 构建产物 | 路径段 = `dist`/`build`/`target`/`.next`/…      |
| 图片   | png/jpg/…                | 缓存     | 路径段 = `.cache`/`cache`/`.m2`/…               |
| 压缩包 | zip/7z/…                 | 版本控制 | 路径段 = `.git`/`.hg`/`.svn`                    |
| 代码   | ts/py/rs/…               | 日志     | 扩展名 `.log`                                   |
| 文档   | pdf/docx/md/…            | 临时文件 | 名称含 `tmp`/`temp`/`.part`/`~`                 |
| 可执行 | exe/msi/dll/…            | 大文件   | ≥ 100 MB                                        |
| 数据库 | db/sqlite/duckdb/parquet | 陈旧     | 修改时间距今 ≥ 365 天                           |

规则匹配的是**路径段**（如文件在 `node_modules/` 下即继承"依赖目录"），
目录本身命中其名称规则。子树主导 Tag（该子树中字节数最大的 Tag）驱动
目录区块的着色；优先级数值越小着色越优先。

### 手动打标

「选中项」面板中给任意文件/目录添加标签芯片：**给目录打标会继承到其全部子树**。
手动标记存 localStorage，并随快照导入/导出迁移（多快照按路径合并去重）。

### 自定义 Tag

Tag 表「新建自定义 Tag」创建任意规则（扩展名/名称/名称包含/路径包含/
大小下限/年龄下限/正则）+ 颜色；可编辑、删除（删除时同步清理其手动标记与
监听/忽略状态）。内置 Tag 不可删，可整体启用/禁用。

### 忽略 Tag

行内忽略开关（⊘）：被忽略 Tag 不参与 Treemap 着色、目录树圆点与监听统计
（表格中以删除线标注），随时可恢复——适合过滤掉不关心的维度（如只看大文件时忽略"陈旧"）。

### 监听 Tag 变化（持续监控）

开启行内监听开关（●）后，**每次载入/扫描新快照**都会：

1. 与上一个采样点计算差分：增减字节、增减文件数、百分比（记为"新增数据"
   若此前为 0），在 Tag 表与「Tag 监听」页签以 ▲▼ 徽章展示；
2. 把当前总量追加进持久化历史序列（localStorage 保留最近 200 点/Tag），
   监听页以柱状迷你图展示趋势（当前点描边）。

服务端模式下可开「自动重扫」（30s/60s/300s）周期扫描同一目录，Tag 时间线随之
持续生长。静态模式下监听以"每次拖入快照"为采样点，适合离线对比多次导出的快照。

### Tag 表本身

按命中总字节降序：颜色点 + 名称 + 来源徽记（内置/自定义）· 规则说明 ·
文件数 · 总大小 · 占比条 · 差分徽章 · 忽略/监听/启用开关 · 操作（搜索框过滤）。

## 快照格式

所有模式最终消费同一种扁平结构（`src/domain/types.ts`）：服务器写、
静态页读、导出即此格式。路径一律用 POSIX 分隔符；目录 `size` 恒为 0，
大小由前端按文件自底向上聚合。

```jsonc
{
  "format": "persist-tracker@1",
  "id": "scan-xxxx",
  "label": "project",
  "root": "D:/project",
  "generatedAt": 1765000000000,
  "source": "server", // server | static | demo
  "entries": [
    {
      "path": "D:/project/src/index.ts",
      "parent": "D:/project/src",
      "name": "index.ts",
      "isDir": false,
      "size": 1234,
      "ext": "ts",
      "mtime": 1764990000000,
      "depth": 2,
    },
  ],
  "manualTags": { "D:/project/dist": ["build-output"] }, // 可选
}
```

导入时解析器宽容补全（缺失的 parent/ext/depth 由路径推导），但 `entries`
数组与 `path` 必需；若拖入 `.zip` 中包含 `snapshot.json`（或少数文件且为合法快照 JSON）则按快照导入，否则按普通 `.zip` 压缩包解析内部目录树；`.tar` 同理直接解析为虚拟目录树。

## 架构

```
┌──────────────────────────── 浏览器 ────────────────────────────┐
│  Header(皮肤/语言)  Toolbar(扫描/导入/着色/上限)                │
│  ┌──────────┬────────────────────────────┬──────────────────┐  │
│  │ 目录树    │  Treemap (下钻/剪枝)        │ Tag 表 / 监听 /  │  │
│  │ 虚拟滚动  │  按 Tag·扩展名·新旧 着色    │ 扩展名统计(页签) │  │
│  │ 选中面板  │                            │                  │  │
│  └──────────┴────────────────────────────┴──────────────────┘  │
│        ▲ 状态: zustand (persist)      ▲ i18n / theme            │
├────────┼───────────────────────────────────────────────────────┤
│  数据层: Snapshot(JSON/ZIP) | 演示数据 | 服务端扫描客户端        │
│  领域层: 树构建 / Tag 引擎 / Squarified 布局 (纯函数 + 单测)     │
└──────────────────────────────▲──────────────────────────────────┘
                               │ 静态模式到此为止（无下行）
┌──────────────────────────────┴──────────────────────────────────┐
│  服务端: Fastify                                               │
│  并发扫描器 ──SSE 进度──► 任务状态                              │
│       │              DuckDB(entries 宽表 → SQL 聚合)           │
│       └──────────────► 快照下发 / 统计查询                      │
│  @fastify/vite: 开发期同进程跑 Vite 中间件(HMR)，生产托管构建产物 │
└─────────────────────────────────────────────────────────────────┘
```

### 目录结构

```
src/domain/     纯逻辑: 类型 / 树构建与剪枝 / Tag 引擎 / Squarified 布局 / 格式化（单元测试同目录）
src/data/       演示数据集生成、快照解析(JSON/ZIP)与导出
src/state/      zustand 仓库：快照派生数据(树/条目Tag/统计/差分) + Tag 偏好 + 历史（部分持久化）
src/api/        服务端扫描客户端（SSE + 结果拉取）；静态构建中被编译剔除
src/theme/      四套皮肤：CSS 变量令牌 + Treemap 配色
src/i18n/       zh-CN / en-US locale 与初始化
src/components/ Header / Toolbar / TreePanel / TreemapView / SelectionInfo / SidePanel
server/         Fastify + @fastify/vite: 扫描任务与 SSE、DuckDB 存储层、前端托管(开发/生产)
```

### 关键设计点

- **扁平宽表而非内存树**：扫描只产生条目流，树与各类聚合（主导 Tag、
  扩展名统计、Tag 统计）在加载时统一从条目派生；DuckDB 侧为同结构的一张表，
  SQL 完成扩展名统计与按层查询（`/stats`），与 PLAN「文件系统数仓」定位一致。
- **视觉剪枝**：单屏节点超过上限时最小的若干块合并为一个灰色 "Others"
  （双击放宽上限展开），避免数万 SVG/矩形节点卡死页面。
- **浏览器性能红线（LCP / INP 与防卡死）**：开发过程中持续警惕浏览器的 **LCP**（Largest Contentful Paint）与 **INP**（Interaction to Next Paint），严禁任何会卡死主线程或触发数百 MB 全量数据拉取的设计：
  1. **禁止大包全量拉取**：历史快照对比（`GET /api/scans/diff`）等重计算一律下推到服务端 DuckDB 完成，前端只接收精简候选集（数十 KB）与汇总指标；加载超大历史快照（> 50,000 条目）时服务端默认执行无损容量裁剪（保留 `depth ≤ 4` 目录与 `≥ 512 KB` 文件，小文件按父目录聚合）并启用 `gzip` 压缩（仅在显式传 `?full=1` 时返回未裁剪原包），防止数百 MB JSON 阻塞网络与 `JSON.parse`。
  2. **避免主线程长任务**：服务端禁止对几十万条目调用慢速 `localeCompare`；前端目录树与扫描网格使用虚拟滚动，Treemap 限制单屏节点数，筛选/Tag 偏好变更仅做局部重算。
- **派生数据单次计算**：条目 → entryTags → 树形 + tagBytes 自底向上标注 →
  stats/ext/deltas，在 store 的 `loadSnapshot` 中统一完成；Tag 偏好变更
  （忽略/手动/自定义增删）走 `recomputeTags` 快速重算，无需重载快照。
- **编译期模式分离**：前端从不 import 服务端代码；`STATIC_MODE` 为构建期替换的
  布尔字面量，静态产物经验证不含扫描路径（见上方模式表）。

宿主层按 PLAN 采用 `@fastify/vite` 一体化：开发期 Fastify 进程内挂载 Vite
中间件（HMR），生产期由插件读取构建时写入的 `dist/vite.config.json` 伺服产物，
页面与 `/api` 恒同源（无代理层、无 502 网关）；静态部署路径不加载任何服务端代码，
与一体化进程完全解耦。`pnpm dev` 即一体化入口，`pnpm dev:ui` 为纯前端预览。

## 服务端 API

服务端仅绑定 `127.0.0.1`（`HOST`/`PORT` 环境变量可覆盖），工具定位为本地单机运行。

| 方法与路径                              | 说明                                                                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET /api/health`                       | `{ mode, duckdb, store }` 探活与存储模式                                                                   |
| `POST /api/scan` `{ path, skipNames? }` | 创建扫描任务（`skipNames` 为跳过的目录名，如 `node_modules`），返回 `{ jobId }`                            |
| `GET /api/scan/:id/events`              | SSE：`progress{found,bytes,currentPath}` → `done{count,skipped}` / `error{message}`                        |
| `POST /api/scan/:id/cancel`             | 取消任务；已扫条目仍可经 result 取回（快照 `partial: true`）                                               |
| `GET /api/scan/:id/result`              | 返回快照 JSON（>5万条目默认裁剪并 `gzip` 压缩；传 `?full=1` 返回完整包；404 未知任务，409 仍在运行或出错） |
| `GET /api/scan/:id/stats?path=`         | DuckDB 聚合：总条目数、扩展名统计、可选的某层子条目列表                                                    |
| `GET /api/scans`                        | 列出已保存的历史扫描记录与 DuckDB 体积                                                                     |
| `GET /api/scans/diff?prev=&curr=`       | DuckDB 服务端直算两次扫描差分（KPI、增减目录、最大新增文件），免全量拉取                                   |
| `GET /api/scans/:id`                    | 加载已保存扫描快照（>5万条目默认裁剪并 `gzip` 压缩；传 `?full=1` 返回完整包）                              |
| `POST /api/fs/open` `{ path }`          | 在系统文件管理器中打开/定位（仅扫描根目录内；越界 403 `outside-root`）                                     |
| `POST /api/fs/trash` `{ path }`         | 移入系统回收站（根目录受保护 403 `root-protected`；成功后 DuckDB 同步增量删除）                            |
| `GET /api/watch/history`                | `--watch` 模式下服务端 Tag 历史（`.persist-tracker/server-tag-history.json`）                              |

存储层（`server/store.ts`）：通过 `@duckdb/node-api` 建 `entries` 宽表并预处理
语句批量写入（bind+Varchar/BigInt/Boolean 接口）；原生模块不可用时自动回退到
等价实现的内存存储，接口行为一致。

## 开发指南

| 命令                                             | 说明                                                                                                                 |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                       | 一体化开发：`tsx watch server/index.ts`，@fastify/vite 在同进程提供 HMR 前端与 `/api`（:8787），改服务端代码自动重启 |
| `pnpm dev:ui`                                    | 纯前端 Vite（:5173）：演示数据与静态快照可用，扫描按钮会提示服务未运行                                               |
| `pnpm build` / `pnpm build:static`               | 服务端模式（产物到 `dist/client/` + `vite.config.json`）/ 静态模式（产物到 `dist/`）构建，均先跑 `tsc --noEmit`      |
| `pnpm start`                                     | 生产运行 `tsx server/index.ts --prod`（需先 `pnpm build`，插件托管构建产物）                                         |
| `pnpm test`                                      | vitest：Tag 引擎、树构建/剪枝、Squarified 布局、ZIP/TAR 压缩包解析、路径白名单、扫描器等 46 个用例                   |
| `pnpm cli -- <path> [--no-open] [--watch=<sec>]` | 单命令：启动服务、（可选）启动即扫描该目录、打开浏览器、持续监听                                                     |
| `pnpm typecheck`                                 | 全工程（含 server）严格类型检查                                                                                      |

约定：`src/domain/` 保持纯函数、无 React/IO 依赖，新逻辑先补测试；
新 UI 文案必须进 locale 文件（两种语言同步添加）；新增内置 Tag 在
`BUILTIN_TAGS` 加定义并在两份 locale 中加 `tags.<id>` 键；新增皮肤在
`SKINS` 增加条目（`SkinId` 联合类型随之扩展）即可。

注：项目使用 Preact 的 React 兼容层（`react`/`react-dom` 以 npm alias 指向
`@preact/compat`），以获得更小的运行时体积。

## 路线图

- **第一阶段（已完成）**：骨架与通路 —— 三联视图、Treemap 下钻与剪枝、
  多皮肤、多语言、静态/服务端双模式、Tag 系统、DuckDB 存储与统计。
- **第二阶段（已完成）**：经典体验补全与压缩包接入 —— 系统交互桥（打开所在位置/复制路径/
  移入回收站，根目录白名单 + 二次确认 + 免重扫增量更新）、三视图悬停全联动与
  键盘导航、扩展名悬停高亮/点击过滤、扫描部分结果保留与跳过名单、最近路径历史、
  右键菜单、面板可拖宽可折叠、CLI 单命令启动、`--watch` 服务端持续监听、
  `.zip`/`.tar` 压缩包零解压解析（浏览器拖放 + CLI/服务端扫描）。
- **第三阶段**：降维打击特性 —— Parquet 快照与时间机器差分视图、
  开发者缓存雷达、时间热力图独立视图、重复大文件嗅探、
  浏览器直读 `.duckdb`/`.parquet`（DuckDB-WASM）、单命令 CLI 启动器。

## 已知取舍与后续阶段

- 服务端模式对超大快照（>5万条目）默认在服务端聚合小文件并启用 `gzip` 压缩下发；按层级懒加载（`children` 接口下推）将作为后续演进，届时连 50 万级快照的初次加载也无需传输任何裁剪后大包。
- Treemap 渲染为 HTML 矩形（垫片渐变/文字截断更可控），布局为自实现的
  Squarified 纯函数（经单元测试保证面积守恒与不重叠）；`@visx/hierarchy`
  仍保留在依赖中用于层级求和语义。
- 服务端路径安全：仅监听回环地址；文件操作接口按已扫描根目录白名单校验
  （路径需位于某个扫描根之内，根目录本身禁止移入回收站）。
