# dsh-git-branch

[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

DSH（DeepSeek Harness）插件：在输入框工具栏提供 git 分支与 worktree 操作，已适配 DSH 0.4.0-rc.1。

> 包名 `dsh-git-branch-manage`，插件 id `dsh-git-branch`，展示名「git 分支管理」。

## 功能

### 输入框分支工具栏

- 当前分支 chip 常驻输入框工具栏；会话目录不是 git 仓库时不渲染。
- IDEA 风格分支选择器：**本地分支 / 远程分支 / 工作树** 分组、分支搜索框、全部展开/折叠、一键定位当前分支。
- 分支行右键菜单：检出、跳转到该分支的工作树、新建、新建并检出、新建分支并创建工作树、重命名、删除、复制分支名 / 复制路径。
- 一键 **fetch**、**更新当前分支**、**推送当前分支**（无可推送提交时禁用）。
- 原地 `git switch`：失败时 toast 透出 git 原始错误并回显原分支；已被其他 worktree 检出的分支在菜单里预防性禁用。
- 会话启动后目录固定，切换只作用于当前会话自己的检出，不动主 checkout。

### worktree 隔离工作区

- 从分支行右键菜单创建工作树：复用已有工作树，或把当前分支切出新分支并隔离到独立 worktree；创建后注册为 DSH workspace 并打开空白会话。
- 工作树目录位于 `<repo>/.dsh/gitworktree/<规范化分支名>`：`/` → `-`，剔除 Windows 非法字符与尾随点/空格；并在 `<repo>/.git/info/exclude` 幂等写入 `/.dsh/gitworktree/`。
- 工作树行右键支持「跳到此工作树」「复制路径」「删除工作树」；删除前展示未提交文件数、领先上游提交数与会一并归档的会话数。
- 删除工作树走完整清理链路：先由 git 移除注册与目录（必要时 Windows 残留目录清扫），再归档该目录下的会话并注销 workspace；目录内仍有运行中会话时禁用删除，分支本身保留。

### 已移除的功能

为保持插件聚焦输入框分支操作，以下原上游功能未包含在本版本中：侧边栏 Git 管理面板、设置卡、凭据管理、网络探测与国内加速、远程地址管理、AI 提交工具及自动清理配置。

## 安装

将构建产物 `lib/` 或 npm 包 `dsh-git-branch-manage` 安装进 DSH 插件目录/配置中即可（宿主入口由 `cordis.patch.yml` 提供）。

peer 依赖（`@deepseek-ai/cordis`、`@deepseek-ai/dsh-host-webserver`）由 DSH 宿主提供，无需单独安装。

## 开发

```bash
pnpm install
pnpm run typecheck
pnpm test
pnpm run build:all
```

- 宿主入口：`src/index.ts`，HTTP 路由逻辑在 `src/routes.ts` 与 `src/git.ts`。
- 浏览器入口：`src/client/index.ts`，注册到 `conversation.input.left` 槽位。
- 共享协议：`src/wire.ts`。
- 客户端产物由 `tsdown` 输出为 `lib/client.js`，通过 `window.__ModuleLoader__.load` 注册。

## 许可

[MIT](./LICENSE)
