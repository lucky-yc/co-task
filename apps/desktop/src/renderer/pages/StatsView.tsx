import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Activity,
  ChartColumn,
  CircleAlert,
  Coins,
  Download,
  Gauge,
  Hash,
  Info,
  Plus,
  RefreshCw,
  ScanEye,
  Trash,
  X
} from 'lucide-react';
import { Avatar, Badge, Button, EmptyState, Meter, Segmented } from '@cotast/ui';
import { PROJECTS } from '../fixtures/data';
import {
  ASSISTANT_AGENT_KEY,
  STATS_RANGE_OPTIONS,
  filterUsageRecords,
  summarizeUsage,
  type DimensionRow,
  type StatsRange
} from '../lib/stats';
import { formatCurrencySums, formatDurationMs, formatNumber, formatPercent } from '../lib/format';
import { usePrototypeStore } from '../store';

type Dimension = 'agent' | 'model' | 'project';

const DIMENSION_OPTIONS: ReadonlyArray<{ value: Dimension; label: string }> = [
  { value: 'agent', label: '按智能体' },
  { value: 'model', label: '按模型' },
  { value: 'project', label: '按项目' }
];

const TREND_SEGMENTS = [
  { key: 'input', label: '输入', className: 'trend-seg--input' },
  { key: 'output', label: '输出', className: 'trend-seg--output' },
  { key: 'cache', label: '缓存读', className: 'trend-seg--cache' },
  { key: 'thought', label: '思考', className: 'trend-seg--thought' }
] as const;

const TREND_PLOT_HEIGHT = 132;

