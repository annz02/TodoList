# TodoList

<p align="center">
  <img src="public/logo.png" alt="TodoList Logo" width="160">
</p>

<p align="center">
  <a href="https://github.com/annz02/TodoList-Ann/releases"><img src="https://img.shields.io/github/v/release/annz02/TodoList-Ann?style=flat-square&color=3b82f6" alt="Release"></a>
  <a href="https://github.com/annz02/TodoList-Ann/releases"><img src="https://img.shields.io/github/downloads/annz02/TodoList-Ann/total?style=flat-square&color=10b981" alt="Downloads"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8b5cf6?style=flat-square" alt="License"></a>
  <a href="https://github.com/annz02/TodoList-Ann/releases"><img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-06b6d4?style=flat-square" alt="Platform"></a>
  <a href="https://github.com/annz02/TodoList-Ann/stargazers"><img src="https://img.shields.io/github/stars/annz02/TodoList-Ann?style=flat-square&color=f59e0b" alt="Stars"></a>
</p>

TodoList 是一款基于 Vue 3、TypeScript 与 Tauri v2 (Rust) 构建的高性能桌面待办管理、独立悬浮便笺与开发者 AI 工作助理。

项目聚焦个人效能管理与开发者日常工作流：提供清单与月度日历双主视图、常驻屏幕右侧的独立书签便笺，并内置支持多轮工具调用的 AI Agent，全面打通待办、便笺与本地/远程 Git 代码仓库，支持一键生成结构化工作日报与周报。

## 功能矩阵

| 模块 | 核心能力 | 架构实现与边界 |
|---|---|---|
| 待办与日程管理 | 任务创建/编辑、多行详情备注、分类分组与历史分类快捷复用、起止时间规划、逾期天数徽标、搜索过滤、删除/清空 5 秒撤销保护、月度日历视图协同 | 前端响应式状态 + Rust 异步原子 JSON 持久化，跨窗口实时广播同步 |
| 独立便笺 & 桌面悬浮栏 | 便笺与待办彻底分离存储（`notes.json`）；书签式透明置顶窗口停靠屏幕右侧边缘；展开即编辑并自动保存；支持置顶、配色、一键转为待办及双向跳转 | Tauri 多窗口架构，`geometry.ts` 自动计算 DPI 与工作区下边界防遮挡 |
| AI Agent 工作台 | 自然语言增删改查待办与便笺（16+ 工具）；一键快捷指令（今日日报/本周周报/今日待办/便笺转待办）；多轮 ReAct 推理；内置免费检索 / 博查 / Tavily 联网检索与本地安全网页提取 | 模块化 `src/ai/*` 调度层，兼容 OpenAI Tool Calling 与 DeepSeek DSML；内置 Rust 代理回退通道 |
| Git 协同与日报/周报 | 关联本地 Git 目录或 GitHub/GitLab/Gitea 远程链接；支持单日及自定义日期区间（如本周/近 7 天）自动提取作者 Commit；生成结构化工作日报与周报 | Rust 异步执行 `git log`（Windows 无闪窗），一键在 VS Code 或浏览器中打开项目 |
| 桌面原生集成与安全 | 无边框自定义标题栏、系统托盘（含今日待办与逾期动态提示）、深浅色/跟随系统与 4 套主题色双窗同步、一键本地数据导出/导入备份（排除 API Key）、DOMPurify Markdown 净化、严格 CSP 与 SSRF/命令注入防护 | Tauri v2 原生能力 + Win32 `ShellExecuteW` + Rust 本地配置/会话存储与原子备份 |
| 自动升级 | 应用内检测新版本、跨版本聚合更新日志（Markdown 渲染）、带进度条的流式下载安装与 Minisign 公钥验签 | 基于 `tauri-plugin-updater` 与 GitHub Releases 自动化流水线 |

## 核心特性解析

### 1. 待办日程与高效管理
- **双主视图协同**：
  - **清单列表视图**：按分类分组展示任务，支持今日/已完成/全部视图、逾期天数醒目标记、实时关键词搜索，以及「已完成」一键清空与 5 秒撤销保护。
  - **月度日历视图**：直观展示跨天任务区间与完成态圆点，支持顶栏关键词筛选、单击查看当日总览、双击快速新建。
- **高效表单与快捷键**：内置双列滚轮日期时间选择器（自动约束起止时间合法性）、历史分类一键点选、全局快捷键（`Ctrl+N/S/E/D/W`，自动隔离输入框与弹窗）。

### 2. 独立便笺与桌面书签栏
- **边缘停靠与防遮挡**：无边框透明置顶窗口常驻屏幕工作区右侧，最多展示 5 个书签位与 `+N` 溢出汇总，支持收起为极窄唤醒条、60 秒闲置自动折叠，展开卡片自动钳制在任务栏上方。
- **即开即写 & 双向协同**：自动防抖保存并在切换/收起前自动落盘；一键「转为待办」通过 Rust 原子追加命令写入并建立双向关联，删除关联待办时自动解绑。

