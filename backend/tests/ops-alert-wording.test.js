// 运维邮件只有在快照确实没生成时才能这样写（2026-12-24：快照已落库，邮件却说会断档）
import { describe, it, expect } from 'vitest';
import { buildOpsAlertEmail } from '../utils/mailer.js';

describe('buildOpsAlertEmail', () => {
  it('默认不声称快照缺失', () => {
    const { subject, html } = buildOpsAlertEmail({ stage: '数据库备份失败', error: 'HTTP 401', dataDate: '2026-12-23' });
    expect(subject).toContain('数据库备份失败');
    expect(subject + html).not.toMatch(/信号更新失败|快照未生成|断档/);
    expect(html).toContain('2026-12-23');
  });
  it('snapshotMissing 时明确写出断档风险', () => {
    const { subject, html } = buildOpsAlertEmail({ stage: 'FRED', error: 'x', snapshotMissing: true });
    expect(subject).toContain('每日信号更新失败');
    expect(html).toMatch(/今日快照未生成/);
  });
  it('错误文本转义', () => {
    expect(buildOpsAlertEmail({ stage: 's', error: '<img src=x>' }).html).not.toContain('<img');
  });
});
