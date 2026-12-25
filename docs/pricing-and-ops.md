# 定价体系（2026-12-25 定稿并上线）

> 原则：每日信号与 Track Record 始终公开（获客与信任资产）；收费放在配额、完整历史、自动化与商用授权上。
> 所有档位均含免责声明与"仅供研究参考"定位。

## 档位表

| 档位 | 价格 | 内容 |
|---|---|---|
| Free | $0 | 每日信号、公开 Track Record、最近 30 天 API 历史、无 key 25 次/日、free key 250 次/日、1 个自选股 |
| Pro | **$9/月 或 $79/年** | 无限自选股、完整 365 天 API 历史、10,000 次/日、邮件/档位提醒、公司研究问答 50 次/日 |
| Builder | **$29/月** | 50,000 次/日、远程 MCP、盘中风险雷达（上线后）、Webhook（规划中）、研究问答 200 次/日 |
| Enterprise | **$999/年起** | 100,000 次/日、数据再分发许可（另议）、SLA、优先支持、白标/团队席位、研究问答 500 次/日 |
| RapidAPI | **$19.99/月** | 20,000 次/日，经 RapidAPI 平台结算（平台抽成≈20%） |

> ULTRA（$49.99/月 30 万次/月）已下架：与 Pro 额度重复。RapidAPI 后台无改价 API，需在网页后台把 PRO 改为
> $19.99/月 20,000 次/日并下架 ULTRA（见 `publishing-guide.md` 3b）。

## Stripe（已建，产品名 StockSentinel）

- 账号：`acct_1RY49yLXl1topsbN`（SheldonTek 组织下）
- 产品：`prod_VsGxgQTKbQqTTo`（StockSentinel）

| 方案 key | 价格 ID | 金额 |
|---|---|---|
| `pro_monthly` | `price_1UqWQDLXl1topsbNEo03Dk0L` | $9.00/月 |
| `pro_yearly` | `price_1UqWQELXl1topsbNGYsq5Nns` | $79.00/年 |
| `builder_monthly` | `price_1UqWQELXl1topsbNbpLs4GDL` | $29.00/月 |
| `enterprise_yearly` | `price_1UqWQELXl1topsbNYTHrEKCz` | $999.00/年 |
| `rapidapi_monthly` | `price_1UqWQELXl1topsbNbsCVvhvo` | $19.99/月（仅在 RapidAPI 后台标价用，不走站内结算） |

## 收款路径

1. **站内 Stripe Checkout（2026-12-25 上线）**：`/pricing` → `POST /api/billing/checkout {plan}`
   → Stripe 托管结算页（订阅模式）→ webhook `POST /api/stripe/webhook`：
   - `checkout.session.completed` / `customer.subscription.created|updated|deleted` / `invoice.paid`
   - 写 `users.is_subscribed`、`subscription_expires_at`、`subscription_tier`（pro/builder/enterprise）
   - 自动签发对应档位 API key 并邮件发送（明文 key 只发一次；邮件失败转交管理员）
   - 到期后 `isSubscriptionActive=false` → `resolveTier`/`effectiveTierFor` 自动按 free 配额计，key 不禁用，续费即恢复
   - 所需 Railway 环境变量：`STRIPE_SECRET_KEY`、`STRIPE_WEBHOOK_SECRET`（端点签名密钥）
   - **注意**：当前受限密钥 `rk_live_…` 没有 `payment_links_write`，所以未用 Payment Links，改走 Checkout Session
     （已实测可创建）；若要用 Payment Link，在 Stripe 后台给该密钥开启 Payment Links Write 即可
2. **管理后台手动兜底**：用户管理里设到期时间 + 签发/绑定 key；或把 `subscription_tier` 设为对应档位。
3. **企业合同**：线下签，人工开 key。
4. **RapidAPI 内置计费**：平台代收，网页后台改价/下架 ULTRA。

## 基础设施对照表（收费前置条件）

| 项 | 状态 |
|---|---|
| 限流计数持久化 + 按key用量底账 | ✅ 已上线（api_usage 表，10分钟批量落盘，保留400天） |
| 用户管理 + 按次调用明细监控 | ✅ 已上线（123号，2026-08-15） |
| 订阅到期自动降级 | ✅ 已上线（2026-12-25 扩展 pro/builder/enterprise → free） |
| 付费墙（自选股/历史窗口） | ✅ 已上线（free 1 个自选；free/keyless API 历史 30 天） |
| Stripe Checkout + webhook 自动开 key | ✅ 已上线（2026-12-25，需在 Railway 配置 STRIPE_* 环境变量并注册 webhook） |
| 正常运行监控 | ✅ UptimeRobot 已配置（5分钟/次） |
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
