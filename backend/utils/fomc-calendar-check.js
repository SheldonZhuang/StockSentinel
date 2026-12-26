// 用 Fed 官网日历核对本地 DECISION_DATES，不一致就告警（只提醒，不自动改判定输入）。
import axios from 'axios';
import { DECISION_DATES } from '../config/fomc-meetings.js';

const CALENDAR_URL = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** 官网日历 HTML → { years: ['2026', ...], dates: ['YYYY-MM-DD', ...] }（日期取会议最后一天） */
export function parseFomcCalendar(html) {
  const years = [];
  const dates = [];
  const panels = String(html).split(/(\d{4}) FOMC Meetings/);
  for (let i = 1; i < panels.length; i += 2) {
    const year = panels[i];
    const before = dates.length;
    const re = /fomc-meeting__month[^>]*>\s*(?:<strong>)?([A-Za-z/]+)[\s\S]*?fomc-meeting__date[^>]*>([^<]*)</g;
    for (const [, monthText, dayText] of panels[i + 1].matchAll(re)) {
      // 临时会议、取消的会议、书面表决不属于例会日程
      if (/unscheduled|cancel|notation/i.test(dayText)) continue;
      const days = dayText.match(/\d{1,2}/g);
      const month = MONTHS.indexOf(monthText.split('/').pop().slice(0, 3).toLowerCase()) + 1;
      if (!days || !month) continue;
      dates.push(`${year}-${String(month).padStart(2, '0')}-${days.at(-1).padStart(2, '0')}`);
    }
    if (dates.length > before) years.push(year);
  }
  return { years, dates: dates.sort() };
}

/** 只比较今天及以后：missing=官网有本地没有；extra=本地有但官网该年日程里没有 */
export function diffFomcCalendar(official, local, today) {
  return {
    missing: official.dates.filter(d => d >= today && !local.includes(d)),
    extra: local.filter(d => d >= today && official.years.includes(d.slice(0, 4)) && !official.dates.includes(d)),
  };
}

let lastAlertKey = null; // 同一差异进程内只发一次

export async function checkFomcCalendar({ today, alert, fetchHtml, local = DECISION_DATES } = {}) {
  const html = fetchHtml ? await fetchHtml()
    : (await axios.get(CALENDAR_URL, { timeout: 20000, responseType: 'text' })).data;
  const official = parseFomcCalendar(html);
  const parsed = official.years.includes(today.slice(0, 4));
  const { missing, extra } = parsed ? diffFomcCalendar(official, local, today) : { missing: [], extra: [] };
  if (parsed && !missing.length && !extra.length) return { ok: true, missing, extra };
  const error = parsed
    ? [missing.length && `官网有、本地没有：${missing.join('、')}`, extra.length && `本地有、官网没有：${extra.join('、')}`]
      .filter(Boolean).join('；') + '。请改 backend/config/fomc-meetings.js'
    : '官网日历页解析不到今年的日程（可能改版），请人工核对 backend/config/fomc-meetings.js';
  console.warn(`[fomc-calendar] ${error}`);
  if (error !== lastAlertKey) {
    // 132号：发送成功才落去重键；发送失败（抛错或 mailer 返回 {failed:1}）下次看门狗重试
    let ok = true;
    try {
      const r = await alert({ stage: 'FOMC 日历与官网不一致', error });
      if (r && r.failed) ok = false;
    } catch (e) {
      ok = false;
      console.warn('[fomc-calendar] alert send failed:', e?.message || e);
    }
    if (ok) lastAlertKey = error;
  }
  return { ok: false, missing, extra };
}
