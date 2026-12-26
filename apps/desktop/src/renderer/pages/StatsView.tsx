import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { ModalContent } from '../components/ModalContent';
import {
  Activity,
  ChartColumn,
  ChevronDown,
  CircleAlert,
  Coins,
  Download,
  Gauge,
  Hash,
  Info,
  Plus,
  RefreshCw,
  ScanEye,
  Settings2,
  Trash,
  Upload,
  X
} from 'lucide-react';
import { Avatar, Badge, Button, EmptyState, Meter, Segmented } from '@cotask/ui';
import type {
  ModelPriceDto,
  ModelPriceInput,
  UsageQueryInput,
  UsageSettingsDto,
  UsageSummaryOutput
} from '@cotask/core';
import { PROJECTS } from '../fixtures/data';
import type { ModelPrice } from '../fixtures/types';
import {
  ASSISTANT_AGENT_KEY,
  STATS_RANGE_OPTIONS,
  emptyUsageSummary,
  filterUsageRecords,
  mapLiveModelPrice,
  mapLiveUsageSummary,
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

interface PriceFormState {
  provider: string;
  model: string;
  currency: string;
  inputPerMtok: string;
  outputPerMtok: string;
  cacheReadPerMtok: string;
  cacheWritePerMtok: string;
  effectiveFrom: string;
}

function todayIsoDate(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function emptyPriceForm(): PriceFormState {
  return {
    provider: '',
    model: '',
    currency: 'USD',
    inputPerMtok: '0',
    outputPerMtok: '0',
    cacheReadPerMtok: '0',
    cacheWritePerMtok: '0',
    effectiveFrom: todayIsoDate()
  };
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '操作失败，请稍后重试';
}

function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function StatsView() {
  const store = usePrototypeStore();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [range, setRange] = useState<StatsRange>('week');
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>(() => {
    const initial = searchParams.get('agent') ?? '';
    return initial && initial !== ASSISTANT_AGENT_KEY ? [initial] : [];
  });
  const [assistantOnly, setAssistantOnly] = useState(
    () => searchParams.get('agent') === ASSISTANT_AGENT_KEY
  );
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const agentMenuRef = useRef<HTMLDivElement | null>(null);
  const [projectId, setProjectId] = useState('');
  const [model, setModel] = useState('');
  const [dimension, setDimension] = useState<Dimension>('agent');
  const [priceOpen, setPriceOpen] = useState(false);
  const [priceSearch, setPriceSearch] = useState('');
  const [clearOpen, setClearOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const pushToast = usePrototypeStore((state) => state.pushToast);

  const usageApi = store.liveMode ? window.api?.usage : undefined;
  const live = Boolean(usageApi);
  const [liveOutput, setLiveOutput] = useState<UsageSummaryOutput | null>(null);
  const [livePrices, setLivePrices] = useState<ModelPriceDto[]>([]);
  const [liveSettings, setLiveSettings] = useState<UsageSettingsDto | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [excludeSystem, setExcludeSystem] = useState(false);
  const [priceForm, setPriceForm] = useState<PriceFormState>(() => emptyPriceForm());
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null);
  const [priceImportText, setPriceImportText] = useState('');
  const [settingsDraft, setSettingsDraft] = useState({ retentionDays: '180', tokenUsageDraftEnabled: false });

  const liveQuery = useMemo<UsageQueryInput>(
    () => ({
      range,
      ...(assistantOnly
        ? { assistantOnly: true }
        : selectedAgentIds.length > 0
          ? { agentIds: selectedAgentIds }
          : {}),
      ...(projectId ? { projectId } : {}),
      ...(model ? { model } : {}),
      ...(excludeSystem ? { excludeSystem: true } : {})
    }),
    [range, assistantOnly, selectedAgentIds, projectId, model, excludeSystem]
  );

  useEffect(() => {
    if (!agentMenuOpen) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (!agentMenuRef.current?.contains(event.target as Node)) {
        setAgentMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setAgentMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [agentMenuOpen]);

  const loadLiveSummary = useCallback(async (): Promise<boolean> => {
    if (!usageApi) return false;
    setLiveLoading(true);
    try {
      const output = await usageApi.getSummary(liveQuery);
      setLiveOutput(output);
      setLiveError(null);
      return true;
    } catch (error) {
      setLiveError(errorText(error));
      return false;
    } finally {
      setLiveLoading(false);
    }
  }, [usageApi, liveQuery]);

  const refreshLivePrices = useCallback(async (): Promise<void> => {
    if (!usageApi) return;
    try {
      const result = await usageApi.pricesList();
      setLivePrices(result.prices);
    } catch (error) {
      pushToast(errorText(error), 'error');
    }
  }, [usageApi, pushToast]);

  useEffect(() => {
    if (!live || !usageApi) return;
    void loadLiveSummary();
  }, [live, usageApi, loadLiveSummary]);

  useEffect(() => {
    if (!live || !usageApi) return;
    void refreshLivePrices();
    void usageApi
      .getSettings()
      .then((result) => setLiveSettings(result.settings))
      .catch((error) => pushToast(`读取统计设置失败：${errorText(error)}`, 'error'));
  }, [live, usageApi, refreshLivePrices, pushToast]);

  useEffect(() => {
    if (liveSettings) {
      setSettingsDraft({
        retentionDays: String(liveSettings.retentionDays),
        tokenUsageDraftEnabled: liveSettings.tokenUsageDraftEnabled
      });
    }
  }, [liveSettings]);

  const modelOptions = useMemo(
    () =>
      live
        ? [...new Set([...(liveOutput?.filterOptions.models ?? []), ...(model ? [model] : [])])].sort()
        : [...new Set(store.usageRecords.map((record) => record.model).filter((value): value is string => Boolean(value)))].sort(),
    [live, liveOutput, model, store.usageRecords]
  );

  const filtered = useMemo(
    () =>
      filterUsageRecords(store.usageRecords, {
        range,
        agentIds: selectedAgentIds,
        assistantOnly,
        projectId,
        model
      }),
    [store.usageRecords, range, selectedAgentIds, assistantOnly, projectId, model]
  );

  const fixtureSummary = useMemo(
    () => summarizeUsage(filtered, { prices: store.modelPrices, agents: store.agents, projects: PROJECTS, range }),
    [filtered, store.modelPrices, store.agents, range]
  );
  const summary = live
    ? liveOutput
      ? mapLiveUsageSummary(liveOutput.summary)
      : emptyUsageSummary(range)
    : fixtureSummary;

  const priceList = live ? livePrices.map(mapLiveModelPrice) : store.modelPrices;
  const filteredPriceList = useMemo(() => {
    const query = priceSearch.trim().toLowerCase();
    if (!query) return priceList;
    return priceList.filter((price) => price.model.toLowerCase().includes(query));
  }, [priceList, priceSearch]);
  const agentFilterLabel = assistantOnly
    ? '任务助手（应用自有）'
    : selectedAgentIds.length === 0
      ? '全部智能体'
      : selectedAgentIds.length === 1
        ? store.agents.find((agent) => agent.id === selectedAgentIds[0])?.name ?? selectedAgentIds[0]
        : `已选 ${selectedAgentIds.length} 个智能体`;
  const projectOptions = live && store.projects.length > 0 ? store.projects : PROJECTS;
  const isCleared = live ? (liveOutput?.workspaceUsageCount ?? 0) === 0 : store.usageRecords.length === 0;
  const isEmpty = live
    ? summary.turns === 0 &&
      (summary.assistant?.calls ?? 0) === 0 &&
      summary.byAgent.length === 0 &&
      summary.byModel.length === 0 &&
      summary.byProject.length === 0
    : filtered.length === 0;
  const maxDayTotal = Math.max(1, ...summary.byDay.map((point) => point.total));
  const maxDayReported = summary.byDay.reduce((max, point) => Math.max(max, point.total), 0);
  const maxAgentTurns = Math.max(1, ...summary.byAgent.map((row) => row.turns));
  const dimensionRows: DimensionRow[] =
    dimension === 'agent' ? summary.byAgent : dimension === 'model' ? summary.byModel : summary.byProject;

  const contextTone = summary.contextCoverage < 0.5 ? 'amber' : 'accent';
  const tokenCoverageTone = summary.tokenCoverage < 0.5 ? 'amber' : 'accent';

  const handleRefresh = async (): Promise<void> => {
    if (live) {
      const ok = await loadLiveSummary();
      await refreshLivePrices();
      if (ok) {
        pushToast('已刷新用量统计', 'info');
      }
      return;
    }
    store.pushToast('已按当前筛选重新汇总（原型数据）', 'info');
  };

  const handleExportCsv = async (): Promise<void> => {
    if (live && usageApi) {
      try {
        const result = await usageApi.exportCsv(liveQuery);
        downloadTextFile(result.filename, result.csv, 'text/csv;charset=utf-8');
        pushToast(`已导出 ${result.filename}：${result.notice}`, 'success');
      } catch (error) {
        pushToast(errorText(error), 'error');
      }
      return;
    }
    store.pushToast('已导出 usage-summary.csv（原型演示，不含会话正文）', 'success');
  };

  const handleAddSamples = async (): Promise<void> => {
    if (live && usageApi) {
      try {
        const result = await usageApi.pricesAddSamples();
        setLivePrices(result.prices);
        await loadLiveSummary();
        pushToast(
          result.added > 0 ? `已添加 ${result.added} 条示例单价；估算费用已按新单价重算` : '示例单价已存在',
          result.added > 0 ? 'success' : 'info'
        );
      } catch (error) {
        pushToast(errorText(error), 'error');
      }
      return;
    }
    store.addSamplePrices();
  };

  const handleRemovePrice = async (priceId: string): Promise<void> => {
    if (live && usageApi) {
      try {
        const result = await usageApi.pricesRemove({ id: priceId });
        setLivePrices(result.prices);
        if (editingPriceId === priceId) {
          setEditingPriceId(null);
          setPriceForm(emptyPriceForm());
        }
        await loadLiveSummary();
        pushToast(result.removed ? '已移除单价；估算费用已重算' : '单价不存在或已移除', 'info');
      } catch (error) {
        pushToast(errorText(error), 'error');
      }
      return;
    }
    store.removePrice(priceId);
  };

  const startEditPrice = (price: ModelPrice): void => {
    setEditingPriceId(price.id);
    setPriceForm({
      provider: price.provider,
      model: price.model,
      currency: price.currency,
      inputPerMtok: String(price.inputPerMtok),
      outputPerMtok: String(price.outputPerMtok),
      cacheReadPerMtok: String(price.cacheReadPerMtok),
      cacheWritePerMtok: String(price.cacheWritePerMtok),
      effectiveFrom: price.effectiveFromLabel
    });
  };

  const handleSavePrice = async (): Promise<void> => {
    if (!live || !usageApi) return;
    const numeric = {
      inputPerMtok: Number(priceForm.inputPerMtok),
      outputPerMtok: Number(priceForm.outputPerMtok),
      cacheReadPerMtok: Number(priceForm.cacheReadPerMtok),
      cacheWritePerMtok: Number(priceForm.cacheWritePerMtok)
    };
    if (
      !priceForm.provider.trim() ||
      !priceForm.model.trim() ||
      !priceForm.currency.trim() ||
      !/^\d{4}-\d{2}-\d{2}$/.test(priceForm.effectiveFrom) ||
      Object.values(numeric).some((value) => !Number.isFinite(value) || value < 0)
    ) {
      pushToast('请完整填写单价信息，金额需为非负数，生效日期格式为 YYYY-MM-DD', 'error');
      return;
    }
    const input: ModelPriceInput = {
      ...(editingPriceId ? { id: editingPriceId } : {}),
      provider: priceForm.provider.trim(),
      model: priceForm.model.trim(),
      currency: priceForm.currency.trim(),
      ...numeric,
      effectiveFrom: priceForm.effectiveFrom
    };
    try {
      const result = await usageApi.pricesUpsert(input);
      setLivePrices(result.prices);
      setEditingPriceId(null);
      setPriceForm(emptyPriceForm());
      await loadLiveSummary();
      pushToast('已保存单价；估算费用已重算', 'success');
    } catch (error) {
      pushToast(errorText(error), 'error');
    }
  };

  const handleExportPrices = async (): Promise<void> => {
    if (!live || !usageApi) return;
    try {
      const result = await usageApi.pricesExport();
      downloadTextFile(result.filename, result.json, 'application/json;charset=utf-8');
      pushToast(`已导出 ${result.filename}：${result.notice}`, 'success');
    } catch (error) {
      pushToast(errorText(error), 'error');
    }
  };

  const handleImportPrices = async (): Promise<void> => {
    if (!live || !usageApi) return;
    if (!priceImportText.trim()) {
      pushToast('请先粘贴单价 JSON', 'error');
      return;
    }
    try {
      const result = await usageApi.pricesImport({ json: priceImportText });
      setLivePrices(result.prices);
      setPriceImportText('');
      await loadLiveSummary();
      pushToast(
        `已导入 ${result.imported} 条单价${result.skipped > 0 ? `，跳过 ${result.skipped} 条无效记录` : ''}`,
        'success'
      );
    } catch (error) {
      pushToast(errorText(error), 'error');
    }
  };

  const handleSaveSettings = async (): Promise<void> => {
    if (!live || !usageApi) return;
    const days = Number(settingsDraft.retentionDays);
    if (!Number.isInteger(days) || days < 7 || days > 3650) {
      pushToast('保留天数需为 7–3650 的整数', 'error');
      return;
    }
    try {
      const result = await usageApi.updateSettings({
        retentionDays: days,
        tokenUsageDraftEnabled: settingsDraft.tokenUsageDraftEnabled
      });
      setLiveSettings(result.settings);
      await loadLiveSummary();
      pushToast(
        result.pruned > 0 ? `统计设置已保存，已清理 ${result.pruned} 条过期记录` : '统计设置已保存',
        'success'
      );
      setSettingsOpen(false);
    } catch (error) {
      pushToast(errorText(error), 'error');
    }
  };

  const handleConfirmClear = async (): Promise<void> => {
    if (live && usageApi) {
      try {
        const result = await usageApi.clear({ confirm: true });
        setClearOpen(false);
        await loadLiveSummary();
        pushToast(`已清空 ${result.deleted} 条用量记录（不影响会话、任务与导入副本）`, 'success');
      } catch (error) {
        pushToast(errorText(error), 'error');
      }
      return;
    }
    store.clearUsage();
    setClearOpen(false);
  };

  const openSessionDrill = (row: DimensionRow) => {
    if (dimension === 'agent' && row.key !== ASSISTANT_AGENT_KEY) {
      navigate(`/sessions?agent=${encodeURIComponent(row.key)}`);
      return;
    }
    navigate('/sessions');
  };

  if (live && !liveOutput) {
    return (
      <div className="stats-view">
        <section className="panel">
          <EmptyState
            icon={<RefreshCw size={20} aria-hidden="true" className={liveLoading ? 'spin' : undefined} />}
            title={liveError ? '用量统计加载失败' : '正在加载用量统计…'}
            description={liveError ?? '正在从本机 SQLite 读取用量记录与单价表。'}
            action={
              liveError ? (
                <Button variant="secondary" onClick={() => void loadLiveSummary()}>
                  重试
                </Button>
              ) : undefined
            }
          />
        </section>
      </div>
    );
  }

  return (
    <div className="stats-view" aria-busy={liveLoading || undefined}>
      {live && liveError ? (
        <div className="banner banner--error" role="alert" data-testid="stats-refresh-error">
          <CircleAlert size={18} aria-hidden="true" className="banner__icon" />
          <div className="banner__body">
            <div className="banner__title">用量统计刷新失败</div>
            <div className="banner__text">当前显示的是上次成功加载的数据（{liveError}）。可重试刷新。</div>
          </div>
          <div className="banner__actions">
            <Button variant="secondary" size="sm" disabled={liveLoading} onClick={() => void loadLiveSummary()}>
              重试
            </Button>
          </div>
        </div>
      ) : null}
      <section className="stats-toolbar" aria-label="统计筛选与操作">
        <div className="stats-toolbar__filters">
          <Segmented
            ariaLabel="统计时间范围"
            value={range}
            onChange={setRange}
            options={STATS_RANGE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
          />
          <div className="stats-agent-filter" ref={agentMenuRef}>
            <button
              type="button"
              className="ui-select ui-select--sm stats-agent-filter__trigger"
              aria-label="筛选智能体"
              aria-haspopup="true"
              aria-expanded={agentMenuOpen}
              onClick={() => setAgentMenuOpen((open) => !open)}
            >
              <span>{agentFilterLabel}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </button>
            {agentMenuOpen ? (
              <div className="stats-agent-filter__menu" role="group" aria-label="智能体多选">
                <label className="stats-agent-filter__option">
                  <input
                    type="checkbox"
                    checked={assistantOnly}
                    data-testid="agent-filter-assistant"
                    onChange={() => {
                      setAssistantOnly((checked) => {
                        const next = !checked;
                        if (next) setSelectedAgentIds([]);
                        return next;
                      });
                    }}
                  />
                  <span>任务助手（应用自有）</span>
                </label>
                {store.agents.map((agent) => (
                  <label className="stats-agent-filter__option" key={agent.id}>
                    <input
                      type="checkbox"
                      checked={selectedAgentIds.includes(agent.id)}
                      data-testid={`agent-filter-${agent.id}`}
                      onChange={() => {
                        setAssistantOnly(false);
                        setSelectedAgentIds((prev) =>
                          prev.includes(agent.id)
                            ? prev.filter((id) => id !== agent.id)
                            : [...prev, agent.id]
                        );
                      }}
                    />
                    <span>{agent.name}</span>
                  </label>
                ))}
                {selectedAgentIds.length > 0 || assistantOnly ? (
                  <button
                    type="button"
                    className="stats-agent-filter__clear"
                    onClick={() => {
                      setSelectedAgentIds([]);
                      setAssistantOnly(false);
                    }}
                  >
                    清除筛选
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          <select
            className="ui-select ui-select--sm"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            aria-label="筛选项目"
          >
            <option value="">全部项目</option>
            {projectOptions.map((project) => (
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
            title={live ? '重新汇总当前筛选' : '重新汇总当前筛选（原型数据）'}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw size={14} aria-hidden="true" className={liveLoading ? 'spin' : undefined} />
            刷新
          </Button>
          <Button
            variant="ghost"
            size="sm"
            title="导出汇总表，不含会话正文"
            onClick={() => void handleExportCsv()}
          >
            <Download size={14} aria-hidden="true" />
            导出 CSV
          </Button>
          {live ? (
            <Button
              variant="ghost"
              size="sm"
              data-testid="open-usage-settings"
              title="统计保留天数与实验开关"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings2 size={14} aria-hidden="true" />
              统计设置
            </Button>
          ) : null}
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
        <>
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
                      setSelectedAgentIds([]);
                      setAssistantOnly(false);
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
          <section className="panel" aria-label="Token 趋势">
            <div className="panel__head">
              <div className="panel__titles">
                <h2 className="panel__title">按日 Token 趋势</h2>
                <p className="panel__sub">所选范围内暂无用量记录；产生会话回合或任务助手调用后再查看趋势。</p>
              </div>
            </div>
          </section>
        </>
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
                    <Button variant="soft" size="sm" onClick={() => void handleAddSamples()}>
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
              <div className="trend-legend" role="group" aria-label="图例">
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
          <ModalContent className="ui-modal ui-modal--drawer" data-testid="price-drawer">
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
              {priceList.length === 0 ? (
                <EmptyState
                  icon={<Coins size={20} aria-hidden="true" />}
                  title="尚未配置单价"
                  description="没有单价时，「估算费用」显示为「未配置单价」，不会用内置价格代替。"
                  action={
                    <Button variant="primary" onClick={() => void handleAddSamples()}>
                      <Plus size={15} aria-hidden="true" />
                      添加示例单价
                    </Button>
                  }
                />
              ) : (
                <>
                    <div className="price-search">
                      <input
                        className="ui-input ui-input--sm"
                        type="search"
                        aria-label="按模型搜索单价"
                        placeholder="按模型搜索单价"
                        value={priceSearch}
                        onChange={(event) => setPriceSearch(event.target.value)}
                      />
                    </div>
                    {filteredPriceList.length === 0 ? (
                      <div className="price-search__empty">没有匹配「{priceSearch.trim()}」的模型单价</div>
                    ) : (
                      <div className="price-list">
                        {filteredPriceList.map((price) => (
                        <div className="price-row" key={price.id}>
                          <div className="price-row__head">
                            <div>
                              <div className="price-row__model">{price.model}</div>
                              <div className="price-row__meta">
                                {price.provider} · {price.currency} / 百万 Token · 生效 {price.effectiveFromLabel}
                              </div>
                            </div>
                            <div className="modal-actions">
                              {live ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`编辑 ${price.model} 单价`}
                                  title="编辑单价"
                                  onClick={() => startEditPrice(price)}
                                >
                                  编辑
                                </Button>
                              ) : null}
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`移除 ${price.model} 单价`}
                                title="移除单价"
                                onClick={() => void handleRemovePrice(price.id)}
                              >
                                <Trash size={15} aria-hidden="true" />
                              </Button>
                            </div>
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
                  )}
                  <p className="hint">
                    示例单价仅用于演示估算；不会自动同步厂商调价，跨币种不做汇率换算。估算只使用已上报的 Token 明细。
                  </p>
                </>
              )}

              {live ? (
                <div className="form-stack" data-testid="price-editor">
                  <div className="panel__head">
                    <div className="panel__titles">
                      <h3 className="panel__title">{editingPriceId ? '编辑单价' : '新增单价'}</h3>
                      <p className="panel__sub">按百万 Token 计价，币种按原样分列（如 CNY、USD 或 credits:xxx）。</p>
                    </div>
                  </div>
                  <div className="price-form-grid">
                    <label className="field">
                      <span className="field__label">供应商</span>
                      <input
                        className="ui-input"
                        value={priceForm.provider}
                        onChange={(event) => setPriceForm((prev) => ({ ...prev, provider: event.target.value }))}
                        placeholder="如 OpenAI"
                        aria-label="供应商"
                      />
                    </label>
                    <label className="field">
                      <span className="field__label">模型</span>
                      <input
                        className="ui-input"
                        value={priceForm.model}
                        onChange={(event) => setPriceForm((prev) => ({ ...prev, model: event.target.value }))}
                        placeholder="如 gpt-4.1"
                        aria-label="模型"
                      />
                    </label>
                    <label className="field">
                      <span className="field__label">币种</span>
                      <input
                        className="ui-input"
                        value={priceForm.currency}
                        onChange={(event) => setPriceForm((prev) => ({ ...prev, currency: event.target.value }))}
                        placeholder="USD"
                        aria-label="币种"
                      />
                    </label>
                    <label className="field">
                      <span className="field__label">生效日期</span>
                      <input
                        className="ui-input"
                        type="date"
                        value={priceForm.effectiveFrom}
                        onChange={(event) => setPriceForm((prev) => ({ ...prev, effectiveFrom: event.target.value }))}
                        aria-label="生效日期"
                      />
                    </label>
                    <label className="field">
                      <span className="field__label">输入 / 百万</span>
                      <input
                        className="ui-input"
                        inputMode="decimal"
                        value={priceForm.inputPerMtok}
                        onChange={(event) => setPriceForm((prev) => ({ ...prev, inputPerMtok: event.target.value }))}
                        aria-label="输入单价"
                      />
                    </label>
                    <label className="field">
                      <span className="field__label">输出 / 百万</span>
                      <input
                        className="ui-input"
                        inputMode="decimal"
                        value={priceForm.outputPerMtok}
                        onChange={(event) => setPriceForm((prev) => ({ ...prev, outputPerMtok: event.target.value }))}
                        aria-label="输出单价"
                      />
                    </label>
                    <label className="field">
                      <span className="field__label">缓存读 / 百万</span>
                      <input
                        className="ui-input"
                        inputMode="decimal"
                        value={priceForm.cacheReadPerMtok}
                        onChange={(event) => setPriceForm((prev) => ({ ...prev, cacheReadPerMtok: event.target.value }))}
                        aria-label="缓存读单价"
                      />
                    </label>
                    <label className="field">
                      <span className="field__label">缓存写 / 百万</span>
                      <input
                        className="ui-input"
                        inputMode="decimal"
                        value={priceForm.cacheWritePerMtok}
                        onChange={(event) => setPriceForm((prev) => ({ ...prev, cacheWritePerMtok: event.target.value }))}
                        aria-label="缓存写单价"
                      />
                    </label>
                  </div>
                  <div className="modal-actions">
                    {editingPriceId ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setEditingPriceId(null);
                          setPriceForm(emptyPriceForm());
                        }}
                      >
                        取消编辑
                      </Button>
                    ) : null}
                    <Button variant="primary" size="sm" onClick={() => void handleSavePrice()}>
                      {editingPriceId ? '保存修改' : '添加单价'}
                    </Button>
                  </div>
                  <div className="field">
                    <span className="field__label">导入单价 JSON</span>
                    <textarea
                      className="ui-textarea"
                      rows={3}
                      value={priceImportText}
                      onChange={(event) => setPriceImportText(event.target.value)}
                      placeholder='[{"provider":"OpenAI","model":"gpt-4.1","currency":"USD","inputPerMtok":2,"outputPerMtok":8,"cacheReadPerMtok":0.5,"cacheWritePerMtok":0,"effectiveFrom":"2026-12-01"}]'
                      aria-label="导入单价 JSON"
                    />
                  </div>
                  <div className="modal-actions">
                    <Button variant="ghost" size="sm" onClick={() => void handleExportPrices()}>
                      <Download size={14} aria-hidden="true" />
                      导出单价
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => void handleImportPrices()}>
                      <Upload size={14} aria-hidden="true" />
                      导入 JSON
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
            <div className="ui-modal__footer">
              <span className="hint">修改单价后，「估算」费用按当前表重算。</span>
              <div className="modal-actions">
                {priceList.length > 0 ? (
                  <Button variant="soft" onClick={() => void handleAddSamples()}>
                    <Plus size={15} aria-hidden="true" />
                    补全示例单价
                  </Button>
                ) : null}
                <Dialog.Close asChild>
                  <Button variant="secondary">关闭</Button>
                </Dialog.Close>
              </div>
            </div>
          </ModalContent>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Clear stats confirm */}
      <Dialog.Root open={clearOpen} onOpenChange={setClearOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="ui-overlay" />
          <ModalContent className="ui-modal ui-modal--sm" data-testid="clear-stats-dialog">
            <div className="ui-modal__header">
              <div>
                <div className="ui-modal__eyebrow">清空统计</div>
                <Dialog.Title className="ui-modal__title">清空用量记录？</Dialog.Title>
                <Dialog.Description className="ui-modal__desc">
                  仅删除本机用量记录（usage_records），不影响会话、任务、导入副本与模型单价表。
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
                <Button variant="danger" onClick={() => void handleConfirmClear()}>
                  确认清空
                </Button>
              </div>
            </div>
          </ModalContent>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Usage settings */}
      <Dialog.Root open={settingsOpen} onOpenChange={setSettingsOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="ui-overlay" />
          <ModalContent className="ui-modal ui-modal--sm" data-testid="usage-settings-dialog">
            <div className="ui-modal__header">
              <div>
                <div className="ui-modal__eyebrow">用量统计 · 设置</div>
                <Dialog.Title className="ui-modal__title">统计与采集设置</Dialog.Title>
                <Dialog.Description className="ui-modal__desc">
                  控制本机用量记录的保留时间与实验性 Token 明细采集；设置仅保存在本机。
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="ui-modal__close" aria-label="关闭弹窗">
                  <X size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <div className="ui-modal__body form-stack">
              <label className="field">
                <span className="field__label">用量记录保留天数（7–3650）</span>
                <input
                  className="ui-input"
                  type="number"
                  min={7}
                  max={3650}
                  value={settingsDraft.retentionDays}
                  onChange={(event) =>
                    setSettingsDraft((prev) => ({ ...prev, retentionDays: event.target.value }))
                  }
                  aria-label="保留天数"
                />
              </label>
              <label className="field">
                <span className="field__label">
                  <input
                    type="checkbox"
                    checked={settingsDraft.tokenUsageDraftEnabled}
                    onChange={(event) =>
                      setSettingsDraft((prev) => ({ ...prev, tokenUsageDraftEnabled: event.target.checked }))
                    }
                    aria-label="启用实验性 Token 明细采集"
                  />{' '}
                  启用实验性 Token 明细采集（token_usage，草案）
                </span>
                <span className="hint">
                  仅当智能体在握手时声明支持时才会请求；默认关闭。关闭后不再采集新的明细，已有记录保留。
                </span>
              </label>
              <label className="field">
                <span className="field__label">
                  <input
                    type="checkbox"
                    checked={excludeSystem}
                    onChange={(event) => setExcludeSystem(event.target.checked)}
                    aria-label="排除系统默认项目"
                  />{' '}
                  统计时排除系统默认项目（仅当前视图）
                </span>
                <span className="hint">用于隔离默认项目与业务项目的用量汇总。</span>
              </label>
            </div>
            <div className="ui-modal__footer">
              <span className="hint">清空统计不会删除会话、任务与导入副本。</span>
              <div className="modal-actions">
                <Dialog.Close asChild>
                  <Button variant="ghost">取消</Button>
                </Dialog.Close>
                <Button variant="primary" onClick={() => void handleSaveSettings()}>
                  保存设置
                </Button>
              </div>
            </div>
          </ModalContent>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
