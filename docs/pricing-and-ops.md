# 定价体系（2026-12-25 定稿并上线）

> 原则：每日信号与 Track Record 始终公开（获客与信任资产）；收费放在配额、完整历史、自动化与商用授权上。
> 所有档位均含免责声明与"仅供研究参考"定位。

## 档位表

| 档位 | 价格 | 内容 |
|---|---|---|
| Free | $0 | 每日信号、公开 Track Record、最近 30 天 API 历史、无 key 25 次/日、free key 250 次/日（注册用户在定价页自助领取，一人一把，`POST /api/billing/free-key`）、1 个自选股（管理员账户 `ADMIN_EMAIL` 豁免上限，136号） |
| Pro | **$9/月 或 $79/年** | 无限自选股、完整 365 天 API 历史、10,000 次/日、公司研究问答 50 次/日 |
| Builder | **$29/月** | 完整 365 天 API 历史、50,000 次/日、盘中风险雷达（影子运行，仅告警不改判定）、Webhook（规划中）、研究问答 200 次/日 |
| Enterprise | **$999/年** | 完整 365 天 API 历史、100,000 次/日、数据再分发许可（另议）、SLA、优先支持、白标/团队席位、研究问答 500 次/日 |
| RapidAPI | **$19.99/月** | 20,000 次/日、365 天 API 历史、研究问答 50 次/日，经 RapidAPI 平台结算（平台抽成≈20%） |

> 邮件提醒（档位变化 / 维度转收紧）对所有登录用户开放（导航栏开关），不按档位区分。
> 远程 MCP（`/mcp`）与开放 API 同额度限流，所有档位可用，不单独收费。

> ULTRA（$49.99/月 30 万次/月）已下架：与 Pro 额度重复。2026-12-26 已在 RapidAPI 网页后台完成：
> PRO 改为 $19.99/月、20,000 次/日（Recommended），ULTRA 设为隐藏（已有订阅者保留到期，新用户不可订阅）。
> RapidAPI 后台无改价 API，需要在 Studio → Monetize → Public Plans 页面操作。

## Stripe（独立账户，2026-12-26 启用）

- 账户：SheldonTek 组织下的 **Stock Sentinel** `acct_1UqZ4vLa19afLT3b`，与 HousingSentinel 平级；沙盒 `acct_1UqZ5TL7yldOQLha`。
- 产品/价格/webhook ID 在 `backend/config/stripe.config.json`，由 `node scripts/stripe-setup.mjs --apply` 创建；
  脚本发现账户里有其他项目会拒绝执行。
- 密钥名（`_shared/.env`）：`STRIPE_SECRET_KEY_STOCKSENTINEL`（正式，受限）、`STRIPE_WEBHOOK_SECRET_STOCKSENTINEL`、
  `STRIPE_TEST_SECRET_KEY_STOCKSENTINEL`（沙盒，不放 Railway）。正式密钥权限：Products、Prices、Checkout Sessions、
  Webhook Endpoints 写；Subscriptions 读。
- 改收费代码后跑沙盒端到端测试：`node scripts/stripe-e2e.mjs [方案]`，打开打印的链接用测试卡付款；
  依次验证开通、只发一个 key、取消后仍可用到期末、到期降 free。
  升级路径另跑 `node scripts/stripe-e2e-upgrade.mjs`（Pro → Builder 两笔测试卡付款，验证旧订阅自动期末取消）。
- 2026-12-26 真实 $9 测试通过：Stripe 线上付款成功 → webhook 开通 pro → 网站显示完整 key（限额 10,000）→
  门户页显示方案/发票/取消按钮；测试账号为 `…+ss-billing-test@gmail.com`，订阅已设期末取消（2027-01-26）。
- 2026-12-25 曾误建到 HousingSentinel 账户，当天已停用（无订阅）。

| 方案 key | 金额 |
|---|---|
| `pro_monthly` | $9/月 |
| `pro_yearly` | $79/年 |
| `builder_monthly` | $29/月 |
| `enterprise_yearly` | $999/年 |
| `rapidapi_monthly` | $19.99/月（仅记录，由 RapidAPI 收款，不走站内结算） |

## 收款路径