### 3. 模块化 AI 工作台与 Git 日报/周报
- **待办 + 便笺双域打通**：AI 可直接读写待办（`create_task`、`batch_create_tasks`、`update_task`、`complete_task`、`reopen_task`、`delete_task`、`query_tasks`、`get_today_tasks`、`get_period_summary`、`get_task_commits`）及独立便笺（`query_notes`、`create_note`、`update_note`、`convert_note_to_todo`）。
- **单日与多日周报**：后端 `get_git_commits` 支持单日与日期区间查询，配合新会话快捷胶囊，一键生成今日工作日报或本周工作周报。
- **安全与隐私优先**：
  - Markdown 渲染经 `DOMPurify` 严格净化，CSP 移除 `script-src 'unsafe-inline'`；
  - API Key 与历史会话统一存储在 Rust 本地数据目录（`app_local_data_dir`），避免 `localStorage` 明文暴露与 5MB 上限；
  - AI 代理默认开启严格 TLS 校验（内网自签名网关可在设置页显式开启兼容），网页抓取默认本地直连并逐跳校验重定向防 SSRF。

## 架构设计与技术栈

```
TodoList
├── Frontend (Vue 3 + TypeScript + Vite 8)
│   ├── Views & Components (App / CalendarView / NotesView / AIChatView / SettingsModal)
│   ├── AI Engine (src/ai/tools / helpers / prompt / executor)
│   ├── Desktop Sticky Notes (src/sticky/StickyNote / geometry)
│   ├── Composables (useAIConfig / useChatStream / useConversations / useAIAssistant / useUpdate / useTheme)
│   └── Utils & Tests (date / markdown / pathUtils / categoryColor + tests/*.test.mjs)
└── Backend Desktop Shell (Tauri v2 + Rust)
    ├── Async Atomic Storage (todos / notes / settings / ai_config / conversations / backup)
    ├── Git Subsystem (Single-day & date-range commit extraction)
    ├── Network & Search (Bing/Bocha/Tavily, SSRF-guarded fetch, TLS-verified AI proxy)
    └── Multi-Window, Dynamic Tray & Minisign Auto-Updater
```

| 层次 | 技术选型 | 说明 |
|---|---|---|
| **桌面运行时** | Tauri v2 | 基于 Rust 构建的轻量级跨平台桌面框架 |
| **前端框架** | Vue 3.5+ | Composition API 与 `<script setup>` 响应式开发 |
| **开发语言** | TypeScript + Rust | 全链路强类型约束与内存安全 |
| **构建与测试** | Vite 8 + `node:test` + `cargo test` | 毫秒级构建与前后端自动化单测覆盖 |
| **渲染与安全** | Marked + DOMPurify | GFM 流式渲染与严格 XSS 净化 |
| **热更新机制** | `tauri-plugin-updater` | 结合 Minisign 公钥签名与 GitHub Releases 流水线 |

## 安装指南

### Windows

前往 [Releases](https://github.com/annz02/TodoList-Ann/releases) 页面下载适合的安装包：

- **安装引导包**：下载 `TodoList_*_x64-setup.exe`，按向导指引完成安装。
- **MSI 安装包**：下载 `TodoList_*_x64_en-US.msi`，适用于静默部署与集中管理。

> **Windows SmartScreen 提示**：由于未购买商业代码签名证书，初次安装若提示“已保护你的电脑”，点击「更多信息」并选择「仍要运行」即可。

### macOS

前往 [Releases](https://github.com/annz02/TodoList-Ann/releases) 页面下载适合当前架构的 `.dmg` 镜像：

- **Apple Silicon (M系列芯片)**：下载 `TodoList_*_aarch64.dmg`。
- **Intel 芯片**：下载 `TodoList_*_x64.dmg`。

打开镜像并将 `TodoList.app` 拖入 `Applications` 应用程序文件夹。

> **macOS 安全提示**：如遇到“无法打开，因为无法验证开发者”，请前往「系统设置 -> 隐私与安全性」点击「仍要打开」，或执行：
> ```bash
> sudo xattr -dr com.apple.quarantine /Applications/TodoList.app
> ```

## 本地开发

### 环境要求
- [Node.js](https://nodejs.org/) (>= 20)
- [pnpm](https://pnpm.io/)
- [Rust](https://www.rust-lang.org/)（最新稳定版工具链）

### 常用命令

```bash
# 安装依赖
pnpm install

# 启动 Web 前端开发模式
pnpm dev

# 启动完整 Tauri 桌面端开发环境
pnpm tauri dev

# 运行前端单元测试
pnpm test

# 运行 Rust 后端单元测试
cd src-tauri && cargo test

# 前端类型检查与构建
pnpm build

# 打包桌面分发安装包
pnpm tauri build
```

## 贡献规范

本项目采用 **Conventional Commits** 提交规范：

```
<type>(<scope>): <subject>
```

- **type**：`feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`ci`、`chore`、`revert`。
- **scope**（可选）：变更模块，如 `ai-chat`、`calendar`、`notes`、`sticky`、`todos`、`tray`。
- **subject**：简洁祈使句英文说明，末尾不加句号。

## 开源协议

本项目基于 [MIT License](LICENSE) 协议开源。
