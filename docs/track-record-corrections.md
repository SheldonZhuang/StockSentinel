# 公开 Track Record 更正留痕

> 网站 `/track-record` 页面与 `GET /api/track-record/corrections` 同源读取 `backend/config/track-record-corrections.json`。
> 对外表述统一为「每日归档、更正留痕」，不再使用「不可篡改」。

| 日期 | 更正日期 | 更正前 | 更正后 | 原因 |
|---|---|---|---|---|
| 2026-12-08 | 2026-12-25 | final=defense · monetary=tight · rate=4.25% · decision=2026-12-09 · source=fed_statement | final=reduce · monetary=loose · rate=4.00% · decision=2026-10-28 · source=fred | 2026-12-09 FOMC 决议（加息 25bp 至 4.00–4.25%）的事件刷新把决议结果误写入了前一日（12-08）快照。已恢复 12-08 当日原始值；只写当天行的修复随 2026-12-25 审查上线，后续历史行不再被改写。 |

## 规则

1. 任何对已归档历史快照的更正当日记录于此（JSON + 本文件同步），写明日期、更正前后值、原因。
2. 未列入本表的历史日期视为未被修改。
3. 事件驱动刷新只允许写当天行（`backend/utils/event-refresh.js`），从机制上杜绝再次覆盖历史。
