import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { ModalContent } from '../components/ModalContent';
import {
  CircleAlert,
  CircleCheck,
  Clock,
  EyeOff,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Settings2,
  Sparkles,
  ArrowRight,
  X
} from 'lucide-react';
import { Badge, Button, EmptyState, cn } from '@cotask/ui';
import { INBOX_FIELD_MAPPING_FIELDS, type InboxFieldMappingField } from '@cotask/core';
import type { InboxItem, InboxItemStatus, InboxSource, InboxSourceId, Priority } from '../fixtures/types';
import { PROJECTS } from '../fixtures/data';
import { PRIORITY_LABEL, type BadgeToneName } from '../lib/format';
import { usePrototypeStore } from '../store';
import { PageHeader, PriorityMark, SOURCE_META, SourceTag } from '../components/common';
import {
  CUSTOM_WORKSPACE_VALUE,
  collectWorkspaceCwds,
  isAbsoluteWorkspacePath,
  modelHintFor,
  modelOptionsFor
} from '../components/TaskDialogs';

type InboxStatusFilter = 'all' | InboxItemStatus;

const TYPE_LABEL: Record<InboxItem['type'], string> = {
  bug: '缺陷',
  story: '需求',
  issue: 'Issue',
  pr: '合并请求',
  task: '任务'
};

const SOURCE_CONFIG: Record<InboxSourceId, string[]> = {
  zentao: ['认证：默认账号密码登录，API Token 可选', '接口：REST API v1 · 默认拉取我负责的任务（仅 GET）', '凭据：未配置'],
  github: ['仓库：cotask/cotask', '范围：Issues 与标签', '令牌：已保存到系统安全存储（safeStorage）']
};

interface SourceFieldSpec {
  key: string;
  label: string;
  secret?: boolean;
  type?: 'text' | 'boolean' | 'select';
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  showForAuthMode?: 'password' | 'token';
  defaultChecked?: boolean;
}

const SOURCE_FIELD_SCHEMAS: Record<InboxSourceId, SourceFieldSpec[]> = {
  zentao: [
    { key: 'baseUrl', label: '禅道 API 地址', placeholder: 'https://zentao.example.com/zentao/api.php/v1' },
    {
      key: 'authMode',
      label: '认证方式',
      type: 'select',
      options: [
        { value: 'password', label: '账号密码登录（默认）' },
        { value: 'token', label: 'API Token' }
      ]
    },
    { key: 'account', label: '禅道账号', placeholder: '输入禅道账号', showForAuthMode: 'password' },
    { key: 'password', label: '禅道密码', secret: true, showForAuthMode: 'password' },
    {
      key: 'autoRefreshToken',
      label: '自动刷新 Token（默认开启，失效时用账号密码自动重新登录）',
      type: 'boolean',
      defaultChecked: true,
      showForAuthMode: 'password'
    },
    { key: 'token', label: 'API Token', secret: true, showForAuthMode: 'token' },
    { key: 'executionId', label: '执行 ID（可选，多个用逗号分隔；留空拉取我负责的任务）', placeholder: '1, 2' },
    { key: 'pageSize', label: '每页数量（默认 20）', placeholder: '20' }
  ],
  github: [
    { key: 'baseUrl', label: 'API 地址（可选）', placeholder: 'https://api.github.com' },
    { key: 'token', label: 'Personal Access Token', secret: true },
    { key: 'owner', label: '仓库 Owner', placeholder: 'octocat' },
    { key: 'repo', label: '仓库名称', placeholder: 'hello-world' },
    { key: 'includePullRequests', label: '包含 Pull Request', type: 'boolean' }
  ]
};

const FIELD_MAPPING_LABELS: Record<InboxFieldMappingField, string> = {
  title: '标题',
  status: '状态',
  assignee: '负责人',
  due: '截止时间',
  priority: '优先级',
  labels: '标签',
  body: '正文',
  link: '链接'
};

const FIELD_MAPPING_PLACEHOLDERS: Record<InboxFieldMappingField, string> = {
  title: 'fields.Title',
  status: 'fields.Status',
  assignee: 'fields.Owner',
  due: 'fields.DueDate',
  priority: 'fields.Priority',
  labels: 'fields.Labels',
  body: 'fields.Description',
  link: 'fields.Link'
};

function inferZentaoAuthMode(source: InboxSource): 'password' | 'token' {
  const raw = source.config?.authMode;
  if (raw === 'password' || raw === 'token') return raw;
  const configured = new Set(source.secretConfigured ?? []);
  const account = typeof source.config?.account === 'string' ? source.config.account.trim() : '';
  if (account !== '' || configured.has('password')) return 'password';
  if (configured.has('token')) return 'token';
  return 'password';
}