1. **站内 Stripe Checkout（已启用）**：`/pricing` → `POST /api/billing/checkout {plan}`
   → Stripe 托管结算页（订阅模式）→ webhook `POST /api/stripe/webhook`：
   - `checkout.session.completed` / `customer.subscription.created|updated|deleted` / `invoice.paid`
   - 写 `users.is_subscribed`、`subscription_expires_at`、`subscription_tier`（pro/builder/enterprise）
   - 自动签发 API key：付款成功页直接显示（签发后 30 分钟内可见完整 key），同时邮件发送；邮件失败转交管理员
   - 登录后在 `/pricing` 可重置 key（旧 key 立即失效）；换购套餐沿用同一把 key 并同步档位
   - 防重复扣款：有效期内不能再买同档或更低档（409 `already_subscribed`），升级放行；
     升级后新订阅生效时，同客户下其他本项目订阅自动设为「期末取消」（不立即作废，已付周期仍有效；
     不碰其他项目价格；缺 `subscription_write` 权限时只记日志不阻塞开通）
  - 客户自助门户（2026-12-26）：`POST /api/billing/portal` → Stripe 客户门户（取消订阅=期末生效、看发票、
     改付款方式；不开放自助换档）。定价页登录后「管理订阅 / 取消订阅」按钮进入。
     需要正式密钥加 `customer_portal_write`、`subscription_write` 权限，并跑一次
     `node scripts/stripe-setup.mjs --apply --portal` 创建门户配置并写入 `stripe.config.json` 的
     `portalConfigurationId`；未配置/缺权限时门户接口返回 502 `portal_unavailable`。
  - 自助换方案（2026-12-26 追加，2026-12-27 审查修正）：`POST /api/billing/switch {plan}` 直接改当前
     Stripe 订阅的价格。升档（更高档位或同档月付→年付）用 `proration_behavior=always_invoice` +
     `payment_behavior=error_if_incomplete`：立即按比例开票收款，卡被拒返回 402 `payment_failed`、订阅不改；
     降档/年付→月付用 `create_prorations` 差额计入下期账单。`past_due` 订阅禁止换方案（409
     `subscription_past_due`，先经门户更新付款方式）。已排定期末取消的订阅：切换其他方案会恢复续费并标记
     `resumed`，再点当前方案也恢复续费（200 `changed:false`）。改价后立即走 webhook 同一路径更新档位与
     key 档位，Stripe 随后的 `customer.subscription.updated` 幂等重放。`/api/user/me` 返回
     `stripeManaged`（当前有效订阅是否由 Stripe 管理），定价页据此决定按钮走换方案还是结算页。**不能用门户的 subscription_update**：Stripe 限制同一产品
     同一计费周期只能暴露一个价格（Pro 月付 vs Builder 月付、Pro 年付 vs Enterprise 年付冲突，400）。
   - 到期后 `isSubscriptionActive=false` → `resolveTier`/`effectiveTierFor` 自动按 free 配额计，key 不禁用，续费即恢复
   - 所需 Railway 环境变量：`STRIPE_SECRET_KEY`、`STRIPE_WEBHOOK_SECRET`（端点签名密钥）
   - 邮件（2026-12-26 起）：`sheldontek.com` 已在 Resend 验证（DKIM + send/rsend CNAME，Cloudflare 自动配置）；
     Railway `RESEND_FROM` = `Stock Sentinel <hello@sheldontek.com>`，`RESEND_REPLY_TO` = `hello@sheldontek.com`
     （回复转到公司邮箱；不改 Google MX）。
2. **管理后台手动兜底**：用户管理里设到期时间 + 签发/绑定 key；或把 `subscription_tier` 设为对应档位。
3. **企业合同**：线下签，人工开 key。
4. **RapidAPI 内置计费**：平台代收。后端按网关密钥识别订阅者（2026-12-26）：
   Railway 变量 `RAPIDAPI_PROXY_SECRET` = RapidAPI 后台该 API 的 Proxy Secret；付费套餐 20,000 次/日，BASIC 25 次/日，
   按订阅者分别计数。未配置时所有 RapidAPI 请求仍按 IP 走 25 次/日。
   2026-12-26 后台已改价：PRO $19.99/月 20,000 次/日，ULTRA 已隐藏。

## 域名（2026-12-26 晚起主域名：stocksentinel.org）

- 域名：`stocksentinel.org` 在 Cloudflare Registrar 注册（2026-12-26，首年 $8.50，续费 $11.20/年，自动续费开启，WHOIS 隐私免费）。
  Cloudflare 账户 zone `stocksentinel.org`（免费版，DNS only 记录）。
