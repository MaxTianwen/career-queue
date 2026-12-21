[English](README.md) | 简体中文

# Career Queue

本机运行的加拿大 co-op / internship 求职工作台：发现和筛选公开岗位，合并本人导入的学校岗位，准备经过事实核对的材料，并记录每一次申请及后续进展。**不会自动投递。**

技术：原生 Node.js HTTP 服务、原生 JavaScript/HTML/CSS、SQLite（`node:sqlite`）、Python 文档处理、浏览器扩展。没有 React/Express，也没有付费模型 API。

## 运行

需要 Node.js 22.13+。在项目目录执行：

```sh
npm run start:v2
```

打开 `http://127.0.0.1:4322/`。创建本机账号：`npm run admin:v2`。如果后台服务已在运行，直接打开网页即可。3.0.0 起已移除旧版 v1 Dashboard（端口 4317），本工作台是唯一界面。

服务运行时每天自动备份一次数据库到 `private/v2-backups/`，保留最近 7 份自动备份；`npm run backup:v2` 生成的手动备份不会被删除。管理员面板显示上次备份时间。

界面跟随系统的浅色/深色设置。颜色统一定义在 `web/v2/editorial.css` 开头的一组 CSS 变量里，深色模式在文件末尾覆盖这组变量。

文档读取、生成、预览和完整集成测试需要 Python：在本机私有文件 `private/v2-local/runtime.json` 中把 `python` 设为已安装 Python 的绝对路径，例如 `{"python":"C:/path/to/python.exe"}`。依赖可用 `python -m pip install -r scripts/requirements-test.txt` 安装。本机 Word 生成和重新排版需要 Microsoft Word。完整测试还包含旧版文档流程，需要在 `private/resume-templates/templates.json` 中配置同样的 `python` 字段。两个配置文件都不提交；已有文件请保留其他字段。

## 功能

**发现机会**
- 刷新时读取公开岗位索引，以及索引里链接到的约 260 个雇主招聘板（Workday、Greenhouse、Lever 等）。自动合并来源、去重，并保存失败原因。
- 当前范围：2027 年 Summer / Fall 开始的岗位。只招 Winter 的岗位会隐藏；开始学期未写的保留，并标注需核实。
- 可按国家（默认加拿大）、职位类别（CS / 数据·商业分析 / 硬件·嵌入式）、学期、时长、发布时间和地点筛选，支持卡片和表格两种视图。
- 未知事实保持未知，不会把岗位地点或模糊条件推断成工作许可。明确的公民或身份限制按账号规则排除，并保留原文证据。

**学校岗位**
- 学校岗位按学校编号保存，可与公开岗位按雇主和职位名自动合并。
- 学校 Portal 中明确的 "Application Submitted" 会同步为申请历史，并从待申请列表隐藏。日期未知时留空，不会推定官网也已投递。

**申请记录**
- 每条申请都会记录公司、职位、官网链接、地点、学期、薪资（如有）和投递日期。
- 可记录 OA、面试、Offer、拒信等进展；超过 30 天没有动静会提示跟进。
- 学校、官网和 LinkedIn Easy Apply 三个渠道分别记录。手动添加职位时贴 LinkedIn 链接，会自动按 LinkedIn Easy Apply 跟踪；不会自动读取 LinkedIn 上的任何内容。
- 申请记录支持卡片、列表和看板（已提交 / 测评 / 面试 / Offer / 已结束）三种视图；把卡片拖到测评、面试或 Offer 列，会按今天的日期记录该阶段。顶部"本周要做"列出 7 天内到期的截止（已过期的排最前）和待跟进的申请。
- 可一键导出 Excel（`.xlsx`），包含"申请记录"和"进展时间线"两个工作表。
- 可选：单向同步到 Notion（仅管理员）。点"同步到 Notion"，每条申请在 Notion 中对应一行，按本地记录新增或更新；只推送有变化的记录；本地删除的记录，其 Notion 行会被移到 Notion 回收站。不从 Notion 读回，本地数据库始终为准。配置：在 Notion 创建一个集成，新建一个空数据库并分享给该集成，然后在 `.env` 填写 `NOTION_TOKEN` 和 `NOTION_APPLICATIONS_DATABASE_ID`（见 `.env.example`）。首次同步会自动补齐缺少的字段。 在 `.env` 设 `NOTION_AUTO_SYNC=1` 后，服务每 10 分钟自动推送有变化的记录；默认关闭。