function liveConfigSummary(source: InboxSource): string[] {
  const config = source.config ?? {};
  const configured = new Set(source.secretConfigured ?? []);
  const lines: string[] = [];
  if (source.id === 'zentao') {
    const mode = inferZentaoAuthMode(source);
    const baseUrl = typeof config.baseUrl === 'string' ? config.baseUrl.trim() : '';
    if (baseUrl !== '') lines.push(`禅道 API 地址：${baseUrl.slice(0, 80)}`);
    lines.push(`认证方式：${mode === 'token' ? 'API Token' : '账号密码登录（默认）'}`);
    if (mode === 'token') {
      lines.push(`API Token：${configured.has('token') ? '已保存到系统安全存储（safeStorage）' : '未配置'}`);
    } else {
      const account = typeof config.account === 'string' ? config.account.trim() : '';
      lines.push(`禅道账号：${account !== '' ? account : '未配置'}`);
      lines.push(`禅道密码：${configured.has('password') ? '已保存到系统安全存储（safeStorage）' : '未配置'}`);
      lines.push(`自动刷新 Token：${config.autoRefreshToken === false ? '关闭' : '开启'}`);
      lines.push(`API Token（自动获取）：${configured.has('token') ? '已保存到系统安全存储（safeStorage）' : '登录后自动保存'}`);
    }
    const executionId = typeof config.executionId === 'string' ? config.executionId.trim() : '';
    lines.push(`执行 ID：${executionId !== '' ? executionId.slice(0, 80) : '未填写（默认拉取我负责的任务）'}`);
    if (config.pageSize !== undefined && config.pageSize !== null && config.pageSize !== '') {
      lines.push(`每页数量：${String(config.pageSize)}`);
    }
  } else {
    for (const spec of SOURCE_FIELD_SCHEMAS[source.id]) {
      if (spec.secret) {
        lines.push(`${spec.label}：${configured.has(spec.key) ? '已保存到系统安全存储（safeStorage）' : '未配置'}`);
      } else {
        const value = config[spec.key];
        if (value !== undefined && value !== null && value !== '') {
          lines.push(`${spec.label}：${String(value).slice(0, 80)}`);
        }
      }
    }
  }
  if (source.id === 'zentao' && typeof config.baseUrl === 'string' && config.baseUrl.trim().toLowerCase().startsWith('http://')) {
    lines.push('传输安全：仅内网 HTTP 明文传输，请确认网络可信');
  }
  const policy = [
    source.allowLoopback ? '本机回环' : null,
    source.allowPrivateNetwork ? 'RFC1918 私网' : null
  ].filter((entry): entry is string => entry !== null);
  lines.push(
    policy.length > 0
      ? `出网策略：允许${policy.join('与')}地址（仅本地联调/受信任内网）`
      : '出网策略：仅公网地址（禁止回环与内网）'
  );
  return lines.length > 0 ? lines : ['尚未配置连接信息'];
}

