import { SlidersHorizontal } from 'lucide-react';
import { Avatar, Badge, Button, cn } from '@cotask/ui';
import type { Agent, Tone } from '../fixtures/types';
import { glyphFromName } from '../lib/presetAgents';
import { AgentLogo } from './AgentLogo';

export interface PresetCardAgent {
  name: string;
  description: string;
  externalAgentId: string;
  externalAgentName: string;
  glyph: string;
  tone: Tone;
  archived?: boolean;
}

export function PresetAgentIcon({
  preset,
  externalAgent,
  className
}: {
  preset: Pick<PresetCardAgent, 'name' | 'externalAgentId' | 'externalAgentName' | 'glyph' | 'tone'>;
  externalAgent?: Agent;
  className?: string;
}) {
  const glyph = preset.glyph || glyphFromName(preset.name);
  return (
    <span className={cn('preset-card__icon', className)} aria-hidden="true">
      <AgentLogo
        agent={
          externalAgent ?? {
            id: preset.externalAgentId,
            name: preset.externalAgentName
          }
        }
        providerId={preset.externalAgentId}
        name={preset.name}
        size="lg"
        fallback={<Avatar glyph={glyph} tone={preset.tone} size="lg" />}
      />
    </span>
  );
}

export function PresetAgentCard({
  preset,
  modelLabel,
  externalAgent,
  onConfigure,
  preview = false,
  testId
}: {
  preset: PresetCardAgent & { id?: string };
  modelLabel: string;
  externalAgent?: Agent;
  onConfigure?: () => void;
  preview?: boolean;
  testId?: string;
}) {
  const name = preset.name.trim() || '未命名智能体';
  const description = preset.description.trim() || '还没有填写调用说明。';
  return (
    <article
      className={cn('preset-card', preview && 'preset-card--preview')}
      data-testid={testId}
      data-preset-id={preset.id}
      aria-label={preview ? undefined : name}
    >
      <header className="preset-card__head">
        <PresetAgentIcon preset={preset} externalAgent={externalAgent} />
        <div className="preset-card__title-wrap">
          <h2 className="preset-card__name">{name}</h2>
          <div className="preset-card__meta" title={`默认模型：${modelLabel}`}>
            <span className="preset-card__meta-label">默认模型</span>
            <span className="preset-card__rule" aria-hidden="true" />
            <span className="preset-card__meta-value">{modelLabel}</span>
          </div>
        </div>
      </header>
      <div className="preset-card__body">
        <span className="preset-card__label">调用说明</span>
        <p className="preset-card__desc">{description}</p>
      </div>
      {preview ? null : (
        <footer className="preset-card__foot">
          {preset.archived ? (
            <Badge tone="neutral" className="preset-card__status">
              已归档
            </Badge>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            onClick={onConfigure}
            aria-label={`配置 ${name}`}
            data-testid={preset.id ? `configure-preset-${preset.id}` : undefined}
          >
            <SlidersHorizontal size={13} aria-hidden="true" />
            配置
          </Button>
        </footer>
      )}
    </article>
  );
}