**材料与文件**
- 在"我的文件"上传简历，点"设为基准简历"，核对解析出的文字，再选择 CS 或 Data 基准并启用。岗位会根据 JD 职责自动选用对应基准来评分。
- 选定岗位后可以准备简历、求职信或申请问答。材料准备好不等于已提交，最终提交需要本人确认。
- 删除的文件先进入回收站，可以还原，也可以彻底删除。仍被申请材料或提交历史引用的文件不能彻底删除，以保证历史记录可读。
- 每个账号最多 20 个文件，合计 20 MB（包括回收站）。

## 离线批量文书

1. 在发现列表选 1–5 个岗位，加上一份通用求职信 Word 原稿。导出前可以直接查看实际会导出的 JD 正文、来源链接和抓取状态；缺少正文的岗位不能导出。
2. 下载任务 ZIP，用你自己选择的外部 AI 或编辑工具处理。这是本人操作的离线交换，应用本身不会把数据发到外部。
3. 上传返回的 ZIP，逐岗查看检查结果，再选择要导入的岗位。单个岗位的问题只影响该岗位；含宏、脚本或危险路径的包整体拒绝。导入后仍需人工核对，不会记录为已申请。

离线导入会检查 PDF 是否单页、能否渲染，以及 Word/PDF 的词序。它不能证明最终版式、事实真实性、资格或 ATS 效果。

## 浏览器扩展

扩展 **0.3.0** 读取当前打开的学校岗位详情，结果先在工作台预览，确认后才导入；不会自动打开页面或投递。具体操作见 [扩展说明](browser-extension/README.md)。

## 验证

```sh
npm run test:serial
```

当前本机完整串行测试：1124 项，1120 通过，0 失败，4 跳过（未启用真实 Word 测试）。GitHub Actions 在 Node 22 和 24 上运行同一套回归测试，Linux 上会跳过 Word 专属测试。界面脚本 `scripts/test-*-ui.mjs` 需要本机 Microsoft Edge，使用隔离的合成账号运行。

在装有 Microsoft Word 的 Windows 上启用真实 Word/PDF 检查：

```powershell
$env:CQ_V2_TEST_PYTHON='C:\path\to\python.exe'
$env:CQ_V2_TEST_WORD='1'
npm run test:serial
```

没有单独的 lint / typecheck 命令：修改过的 JS/MJS 用 `node --check` 检查，并运行 `git diff --check`。网络、Word、真实门户和模拟测试的结果分开报告。

## 数据与安全边界

- `private/`、`output/`、`.env`、数据库、学校诊断导出、简历/求职信和运行时备份都是本机私有数据，不提交。
- 公开文档不包含真实学校编号、个人资格或联系方式、申请数量、学校原始正文或用户目录。`SCHOOL-*` 是文档里的脱敏标签，不是真实编号。
- 提交前检查 `git diff --cached` 和 `git diff --cached --name-only`。`.gitignore` 不会清除已跟踪的文件或历史。
- 疑似凭据泄露时，先由凭据所有者撤销或轮换。配置项参考 `.env.example`，不要把凭据写进代码或日志。
- 材料不编造经历，也不宣称未经验证的 ATS 通过率。

## 更多文档

- [当前工作流](docs/current-workflow.md)
- [版本记录](CHANGELOG.md)：2.11 以来各版本的改动。
- [历史文档](docs/archive/)：v1 / v2 时代的路线图、规格与发布验证记录，仅供查阅。
