# AutoRush 团队模式

团队模式适合一台受信主机上的小型团队使用。默认启动仍进入个人工作台。团队模式使用单独的目录，首次进入时没有个人数据，也不会自动导入或修改个人项目。建议先在测试机上准备两个账号，完成一次用例评审和 API 运行。

## 在本机启用

按[仓库中文说明](../../README.zh-CN.md)安装开发环境。以下命令在项目根目录的 PowerShell 中执行。请将示例域名改成获准测试的主机名。

```powershell
$env:AUTORUSH_TEAM_DIR = Join-Path $env:LOCALAPPDATA 'AutoRushTeam'
$env:AUTORUSH_ALLOWED_API_HOSTS = 'api.qa.example.com'
$env:AUTORUSH_ALLOWED_WEB_HOSTS = 'web.qa.example.com'
& .\.venv-dev\Scripts\python.exe -m autorush.team $env:AUTORUSH_TEAM_DIR --admin admin
```

只需首次初始化时执行最后一条命令。按提示输入两次密码，长度为 12 至 256 个字符。用户名请使用 2 至 48 位小写英文字母、数字、点、短横线或下划线。初始化会拒绝覆盖已有账号。目录应位于仓库、静态网站和共享网盘之外，读写权限仅授予服务账号。

在同一个窗口启动单进程后端。重启时需再次设置上面的环境变量。团队模式必须显式提供非空 API 主机名单。如只需要 Web，可将 API 名单设为不可解析的保留域名 `unused.invalid`。Web 目标也须在主机名单内。

```powershell
& .\.venv-dev\Scripts\python.exe -m uvicorn autorush.api.app:app --host 127.0.0.1 --port 8000 --ws websockets
```

