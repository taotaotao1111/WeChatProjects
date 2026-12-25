# 武理沪联

面向在沪武汉理工大学校友的微信小程序，用于分享内推、职业经验等资源，发布求助需求，以及向信息发布者申请联系。

## 功能

- **首页**：浏览、搜索和筛选校友发布的资源与需求，查看详情、收藏和分享具体帖子。列表每批加载 20 条，关键词和分类在云端筛选，支持触底加载和下拉刷新。
- **发布**：填写资源或需求，设置分类、地区和有效期。自动保存本机草稿，下次进入可恢复；资源、需求和各条编辑中的帖子分别保存，发布成功后清除对应草稿。求职招聘和创业合作提供可选的补充字段，填写后会展示在详情页。已通过校友认证的发布者会显示「已认证校友」。
- **消息**：按收到的申请、发出的申请、系统通知分别分页查看，展示当前昵称、头像和待处理数量。云端模式下，申请人可以补填微信号，发布者也可在同意时选填自己的微信号。申请通过后，双方各自只能看到对方主动留下的微信号。
- **我的**：编辑昵称头像，分页查看自己的发布、收藏和联系记录，提交待审核的校友认证资料。发布者可以编辑、续期、标记完成或下架帖子，标记完成后已有联系记录仍可查看。

## 缓存与用户资料

- 只读请求使用当前运行会话的内存缓存：列表与个人页 60 秒，详情和消息 30 秒；同一请求并发时共用结果。重新进入页面会在有效期内保留已加载分页，下拉刷新可主动获取最新数据。
- 发布、编辑、收藏、处理联系申请、更新资料及审核等写操作成功后清除读取缓存；首页、个人页和消息页复用各自接口返回的待处理数量。
- 帖子详情和申请中的昵称头像读取用户当前资料，更新资料后旧内容也会展示新资料。对外展示不包含认证实名、学院等审核资料；微信号仍仅在同意联系后返回给对应双方。
- 本机草稿保留 30 天，不上传数据库。云端与本地演示模式分开保存；草稿恢复沿用提交编号，避免网络失败后重复发布。

## 验证

运行 `npm test` 检查分页连续性、筛选、跨用户权限、昵称同步、微信号可见性、缓存、草稿与分享路径。自动化检查使用内存数据库，不写入线上数据。微信分享卡片、返回提醒以及双账号流程还需在微信开发者工具和真机中验证。

## 本地运行

1. 用微信开发者工具导入仓库根目录。
2. 如果需要重建 npm 组件，在根目录运行 `npm install`，然后在开发者工具中选择「工具 → 构建 npm」。
3. 在 [config/alumni-cloud.js](config/alumni-cloud.js) 选择运行模式，再点击「编译」。

| 模式 | 配置 | 数据来源 |
| --- | --- | --- |
| 本地演示 | `alumniCloudEnabled = false` | 示例数据和当前设备的本地存储，无需配置后端 |
| 云端模式（仓库默认） | `alumniCloudEnabled = true`，`alumniApiUrl` 填写网关接口地址 | CloudBase 云数据库，发布和联系申请会真实入库 |

使用自己的小程序账号接入时，在微信开发者工具中选择对应的 AppID，并完成下面的后端配置。

## 后端配置

前端使用微信原生小程序的 WXML、WXSS 和 JavaScript。小程序通过 `wx.login` 获取临时登录码，再通过 HTTPS 调用 Node.js 云函数。云函数向微信校验身份，并使用 `wx-server-sdk` 读写 CloudBase 托管的 PostgreSQL 文档数据库。

1. 在 CloudBase 的 PostgreSQL 环境中开启文档数据库能力（`pgdoc`），创建 `alumni_records` 集合，并设为仅管理员可读写。小程序通过云函数访问。
2. 将 [cloudfunctions/alumni](cloudfunctions/alumni/) 部署为 Node.js 20 普通云函数，入口为 `index.main`。在云函数环境变量中配置 `WX_APPID` 和 `WX_SECRET`。小程序密钥只填在服务端环境变量中。
   如需开放认证审核和举报处理，在同一云函数设置 `ALUMNI_ADMIN_OPENIDS`，填入管理员在本小程序内的 OpenID。多个 OpenID 用英文逗号分隔。对应账号可在「我的」打开「审核管理」。
