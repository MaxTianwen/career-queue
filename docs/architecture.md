# 架构说明

这份文档用来快速看懂代码，也可以照着它给别人讲解。对应版本 4.17.0。

## 一句话

一个只在本机运行的求职工作台：Node 自带的 HTTP 服务 + SQLite + 不需要打包的原生 JavaScript 页面，没有前后端框架。它读取公开岗位、筛选去重、按基准简历打分，并记录本人已经完成的投递；它不会替人投递。

## 模块

```mermaid
flowchart TB
  subgraph Browser["浏览器 web/v2"]
    app["app.js<br/>启动、导航、登录"]
    discovery["discovery.js<br/>发现机会"]
    detail["job-detail.js + application.js<br/>岗位详情、登记投递"]
    records["application-records.js<br/>申请记录"]
    school["school*.js<br/>学校职位"]
    session["session.js<br/>请求、忙碌状态、防止旧结果覆盖"]
  end
  subgraph Server["服务 src/v2"]
    http["server.mjs + http.mjs<br/>来源检查、登录检查、路由"]
    routes["routes/*<br/>每个功能一张路由表"]
    views["job-views.mjs<br/>列表与评分缓存"]
    runner["discovery-runner.mjs<br/>一次只跑一个刷新"]
    store["store.mjs + store/*<br/>唯一读写数据库的地方"]
  end
  sources["catalogue.mjs + src/*.mjs<br/>读取公开来源、提取岗位事实"]
  db[("SQLite")]
  web["公开索引与雇主招聘页"]
  app --> discovery & detail & records & school
  discovery & detail & records & school --> session --> http --> routes
  routes --> views --> store
  routes --> store
  routes --> runner --> sources --> web
  runner --> store --> db
```

| 想看什么 | 从哪里开始 |
| --- | --- |
| 一个请求怎么被处理 | `src/v2/server.mjs`，然后是 `src/v2/routes/` 中对应的文件 |
| 数据库有哪些表 | `src/v2/store/schema.mjs` |
| 一次改动怎么保证全部成功或全部撤销 | `src/v2/transaction.mjs` |
| 岗位从哪里来 | `src/v2/catalogue.mjs` 的 `fetchCatalogue` |
| 某家招聘网站怎么读 | `src/` 下同名文件，例如 `workday.mjs`（详情）、`workday-board.mjs`（列表）、`greenhouse.mjs`；分派在 `official-job.mjs`、`hosted-job.mjs` 和 `discovery-sources.mjs`；读网页、转成文字的共用部分在 `page-reader.mjs` |
| 时长、学期、国家、类别怎么判断 | `duration-facts.mjs`、`start-terms.mjs`、`job-country.mjs`、`job-category.mjs` |
| 匹配分怎么算 | `src/matching.mjs`；用哪份基准简历由 `src/v2/resume-routing.mjs` 决定 |
| 同一岗位怎么合并 | `src/v2/unified-opportunities.mjs` |
| 页面怎么更新 | `web/v2/app.js` 把各模块接在一起，再看对应模块 |

`src/` 中有少数模块（时长、学期、国家等）页面和服务共用，名单在 `src/v2/assets.mjs`。前端新增文件也要登记在这里，否则服务不会提供它。

## 流程一：刷新岗位

```mermaid
sequenceDiagram
  participant P as 页面
  participant R as CatalogueRunner
  participant F as fetchCatalogue
  participant D as SQLite
  P->>R: POST /api/recommendations/update
  R-->>P: 202，后台继续
  R->>F: 读取全部来源
  F->>F: 索引 → 雇主招聘板 → 补全 JD → 提取事实 → 合并
  F-->>R: 岗位 + 每个来源的状态
  R->>D: 一个事务：保存岗位、新增标记、运行记录
  loop 直到完成
    P->>R: GET /api/discovery/status
  end
  P->>D: 重新读取列表（经 JobViews 评分）
```