export function StatsView() {
  const store = usePrototypeStore();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [range, setRange] = useState<StatsRange>('week');
  const [agentId, setAgentId] = useState(() => searchParams.get('agent') ?? '');
  const [projectId, setProjectId] = useState('');
  const [model, setModel] = useState('');
  const [dimension, setDimension] = useState<Dimension>('agent');
  const [priceOpen, setPriceOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);

  const modelOptions = useMemo(
    () =>
      [...new Set(store.usageRecords.map((record) => record.model).filter((value): value is string => Boolean(value)))].sort(),
    [store.usageRecords]
  );

  const filtered = useMemo(
    () => filterUsageRecords(store.usageRecords, { range, agentId, projectId, model }),
    [store.usageRecords, range, agentId, projectId, model]
  );

  const summary = useMemo(
    () => summarizeUsage(filtered, { prices: store.modelPrices, agents: store.agents, projects: PROJECTS, range }),
    [filtered, store.modelPrices, store.agents, range]
  );

  const isCleared = store.usageRecords.length === 0;
  const isEmpty = filtered.length === 0;
  const maxDayTotal = Math.max(1, ...summary.byDay.map((point) => point.total));
  const maxDayReported = summary.byDay.reduce((max, point) => Math.max(max, point.total), 0);
  const maxAgentTurns = Math.max(1, ...summary.byAgent.map((row) => row.turns));
  const dimensionRows: DimensionRow[] =
    dimension === 'agent' ? summary.byAgent : dimension === 'model' ? summary.byModel : summary.byProject;

  const contextTone = summary.contextCoverage < 0.5 ? 'amber' : 'accent';
  const tokenCoverageTone = summary.tokenCoverage < 0.5 ? 'amber' : 'accent';

  const openSessionDrill = (row: DimensionRow) => {
    if (dimension === 'agent' && row.key !== ASSISTANT_AGENT_KEY) {
      navigate(`/sessions?agent=${encodeURIComponent(row.key)}`);
      return;
    }
    navigate('/sessions');
  };

  return (
    <div className="stats-view">
      <section className="stats-toolbar" aria-label="统计筛选与操作">
        <div className="stats-toolbar__filters">
          <Segmented
            ariaLabel="统计时间范围"
            value={range}
            onChange={setRange}
            options={STATS_RANGE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
          />
          <select
            className="ui-select ui-select--sm"
            value={agentId}
            onChange={(event) => setAgentId(event.target.value)}
            aria-label="筛选智能体"
          >
            <option value="">全部智能体</option>
            {store.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
            <option value={ASSISTANT_AGENT_KEY}>任务助手（应用自有）</option>
          </select>
          <select
            className="ui-select ui-select--sm"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            aria-label="筛选项目"
          >
            <option value="">全部项目</option>
            {PROJECTS.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          <select
            className="ui-select ui-select--sm"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            aria-label="筛选模型"
          >
            <option value="">全部模型</option>
            {modelOptions.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>
        <div className="stats-toolbar__actions">
          <Button
            variant="ghost"
            size="sm"
            title="重新汇总当前筛选（原型数据）"
            onClick={() => store.pushToast('已按当前筛选重新汇总（原型数据）', 'info')}
          >
            <RefreshCw size={14} aria-hidden="true" />
            刷新
          </Button>
          <Button
            variant="ghost"
            size="sm"
            title="导出汇总表，不含会话正文"
            onClick={() => store.pushToast('已导出 usage-summary.csv（原型演示，不含会话正文）', 'success')}
          >
            <Download size={14} aria-hidden="true" />
            导出 CSV
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setPriceOpen(true)}>
            <Coins size={14} aria-hidden="true" />
            模型单价表
          </Button>
          {!isCleared ? (
            <Button variant="outline-danger" size="sm" onClick={() => setClearOpen(true)}>
              <Trash size={14} aria-hidden="true" />
              清空统计
            </Button>
          ) : null}
        </div>
      </section>

      {isEmpty ? (
        <section className="panel">
          <EmptyState
            icon={isCleared ? <Trash size={20} aria-hidden="true" /> : <CircleAlert size={20} aria-hidden="true" />}
            title={isCleared ? '暂无用量记录' : '所选筛选条件下暂无用量记录'}
            description={
              isCleared
                ? '清空统计只删除用量记录，不会删除会话、任务、导入副本与单价表；新的回合产生后会重新出现。'
                : '可以切换时间范围或清除智能体 / 项目 / 模型筛选后再查看。'
            }
            action={
              isCleared ? undefined : (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setAgentId('');
                    setProjectId('');
                    setModel('');
                  }}
                >
                  清除筛选
                </Button>
              )
            }
          />
        </section>
      ) : (
        <>
          <section className="kpi-grid" aria-label="用量概览">
            <div className="kpi-card">
              <div className="kpi-card__top">
                <span className="kpi-card__label">总回合数</span>
                <span className="kpi-card__icon" aria-hidden="true">
                  <Activity size={15} />
                </span>
              </div>
              <div className="kpi-card__value">{formatNumber(summary.turns)}</div>
              <div className="kpi-card__sub">
                完成 {formatNumber(summary.ok)} · 取消 {summary.cancelled} · 失败 {summary.failed} · 成功率{' '}
                {formatPercent(summary.successRate)}
              </div>
              <div className="kpi-card__foot">
                平均 {formatDurationMs(summary.avgDurationMs)} · P95 {formatDurationMs(summary.p95DurationMs)}
                {summary.ttftMs !== null ? ` · 首字 ${formatDurationMs(summary.ttftMs)}` : ''}
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-card__top">
                <span className="kpi-card__label">活跃会话 / 智能体</span>
                <span className="kpi-card__icon" aria-hidden="true">
                  <Gauge size={15} />
                </span>
              </div>
              <div className="kpi-card__value">
                {formatNumber(summary.activeSessions)} / {summary.activeAgents}
              </div>
              <div className="kpi-card__sub">会话数 / 活跃智能体数</div>
              <div className="kpi-card__foot">任务助手为应用自有 LLM 调用，单列统计，不计入 Agent 活跃数。</div>
            </div>

            <div className="kpi-card">
              <div className="kpi-card__top">
                <span className="kpi-card__label">已上报 Token</span>
                <span className="kpi-card__icon" aria-hidden="true">
                  <Hash size={15} />
                </span>
              </div>
              <div className="kpi-card__value">{summary.tokens ? formatNumber(summary.tokens.total) : '未上报'}</div>
              {summary.tokens ? (
                <>
                  <div className="kpi-card__sub">
                    输入 {formatNumber(summary.tokens.input)} · 输出 {formatNumber(summary.tokens.output)} · 缓存读{' '}
                    {formatNumber(summary.tokens.cacheRead)} · 思考 {formatNumber(summary.tokens.thought)}
                  </div>
                  <div className="kpi-card__foot">
                    <Badge tone={summary.tokenCoverage < 0.5 ? 'amber' : 'green'}>
                      明细覆盖 {formatPercent(summary.tokenCoverage)}
                    </Badge>
                    <span>仅统计 Agent 上报的明细，不估算。</span>
                  </div>
                </>
              ) : (
                <div className="kpi-card__foot">所选范围内没有 Agent 上报 Token 明细；不估算，也不按 0 计。</div>
              )}
            </div>

            <div className="kpi-card">
              <div className="kpi-card__top">
                <span className="kpi-card__label">已上报费用</span>
                <span className="kpi-card__icon" aria-hidden="true">
                  <Coins size={15} />
                </span>
              </div>
              <div className="kpi-card__value kpi-card__value--text">
                {summary.reportedCosts.length > 0 ? formatCurrencySums(summary.reportedCosts) : '未上报'}
              </div>
              <div className="kpi-card__sub">来自 Agent usage_update.cost，按币种分列，不做汇率换算。</div>
              <div className="kpi-card__foot">不上报费用的智能体（如研究助理）不会计入这里。</div>
            </div>

            <div className="kpi-card">
              <div className="kpi-card__top">
                <span className="kpi-card__label">估算费用</span>
                <span className="kpi-card__icon" aria-hidden="true">
                  <ChartColumn size={15} />
                </span>
              </div>
              <div className="kpi-card__value kpi-card__value--text">
                {summary.estimatedCosts.length > 0
                  ? formatCurrencySums(summary.estimatedCosts)
                  : summary.unpricedTokenTurns > 0
                    ? '未配置单价'
                    : '—'}
              </div>
              {summary.estimatedCosts.length > 0 ? (
                <div className="kpi-card__sub">
                  <Badge tone="amber">估算</Badge> 按当前单价表实时计算
                  {summary.unpricedTokenTurns > 0
                    ? `；另有 ${summary.unpricedTokenTurns} 个有明细的回合未配置单价`
                    : '。'}
                </div>
              ) : summary.unpricedTokenTurns > 0 ? (
                <>
                  <div className="kpi-card__sub">已有 Token 明细，但尚未配置模型单价；不会填入内置价格。</div>
                  <div className="kpi-card__foot">
                    <Button variant="soft" size="sm" onClick={() => store.addSamplePrices()}>
                      <Plus size={14} aria-hidden="true" />
                      添加示例单价
                    </Button>
                  </div>
                </>
              ) : (
                <div className="kpi-card__foot">所选范围内没有 Token 明细，无法估算。</div>
              )}
            </div>

            <div className="kpi-card">
              <div className="kpi-card__top">
                <span className="kpi-card__label">上报覆盖率</span>
                <span className="kpi-card__icon" aria-hidden="true">
                  <ScanEye size={15} />
                </span>
              </div>
              <div className="coverage-row">
                <div className="coverage-row__head">
                  <span>上下文快照覆盖率</span>
                  <strong>{formatPercent(summary.contextCoverage)}</strong>
                </div>
                <Meter
                  label="上下文快照覆盖率"
                  value={Math.round(summary.contextCoverage * 100)}
                  tone={contextTone}
                />
              </div>
              <div className="coverage-row">
                <div className="coverage-row__head">
                  <span>Token 明细覆盖率</span>
                  <strong>{formatPercent(summary.tokenCoverage)}</strong>
                </div>
                <Meter label="Token 明细覆盖率" value={Math.round(summary.tokenCoverage * 100)} tone={tokenCoverageTone} />
              </div>
              <div className="kpi-card__foot">覆盖率 = 有上报的回合 / 总回合；低于 50% 以琥珀色提示。</div>
            </div>
          </section>

          <section className="panel" aria-label="Token 趋势">
            <div className="panel__head">
              <div className="panel__titles">
                <h2 className="panel__title">按日 Token 趋势</h2>
                <p className="panel__sub">
                  {summary.trendStartLabel} – {summary.trendEndLabel} · 仅统计已上报的 Token 明细；没有明细的日期留空，不按 0 绘制。
                </p>
              </div>
              <div className="trend-legend" aria-label="图例">
                {TREND_SEGMENTS.map((segment) => (
                  <span key={segment.key} className="trend-legend__item">
                    <i className={`trend-legend__swatch ${segment.className}`} aria-hidden="true" />
                    {segment.label}
                  </span>
                ))}
                <span className="hint">峰值 {formatNumber(maxDayReported)} / 日</span>
              </div>
            </div>

            {summary.tokens === null ? (
              <EmptyState
                icon={<CircleAlert size={20} aria-hidden="true" />}
                title="所选范围内没有已上报的 Token 明细"
                description="周报助手仅上报上下文快照与费用，研究助理只上报元数据；未上报的 Token 不会估算，也不会按 0 计。"
              />
            ) : (
              <div className="trend" role="img" aria-label={`按日 Token 趋势，峰值 ${formatNumber(maxDayReported)}`}>
                <div className="trend-cols" style={{ gridTemplateColumns: `repeat(${summary.byDay.length}, minmax(0, 1fr))` }}>
                  {summary.byDay.map((point, index) => {
                    const hideLabel = summary.byDay.length > 10 && index % 5 !== 0 && index !== summary.byDay.length - 1;
                    return (
                      <div
                        key={point.dayOffset}
                        className="trend-col"
                        title={`${point.label}：合计 ${formatNumber(point.total)} tokens（输入 ${formatNumber(point.input)} · 输出 ${formatNumber(point.output)} · 缓存读 ${formatNumber(point.cache)} · 思考 ${formatNumber(point.thought)}）`}
                      >
                        <div className="trend-col__plot">
                          {point.total > 0 ? (
                            <div className="trend-stack">
                              {TREND_SEGMENTS.map((segment) => {
                                const value = point[segment.key];
                                if (value <= 0) {
                                  return null;
                                }
                                return (
                                  <span
                                    key={segment.key}
                                    className={`trend-seg ${segment.className}`}
                                    style={{ height: `${(value / maxDayTotal) * TREND_PLOT_HEIGHT}px` }}
                                  />
                                );
                              })}
                            </div>
                          ) : (
                            <span className="trend-zero" aria-hidden="true" />
                          )}
                        </div>
                        <div className={`trend-col__label ${hideLabel ? 'is-hidden' : ''}`}>{hideLabel ? '·' : point.label}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          <div className="stats-two-col">
            <section className="panel" aria-label="按智能体的回合与响应">
              <div className="panel__head">
                <div className="panel__titles">
                  <h2 className="panel__title">按智能体：回合与响应</h2>
                  <p className="panel__sub">回合数来自 L1 会话元数据；平均耗时按回合加权，仅统计已上报的时长。</p>
                </div>
              </div>
              <div className="hbar-list">
                {summary.byAgent.map((row) => (
                  <div key={row.key} className="hbar-row">
                    <div className="hbar-row__head">
                      <Avatar glyph={row.glyph} tone={row.tone} size="sm" />
                      <span className="hbar-row__name">{row.name}</span>
                      {row.note ? <span className="hbar-row__note">{row.note}</span> : null}
                      <span className="hbar-row__value">{formatNumber(row.turns)} 回合</span>
                    </div>
                    <div className="hbar" aria-hidden="true">
                      <span
                        className="hbar__fill"
                        style={{ width: `${Math.max(4, (row.turns / maxAgentTurns) * 100)}%` }}
                      />
                    </div>
                    <div className="hbar-row__meta">
                      平均 {formatDurationMs(row.avgDurationMs)} · Token 明细覆盖 {formatPercent(row.tokenCoverage)}
                      {row.tokensTotal === null ? ' · Token 未上报' : ''}
                      {row.reportedCosts.length > 0 ? ` · 上报费用 ${formatCurrencySums(row.reportedCosts)}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="panel" aria-label="任务助手用量">
              <div className="panel__head">
                <div className="panel__titles">
                  <h2 className="panel__title">
                    任务助手
                    <Badge tone="accent">应用自有 LLM</Badge>
                  </h2>
                  <p className="panel__sub">一句话生成任务草稿与上下文摘要，走你配置的模型服务；费用由 token 明细估算。</p>
                </div>
              </div>
              {summary.assistant ? (
                <div className="assistant-grid">
                  <div className="assistant-stat">
                    <span className="assistant-stat__label">调用次数</span>
                    <span className="assistant-stat__value">{formatNumber(summary.assistant.calls)}</span>
                    <span className="assistant-stat__sub">
                      成功 {summary.assistant.ok} · 失败 {summary.assistant.failed}
                    </span>
                  </div>
                  <div className="assistant-stat">
                    <span className="assistant-stat__label">成功率</span>
                    <span className="assistant-stat__value">{formatPercent(summary.assistant.successRate)}</span>
                    <span className="assistant-stat__sub">失败不影响手工创建</span>
                  </div>
                  <div className="assistant-stat">
                    <span className="assistant-stat__label">平均耗时</span>
                    <span className="assistant-stat__value assistant-stat__value--sm">
                      {formatDurationMs(summary.assistant.avgDurationMs)}
                    </span>
                    <span className="assistant-stat__sub">超时 4 秒降级为本地草稿</span>
                  </div>
                  <div className="assistant-stat">
                    <span className="assistant-stat__label">草稿采纳率</span>
                    <span className="assistant-stat__value">{formatPercent(summary.assistant.adoptionRate)}</span>
                    <span className="assistant-stat__sub">
                      已采纳 {summary.assistant.draftsAdopted} / 成功调用 {summary.assistant.ok}
                    </span>
                  </div>
                  <p className="hint assistant-note">
                    任务助手为应用自有调用，不计入 Agent 列表；Token 明细覆盖{' '}
                    {summary.byAgent.find((row) => row.key === ASSISTANT_AGENT_KEY)?.tokenCoverage !== undefined
                      ? formatPercent(
                          summary.byAgent.find((row) => row.key === ASSISTANT_AGENT_KEY)?.tokenCoverage ?? 0
                        )
                      : '—'}
                    。
                  </p>
                </div>
              ) : (
                <EmptyState
                  icon={<Info size={20} aria-hidden="true" />}
                  title="所选范围内暂无任务助手调用"
                  description="清除智能体筛选或切换时间范围后再查看。"
                />
              )}
            </section>
          </div>

          <section className="panel" aria-label="分维度明细">
            <div className="panel__head">
              <div className="panel__titles">
                <h2 className="panel__title">分维度明细</h2>
                <p className="panel__sub">点击智能体名称下钻到会话列表；同一回合只计入一个维度，不重复累加。</p>
              </div>
              <Segmented ariaLabel="明细维度" value={dimension} onChange={setDimension} options={DIMENSION_OPTIONS} size="sm" />
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">维度</th>
                    <th scope="col">回合数</th>
                    <th scope="col">成功率</th>
                    <th scope="col">已上报 Token</th>
                    <th scope="col">上报费用</th>
                    <th scope="col">估算费用</th>
                    <th scope="col">Token 明细覆盖</th>
                    <th scope="col">平均耗时</th>
                  </tr>
                </thead>
                <tbody>
                  {dimensionRows.map((row) => {
                    const drillable = dimension === 'agent' && row.key !== ASSISTANT_AGENT_KEY;
                    return (
                      <tr key={row.key}>
                        <td>
                          <div className="dim-cell">
                            <Avatar glyph={row.glyph} tone={row.tone} size="sm" />
                            <div className="dim-cell__text">
                              {drillable ? (
                                <button type="button" className="link-btn" onClick={() => openSessionDrill(row)}>
                                  {row.name}
                                </button>
                              ) : (
                                <span className="dim-cell__name">{row.name}</span>
                              )}
                              {row.note ? <span className="dim-cell__note">{row.note}</span> : null}
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className="num-cell">{formatNumber(row.turns)}</div>
                          {row.failed > 0 || row.cancelled > 0 ? (
                            <div className="num-cell__sub">
                              {row.failed > 0 ? `失败 ${row.failed}` : ''}
                              {row.failed > 0 && row.cancelled > 0 ? ' · ' : ''}
                              {row.cancelled > 0 ? `取消 ${row.cancelled}` : ''}
                            </div>
                          ) : null}
                        </td>
                        <td>{formatPercent(row.successRate)}</td>
                        <td>
                          {row.tokensTotal === null ? (
                            <span className="muted-cell">未上报</span>
                          ) : (
                            formatNumber(row.tokensTotal)
                          )}
                        </td>
                        <td>
                          {row.reportedCosts.length > 0 ? (
                            formatCurrencySums(row.reportedCosts)
                          ) : (
                            <span className="muted-cell">未上报</span>
                          )}
                        </td>
                        <td>
                          {row.estimatedCosts.length > 0 ? (
                            <span className="estimate-cell">
                              {formatCurrencySums(row.estimatedCosts)}
                              <Badge tone="amber">估算</Badge>
                            </span>
                          ) : row.unpricedTokenTurns > 0 ? (
                            <span className="muted-cell">未配置单价</span>
                          ) : (
                            <span className="muted-cell">—</span>
                          )}
                        </td>
                        <td>
                          <span className={row.turns > 0 && row.tokenCoverage < 0.5 ? 'warn-cell' : undefined}>
                            {formatPercent(row.tokenCoverage)}
                          </span>
                        </td>
                        <td>{formatDurationMs(row.avgDurationMs)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="panel__foot panel__foot--wrap">
              <span className="hint">
                统计仅存储在本机 SQLite，不向智能体或 MCP 暴露；未上报 Token 不估算；费用仅供本地参考，不作为账单。
              </span>
              <Button variant="ghost" size="sm" onClick={() => setPriceOpen(true)}>
                <Coins size={14} aria-hidden="true" />
                管理模型单价表
              </Button>
            </div>
          </section>
        </>
      )}

      {/* Model price drawer */}
      <Dialog.Root open={priceOpen} onOpenChange={setPriceOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="ui-overlay" />
          <Dialog.Content className="ui-modal ui-modal--drawer" data-testid="price-drawer">
            <div className="ui-modal__header">
              <div>
                <div className="ui-modal__eyebrow">用量统计 · 单价配置</div>
                <Dialog.Title className="ui-modal__title">模型单价表</Dialog.Title>
                <Dialog.Description className="ui-modal__desc">
                  单价由你维护，用于实时估算费用；不内置固定价格。修改后估算费用立即按当前表重算。
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="ui-modal__close" aria-label="关闭弹窗">
                  <X size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <div className="ui-modal__body">
              {store.modelPrices.length === 0 ? (
                <EmptyState
                  icon={<Coins size={20} aria-hidden="true" />}
                  title="尚未配置单价"
                  description="没有单价时，「估算费用」显示为「未配置单价」，不会用内置价格代替。"
                  action={
                    <Button variant="primary" onClick={() => store.addSamplePrices()}>
                      <Plus size={15} aria-hidden="true" />
                      添加示例单价
                    </Button>
                  }
                />
              ) : (
                <>
                  <div className="price-list">
                    {store.modelPrices.map((price) => (
                      <div className="price-row" key={price.id}>
                        <div className="price-row__head">
                          <div>
                            <div className="price-row__model">{price.model}</div>
                            <div className="price-row__meta">
                              {price.provider} · {price.currency} / 百万 Token · 生效 {price.effectiveFromLabel}
                            </div>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`移除 ${price.model} 单价`}
                            title="移除单价"
                            onClick={() => store.removePrice(price.id)}
                          >
                            <Trash size={15} aria-hidden="true" />
                          </Button>
                        </div>
                        <div className="price-row__grid">
                          <span className="price-cell">
                            <em>输入</em>
                            {price.inputPerMtok}
                          </span>
                          <span className="price-cell">
                            <em>输出</em>
                            {price.outputPerMtok}
                          </span>
                          <span className="price-cell">
                            <em>缓存读</em>
                            {price.cacheReadPerMtok}
                          </span>
                          <span className="price-cell">
                            <em>缓存写</em>
                            {price.cacheWritePerMtok}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="hint">
                    示例单价仅用于演示估算；不会自动同步厂商调价，跨币种不做汇率换算。估算只使用已上报的 Token 明细。
                  </p>
                </>
              )}
            </div>
            <div className="ui-modal__footer">
              <span className="hint">修改单价后，「估算」费用按当前表重算。</span>
              <div className="modal-actions">
                {store.modelPrices.length > 0 ? (
                  <Button variant="soft" onClick={() => store.addSamplePrices()}>
                    <Plus size={15} aria-hidden="true" />
                    补全示例单价
                  </Button>
                ) : null}
                <Dialog.Close asChild>
                  <Button variant="secondary">关闭</Button>
                </Dialog.Close>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Clear stats confirm */}
      <Dialog.Root open={clearOpen} onOpenChange={setClearOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="ui-overlay" />
          <Dialog.Content className="ui-modal ui-modal--sm" data-testid="clear-stats-dialog">
            <div className="ui-modal__header">
              <div>
                <div className="ui-modal__eyebrow">清空统计</div>
                <Dialog.Title className="ui-modal__title">清空用量记录？</Dialog.Title>
                <Dialog.Description className="ui-modal__desc">
                  仅删除本机用量记录（usage_records，原型中为内存数据），不影响会话、任务、导入副本与模型单价表。
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="ui-modal__close" aria-label="关闭弹窗">
                  <X size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <div className="ui-modal__footer">
              <span className="hint">此操作不可撤销。</span>
              <div className="modal-actions">
                <Dialog.Close asChild>
                  <Button variant="ghost">取消</Button>
                </Dialog.Close>
                <Button
                  variant="danger"
                  onClick={() => {
                    store.clearUsage();
                    setClearOpen(false);
                  }}
                >
                  确认清空
                </Button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