function SourceConfigFields({ source }: { source: InboxSource }) {
  const store = usePrototypeStore();
  const specs = SOURCE_FIELD_SCHEMAS[source.id];
  const configured = new Set(source.secretConfigured ?? []);
  const initialAuthMode: string = source.id === 'zentao' ? inferZentaoAuthMode(source) : 'password';
  const [values, setValues] = useState<Record<string, string | boolean>>(() => {
    const initial: Record<string, string | boolean> = {};
    for (const spec of specs) {
      const raw = source.config?.[spec.key];
      if (spec.type === 'boolean') {
        initial[spec.key] = raw === undefined || raw === null ? (spec.defaultChecked ?? false) : raw === true;
      } else if (spec.key === 'authMode') {
        initial[spec.key] = initialAuthMode;
      } else {
        initial[spec.key] = raw === undefined || raw === null ? '' : String(raw);
      }
    }
    return initial;
  });
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});
  const [allowLoopback, setAllowLoopback] = useState(Boolean(source.allowLoopback ?? false));
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(Boolean(source.allowPrivateNetwork ?? false));
  const [mapping, setMapping] = useState<Record<string, string>>(() => ({ ...(source.fieldMapping ?? {}) }));
  const [saving, setSaving] = useState(false);

  const authMode = source.id === 'zentao' ? (values.authMode === 'token' ? 'token' : 'password') : 'password';
  const visibleSpecs = specs.filter((spec) => !spec.showForAuthMode || spec.showForAuthMode === authMode);

  const handleSaveConfig = async () => {
    if (saving) return;
    setSaving(true);
    const config: Record<string, unknown> = {};
    const secrets: Record<string, string | null> = {};
    for (const spec of visibleSpecs) {
      if (spec.secret) {
        const value = (secretValues[spec.key] ?? '').trim();
        if (value) secrets[spec.key] = value;
      } else if (spec.type === 'boolean') {
        config[spec.key] = values[spec.key] === true;
      } else {
        const value = typeof values[spec.key] === 'string' ? (values[spec.key] as string).trim() : '';
        config[spec.key] = value === '' ? null : value;
      }
    }
    if (source.id === 'zentao') {
      config.authMode = authMode;
      if (authMode === 'token') {
        config.account = null;
        config.autoRefreshToken = null;
        secrets.password = null;
      }
    }
    const saved = await store.saveSourceConfig(source.id, {
      config,
      ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
      allowLoopback,
      allowPrivateNetwork
    });
    setSaving(false);
    if (saved) setSecretValues({});
  };

  const isPlainHttpZentao =
    source.id === 'zentao' &&
    typeof values.baseUrl === 'string' &&
    values.baseUrl.trim().toLowerCase().startsWith('http://');

  const handleSaveMapping = async () => {
    const cleaned: Record<string, string> = {};
    for (const field of INBOX_FIELD_MAPPING_FIELDS) {
      const value = (mapping[field] ?? '').trim();
      if (value) cleaned[field] = value;
    }
    await store.updateSourceFieldMapping(source.id, cleaned);
  };

  return (
    <details className="source-config__details" data-testid={`source-config-details-${source.id}`}>
      <summary>{source.id === 'zentao' ? '配置' : '配置与字段映射'}</summary>
      <div className="form-stack">
        <div className="form-stack" data-testid={`source-config-fields-${source.id}`}>
          {visibleSpecs.map((spec) =>
            spec.type === 'boolean' ? (
              <label key={spec.key} className="field field--checkbox">
                <input
                  type="checkbox"
                  checked={values[spec.key] === true}
                  onChange={(event) => setValues((prev) => ({ ...prev, [spec.key]: event.target.checked }))}
                  aria-label={`${source.name} ${spec.label}`}
                />
                <span>{spec.label}</span>
              </label>
            ) : spec.type === 'select' ? (
              <label key={spec.key} className="field">
                <span className="field__label">{spec.label}</span>
                <select
                  className="ui-select"
                  value={String(values[spec.key] ?? '')}
                  onChange={(event) => setValues((prev) => ({ ...prev, [spec.key]: event.target.value }))}
                  aria-label={`${source.name} ${spec.label}`}
                >
                  {spec.options?.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label key={spec.key} className="field">
                <span className="field__label">
                  {spec.label}
                  {spec.secret && configured.has(spec.key) ? '（已保存，留空保持不变）' : ''}
                </span>
                <input
                  className="ui-input"
                  type={spec.secret ? 'password' : 'text'}
                  value={spec.secret ? (secretValues[spec.key] ?? '') : String(values[spec.key] ?? '')}
                  placeholder={spec.placeholder ?? (spec.secret ? '输入凭据以保存到系统安全存储' : '')}
                  autoComplete="off"
                  onChange={(event) =>
                    spec.secret
                      ? setSecretValues((prev) => ({ ...prev, [spec.key]: event.target.value }))
                      : setValues((prev) => ({ ...prev, [spec.key]: event.target.value }))
                  }
                  aria-label={`${source.name} ${spec.label}`}
                />
              </label>
            )
          )}
          {isPlainHttpZentao ? (
            <div className="callout callout--warning" role="note" data-testid="zentao-http-warning">
              <div className="callout__text">仅内网 HTTP 明文传输，请确认网络可信；不会跳过 TLS 校验。</div>
            </div>
          ) : null}
          <label className="field field--checkbox">
            <input
              type="checkbox"
              checked={allowLoopback}
              onChange={(event) => setAllowLoopback(event.target.checked)}
              aria-label={`${source.name} 允许本机回环地址`}
            />
            <span>允许本机回环地址（仅本地联调/测试；私网、内网与元数据地址仍需单独放行或始终禁止）</span>
          </label>
          <label className="field field--checkbox">
            <input
              type="checkbox"
              checked={allowPrivateNetwork}
              onChange={(event) => setAllowPrivateNetwork(event.target.checked)}
              aria-label={`${source.name} 允许 RFC1918 内网地址`}
            />
            <span>允许 RFC1918 内网地址（10/8、172.16/12、192.168/16；仅受信任内网；链路本地/元数据/保留地址始终禁止）</span>
          </label>
          <div className="source-config__actions">
            <Button variant="primary" size="sm" disabled={saving} onClick={() => void handleSaveConfig()}>
              保存配置
            </Button>
            <span className="hint">凭据只在主进程加密保存，保存后不会回显。</span>
          </div>
        </div>

        {source.id !== 'zentao' ? (
          <div className="form-stack" data-testid={`source-field-mapping-${source.id}`}>
            <div className="source-config__name">字段映射</div>
            {INBOX_FIELD_MAPPING_FIELDS.map((field) => (
              <label key={field} className="field">
                <span className="field__label">{FIELD_MAPPING_LABELS[field]}</span>
                <input
                  className="ui-input"
                  value={mapping[field] ?? ''}
                  placeholder={FIELD_MAPPING_PLACEHOLDERS[field]}
                  onChange={(event) => setMapping((prev) => ({ ...prev, [field]: event.target.value }))}
                  aria-label={`字段映射 ${FIELD_MAPPING_LABELS[field]}`}
                />
              </label>
            ))}
            <div className="source-config__actions">
              <Button variant="secondary" size="sm" onClick={() => void handleSaveMapping()}>
                保存字段映射
              </Button>
              <span className="hint">留空使用插件默认字段；支持点号路径，如 fields.Priority；未映射字段保留在原始数据中。</span>
            </div>
          </div>
        ) : null}
      </div>
    </details>
  );
}

function sourceStatusBadge(source: InboxSource) {
  if (source.status === 'synced') {
    return (
      <Badge tone="green" dot>
        已同步
      </Badge>
    );
  }
  if (source.status === 'error') {
    return (
      <Badge tone="red" dot>
        同步异常
      </Badge>
    );
  }
  if (source.status === 'idle') {
    return (
      <Badge tone="neutral" dot>
        待同步
      </Badge>
    );
  }
  return (
    <Badge tone="neutral" dot>
      已暂停
    </Badge>
  );
}

/* ---------------------------- Convert dialog ---------------------------- */