3. 在 CloudBase HTTP 网关配置 `/api/alumni` 路由，指向 `alumni` 云函数。在 [config/alumni-cloud.js](config/alumni-cloud.js) 填写包含该路径的完整 HTTPS 地址。
4. 在微信公众平台的「开发管理 → 开发设置 → 服务器域名」中，把网关的 HTTPS 域名加入「request 合法域名」。此处只填写域名，接口路径保留在小程序配置中。 [腾讯云域名配置说明](https://docs.cloudbase.net/recipes/fix-auth-wechat-miniprogram)

维护项目时，可在 CloudBase 控制台的「PostgreSQL → 文档编辑器 → alumni_records」查看数据，按 `recordType` 筛选发布（`post`）、联系申请（`contact`）、收藏（`favorite`）或认证申请（`verification`）。

## 体验版

在微信开发者工具点击「上传」，然后到微信公众平台的「版本管理 → 开发版本」将该版本设为体验版。通过「成员管理」添加体验成员后，即可分享体验版二维码。体验版使用代码中配置的数据来源。使用当前云端配置时，体验成员的发布会进入同一个校友广场。

## 本轮更新部署顺序

先更新 `alumni` 云函数的 `index.js`、`pagination.js`、`wechat-http.js` 与 `package.json`（云端安装依赖），确认保留原有环境变量和 HTTP 网关；再上传小程序前端。新增 `feedPage`、`profilePage`、`profileList`、`messagesPage` 接口，原有接口仍保留供旧体验版使用，无需迁移已有记录。若只更新前端而未部署后端，新列表接口会提示不支持的操作。

## 企业入口预览

本地演示模式提供两条标注「演示」的企业资料，可从首页校友企业专区或「企业」Tab 查看。云端模式从 `alumni_records` 读取 `recordType: 'company'`、`status: 'approved'` 且 `certificationExpiresAt` 晚于当前时间的记录。目录按 `createdAt` 倒序分页。记录需使用 32 位小写十六进制 `_id`，时间字段为毫秒时间戳。部署更新后的 `alumni` 云函数后，前端即可调用 `companies` 和 `company`；企业资料为空时显示空态。

## 企业认证与双身份发布

先部署更新后的 `alumni` 云函数（包括 `wechat-http.js`），再上传前端。继续使用 `ALUMNI_ADMIN_OPENIDS` 配置人工审核账号。新申请保存在 `alumni_records` 的 `company` 记录，证明图片只在管理员审核时读取。企业通过认证后可维护主页、推广咨询并发布企业内容。企业内容通过人工审核后展示并开始计算有效期。个人内容默认发布后可见，设置 `ALUMNI_REVIEW_PERSONAL=true` 可切换为发布前人工审核。

企业认证、Logo、企业头图、发布配图和 Banner 单张原图最多 30 MB，超过 5 MB 自动压缩，发布最多 9 张。个人头像沿用压缩后 128 KB 的限制。企业版近 7 天访问按同一账号每日一次统计，联系申请和内容收藏从新链路写入起统计。推广咨询在「审核管理」可查看和标记跟进。

## v2.0 原型界面

首页、校友企业目录、企业主页、发布和「我的」两个视图采用原型的视觉样式。小程序状态栏、胶囊和底部安全区由微信和系统提供。原型的 Banner、企业、帖子及统计示例通过前端读取层或页面数据补位，带 `demo-` 编号的内容不会提交到云端。首页信息流可继续浏览已有记录。

### 体验版云端样例

默认关闭开发版和体验版样例，保留数据库中已有的 `experiencePreview` 记录。仅在独立测试环境需要样例时，同时将前端 `services/alumni/data.js` 的 `experienceExamplesEnabled` 和云函数环境变量 `ALUMNI_ENABLE_EXAMPLES` 设为 `true`。正式版不读取样例。独立写入的测试企业和岗位仍需单独下架。


## V2.3 / V2.4 云端联调

新版接口通过现有 `/api/alumni` 接收微信登录后的 `action` 和 `payload`，小程序页面继续使用 V2.2。云函数可在测试环境用下列服务端环境变量连接兼容 OpenAI HTTP 接口的模型服务：

| 变量 | 用途 |
| --- | --- |
| `ALUMNI_AI_ENABLED` | 设为 `true` 后启用模型调用 |
| `ALUMNI_AI_BASE_URL` | HTTPS 服务地址，包括服务要求的版本路径，例如 `/v1` |
| `ALUMNI_AI_API_KEY` | 服务端 API 密钥 |
| `ALUMNI_AI_EMBEDDING_MODEL` | 支持 `POST /embeddings` 批量文本输入的模型 |
| `ALUMNI_AI_CHAT_MODEL` | 支持 `POST /chat/completions` 和 `response_format: json_object` 的模型 |

| 接口 | 联调内容 |
| --- | --- |
| `aiAvailability` | 查看开关和配置是否齐备，实际连通性用 `aiSearch` 验证 |
| `aiRecommendations` | 使用本人启用的需求画像生成推荐，模型不可用时返回规则结果 |
| `aiSearch { query }` | 从当前公开可推荐内容中按地区、行业、类型筛选并进行语义排序 |
| `aiCreateDraft { brief, authorType, type }` | 从发布要点生成草稿，返回 `id`、`title`、`description` |
| `aiConfirmDraft { draftId, confirmed, industry, district, days, title?, description? }` | 本人显式确认，可提交修改后的文字，进入现有内容审核队列 |
| `aiLeadSharing` / `aiSetLeadSharing { enabled }` | 查看或设置本人是否参与企业线索匹配 |
| `aiDiscoverLeads { postId }` / `aiRequestLead { id }` / `aiLeadStatus { id }` | 企业使用自己的有效岗位或合作发布匹配线索、邀请及查询状态 |
| `aiLeadInbox { cursor? }` / `aiRespondLead { id, decision }` | 受邀者查看邀请，并选择 `accepted`、`rejected` 或 `revoked` |
| `startDirectMessage { targetType: 'aiLead', targetId, text, submissionId }` | 双方在同意后发起私信，回复继续使用 `sendDirectMessage` |

初版在云函数中对有限数量的最新候选计算余弦相似度，公开岗位和企业文本按内容哈希与模型版本缓存向量。请求者的搜索文本、个人画像和企业线索画像的向量在该请求内使用。相关资料继续保存在 `alumni_records`，部署请包含 `ai-provider.js`、`ai-matching.js` 及更新后的入口和私信模块。

`npm test` 使用模拟模型响应覆盖自然语言筛选、向量缓存、草稿确认和人工审核、线索脱敏及私信授权。首次配置模型建议用虚构岗位和测试账号联调，验证返回协议、响应时延和匹配质量。

### 企业资料库与认领

在「运营工作台 → 企业认证 → 企业资料库」从微信聊天中选择最多 10 份 ZIP 或 JSON。每份 ZIP 含一份 UTF-8 编码的 `data/company.json`，图片路径以资料包根目录为准，支持 PNG、JPEG、WebP，最大 30 MB。仅选择 JSON 时不会自动读取本地图片。每份独立提交，以信用代码去重，已有记录不会被覆盖。

必填字段为 `company.full_name`、`company.unified_social_credit_code`、`company.primary_industry`、`company.district` 和 `company.tagline`。可选字段包括 `company.display_name`、`company.description`、`company.tags`、`company.logo.file`、`contact`、`qualifications`、`related_entities`、`cooperation_needs`、`news`、`jobs` 和 `affiliations`。持证单位须与企业全称或关联单位全称一致。导入前核实公开正文和资质信息，联系方式单独填写到 `contact`。

`alumni_records` 中的 `companyImport` 文档保留私有信息。客户端数据库权限维持无权限。新版目录请求 `includeUnclaimed` 后展示待认领企业。邀请负责人在企业主页申请认领，管理员核对营业执照、校友关系和负责人授权后审核。通过时在同一事务内关联微信账号和原始资料，原企业链接仍可访问。联系方式由已通过审核的负责人逐项决定是否公开。招聘草稿通过企业主页管理进入，需确认并走内容审核。

发布时先部署含 `company-import.js` 的 alumni 云函数及 HTTP 网关处理代码，再更新小程序。旧版客户端不会列出待认领企业。

### 管理员代运营

管理员在企业资料库对待认领企业选择「由我代运营」。同一企业只由一名管理员代管，可编辑主页、提交岗位与供需内容、下架自己代发的内容，在消息页接收和回复对接。代运营不会授予企业认证，招聘和供需内容仍需审核。资料包中的岗位草稿只允许提交一次。

企业负责人提交认领并获审核通过时，事务将代发记录和主页交给负责人。新私信发给负责人，历史会话只供原参与者查看。负责人直接提交普通企业认证通过后即可自行管理，无需开启代运营。


### 图片存储部署

- 在 CloudBase PG 环境建立私有桶 `alumni-images`，只允许 `image/*`，无客户端读写策略。桶大小上限预留至 11 MB，小程序选图上限 30 MiB，超过 5 MiB 从原图分档压缩。证件以 5 MiB 为目标，优先保留文字清晰度，Logo 目标 500 KiB，其他图片目标 2 MiB。压缩后接口上限仍为 10 MiB。使用 Node.js 20，函数超时 25 秒，打包两个版本的服务端 SDK。环境变量 `IMAGE_PUBLISHABLE_KEY` 仅填写本环境的客户端 Publishable Key，该值会返回小程序，严禁使用服务端 API Key。
- 微信公众平台的 request 合法域名保留原接口域名，追加 `https://electronic-ptarmigan-d1a692d0171.api.tcloudbasegateway.com`。小程序先申请单文件签名，再用 PUT 直传。只有微信明确返回域名未放行时，才走原接口按 64 KiB 加密暂存分片，合并至私有桶后删除分片。中断的分片在过期两小时后的后续上传时逐批清理。分片路径增加请求次数，建议及时配置域名。
- 表单仅提交 uploadId，企业证件仅经管理员审核接口签发 5 分钟链接，展示图签发 30 分钟链接。旧版 Base64 图片兼容读取。不要记录签名链接或上传凭证。
