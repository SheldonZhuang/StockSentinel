// 后端所有"今天"的判定统一用美东时间(ET)，因为业务语义锚定在美股/美联储节奏
// （FOMC决议、FRED数据发布日、美股交易日），不应该受服务器实际部署时区影响
const ET_TZ = 'America/New_York';
// 不用 Intl 'en-CA'：部分 Node/ICU 组合输出 '9/16/2026' 而非 ISO（fetch-fed-rate.js 有实测记录），
// 全系统日期比较都依赖 'YYYY-MM-DD'——formatToParts 手工拼装，不依赖 locale 输出格式
const fmt = new Intl.DateTimeFormat('en-US', { timeZone: ET_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
function isoET(d) {
  const p = Object.fromEntries(fmt.formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export function todayET() {
  return isoET(new Date());
}

export function daysAgoET(n) {
  return isoET(new Date(Date.now() - n * 86400000));
}
