# Foundr1 OS 项目交接

Codex 和 Antigravity 共用本文件。先按用户本次任务找到对应记录，再打开列出的文件。交接和 Git 操作见 [AGENTS.md](AGENTS.md#conversation-handoff-for-codex-and-antigravity)。

## 项目入口

Foundr1 OS 使用 Next.js App Router、TypeScript 和 Neon/Postgres。管理后台在 `app/os/`，门店操作在 `app/store/`，员工与会员入口分别在 `app/staff/` 和 `app/member/`。产品背景见 [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md)，各模块的业务规则和验证入口见 [AI_RULES.md](AI_RULES.md)。

## 当前工作

### 2026-12-21 · Store POS 积分抵扣（待日本时间 22 点正式切换）

- 用户已授权 12 月 21 日 22 点上线。隔离检出 `/private/tmp/foundr1-pos-points-20261221` 从 GitHub 0500be25 恢复原补丁。先由 b3eccc9 原样收回正式部署 dpl_HrfF3MRknTV8hZceZeF6ubSBkUsz 的 Uber 登录通知和 Bridge 规则三份文件。五个应用版本重算与两个域名匹配，七份 APK 清单一致。积分候选 Store 9ead248、OS 0c934fa、Member 2cae958、Staff 4e59fe1、Studio 2396992。自动绑定关闭。提升前复核两个域名、main、构建与中继试点，勿覆盖后续变更。
- Store POS 在线柜台扫码，1 pt 抵 ¥1，100 pt 起，默认上限为优惠后应付的 100%，1 pt 步进。按实付计积分，零应付不用输入现金。整单、商品和选项退款按明细分别退钱和积分。全额积分抵扣沿用零金额现金通道，订单摘要标记 pointsOnly。OS 的会員・ポイント新增全店共用开关、最低及比例或固定上限。沿用 module_settings，无需迁移。会员等级仅建议近 180 天 Regular 1 倍，Gold ¥10,000 且 8 次 1.5 倍，VIP ¥30,000 且 20 次 2 倍，未应用。现有达标次数按有积分入账的订单统计。
- 入口 `lib/pos-points{,-server}.ts`、`lib/pos-refund-policy.ts`、`lib/pos-refunds.ts`、`lib/loyalty.ts`、`app/api/store/pos`、`StorePosWorkspace.tsx`、客显、打印与 OS 会员规则。Node 24 下隔离 PGlite 的 pos-points-db、pos-cashless-db、19 组选项退款、11 项单测、9 组界面模拟和 192 页生产构建通过。保留既有收据 PDF 追踪警告。未实机支付、扫码或打印。12 月 21 日再次通过积分抵扣、退款 19 组、非现金关账回归与合并后 webpack 生产构建，生产只读确认规则无覆盖。正式发布后核对应用版本及中继，更新本记录。

### 2026-12-16 · STORE 关账核对无现金金额

- 员工在 Store POS「レジ締め」中直接查看本店当前开店记录营业日的无现金订单笔数及退款后净额。选填门店配置的外部终端日计，界面显示一致或有符号差额。终端金额只存在当前弹窗，不入账、不阻断现金关账。汇总包含柜台销售和在柜台结账的扫码点餐，排除现金、未支付、全退及线上渠道。
- 基于生产 Git 提交 `db6f5e7e` 的隔离检出。入口为 `app/api/store/pos/reconciliation/route.ts` 和 `app/store/pos/StorePosWorkspace.tsx`。复用原认证、门店范围及实时刷新，无数据库迁移或 APK 更新。STORE Web `4b14fba`。
- Node 24 隔离 PostgreSQL 支付回归、13 项营业日与关账 API 模拟、10 项四尺寸浏览器验证及 192 页生产构建通过。浏览器检查金额一致、差额、零金额、简繁中文、现金保存和取消后的输入重置。实机下一步用当天的 PAYCAS 日结小结现场核对。

- POS 首页「レジ状態」也按当前营业日显示「キャッシュレス売上」，排在「現金売上」之后。复用同一关账汇总和推送更新，钱箱余额仍按原公式。基线 `77965e2`，STORE Web `2a19d52`。320、390、1024、1440 像素浏览器切片和 192 页生产构建通过。

### 2026-12-16 · 桜並木店 POS 支付方式合并

- 桜並木店按门店 ID 只显示「現金」和「キャッシュレス決済」。POS 新非现金订单及旧版页面提交的新 card、qr 统一记为 cashless。原交易和已存收据保留原分类。PayCAS 仍需人工确认，离线只收现金。其他门店保留原选项。无需迁移或更换 APK。
- 基于 main `ad26ac32`。入口为 `lib/pos-payment-methods.ts`、`app/store/pos/StorePosWorkspace.tsx`、`app/api/store/pos/route.ts`、顾客屏、打印快照、OS 抹零与日结页。STORE Web `1e3d46d`，OS `8a079f4`。共享翻译文件也参与 Staff 和 Member 内容版本计算。
- Node 24 和隔离 PostgreSQL 通过 `scripts/tests/pos-cashless-db.mjs`、14 项柜台结账回归及 10 项抹零与退款单测。浏览器模拟两种模式、三个尺寸、繁简中文、顾客屏和后台设置及对账。隔离生产构建通过 192 页，保留既有收据 PDF 预览追踪警告。正式发布按双域名及中继试点流程验收。门店刷新后现场确认按钮、PayCAS 与出纸，测试未发起真实支付或打印。

### 2026-12-15 · STORE 关闭平台同步和厨房打印提示

- `StoreInventorySyncStatus` 的「×」同时关闭顶部提醒和底部同步栏。未解决的异常可从页面顶部的小入口查看和重试。新异常或再次失败会重新提醒。`StorePrintStation` 单独关闭，队列检查恢复时清除旧检查错误，打印成功提示 4 秒后消失。`store-notice-dismissal.ts` 按账号、门店和标签页记忆关闭状态。
- 基于 `dc0361ed`。STORE Web 版本 `7d430a27`，未改其他应用版本、数据库、同步任务、打印协议、安装包和中继。23 组浏览器检查、16 项订单和打印测试、模拟 POS 触屏验证、隔离 Next.js 构建 192 页通过。生产验收按正式域名回读 Web 版本和中继流量，设备实打另行核对。

### 2026-12-14 · まぁ麻清水店 Web予約

- **范围**　老板自营，排班策略不改；手动打开且七天 24 小时的门店支持跨日预约。临时休业仍有效，默认每刻钟 3 碗（MAAMAA_BOWLS_PER_15_MINUTES），每碗折前 ¥1,000 起，未付占位 10 分钟。订单开关与生产发布分开，发布不等于开始接单。
- **入口**　公开菜单和结算共用 lib/public-menu.ts；lib/maamaa-slots.ts 管理占位及优惠券，lib/maamaa-payments.ts 处理 KOMOJU 回调，lib/customer-orders.ts、lib/store-order-shortages.ts 和 app/store/orders/page.tsx 处理取消、余款及异常。/api/cron/maamaa-orders 每分钟清理和补偿。官网 maamaa 独立发布，见其 docs/payment-integration.md。
- **官网价格（2026-12-14）**　基线 b676c511；app/os/menus/MaamaaPricing.tsx、app/api/menus/maamaa-pricing、lib/maamaa-web-pricing.ts：门店独立含税标价；火箭上次回读仅供核对，未匹配不回退 Uber。首次核价保存才生效，折扣栏填 20 代表八折，0 只关折扣。lib/maamaa-order-policy.ts 整单取整，优惠券择优不叠加，平价留券；销售、收据、缺料退款依实付。订单月的手续费和实际到账按账单手填。
- **发布检查**　生产 br-divine-star-ap7iwkgk 已执行 db/migrations/20261214-maamaa-web-pricing.sql（先在临时分支验证），两表为空、结构检查通过。Node 24 + PGlite 模拟支付回调和退款等 18 项、官网 8 项通过；隔离生产构建 OS 192 页、官网 50 页，三尺寸模拟 UI 检查通过。12/13 的 OS 51176408、官网 dpl_35mG5iKg4EKNukEDPkfUU3N4tUXJ 的记录见本机 outputs/maamaa-reservations-20261213/DEPLOYMENT.md。
- **清水店官网同步**　12/14 12:01 JST 启用清水店价表 v1（火箭历史回读 298 条，另 8 条按授权用 Uber）。本轮以 5184ff2a 为基线，生产 br-divine-star-ap7iwkgk 已执行 db/migrations/20261214-maamaa-web-catalog.sql，原 306 条和折扣未变。lib/maamaa-web-catalog.ts、lib/public-menu.ts 在公开菜单及结算使用同一门店、同一版本的快照；无快照仍走原路径。手动 force_open，八折按含税整单向下取整，官网加料/选项显示单项折后价。不是自动同步，不运行外卖发布或批准待删队列。
- **验证与下一步**　Node + PGlite、门店中继等 19 项及官网 8 项通过，OS 192 页（本地临时关闭 Webpack 缓存）、官网 50 页。先核实候选及线上双域，再仅对清水店发布 Uber 12:00:55 目录与火箭原生回读 11 条修价。以本机 outputs/maamaa-pricing-20261214/SYNC.md 为上线记录。新 2 款套餐、1 组、17 条选项关联无 OS 映射，保持不可售；后续按真实 ID 核库存，不按同名自动开售。未变更 Mac、APK 或 POS；真实扣款、退款及实机另验。

### 2026-12-09 · STORE 手机通知恢复和清水店 Uber 页面告警

- **现象与原因**　12 月 8 日发起的 13 条清水店 Uber 库存任务在东京 VPS 加载商品列表时失败。普通 Chrome 可读同店 335 条商品。12 月 9 日 11:49–11:50 JST，VPS 重试后白玉木耳与空心菜通过回读确认停售。告警曾投递到有效的 Mac 网页订阅。STORE 手机在 12 月 4 日退出登录后，旧会话失效，原手机登记仍存在但无法投递到新会话。
- **范围和入口**　同一 STORE 账号在已经登记的同一安装重新登录时，托管页面用现有 APK 保留的推送标识恢复绑定。接口核验当前会话和店铺权限，停用设备及其他账号不得恢复。旧位置数据随绑定重置，旧授权无法提交迟到的设备状态。入口为 `app/store/components/StoreOrderPushRecovery.tsx`、`app/api/store/order-notifications/route.ts` 和 `lib/store-order-push-rebind.ts`。
- **告警**　`lib/uber-items-outage-alert.ts` 从东京 VPS 的现有 Uber 任务终态读取已耗尽的自动重试证据。通过同一故障内的持久送达记录避免对每个失败商品重复通知。通知入口为清水店销售状态，库存意图、命令状态及其他平台同步继续按原流程执行。沿用 ACK 及现有一分钟库存告警任务，不增加页面探测或轮询。
- **验证**　从 GitHub `main` 的 `c4764ade` 隔离检出。Node 与 PGlite 56 项检查通过，涵盖登录切换、重新绑定、主动停用、旧会话在途提交、告警写入、发送租约、去重和后续新故障。隔离 webpack 生产构建 191 页通过。现有 STORE 安卓通知 15 项测试通过，并签名核验已发布包和其中的实际原生桥接协议。客户端登录时最多一次主尝试和一次有界补试，恢复前台或联网再校准，已确认正常的绑定无需服务端请求。
- **运行边界**　兼容已发布的 STORE 0.2.45（57），无需更换 APK、VPS Bridge 或数据库结构。同一安装仍需有先前登记及系统通知权限。如果清除了应用数据，或设备在未绑定期间更换了推送标识，先重新登记一次。手机锁屏显示需要真机核对，与服务接受记录分别验证。
- **已发布**　12 月 9 日约 14:30 JST，GitHub `main` 提交 `dfb631d146c0ab4ccd64441b607f2f38597de7ae` 的 Vercel Production 候选 `dpl_7Pz1A9k8vn2RmaaQiwJ4PGHQmsrX` 通过 10 项暂存检查后切换正式双域名。正式站 20 项回读通过，包含 OS／Store Web 版本、接口鉴权、计划任务鉴权、STORE 0.2.45（57）和手动 Bridge 0.17.17 APK 摘要。自动切域保持关闭，桜並木试点中继 14:31:06 JST 自然上报，东京 VPS 授权和心跳正常。截至 14:31:08 JST 没有新故障告警或手机重绑记录。下一步在已登记的手机正常打开 STORE 后回读新会话绑定，并以手机实际通知为准。

### 2026-12-04 · 本部供货收货、线下交付及品牌请求书

- 总部在 OS 本部受注补录实际线下交付，门店按批确认实收数量。按日本月末阻止未确认交付漏账，零收、短收、历史月份、取消余量及重复提交沿用原单价及门店权限。
- 总部在 `/os/settings/invoice`、门店在 `/os/stores/invoice` 设置品牌名、Logo、电子角印、开票及收款资料。开具的 PDF 和 Excel 固定编号、金额及当时的品牌图像。自定义 Logo 优先。总部默认 Foundr1；桜並木店、清水店按单一有效的まぁ麻品牌默认使用系统红色圆标。其他品牌与多品牌门店可填写品牌文字或上传图片。
- 数据入口为 `lib/hq-supply-orders-api.ts`、`app/api/invoice-documents/` 及 `app/components/invoices/`。定向迁移为 `20261204_hq_supply_invoice_receipt_guard.sql`、`20261204_invoice_documents.sql`、`20261204_hq_supply_manual_handover.sql`。不要用全量 schema 替代。
- 从生产 SHA `2f3cae0` 隔离检出。PGlite 供货、账单、权限和图片历史测试通过，Chrome 验证 390/768/1400px、PDF 实际导出及 Excel 两张图片的锚点。webpack 生产构建通过 191 页。门店在设置中保存自己的实际角印与收款资料。
- 2026-12-04 21:39 JST 完成正式回读。GitHub main 应用提交 `7997b837bb8b0e9f4f58a4a9c64d1fd7041b644c` 对应 Vercel Production `dpl_Cbhh3M3jnjpEpTsjB3Xcwkm7STND`。三个迁移在生产分支 `br-divine-star-ap7iwkgk` 的同一事务完成，已回读收货保护、线下交付函数及 Logo 快照字段。两个正式域名均指向此部署，自动域名指派关闭。已核对两域的请求书模板、登录保护、Store 0.2.45（57）下载摘要、Bridge 清单及切换后 21:39:26 JST 的试点自然心跳。实际商户的图像、账单与付款记录由经办人按真实业务填写。
- 默认 Logo 在开具时固定版本，旧单按原始快照下载。图片来源与版本见 `lib/invoice-system-logos.ts` 和 `public/brands/invoice-logos/`，后续更新须保留历史版本。桜並木店的虚构交易样张为 `public/templates/maamaa-invoice-example.pdf`，请款页会按门店品牌打开样张。PGlite 已覆盖上传优先、恢复默认、多品牌、跨店权限与历史重印，专用浏览器已验证手机、平板、桌面设置、单页 A4 与 Excel 图像和金额。隔离生产构建通过，未增加数据库迁移。
- 22:25 JST 已从两个正式域名回读本次发布。应用提交 `993501a6508e5e8abb611b2569d23352e33b317e`，Production `dpl_7MzJPJEKiFBeqNUrM4M7jL3B3sLg`。总部及门店样张、两枚系统 Logo、Excel 模板的下载摘要均已核对，设置与开票入口保留登录保护。自动域名指派关闭，门店试点范围通过，22:24:36 JST 已观察到设备自然心跳。样张未创建生产账单。

### 2026-12-02 · 清水店 Uber 限定门店同步

- **范围**　清水店的审核只发布到清水店 Rocket Now 和出前館。两店共用的 まぁ麻 菜单、POS、Web 预约保留共用版本。出前館继续由东京 VPS 执行并校验公开配送价，现有库存保护继续适用。
- **实现**　OS 审核绑定门店和最新 Uber 完整快照。重新读取一致后才发给两家平台，领取和回执也验证同一审批。主要入口为 `app/api/menus/uber-source/route.ts`、`app/os/menus/UberSourcePanel.tsx`、`lib/uber-menu-source-sync.ts` 和 `lib/uber-store-publication.ts`。无需数据库迁移或更新 Bridge 安装包。
- **验证**　从 GitHub main `24c5f9b` 独立检出。PGlite 中模拟审核、重新读取、两个命令和共用菜单保持原样，共 102 项测试通过。日文、简体中文和繁体中文界面以桌面、平板和手机尺寸验证，隔离环境 webpack 生产构建通过。
- **首轮上线与原生证据**　`eadc443` 的 Vercel 生产候选 `dpl_C1hEGdeTFHr5t4Tk6h8V3cmiX5va` 已切换两个域名。23:14 JST 清水店审核复读一致，正常生成两平台任务。两店共用菜单 783 条商品、类别、分组、选项和关系摘要保持一致，第 84 版未前进。首次两平台均停止在写入前。
- **恢复原因与验证**　Rocket 原生读取证实饮料和小食各留一条已隐藏的历史归档商品，活跃商品顺序与 Uber 相符。恢复时这些对象只参与回读。东京 VPS 的 systemd 专用只读凭据有效，兼容其根用户所有的 0440 文件；保留加密配置、禁止符号链接及其他权限限制。OS 仅在同一审核的两平台均确认写入前停止时允许重新读取并构建任务。

- **第二轮实际回执**　`ba82806` 已上线，两个正式域名指向 `dpl_Deg8FF66G66frFfwuLBcT5JjV9UW`。东京 VPS 运行 `20261202-shimizu-native-recovery-r2`。23:34 JST 复读确认同一 48 项，仍使用共用第 84 版。Rocket Now 跳过 335 个内容相同的对象并更新 10 个；原生读取确认 8 个目标选项已移除。「スタンダードトッピング」有 61 个正确的物理选项，数量设定符合其平台投影；普通分组保存超时后，排序及后续商品分组关系尚待继续。出前館因旧凭据加载失败留下的登录冷却再次在写入前停止，23:44:54 JST 自然解锁。
- **按平台继续**　确认凭据冷却失败的出前館任务可走原有东京 VPS 并重新读取，平台上的持久冷却与写入授权仍适用。Rocket Now 仅在目标有唯一原生身份、所有活跃对象已有映射且超时发生在已登记分组更新时，允许一次普通预检后继续；完整回读保留。清水店专属审核与命令一致、东京 VPS 确认未写入后，安卓接手提醒可正常发出。

- **生产与最终回执（2026-12-03 JST）**　恢复守卫 `fde973ff58b5c23d7ccfa9de663854a48bd17b62` 已推 GitHub main。生产 Vercel `dpl_4B5ogkGebBGrPaYMeYjugYenPYYn` 已切换两个正式域名，仍禁止自动切域。27 项定向测试与隔离 webpack 189 页构建通过。VPS 保持 `20261202-shimizu-native-recovery-r2`，Mac Bridge、Android APK 与数据库结构保持既有版本。00:02 OS 产生 3 条出前館安卓接手提醒，手机收件未经真机核对。
- **Rocket Now 完成**　00:08:42 清水店任务 `5be9e1b8-8dc8-4a24-aac7-0820a13308f3` 原生回执 `applied`，回读 361 个对象（362 条原生记录）。独立读取证实标准加料组 61 个顺序、8 个目标选项移除、6 个旧组隐藏和 20 处商品→分组关系解除；两条额外历史归档仍隐藏。共用菜单第 84 版及 783 条业务记录摘要 `c76ad942ec1c89e86e06ac0f647a9e5e` 保持原状。
- **出前館未完成**　任务 `975e2f25-3111-416c-8186-f49e1ecfb3c4` 在两层登录冷却自然结束后通过登录、商户范围校验和全量预检。18 个受保护汤底／套餐的 Uber 公开配送店铺无法核验；3 项可独立内容变更到授权时超过 5 分钟价格凭据门槛。00:20:40 ACK `demae_vps_write_result_unknown`，数据库没有发放 grant，原生改动未发生。该状态不走旧登录重试。下一步是在保留真实报价 5 分钟写入边界的条件下区分全保留价格的凭据与明确拒绝 grant，将无授权分支保留为可验证的写入前停止，并独立核对 Uber 公开配送门店与关系阻挡对象。

- **出前館价格保护恢复（2026-12-03）**　平台公开配送页经东京匿名读请求重定向到 Uber 通用页，无法确认清水店报价。仅原价保留的凭据沿用 15 分钟回执窗口，包含真实报价时继续执行 5 分钟边界。Broker 在当前执行权且尚未发放许可时可持久记录拒绝并阻止同一次执行获得写入许可；授权后和不明网络结果继续按未知状态处理。一条当前审核内、仍未发过许可证且已超时的全保留旧任务，仅支持有更新能力的原 VPS 原任务重试一次。
- **验证与剩余范围**　真实只读预检 424 次响应、零写入，确认 3 项独立修改和 22 个结构或身份检查阻碍，18 项价格继续原样。旧组 `0001` 仍有未能证明来源的消费关系；按原计划保留并逐项核验。源码由 GitHub main 正式候选发布，VPS 包路径 `/opt/foundr1-desktop-bridge/releases/20261203-shimizu-native-recovery-r3`；最终回读结果需另记。

### 2026-12-01 · Codex 与 Antigravity 交接

根目录的 [AGENTS.md](AGENTS.md#conversation-handoff-for-codex-and-antigravity) 和本文件是两个工具共用的交接入口。已核对文档链接和下方样品在桌面工作树中的调试入口。下次切换工具时，打开对应工作树，新对话从本文件恢复。

### 2026-12-01 · まぁ麻新店自助点单样品

- **目标与决定**　新店用手机扫码或店内 Pad 点单。厨房一部分食材按颗拿取，一部分提前分装。样品先用六种食材验证连续加减、中途称重、甩水和最终成碗。画面中的重量按标准份量估算，价格和随机优惠均为体验数据。
- **工作区与状态**　样品在本机 `/Users/wushengyin/Desktop/foundr1` 工作树，记录时分支为 `main`，基点为 `f14ec90d`。样品目录尚未提交，切换工具时应打开同一工作树。样品独立运行，点单状态和优惠保存在浏览器会话内。
- **当前涉及文件**　本机样品目录是 `output/website/maamaa-self-order-demo/`。打开其中的 `index.html` 体验点单。调试时按需查看 `source/app.jsx`（界面与状态）、`source/scene.js`（食材与碗的动画）、`source/menu-snapshot.json`（六种食材及试算参数）。
- **复现与验证**　在仓库根目录运行 `node output/website/maamaa-self-order-demo/source/build.cjs` 可重新生成离线页面。手机与 Mac 连接同一 Wi-Fi 时，可运行 `node output/website/maamaa-self-order-demo/source/serve.cjs`，使用终端打印的地址或样品目录里的 `phone-qr.png`。上一轮已在浏览器手机、横屏 Pad 和桌面尺寸验证快速加减、参考重量、甩水、优惠刷新保留及重新配碗，也验证了离线文件和 Canvas 回退。
- **待验证与下一步**　先在实际店内 Pad 和一部顾客手机上连点三颗花枝丸、减一颗、加牛肉和宽粉，再称重、甩水。重点看连续点选时是否挡住菜单，以及固定 Pad 上向上提篮是否顺手。新店售价、备料克数及正式优惠规则仍待门店确定。

### 2026-12-01 · Foundr1 生产发布防回退

- **故障与决定**　旧 Git `main` 的文档提交 d22991d 曾触发 Vercel 正式域名切换，覆盖直接发布的较新应用版本。Foundr1 正式发布统一使用校验后的暂存构建显式切换。
- **平台与代码**　Vercel Foundr1 项目的自动域名指派保持关闭。GitHub main 已恢复推送触发 Production 候选构建，正式域名须在验证候选并获准后显式切换。完整流程见 [AGENTS.md](AGENTS.md#production-release-control)。
- **验证**　仅更新发布说明的 `main` 提交 4b62359 产生了构建 `dpl_9E4oPbJg52ZPfPncKxxVJr1CvkMA`；构建达到 READY 后，`www.foundr1.jp` 与 `foundr1.jp` 仍指向已验证的生产部署 `dpl_6WaV4jUiyFc6PszUtZu9HbQveDU7`（Store 0.2.45）。文档测试构建使用旧源码，仅用于验证域名防护。
- **源码对齐**　GitHub main 已对齐到正式部署 dpl_6WaV4jUiyFc6PszUtZu9HbQveDU7（Store 0.2.45）。Git 源码提交 f4c397d 的暂存候选 dpl_9scWoiZQhhoLoG9vqcWipkfRHEkH 已通过构建、正式环境配置、接入鉴权和下载 APK 摘要验证。保留 Git 现有交接和项目说明。发布配置沿用正式站 webpack、重定向和 cron。

## 后续记录格式

每个在办事项沿用上面五项，写明日期和主题。复现步骤要能从指定工作树直接运行。涉及发布时，分别写清代码提交、部署环境、数据库迁移或设备安装中已经核实的环节。任务完成后压缩成结果和证据入口，保留其他事项的接续点。
