import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties
} from 'react';
import { createPortal } from 'react-dom';
import { Bot } from 'lucide-react';
import type { ExternalAgentDto, ExternalAgentQuotaDto } from '@cotask/core';
import { cn } from '@cotask/ui';
import { AgentLogo } from './AgentLogo';
import {
  buildAgentQuotaDisplay,
  formatQuotaUpdatedLabel,
  selectFooterQuotaAgents,
  type AgentQuotaDisplay
} from '../lib/agentQuota';

const QUOTA_REFRESH_INTERVAL_MS = 120_000;
const QUOTA_CARD_WIDTH = 272;
const QUOTA_CARD_GUTTER = 8;

interface FooterQuotaState {
  agents: ExternalAgentDto[];
  quotas: Record<string, ExternalAgentQuotaDto>;
  pending: boolean;
}

function useFooterQuotaAgents(): FooterQuotaState {
  const [state, setState] = useState<FooterQuotaState>({
    agents: [],
    quotas: {},
    pending: false
  });
  const refreshSeq = useRef(0);

  const refresh = useCallback(async () => {
    const api = window.api?.externalAgents;
    const seq = ++refreshSeq.current;
    if (!api) {
      setState({ agents: [], quotas: {}, pending: false });
      return;
    }
    try {
      const list = await api.list();
      const visible = selectFooterQuotaAgents(list.agents);
      if (seq !== refreshSeq.current) return;
      if (visible.length === 0) {
        setState({ agents: [], quotas: {}, pending: false });
        return;
      }
      if (!api.getQuotas) {
        setState({ agents: visible, quotas: {}, pending: false });
        return;
      }
      setState((prev) => ({
        agents: visible,
        quotas: prev.quotas,
        pending: visible.some((agent) => !prev.quotas[agent.providerId])
      }));
      const result = await api.getQuotas();
      if (seq !== refreshSeq.current) return;
      setState({
        agents: visible,
        quotas: Object.fromEntries(result.quotas.map((quota) => [quota.providerId, quota])),
        pending: false
      });
    } catch {
      if (seq === refreshSeq.current) {
        setState((prev) => ({ ...prev, pending: false }));
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onRefresh = () => {
      void refresh();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('focus', onRefresh);
    document.addEventListener('visibilitychange', onVisibility);
    const unsubscribe = window.api?.workspace?.onChanged((event) => {
      if (event.scopes.includes('agents')) onRefresh();
    });
    const timer = window.setInterval(onRefresh, QUOTA_REFRESH_INTERVAL_MS);
    return () => {
      refreshSeq.current += 1;
      window.removeEventListener('focus', onRefresh);
      document.removeEventListener('visibilitychange', onVisibility);
      unsubscribe?.();
      window.clearInterval(timer);
    };
  }, [refresh]);

  return state;
}

function QuotaCard({
  id,
  agent,
  display,
  updatedLabel,
  anchor
}: {
  id: string;
  agent: ExternalAgentDto;
  display: AgentQuotaDisplay;
  updatedLabel: string | null;
  anchor: { left: number; bottom: number };
}) {
  const meterStyle: CSSProperties = {
    width: display.ratio === null ? '0%' : `${display.ratio}%`
  };
  const cardStyle: CSSProperties = {
    left: `${anchor.left}px`,
    bottom: `${anchor.bottom}px`,
    width: `${QUOTA_CARD_WIDTH}px`
  };

  return createPortal(
    <div
      id={id}
      className={cn('agent-quota-card', `is-${display.tone}`)}
      role="tooltip"
      data-testid={`agent-quota-card-${agent.providerId}`}
      style={cardStyle}
    >
      <div className="agent-quota-card__head">
        <AgentLogo
          providerId={agent.providerId}
          name={agent.name}
          size="md"
          fallback={<Bot size={16} aria-hidden="true" />}
        />
        <span className="agent-quota-card__name">{agent.name}</span>
        {display.available ? (
          <span className="agent-quota-card__unit">{display.unit ?? '额度'}</span>
        ) : null}
      </div>
      <div className="agent-quota-card__meter" aria-hidden="true">
        <span className="agent-quota-card__meter-fill" style={meterStyle} />
      </div>
      <div className="agent-quota-card__meter-row">
        <span>剩余额度</span>
        <span className="agent-quota-card__percent">{display.percentDetailed}</span>
      </div>
      <dl className="agent-quota-card__ledger">
        <div className="agent-quota-card__row">
          <dt>总积分</dt>
          <dd>{display.totalText}</dd>
        </div>
        <div className="agent-quota-card__row">
          <dt>剩余积分</dt>
          <dd>{display.remainingText}</dd>
        </div>
      </dl>
      {!display.available && display.reason ? (
        <p className="agent-quota-card__reason">{display.reason}</p>
      ) : null}
      {display.available ? (
        <div className="agent-quota-card__foot">
          <span>厂商额度</span>
          {updatedLabel ? <span>更新于 {updatedLabel}</span> : null}
        </div>
      ) : null}
    </div>,
    document.body
  );
}

function QuotaChip({
  agent,
  quota,
  pending,
  testIdPrefix
}: {
  agent: ExternalAgentDto;
  quota?: ExternalAgentQuotaDto;
  pending: boolean;
  testIdPrefix: string;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [anchor, setAnchor] = useState<{ left: number; bottom: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cardId = `${useId().replace(/:/g, '')}-quota-card`;
  const open = hovered || focused || pinned;
  const display = buildAgentQuotaDisplay(agent, quota, pending && !quota);
  const updatedLabel = formatQuotaUpdatedLabel(quota?.updatedAt);
  const chipStyle = {
    '--quota-ratio': `${display.ratio ?? 0}%`
  } as CSSProperties;

  useLayoutEffect(() => {
    if (!open) {
      setAnchor(null);
      return undefined;
    }
    const place = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const maxLeft = Math.max(
        QUOTA_CARD_GUTTER,
        window.innerWidth - QUOTA_CARD_WIDTH - QUOTA_CARD_GUTTER
      );
      const left = Math.min(
        maxLeft,
        Math.max(QUOTA_CARD_GUTTER, rect.left + rect.width / 2 - QUOTA_CARD_WIDTH / 2)
      );
      setAnchor({ left, bottom: window.innerHeight - rect.top + 10 });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!pinned) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (triggerRef.current?.contains(event.target as Node)) return;
      setPinned(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [pinned]);

  const label = display.available
    ? `${agent.name} 剩余额度 ${display.percentDetailed}，总积分 ${display.totalText}，剩余积分 ${display.remainingText}`
    : `${agent.name} 额度暂不可用：${display.reason ?? '暂未获取到额度数据'}`;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={cn('agent-quota-chip', `is-${display.tone}`, open && 'is-open')}
        style={chipStyle}
        data-testid={`${testIdPrefix}-agent-quota-${agent.providerId}`}
        aria-label={label}
        aria-describedby={open && anchor ? cardId : undefined}
        onClick={() => {
          if (pinned) {
            setPinned(false);
            triggerRef.current?.blur();
          } else {
            setPinned(true);
          }
        }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setPinned(false);
            setHovered(false);
            setFocused(false);
          }
        }}
      >
        <AgentLogo
          providerId={agent.providerId}
          name={agent.name}
          size="xs"
          fallback={<Bot size={14} aria-hidden="true" />}
        />
        <span className="agent-quota-chip__name">{agent.name}</span>
        <span className="agent-quota-chip__percent">{display.percentCompact}</span>
        <span className="agent-quota-chip__gauge" aria-hidden="true" />
      </button>
      {open && anchor ? (
        <QuotaCard
          id={cardId}
          agent={agent}
          display={display}
          updatedLabel={updatedLabel}
          anchor={anchor}
        />
      ) : null}
    </>
  );
}

export function ExternalAgentQuotaCluster({
  testIdPrefix = 'app'
}: {
  testIdPrefix?: string;
}) {
  const { agents, quotas, pending } = useFooterQuotaAgents();
  if (agents.length === 0) return null;

  return (
    <>
      <span className="app-statusbar__sep" aria-hidden="true" />
      <div
        className="agent-quota-cluster"
        role="group"
        aria-label="外部智能体额度"
        data-testid={`${testIdPrefix}-agent-quotas`}
      >
        {agents.map((agent) => (
          <QuotaChip
            key={agent.providerId}
            agent={agent}
            quota={quotas[agent.providerId]}
            pending={pending}
            testIdPrefix={testIdPrefix}
          />
        ))}
      </div>
    </>
  );
}