另开一个 PowerShell 窗口，在仓库根目录执行以下命令，然后访问 [本地控制台](http://127.0.0.1:5173)。

```powershell
Set-Location frontend
npm.cmd run dev
```

检查 `/health` 返回的 `team` 为 `true` 后再登录。个人模式不要求团队凭据，不能通过团队反向代理对外提供。要返回个人模式，先停止团队服务并关闭代理，在新终端中按原有方式启动。不要把个人的 `AUTORUSH_DB_PATH` 或报告目录指向团队目录。

## 登录与协作

1. 用平台管理员登录，创建项目。在「团队协作」中展开「创建团队账号」，设置初始密码后为账号分配角色。把初始密码通过安全渠道交给本人，首次登录后在「账号安全」修改。修改密码会注销该账号的所有会话。
2. 在「用例管理」创建用例。详情页可指定一名负责人，添加评论，提交当前版本。项目中的「我的任务」列出分配给自己的草稿和可审核的版本。
3. 由另一名审核者打开任务，批准或输入原因退回。草稿编辑后旧评审记录保留，新版本需要重新提交。批准后用例退出任务列表。
4. 设计者创建计划，审核者执行「预检查并就绪」。设计者运行就绪计划，也可由项目管理员在「团队协作」授权 CI 运行。
5. 在「运行报告」打开报告，展开「缺陷与通知」，查看外发摘要和回执。对未通过的运行可以确认创建缺陷。
6. 通过顶部项目名进入团队页面。切换项目和退出前先保存编辑内容。每个浏览器标签页独立选择项目。会话有效期为 8 小时，退出时服务器立即撤销当前会话。

| 项目角色 | 权限 |
| --- | --- |
| 只读成员 | 查看项目用例、评审记录、计划、报告、证据及回执 |
| 测试设计者 | 编辑、导入、调试用例，指派和评论，提交评审，管理 API 环境，编写和执行计划 |
| 审核者 | 指派和评论，退回或批准用例，预检查计划，手动发通知、创建缺陷 |
| 项目管理员 | 具备以上项目权限，管理成员和 CI 令牌。每个项目至少保留一名管理员 |

平台管理员可以创建账号和项目，仍须加入项目才可访问数据。仅同时拥有平台管理员和项目管理员权限的账号可以配置模型服务。设计者可使用本项目 API 工作台的请求和环境，请仅授予受信成员。用例、报告及证据对项目成员可见，请避免把真实凭据直接写进用例。团队执行只开放 Web 和 API。主机级运行设置、ADB、Portal 配对、桌面自动化和本地 MCP 工作流保留在个人模式。

## 共享部署

在受控内网中，将 `npm.cmd run build` 生成的 `frontend/dist` 作为 HTTPS 站点根目录。反向代理同源的 `/health` 和 `/api/` 至团队后端，支持 WebSocket Upgrade，保留 Origin、Authorization、X-Autorush-Project、X-Autorush-Operator-Token 和 Sec-WebSocket-Protocol。不要记录认证头、WebSocket 子协议、请求体或机器人 URL。设置登录限流。后端仍只监听回环地址。

启动前将 `AUTORUSH_TEAM_ORIGIN` 设置为团队控制台的准确 HTTPS 来源，例如 `https://qa.example.com`，不含路径、末尾斜线或凭据。此时外发摘要包含需要登录且具有项目权限才能访问的报告链接。未设置时只发计划 ID、运行 ID、状态和各结果数量。

同一个团队目录只启动一个后端进程。每个项目在 `projects/<项目 UUID>/` 下拥有独立 SQLite、API 环境密钥、运行报告、截图和集成配置。账号、成员关系和流水线索引由根目录下的 `directory.sqlite3` 保存。备份时停止服务后复制完整目录，包括密钥。项目共享主机资源和主机名单，不能用作互不信任组织之间的操作系统隔离。

## 缺陷和通知

主机管理员从「团队协作 → 项目空间」复制项目 UUID。先打开一次该项目，再将 [配置模板](connectors.example.json) 复制为该项目目录下的 `autorush.team-secrets.json`。仅保留需要的目标并替换示例值。这个文件包含明文秘密，需要限制文件权限。服务按次读取，浏览器只显示目标名称、订阅状态及回执。

| 目标 | 配置和行为 |
| --- | --- |
| [GitHub Issues](https://docs.github.com/en/rest/issues/issues#create-an-issue) | 指定 owner/repository 和有 Issues 写权限的专用令牌，使用 GitHub.com |
| [Jira Cloud](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-post) | 使用站点根地址、项目键、问题类型名称、邮箱和 API Token，按 REST v3 创建问题 |
| [禅道](https://www.zentao.net/book/api/post-bugs-2192.html) | 使用站点根地址、产品 ID、影响版本和有效 Token，通过 API v2 创建 Bug |
| [飞书](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot)、钉钉、企业微信 | 使用 HTTPS 群机器人 Webhook 发送文本。使用 IP 白名单或包含 AutoRush 的关键词策略。未实现额外签名参数 |
| 邮件 | 使用 SMTP 隐式 TLS、账号、授权码、发件人和收件人，默认端口 465 |

机器人和邮件的 `automatic` 默认关闭。设为 `true` 后，本项目每次正式报告保存成功都会触发该通道。创建缺陷始终需手动确认。系统仅发送预览中的摘要，不附带截图、用户填写的标题、请求内容或原始报告。

同一运行的同一目标只允许一次成功投递。回执保存操作人、状态、时间及成功后的缺陷编号。通知异常不改变报告结果。若网络超时或服务重启，发送结果可能不确定。重试前先在外部平台核对，避免重复。配置更改不会重新投递过去的报告。

## CI 触发

在「团队协作 → 流水线触发」选择平台和一个已就绪计划。生成的令牌仅显示一次，按计划、平台和项目隔离。每个流水线单独发放，计划修订后为新版本生成令牌，并撤销旧令牌。令牌在撤销前有效，撤销使后续触发和查询失效，已开始的测试会继续运行。

在受信执行器上预装 Python 3.11+ 和 `httpx`，使其能访问团队服务。设置 `AUTORUSH_URL` 为团队 HTTPS 来源或同机的 `http://127.0.0.1:8000`。把 `AUTORUSH_CI_TOKEN` 存入 CI 密钥管理器。不要把密钥提供给未审核的分支或外部提交。

| 平台 | 示例 | 任务去重依据 |
| --- | --- | --- |
| Jenkins | [Jenkinsfile](Jenkinsfile)，为 autorush 节点配置 AUTORUSH_URL 和凭据 autorush-plan | [BUILD_TAG](https://www.jenkins.io/doc/book/pipeline/jenkinsfile/#using-environment-variables) |
| GitHub Actions | [手动触发示例](github-actions.yml)，复制到 .github/workflows 并配置 self-hosted 执行器 | [GITHUB_RUN_ID 和 GITHUB_RUN_ATTEMPT](https://docs.github.com/en/actions/reference/workflows-and-actions/variables) |
| GitLab CI | [受保护分支示例](gitlab-ci.yml)，合入 .gitlab-ci.yml 并配置受保护的变量与执行器 | [CI_JOB_ID](https://docs.gitlab.com/ci/variables/predefined_variables/) |

三个示例都调用 [run_plan.py](run_plan.py)。脚本通过 `POST /api/v1/ci/{provider}/runs` 提交 `build_id`，再通过 `GET /api/v1/ci/{provider}/runs/{job_id}` 轮询。支持的平台值为 `jenkins`、`github-actions` 和 `gitlab-ci`。请求使用 Bearer 令牌，无法覆盖计划、用例或环境。同一令牌、同一构建 ID 重试返回原任务。通过时退出码为 0，测试未通过为 1，配置、查询异常或超过一小时为 2。停止轮询不会终止后台运行。团队页面列出最近 30 次构建和对应报告。
