import type { ReactNode } from 'react';
import { Avatar } from '@cotast/ui';
import type { Agent, InboxSourceId, Priority } from '../fixtures/types';
import { PRIORITY_LABEL } from '../lib/format';

export const SOURCE_META: Record<InboxSourceId, { name: string; short: string; mark: string }> = {
  zentao: { name: '禅道', short: '禅道', mark: '禅' },
  feishu: { name: '飞书多维表格', short: '飞书', mark: '飞' },
  github: { name: 'GitHub Issues', short: 'GitHub', mark: 'GH' }
};

export function SourceTag({ sourceId, compact = false }: { sourceId: InboxSourceId; compact?: boolean }) {
  const meta = SOURCE_META[sourceId];
  return (
    <span className="source-tag" data-source={sourceId}>
      <span className="source-tag__mark" aria-hidden="true">
        {meta.mark}
      </span>
      <span>{compact ? meta.short : meta.name}</span>
    </span>
  );
}

export function PriorityMark({ priority }: { priority: Priority }) {
  return (
    <span
      className={`prio-mark prio-mark--${priority}`}
      role="img"
      aria-label={`优先级：${PRIORITY_LABEL[priority]}`}
      title={`优先级：${PRIORITY_LABEL[priority]}`}
    >
      {PRIORITY_LABEL[priority]}
    </span>
  );
}

export function AgentInline({ agent, showName = true }: { agent?: Agent; showName?: boolean }) {
  if (!agent) {
    return <span className="agent-inline agent-inline--none">未指派</span>;
  }
  return (
    <span className="agent-inline">
      <Avatar glyph={agent.glyph} tone={agent.tone} size="sm" />
      {showName ? <span>{agent.name}</span> : null}
    </span>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions
}: {
  eyebrow?: ReactNode;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="page-head__text">
        {eyebrow ? <div className="page-head__eyebrow">{eyebrow}</div> : null}
        <h1 className="page-head__title">{title}</h1>
        {description ? <p className="page-head__desc">{description}</p> : null}
      </div>
      {actions ? <div className="page-head__actions">{actions}</div> : null}
    </header>
  );
}

export function HealthBadge({ health }: { health: Agent['health'] }) {
  if (health === 'connected') {
    return (
      <span className="health-badge health-badge--connected">
        <span className="health-badge__dot" aria-hidden="true" />
        已连接
      </span>
    );
  }
  if (health === 'auth_required') {
    return (
      <span className="health-badge health-badge--auth">
        <span className="health-badge__dot" aria-hidden="true" />
        需认证
      </span>
    );
  }
  if (health === 'starting') {
    return (
      <span className="health-badge health-badge--starting">
        <span className="health-badge__dot" aria-hidden="true" />
        连接中
      </span>
    );
  }
  if (health === 'error') {
    return (
      <span className="health-badge health-badge--error">
        <span className="health-badge__dot" aria-hidden="true" />
        连接异常
      </span>
    );
  }
  if (health === 'unknown') {
    return (
      <span className="health-badge health-badge--unknown">
        <span className="health-badge__dot" aria-hidden="true" />
        待检测
      </span>
    );
  }
  return (
    <span className="health-badge health-badge--stopped">
      <span className="health-badge__dot" aria-hidden="true" />
      未启动
    </span>
  );
}