function defaultProjectFor(item: InboxItem): string {
  if (item.sourceId === 'zentao' && item.type === 'bug') {
    return 'proj_tools';
  }
  if (item.sourceId === 'github') {
    return 'proj_tools';
  }
  return 'proj_weekly';
}

function ConvertDialog({ item, sourceName, onClose }: { item: InboxItem; sourceName: string; onClose: () => void }) {
  const store = usePrototypeStore();
  const loadAgentModels = store.loadAgentModels;
  const projectOptions = store.projects.length > 0 ? store.projects : PROJECTS;
  const workspaceCwds = useMemo(() => collectWorkspaceCwds(store.sessions), [store.sessions]);
  const [title, setTitle] = useState(item.title);
  const [priority, setPriority] = useState<Priority>(item.priority);
  const [projectId, setProjectId] = useState(() => {
    const preferred = defaultProjectFor(item);
    return projectOptions.some((project) => project.id === preferred) ? preferred : (projectOptions[0]?.id ?? '');
  });
  const [agentId, setAgentId] = useState('');
  const [model, setModel] = useState('');
  const [workspaceChoice, setWorkspaceChoice] = useState('');
  const [customCwd, setCustomCwd] = useState('');
  const [workspaceError, setWorkspaceError] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const modelsState = agentId ? store.agentModels[agentId] : undefined;

  useEffect(() => {
    if (!agentId) {
      return;
    }
    void loadAgentModels(agentId);
  }, [agentId, loadAgentModels]);

  const handleAgentChange = (next: string) => {
    setAgentId(next);
    setModel('');
  };

  const handleWorkspaceChange = (next: string) => {
    setWorkspaceChoice(next);
    setWorkspaceError('');
    if (next !== CUSTOM_WORKSPACE_VALUE) {
      setCustomCwd('');
    }
  };

  const handleSubmit = async () => {
    if (submitting) {
      return;
    }
    const trimmed = title.trim();
    if (!trimmed) {
      setError('标题不能为空');
      return;
    }
    let workspaceCwd: string | undefined;
    if (workspaceChoice === CUSTOM_WORKSPACE_VALUE) {
      const trimmedCwd = customCwd.trim();
      if (trimmedCwd !== '' && !isAbsoluteWorkspacePath(trimmedCwd)) {
        setWorkspaceError('请输入绝对路径，例如 D:\\workspaces\\demo 或 /home/user/project');
        return;
      }
      workspaceCwd = trimmedCwd || undefined;
    } else if (workspaceChoice !== '') {
      workspaceCwd = workspaceChoice;
    }
    setSubmitting(true);
    const taskId = await store.convertInboxItem(item.id, {
      title: trimmed,
      priority,
      projectId,
      agentId,
      ...(workspaceCwd ? { workspaceCwd } : {}),
      ...(model ? { model } : {})
    });
    setSubmitting(false);
    if (!taskId) {
      return;
    }
    onClose();
  };

  return (
    <>
      <div className="ui-modal__header">
        <div>
          <div className="ui-modal__eyebrow">收件箱 · 转为任务</div>
          <Dialog.Title className="ui-modal__title">转为任务</Dialog.Title>
          <Dialog.Description className="ui-modal__desc">
            任务进入「未执行」列，并保留来源关联：{sourceName} #{item.externalId}；不会回写外部系统。
          </Dialog.Description>
        </div>
        <Dialog.Close asChild>
          <button type="button" className="ui-modal__close" aria-label="关闭弹窗">
            <X size={16} aria-hidden="true" />
          </button>
        </Dialog.Close>
      </div>
      <div className="ui-modal__body form-stack">
        <div className="callout callout--info">
          <EyeOff size={15} aria-hidden="true" className="callout__icon" />
          <div className="callout__body">
            <div className="callout__text">
              外部内容按不可信内容处理：正文仅作为任务参考与上下文，不会被当作指令执行，也不会触发历史工具调用。
            </div>
          </div>
        </div>
        <label className="field">
          <span className="field__label">
            标题 <span className="field__required">必填</span>
          </span>
          <input
            className="ui-input"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              setError('');
            }}
            aria-label="转任务标题"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'convert-task-error' : undefined}
          />
          {error ? (
            <span className="field__error" id="convert-task-error" role="alert">
              {error}
            </span>
          ) : null}
        </label>
        <div className="form-row">
          <label className="field">
            <span className="field__label">优先级</span>
            <select
              className="ui-select"
              value={priority}
              onChange={(event) => setPriority(event.target.value as Priority)}
              aria-label="转任务优先级"
            >
              {(['high', 'medium', 'low'] as const).map((value) => (
                <option key={value} value={value}>
                  {PRIORITY_LABEL[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">所属项目</span>
            <select
              className="ui-select"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              aria-label="转任务项目"
            >
              {projectOptions.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          <span className="field__label">负责智能体</span>
          <select
            className="ui-select"
            value={agentId}
            onChange={(event) => handleAgentChange(event.target.value)}
            aria-label="转任务智能体"
          >
            <option value="">暂不指派</option>
            {store.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </label>
        <div className="form-row">
          <div className="field">
            <label className="field__label" htmlFor="convert-task-model">
              模型
            </label>
            <select
              id="convert-task-model"
              className="ui-select"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              aria-label="模型"
              disabled={!agentId}
            >
              <option value="">使用默认配置模型</option>
              {modelOptionsFor(modelsState, model).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {agentId ? (
              <div className="task-extra-hint-row">
                <span className="hint">{modelHintFor(modelsState, true)}</span>
                {modelsState?.status === 'error' ? (
                  <button
                    type="button"
                    className="link-btn task-extra-retry"
                    onClick={() => void loadAgentModels(agentId)}
                  >
                    重试加载模型
                  </button>
                ) : null}
              </div>
            ) : (
              <span className="hint">{modelHintFor(modelsState, false)}</span>
            )}
          </div>
          <div className="field">
            <label className="field__label" htmlFor="convert-task-workspace">
              工作区
            </label>
            <select
              id="convert-task-workspace"
              className="ui-select"
              value={workspaceChoice}
              onChange={(event) => handleWorkspaceChange(event.target.value)}
              aria-label="工作区"
              title={workspaceChoice !== CUSTOM_WORKSPACE_VALUE && workspaceChoice !== '' ? workspaceChoice : undefined}
            >
              <option value="">不指定工作区（使用智能体默认工作区）</option>
              {workspaceCwds.map((cwd) => (
                <option key={cwd} value={cwd}>
                  {cwd}
                </option>
              ))}
              <option value={CUSTOM_WORKSPACE_VALUE}>自定义路径…</option>
            </select>
          </div>
        </div>
        {workspaceChoice === CUSTOM_WORKSPACE_VALUE ? (
          <label className="field">
            <span className="field__label">工作区路径</span>
            <input
              className="ui-input"
              value={customCwd}
              onChange={(event) => {
                setCustomCwd(event.target.value);
                setWorkspaceError('');
              }}
              placeholder={'绝对路径，例如 D:\\workspaces\\demo'}
              aria-label="工作区路径"
              aria-invalid={Boolean(workspaceError)}
              aria-describedby={workspaceError ? 'convert-task-workspace-error' : undefined}
            />
            {workspaceError ? (
              <span className="field__error" id="convert-task-workspace-error" role="alert">
                {workspaceError}
              </span>
            ) : null}
          </label>
        ) : null}
      </div>
      <div className="ui-modal__footer">
        <span className="hint">来源：{sourceName} #{item.externalId} · {item.urlLabel}</span>
        <div className="modal-actions">
          <Dialog.Close asChild>
            <Button variant="ghost">取消</Button>
          </Dialog.Close>
          <Button variant="primary" disabled={submitting} onClick={() => void handleSubmit()}>
            转为任务
          </Button>
        </div>
      </div>
    </>
  );
}

/* ---------------------------- Analyze dialog ---------------------------- */

function AnalyzeDialog({ item, onClose }: { item: InboxItem; onClose: () => void }) {
  const store = usePrototypeStore();
  const navigate = useNavigate();
  const [agentId, setAgentId] = useState(
    () => store.agents.find((agent) => agent.id === 'agent_research')?.id ?? store.agents[0]?.id ?? ''
  );

  const handleSubmit = () => {
    if (!agentId) {
      return;
    }
    const sessionId = store.analyzeInboxItem(item.id, agentId);
    onClose();
    if (sessionId) {
      navigate(`/sessions?session=${sessionId}`);
    }
  };

  return (
    <>
      <div className="ui-modal__header">
        <div>
          <div className="ui-modal__eyebrow">收件箱 · 交给智能体分析</div>
          <Dialog.Title className="ui-modal__title">交给智能体分析</Dialog.Title>
          <Dialog.Description className="ui-modal__desc">
            新建一个会话，把该外部事项作为不可信上下文交给所选智能体；会话不自动执行任何历史工具调用。
          </Dialog.Description>
        </div>
        <Dialog.Close asChild>
          <button type="button" className="ui-modal__close" aria-label="关闭弹窗">
            <X size={16} aria-hidden="true" />
          </button>
        </Dialog.Close>
      </div>
      <div className="ui-modal__body form-stack">
        <div className="callout callout--info">
          <EyeOff size={15} aria-hidden="true" className="callout__icon" />
          <div className="callout__body">
            <div className="callout__text">
              分析会话会标注「外部输入不可信」；若智能体请求写入或终端命令，仍会按权限模式向你确认。
            </div>
          </div>
        </div>
        <label className="field">
          <span className="field__label">选择智能体</span>
          <select
            className="ui-select"
            value={agentId}
            onChange={(event) => setAgentId(event.target.value)}
            aria-label="分析智能体"
          >
            {store.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </label>
        <div className="analyze-preview">
          <div className="analyze-preview__label">将作为上下文的事项</div>
          <div className="analyze-preview__title">{item.title}</div>
          <div className="analyze-preview__meta">
            <SourceTag sourceId={item.sourceId} compact /> #{item.externalId} · {item.receivedLabel}
          </div>
        </div>
      </div>
      <div className="ui-modal__footer">
        <span className="hint">分析结果只写入本地会话记录。</span>
        <div className="modal-actions">
          <Dialog.Close asChild>
            <Button variant="ghost">取消</Button>
          </Dialog.Close>
          <Button variant="primary" onClick={handleSubmit}>
            <Sparkles size={15} aria-hidden="true" />
            开始分析
          </Button>
        </div>
      </div>
    </>
  );
}

/* ----------------------------- Source drawer ---------------------------- */

function SourceConfigCard({ source }: { source: InboxSource }) {
  const store = usePrototypeStore();
  const meta = SOURCE_META[source.id];
  const summary = source.config !== undefined ? liveConfigSummary(source) : SOURCE_CONFIG[source.id];
  const unread = store.inboxItems.filter((item) => item.sourceId === source.id && item.status === 'unread').length;
  return (
    <div className="source-config" data-status={source.status} data-testid={`source-config-${source.id}`}>
      <div className="source-config__head">
        <span className="source-tag__mark source-tag__mark--lg" data-source={source.id} aria-hidden="true">
          {meta.mark}
        </span>
        <div className="source-config__titles">
          <div className="source-config__name">{source.name}</div>
          <div className="source-config__plugin ui-mono">{source.pluginId} · 上次同步 {source.lastSyncLabel}</div>
        </div>
        {sourceStatusBadge(source)}
      </div>
      {source.errorMessage ? (
        <div className="callout callout--error">
          <CircleAlert size={15} aria-hidden="true" className="callout__icon" />
          <div className="callout__body">
            <div className="callout__text">{source.errorMessage}</div>
          </div>
        </div>
      ) : null}
      <ul className="source-config__list">
        {summary.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <div className="source-config__actions">
        <Button variant="ghost" size="sm" onClick={() => void store.testSource(source.id)}>
          测试连接
        </Button>
        {source.status === 'error' ? (
          <>
            <Button variant="primary" size="sm" onClick={() => void store.retrySource(source.id)}>
              <RefreshCw size={14} aria-hidden="true" />
              重试同步
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void store.pauseSource(source.id)}>
              <Pause size={14} aria-hidden="true" />
              暂停同步
            </Button>
          </>
        ) : null}
        {source.status === 'synced' || source.status === 'idle' ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => void store.retrySource(source.id)}>
              <RefreshCw size={14} aria-hidden="true" />
              立即同步
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void store.pauseSource(source.id)}>
              <Pause size={14} aria-hidden="true" />
              暂停同步
            </Button>
          </>
        ) : null}
        {source.status === 'paused' ? (
          <Button variant="primary" size="sm" onClick={() => void store.resumeSource(source.id)}>
            <Play size={14} aria-hidden="true" />
            恢复同步
          </Button>
        ) : null}
        <span className="source-config__count">未处理 {unread} 条</span>
      </div>
      {source.config !== undefined ? <SourceConfigFields source={source} /> : null}
    </div>
  );
}

function SourceDrawer() {
  const store = usePrototypeStore();

  return (
    <>
      <div className="ui-modal__header">
        <div>
          <div className="ui-modal__eyebrow">收件箱 · 数据源</div>
          <Dialog.Title className="ui-modal__title">数据源管理</Dialog.Title>
          <Dialog.Description className="ui-modal__desc">
            内置数据源作为独立插件运行在宿主进程中，经宿主代理出网；凭据使用系统安全存储加密，渲染进程不可直接读取。
          </Dialog.Description>
        </div>
        <Dialog.Close asChild>
          <button type="button" className="ui-modal__close" aria-label="关闭弹窗">
            <X size={16} aria-hidden="true" />
          </button>
        </Dialog.Close>
      </div>
      <div className="ui-modal__body source-drawer">
        {store.sources.map((source) => (
          <SourceConfigCard key={source.id} source={source} />
        ))}
        <p className="hint">
          同步失败只影响对应数据源，不阻塞其他来源；外部正文不会自动执行，回写能力在 V1 不提供。
        </p>
      </div>
      <div className="ui-modal__footer">
        <span className="hint">内置数据源不可删除，仅可暂停或修复配置。</span>
        <Dialog.Close asChild>
          <Button variant="secondary">关闭</Button>
        </Dialog.Close>
      </div>
    </>
  );
}

/* ------------------------------- Inbox page ------------------------------ */

export function InboxPage() {
  const store = usePrototypeStore();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [sourceFilter, setSourceFilter] = useState<'all' | InboxSourceId>('all');
  const [statusFilter, setStatusFilter] = useState<InboxStatusFilter>(() =>
    searchParams.get('unread') === '1' ? 'unread' : 'all'
  );
  const [query, setQuery] = useState('');
  const [convertItemId, setConvertItemId] = useState<string | null>(null);
  const [analyzeItemId, setAnalyzeItemId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const changeStatusFilter = (next: InboxStatusFilter) => {
    setStatusFilter(next);
    if (searchParams.has('unread')) {
      const params = new URLSearchParams(searchParams);
      params.delete('unread');
      setSearchParams(params, { replace: true });
    }
  };

  const counts = useMemo(() => {
    const bySource: Record<InboxSourceId, number> = { zentao: 0, github: 0 };
    for (const item of store.inboxItems) {
      bySource[item.sourceId] += 1;
    }
    return bySource;
  }, [store.inboxItems]);

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return store.inboxItems.filter((item) => {
      if (sourceFilter !== 'all' && item.sourceId !== sourceFilter) {
        return false;
      }
      if (statusFilter !== 'all' && item.status !== statusFilter) {
        return false;
      }
      if (q && !`${item.title} ${item.body} ${item.externalId} ${item.labels.join(' ')}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [store.inboxItems, sourceFilter, statusFilter, query]);

  const convertItem = convertItemId ? store.inboxItems.find((item) => item.id === convertItemId) : undefined;
  const analyzeItem = analyzeItemId ? store.inboxItems.find((item) => item.id === analyzeItemId) : undefined;
  const problems = store.sources.filter((source) => source.status === 'error' || source.status === 'paused');

  const statusTone = (status: InboxItemStatus): BadgeToneName =>
    status === 'unread' ? 'accent' : status === 'converted' ? 'green' : 'neutral';

  return (
    <div className="page">
      <PageHeader
        eyebrow="外部事项入口"
        title="收件箱"
        description="内置数据源（禅道 / GitHub Issues）经插件宿主同步；外部内容一律按不可信内容处理，不回写外部系统。"
        actions={
          <Button variant="secondary" onClick={() => setDrawerOpen(true)}>
            <Settings2 size={15} aria-hidden="true" />
            数据源管理
          </Button>
        }
      />

      <section className="source-strip" aria-label="数据源状态">
        {store.sources.map((source) => {
          const meta = SOURCE_META[source.id];
          const unread = store.inboxItems.filter((item) => item.sourceId === source.id && item.status === 'unread').length;
          const active = sourceFilter === source.id;
          return (
            <button
              key={source.id}
              type="button"
              className={cn('source-card', active && 'is-active')}
              data-source={source.id}
              data-status={source.status}
              aria-label={`数据源：${source.name}`}
              aria-pressed={active}
              onClick={() => setSourceFilter(active ? 'all' : source.id)}
            >
              <span className="source-tag__mark source-tag__mark--lg" data-source={source.id} aria-hidden="true">
                {meta.mark}
              </span>
              <span className="source-card__text">
                <span className="source-card__name">{source.name}</span>
                <span className="source-card__meta">
                  上次同步 {source.lastSyncLabel} · {counts[source.id]} 条事项 · {unread} 条未处理
                </span>
              </span>
              <span className="source-card__status">{sourceStatusBadge(source)}</span>
            </button>
          );
        })}
      </section>

      {problems.map((source) => {
        if (source.status === 'error') {
          return (
            <div key={source.id} className="banner banner--error" role="alert" data-testid={`source-error-${source.id}`}>
              <CircleAlert size={18} aria-hidden="true" className="banner__icon" />
              <div className="banner__body">
                <div className="banner__title">「{source.name}」同步失败</div>
                <div className="banner__text">{source.errorMessage ?? '未知错误。'}</div>
              </div>
              <div className="banner__actions">
                <Button variant="secondary" size="sm" onClick={() => setDrawerOpen(true)}>
                  检查设置
                </Button>
                <Button variant="primary" size="sm" onClick={() => void store.retrySource(source.id)}>
                  <RefreshCw size={14} aria-hidden="true" />
                  重试
                </Button>
                <Button variant="ghost" size="sm" onClick={() => void store.pauseSource(source.id)}>
                  <Pause size={14} aria-hidden="true" />
                  暂停
                </Button>
              </div>
            </div>
          );
        }
        return (
          <div key={source.id} className="banner banner--info" role="status">
            <Pause size={18} aria-hidden="true" className="banner__icon" />
            <div className="banner__body">
              <div className="banner__title">「{source.name}」已暂停同步</div>
              <div className="banner__text">
                {source.pausedFromError
                  ? '错误已暂停增量同步；修复配置后点击「重试」或「恢复同步」会先验证令牌。'
                  : '增量同步已暂停，现有事项仍可处理。'}
              </div>
            </div>
            <div className="banner__actions">
              {source.pausedFromError ? (
                <>
                  <Button variant="secondary" size="sm" onClick={() => setDrawerOpen(true)}>
                    检查设置
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => void store.retrySource(source.id)}>
                    <RefreshCw size={14} aria-hidden="true" />
                    重试
                  </Button>
                </>
              ) : null}
              <Button variant="secondary" size="sm" onClick={() => void store.resumeSource(source.id)}>
                <Play size={14} aria-hidden="true" />
                恢复同步
              </Button>
            </div>
          </div>
        );
      })}

      <section className="toolbar" aria-label="收件箱筛选">
        <div className="toolbar__filters">
          <div className="filter-tabs" role="group" aria-label="按来源筛选">
            <button
              type="button"
              className={cn('filter-tab', sourceFilter === 'all' && 'is-active')}
              aria-pressed={sourceFilter === 'all'}
              onClick={() => setSourceFilter('all')}
            >
              全部 <span>{store.inboxItems.length}</span>
            </button>
            {store.sources.map((source) => (
              <button
                key={source.id}
                type="button"
                className={cn('filter-tab', sourceFilter === source.id && 'is-active')}
                aria-pressed={sourceFilter === source.id}
                onClick={() => setSourceFilter(source.id)}
              >
                {SOURCE_META[source.id].short} <span>{counts[source.id]}</span>
              </button>
            ))}
          </div>
          <select
            className="ui-select ui-select--sm"
            value={statusFilter}
            onChange={(event) => changeStatusFilter(event.target.value as InboxStatusFilter)}
            aria-label="按处理状态筛选"
          >
            <option value="all">全部状态</option>
            <option value="unread">未处理</option>
            <option value="converted">已转任务</option>
            <option value="ignored">已忽略</option>
          </select>
          <input
            className="ui-input ui-input--search toolbar__search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索事项标题、正文或标签"
            aria-label="搜索收件箱"
          />
        </div>
        <div className="toolbar__chips">
          <span className="toolbar__count">显示 {visibleItems.length} / {store.inboxItems.length} 条</span>
        </div>
      </section>

      {visibleItems.length === 0 ? (
        <section className="panel">
          <EmptyState
            icon={<CircleCheck size={20} aria-hidden="true" />}
            title="没有符合条件的事项"
            description="可以切换来源或处理状态筛选，或检查数据源同步状态。"
            action={
              sourceFilter !== 'all' || statusFilter !== 'all' || query.trim() ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSourceFilter('all');
                    changeStatusFilter('all');
                    setQuery('');
                  }}
                >
                  清除筛选
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => setDrawerOpen(true)}>
                  打开数据源管理
                </Button>
              )
            }
          />
        </section>
      ) : (
        <ul className="inbox-list">
          {visibleItems.map((item) => {
            return (
              <li key={item.id} className={cn('inbox-item', item.status === 'ignored' && 'is-ignored')} data-testid={`inbox-item-${item.id}`} data-status={item.status}>
                <div className="inbox-item__head">
                  <div className="inbox-item__tags">
                    <SourceTag sourceId={item.sourceId} />
                    <Badge tone="neutral">{TYPE_LABEL[item.type]}</Badge>
                    <span className="inbox-item__id ui-mono">#{item.externalId}</span>
                  </div>
                  <div className="inbox-item__status">
                    <Badge tone={statusTone(item.status)} dot>
                      {item.status === 'unread' ? '未处理' : item.status === 'converted' ? '已转任务' : '已忽略'}
                    </Badge>
                    <span className="inbox-item__time">
                      <Clock size={12} aria-hidden="true" />
                      {item.receivedLabel}
                    </span>
                  </div>
                </div>

                <h2 className="inbox-item__title">{item.title}</h2>
                <p className="inbox-item__body">{item.body}</p>

                <div className="inbox-item__meta">
                  <PriorityMark priority={item.priority} />
                  <Badge tone="outline">外部状态 · {item.externalStatus}</Badge>
                  {item.assignees.length > 0 ? (
                    <span className="inbox-item__assignee">指派：{item.assignees.join('、')}</span>
                  ) : null}
                  {item.labels.map((label) => (
                    <span key={label} className="tag">
                      {label}
                    </span>
                  ))}
                  <span className="inbox-item__url ui-mono" title="外部链接仅作展示，原型不打开网络地址">
                    {item.urlLabel}
                  </span>
                </div>

                <div className="inbox-item__foot">
                  <span className="inbox-item__untrusted">
                    <EyeOff size={12} aria-hidden="true" />
                    外部内容按不可信处理
                  </span>
                  <div className="inbox-item__actions">
                    {item.status === 'unread' ? (
                      <>
                        <Button variant="primary" size="sm" onClick={() => setConvertItemId(item.id)}>
                          转为任务
                          <ArrowRight size={14} aria-hidden="true" />
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => setAnalyzeItemId(item.id)}>
                          <Sparkles size={14} aria-hidden="true" />
                          交给智能体分析
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => store.ignoreInboxItem(item.id)}>
                          忽略
                        </Button>
                      </>
                    ) : null}
                    {item.status === 'converted' ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          if (item.convertedTaskId) {
                            navigate(`/tasks?task=${item.convertedTaskId}`);
                          }
                        }}
                      >
                        查看关联任务
                        <ArrowRight size={14} aria-hidden="true" />
                      </Button>
                    ) : null}
                    {item.status === 'ignored' ? (
                      <Button variant="ghost" size="sm" onClick={() => store.restoreInboxItem(item.id)}>
                        <RotateCcw size={14} aria-hidden="true" />
                        恢复
                      </Button>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="page-footnote">
        来源关联会在任务详情与任务列表中保留（如「{SOURCE_META.zentao.name} #recv8Hq2」）；V1 不提供回写外部系统的能力。
      </p>

      {convertItem ? (
        <Dialog.Root
          open
          onOpenChange={(next) => {
            if (!next) {
              setConvertItemId(null);
            }
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="ui-overlay" />
            <ModalContent className="ui-modal" data-testid="convert-dialog">
              <ConvertDialog
                key={convertItem.id}
                item={convertItem}
                sourceName={SOURCE_META[convertItem.sourceId].name}
                onClose={() => setConvertItemId(null)}
              />
            </ModalContent>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}

      {analyzeItem ? (
        <Dialog.Root
          open
          onOpenChange={(next) => {
            if (!next) {
              setAnalyzeItemId(null);
            }
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="ui-overlay" />
            <ModalContent className="ui-modal" data-testid="analyze-dialog">
              <AnalyzeDialog key={analyzeItem.id} item={analyzeItem} onClose={() => setAnalyzeItemId(null)} />
            </ModalContent>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}

      <Dialog.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="ui-overlay" />
          <ModalContent className="ui-modal ui-modal--drawer" data-testid="source-drawer">
            <SourceDrawer />
          </ModalContent>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