1. `requestRefresh` 保证同一时间只有一次刷新；正在刷新，或 15 秒内刚完成，就直接复用；打开应用时，一小时内成功刷新过也不再刷新。
2. `fetchCatalogue` 同时读两个来源，每个来源内同时处理三个岗位。单个来源失败只记在它自己的状态里。
3. 正文 24 小时内读过就复用，Workday 是 7 天；还没有 JD 的岗位先读。`DetailReader` 对同一网站排队读取：对方拒绝访问（401/403）后不再请求；对方限流（429）后等到冷却结束。
4. Workday 招聘板轮流读取（`board-schedule.mjs`）：每小时最多 30 个，同时最多 2 个。列表里已有岗位的公司约每天读一次，其余每 3 天一次；还没轮到的招聘板，已有岗位原样保留。返回 404 的招聘板算“已关闭”，不算读取失败，已有岗位保留并标明可能已停招。
5. Workday 限流时按公司分别冷却。招聘板和岗位正文各自连续 5 次被限流，本次刷新就不再请求，之后 3 小时内的刷新也跳过 Workday（保存在 `boardPauses.workday`）。
6. 保存时，读取失败或只读到一部分的来源会保留旧岗位，不会因为一次网络问题清空列表。全部来源都失败则不保存。

## 流程二：登记投递

```mermaid
sequenceDiagram
  participant P as 岗位详情
  participant S as SubmissionStore
  participant D as SQLite
  P->>S: POST /api/jobs/:id/submission-confirmation
  S->>S: 检查本人确认、渠道、日期
  S->>D: 开始事务
  S->>D: 这个请求标识处理过吗？
  alt 内容相同
    S-->>P: 返回已有结果，不重复新增
  else 同渠道已有不同记录
    S-->>P: 409，不覆盖
  else 新记录
    S->>D: 写入并提交
    S-->>P: 最新的申请状态
  end
```

1. 简历在外部修改和投递，这里只记文件名、渠道、日期和回执，不上传文件。
2. 每次提交带一个 `requestId`：重复点击或断网重试时编号不变，只保存一次；改了表单内容，页面就换新编号（`web/v2/dom.js` 的 `requestIdFor`）。
3. 学校渠道还要核对学校资料的版本号；资料变过就要求重新核对。
4. 更正、撤回、恢复不会删除旧内容，每次改动的前后内容都存在 `confirmation_changes`。
5. 学校提交和官网提交分开记录，一个渠道的成功不代表另一个也已提交。

## 主要数据表

| 表 | 内容 |
| --- | --- |
| `users`、`sessions` | 账号与登录状态；其他个人数据都带 `user_id` |
| `catalogue` | 最近一次公开岗位结果，单行 JSON |
| `discovery_state` | 最近 100 次刷新的状态 |
| `jobs` | 个人保存或手动添加的岗位 |
| `files`、`file_trash`、`resume_text` | 上传的文件、回收站、提取出的简历文字 |
| `resume_track_baselines`、`job_resume_overrides` | CS / Data 基准简历，以及个别岗位的指定 |
| `submission_confirmations`、`confirmation_changes` | 投递记录及其更改历史 |
| `application_plans` | 每个岗位需要哪些申请渠道 |
| `application_tracking`、`application_stage_events` | 跟进、下一步、面试等阶段时间线 |
| `school_opportunities`、`school_links`、`school_changes` | 学校列表、与岗位的关联、关联的改动 |
| `notion_sync` | 每条申请对应的 Notion 页面和上次推送的内容 |

另有一些 3.x 留下的表（如 `materials`、`submissions`、`pdf_reviews`、`offline_*`）。对应功能已删除，旧数据仍保留；其中 `submissions` 的旧投递记录仍会显示。4.12.0 起，旧数据库里的邀请和账号管理记录（`account_invitations`、`security_events`）也不再使用。

## 为什么这样设计

- **SQLite 而不是数据库服务**：只有本机使用，一个文件就能备份和恢复，又有事务。
- **不用前端框架和打包**：依赖少，改完刷新页面就能看到。代价是要自己处理状态，所以集中在 `state.js` 和 `session.js`。
- **只有 `store` 读写数据库**：权限检查（只能读写自己的数据）和事务都在一处。
- **不确定就写"待确认"**：岗位没写清楚时长、学期或薪资时不猜测，并保留判断所依据的原文。
- **列表缓存按数据版本失效**：`JobViews` 用 SQLite 的数据版本判断数据有没有变，没变就不重新评分。
- **`readView` 只接受最新一次读取的结果**：快速切换页面或换账号时，较慢的旧请求不会覆盖新内容。

## 测试

- `npm run test:serial`：单元和接口测试，使用临时数据库和模拟网络。
- `scripts/test-*-ui.mjs`：用本机 Edge 打开真实页面，走完整操作；账号和数据都是合成的。
- 这些测试不访问真实招聘网站、学校 Portal 或 Notion。