- 网站：`https://stocksentinel.org`（Vercel 项目 `stock-sentinel`；Cloudflare DNS：A `@` → `76.76.21.21`、CNAME `www` → `cname.vercel-dns.com`，均 DNS only；`www` 301 到裸域，旧子域 `stocksentinel.sheldontek.com` 301 到 `stocksentinel.org`）
- API：`https://api.stocksentinel.org`（Railway 服务 StockSentinel，自定义域名 id `4ab6fb71-3410-4107-b6e0-ba19d1df9919`；Cloudflare DNS：CNAME `api` → `pk30pjfa.up.railway.app`，DNS only；TXT `_railway-verify.api` 验证记录）
- 旧地址 `stocksentinel.sheldontek.com`（Vercel 301 到新域）、`api.stocksentinel.sheldontek.com`（2026-12-28 起 308 到 api.stocksentinel.org，GSC 确认新域名后删除）、`stock-sentinel-eight.vercel.app`（Vercel 301 到新域）、`stocksentinel-production-55ed.up.railway.app`（308 到 api.stocksentinel.org，`/health` 除外）（CORS 白名单保留旧站域名）。
- 收发邮件（2026-12-26 起发信也改用 hello@）：发信 `Stock Sentinel <hello@sheldontek.com>`（Resend 验证的 `sheldontek.com`），收信/回复 `hello@sheldontek.com`（Google MX）。若将来用 stocksentinel.org 发信，需在 Resend 重新验证该域（DKIM/SPF/DMARC 加在 Cloudflare zone）。
- Railway 变量：`FRONTEND_URL=https://stocksentinel.org`、`BACKEND_PUBLIC_URL=https://api.stocksentinel.org`。
- Stripe：门户配置 `default_return_url` = `https://stocksentinel.org/pricing`、webhook 地址 = `https://api.stocksentinel.org/api/stripe/webhook`（`we_1UqgeILa19afLT3b19FKYzFN`）。
- `frontend/vercel.json` 的 `/api/*` 重写指向 `https://api.stocksentinel.org/api/$1`。
- MCP stdio 包默认 API 地址改为 `https://api.stocksentinel.org`（v1.1.4 已发布，license 为 UNLICENSED；1.1.3 的 MIT 元数据已用 `npm deprecate` 标注）。

## 基础设施对照表（收费前置条件）

| 项 | 状态 |
|---|---|
| 限流计数持久化 + 按key用量底账 | ✅ 已上线（api_usage 表，10分钟批量落盘，保留400天） |
| 用户管理 + 按次调用明细监控 | ✅ 已上线（123号，2026-08-15） |
| 订阅到期自动降级 | ✅ 已上线（2026-12-25 扩展 pro/builder/enterprise → free） |
| 付费墙（自选股/历史窗口） | ✅ 已上线（free 1 个自选，管理员账户豁免；free/keyless API 历史 30 天） |
| Stripe Checkout + webhook 自动开 key | ✅ 已启用（2026-12-26，沙盒端到端通过） |
| 正常运行监控 | 未启用外部探活（2026-12-28 用户决定停用 UptimeRobot，监控数 0，账户保留）；需要时手动查 `GET https://api.stocksentinel.org/health`（不消耗 /v1 免 key 日额度；返回最新快照日期） |
| 数据库每日备份到 GitHub 私有仓库 | ✅ 代码已上线，见下方配置步骤 |
| CDN / 正式SLA | 暂缓（等机构客户） |

---

## 数据库备份配置（一次性，约10分钟）

代码已内置：每日 cron 自动把 SQLite 备份到你的 GitHub 私有仓库（dated 文件 + latest.db 滚动）。
只需配三个东西：

### ① 建私有仓库
GitHub 右上角 ➕ → New repository → 名称 `stocksentinel-backup` → 选 **Private** → Create。

### ② 生成细粒度令牌（PAT）
1. GitHub 右上角头像 → Settings → 左栏最底 **Developer settings**
2. **Personal access tokens → Fine-grained tokens → Generate new token**
3. 填写：Token name `stocksentinel-backup`；Expiration 选 1 年；
   Repository access 选 **Only select repositories** → 勾 `stocksentinel-backup`
4. Permissions → Repository permissions → **Contents** 选 **Read and write**（其余全不动）
5. Generate → **复制 `github_pat_` 开头的令牌**（只显示一次）

### ③ Railway 加环境变量
Railway → 后端服务 → **Variables** → 添加三条：

```
GITHUB_BACKUP_REPO=SheldonZhuang/stocksentinel-backup
GITHUB_BACKUP_TOKEN=github_pat_xxxxxxxx（②复制的）
DB_PATH=/app/data/stock-sentinel.db
```

> `DB_PATH` 这条很重要：你的 Volume 挂在 `/app/data`，显式指定后数据库确定落在持久卷上，
> 重部署不丢数据。保存后 Railway 会自动重启服务。

### ④ 验证（30秒）
重启完成后，用管理员账号获取 token 调用手动备份端点，或直接等次日 cron。
最简单的验证：第二天打开 `stocksentinel-backup` 仓库，看到 `backups/latest.db` 即成功。
