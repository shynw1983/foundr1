# Foundr1 OS 项目交接

Codex 和 Antigravity 共用本文件。先按用户本次任务找到对应记录，再打开列出的文件。交接和 Git 操作见 [AGENTS.md](AGENTS.md#conversation-handoff-for-codex-and-antigravity)。

## 项目入口

Foundr1 OS 使用 Next.js App Router、TypeScript 和 Neon/Postgres。管理后台在 `app/os/`，门店操作在 `app/store/`，员工与会员入口分别在 `app/staff/` 和 `app/member/`。产品背景见 [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md)，各模块的业务规则和验证入口见 [AI_RULES.md](AI_RULES.md)。

## 当前工作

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
- **平台与代码**　Vercel Foundr1 项目的 `autoAssignCustomDomains` 已设为 `false`。仓库 `vercel.json` 的 `git.deploymentEnabled.main` 也设为 `false`，其余分支的预览资格沿用 Vercel 默认行为。正式发布流程见 [AGENTS.md](AGENTS.md#production-release-control)。
- **验证**　仅更新发布说明的 `main` 提交 4b62359 产生了构建 `dpl_9E4oPbJg52ZPfPncKxxVJr1CvkMA`；构建达到 READY 后，`www.foundr1.jp` 与 `foundr1.jp` 仍指向已验证的生产部署 `dpl_6WaV4jUiyFc6PszUtZu9HbQveDU7`（Store 0.2.45）。文档测试构建使用旧源码，仅用于验证域名防护。
- **源码对齐**　以正式部署 dpl_6WaV4jUiyFc6PszUtZu9HbQveDU7 的 2,191 项源码清单为基准，已校验并同步运行时、安装包和构建输入。一个文件只清理了末尾空行。Git 现有交接及项目说明继续保留，vercel.json 使用当前正式重定向、cron 和 webpack 构建命令，并暂时保留 main 自动构建关闭。下一步使用精确 Git 提交验证暂存构建，再恢复推送触发；正式域名自动指派保持关闭。

## 后续记录格式

每个在办事项沿用上面五项，写明日期和主题。复现步骤要能从指定工作树直接运行。涉及发布时，分别写清代码提交、部署环境、数据库迁移或设备安装中已经核实的环节。任务完成后压缩成结果和证据入口，保留其他事项的接续点。
