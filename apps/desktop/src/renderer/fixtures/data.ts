import type {
  Agent,
  AuditRecord,
  CostEntry,
  DiscoveredSession,
  InboxItem,
  InboxSource,
  ModelPrice,
  PermissionMode,
  Project,
  ProactiveDraft,
  Session,
  Task,
  TimelineItem,
  TodoItem,
  TokenCounts,
  UsageRecord
} from './types';

/* ------------------------------------------------------------------ */
/* Deterministic prototype fixtures (no live clocks, no network)       */
/* ------------------------------------------------------------------ */

export const TODAY_LABEL = '12 月 25 日';
export const TODAY_WEEKDAY = '周四';
export const TODAY_GREETING = '下午好';

export const PROJECTS: Project[] = [
  { id: 'proj_weekly', name: '周报自动化', tone: 'jade' },
  { id: 'proj_feedback', name: '客户反馈', tone: 'ochre' },
  { id: 'proj_design', name: '设计评审', tone: 'plum' },
  { id: 'proj_tools', name: '内部工具', tone: 'slate' }
];

export const PERMISSION_MODE_OPTIONS: ReadonlyArray<{
  value: PermissionMode;
  label: string;
  short: string;
  description: string;
}> = [
  {
    value: 'read_only',
    label: '只读',
    short: '仅读取与调研',
    description: '文件读允许；写入、终端命令与工作区外路径一律拒绝。'
  },
  {
    value: 'ask',
    label: '询问',
    short: '默认 · 每次确认',
    description: '读取允许；工作区内写入与终端命令每次确认，可「本会话始终允许」。'
  },
  {
    value: 'auto_edit',
    label: '自动接受编辑',
    short: '写入自动放行',
    description: '工作区内写入自动放行；终端命令与工作区外路径仍需确认。'
  },
  {
    value: 'full_access',
    label: '全部放行',
    short: '警示 · 仅受信任项目',
    description: '写入与终端命令自动放行；工作区外路径仍需确认。仅用于受信任项目。'
  }
];

export const PERMISSION_MODE_LABEL: Record<PermissionMode, string> = {
  read_only: '只读',
  ask: '询问（默认）',
  auto_edit: '自动接受编辑',
  full_access: '全部放行'
};

export const AGENTS: Agent[] = [
  {
    id: 'agent_weekly',
    name: '周报助手',
    glyph: '周',
    tone: 'jade',
    kind: 'builtin',
    description: '汇总项目进度、生成周报草稿并提醒验收；适合重复性的汇报整理。',
    command: 'cotask builtin weekly-reporter --acp',
    health: 'connected',
    capabilities: ['sessionList', 'loadSession', 'resume', 'usageUpdate'],
    usageReporting: 'usage_update',
    permissionMode: 'ask',
    canCreateTasks: false,
    proactiveDailyLimit: 50,
    model: 'qwen-plus',
    version: '内置模板 · v1.0'
  },
  {
    id: 'agent_research',
    name: '研究助理',
    glyph: '研',
    tone: 'ochre',
    kind: 'builtin',
    description: '检索本地资料与收件箱事项，输出调研摘要与下一步建议；默认只读。',
    command: 'cotask builtin research-assistant --acp',
    health: 'connected',
    capabilities: ['sessionList', 'loadSession', 'resume'],
    usageReporting: 'metadata_only',
    permissionMode: 'read_only',
    canCreateTasks: false,
    proactiveDailyLimit: 50,
    version: '内置模板 · v1.0'
  },
  {
    id: 'agent_code',
    name: '编码搭档',
    glyph: '码',
    tone: 'slate',
    kind: 'configured',
    description: '用于脚本、数据处理与文档工具维护；工作区内写入自动放行，终端命令仍需确认。',
    command: 'codex-acp --stdio',
    health: 'connected',
    capabilities: ['sessionList', 'loadSession', 'resume', 'usageUpdate', 'tokenUsageDraft'],
    usageReporting: 'usage_update',
    permissionMode: 'auto_edit',
    canCreateTasks: false,
    proactiveDailyLimit: 50,
    model: 'codex-mini',
    version: 'ACP v1 · 0.9.2'
  },
  {
    id: 'agent_kb',
    name: '知识库问答',
    glyph: '知',
    tone: 'plum',
    kind: 'configured',
    description: '自定义 ACP 智能体；尚未完成登录认证，且未声明会话发现能力，可在认证后直接续聊。',
    command: 'kb-agent --acp',
    health: 'auth_required',
    capabilities: ['resume', 'usageUpdate'],
    usageReporting: 'none',
    permissionMode: 'read_only',
    canCreateTasks: false,
    proactiveDailyLimit: 50,
    version: 'ACP v1 · 1.4'
  }
];

export const TASKS: Task[] = [
  {
    id: 'task_weekly_review',
    title: '汇总本周进度并提交周报',
    description:
      '汇总 4 个在研项目的本周已完成事项与风险，按项目分组生成周报草稿，提交后等待人工验收。',
    status: 'waiting_acceptance',
    blockReason: null,
    priority: 'high',
    projectId: 'proj_weekly',
    agentId: 'agent_weekly',
    sessionId: 's_weekly',
    dueLabel: '今天 15:00',
    dueSoon: true,
    sourceType: 'nl',
    sourceLabel: '一句话创建',
    createdByLabel: '我',
    acceptanceCriteria: ['包含本周已完成与风险项', '按项目分组', '标注需要确认的数据缺口'],
    updatedLabel: '12 分钟前',
    sortOrder: 1
  },
  {
    id: 'task_contracts',
    title: '核对 Q4 客户续约名单与折扣审批',
    description: '比对 CRM 导出与续约审批表，标记折扣超过阈值的客户并给出续约建议。',
    status: 'in_progress',
    blockReason: 'permission',
    priority: 'high',
    projectId: 'proj_feedback',
    agentId: 'agent_research',
    sessionId: 's_contracts',
    dueLabel: '今天 17:00',
    dueSoon: true,
    sourceType: 'manual',
    sourceLabel: '手动创建',
    createdByLabel: '我',
    acceptanceCriteria: ['列出超阈值客户及折扣', '给出续约建议与风险等级'],
    updatedLabel: '3 分钟前',
    waitingFor: '等待你授权运行核对脚本',
    sortOrder: 2
  },
  {
    id: 'task_feedback_top5',
    title: '整理 12 月客户反馈 Top 5',
    description: '从收件箱与工单中聚类 12 月客户反馈，按影响面与紧急度排序。',
    status: 'in_progress',
    blockReason: null,
    priority: 'medium',
    projectId: 'proj_feedback',
    agentId: 'agent_research',
    sessionId: 's_feedback',
    dueLabel: '明天 12:00',
    sourceType: 'inbox',
    sourceLabel: '飞书多维表格',
    createdByLabel: '我',
    acceptanceCriteria: ['每个问题附 1 条原声摘录', '标注来源渠道'],
    updatedLabel: '刚刚',
    sortOrder: 3
  },
  {
    id: 'task_csv',
    title: '修复导出周报 CSV 的中文乱码',
    description:
      '导出周报 CSV 时中文列名与内容乱码；编码搭档已定位到 UTF-8 BOM 头缺失，等待运行回归脚本的授权。',
    status: 'in_progress',
    blockReason: 'permission',
    priority: 'high',
    projectId: 'proj_tools',
    agentId: 'agent_code',
    sessionId: 's_csv',
    dueLabel: '今天 18:00',
    dueSoon: true,
    sourceType: 'inbox',
    sourceLabel: '禅道 #4821',
    createdByLabel: '我',
    acceptanceCriteria: ['中文列名与内容在 Excel 中正常显示', '补充导出编码回归用例'],
    updatedLabel: '8 分钟前',
    waitingFor: '等待你授权运行终端命令',
    sortOrder: 4
  },
  {
    id: 'task_design_review',
    title: '回复设计评审意见',
    description: '汇总设计评审会上关于待办窗折叠胶囊的 3 条意见并逐条回复。',
    status: 'todo',
    blockReason: null,
    priority: 'high',
    projectId: 'proj_design',
    dueLabel: '今天 18:00',
    dueSoon: true,
    sourceType: 'manual',
    sourceLabel: '手动创建',
    createdByLabel: '我',
    acceptanceCriteria: ['覆盖 3 条评审意见', '同步到评审文档'],
    updatedLabel: '1 小时前',
    sortOrder: 5
  },
  {
    id: 'task_iteration_plan',
    title: '准备下周迭代计划会议材料',
    description: '整理本周进展、风险与下周候选需求，形成 1 页会议材料。',
    status: 'todo',
    blockReason: null,
    priority: 'medium',
    projectId: 'proj_tools',
    dueLabel: '明天 10:00',
    sourceType: 'manual',
    sourceLabel: '手动创建',
    createdByLabel: '我',
    acceptanceCriteria: [],
    updatedLabel: '2 小时前',
    sortOrder: 6
  },
  {
    id: 'task_bug_template',
    title: '更新禅道 Bug 模板字段说明',
    description: '补充严重程度、复现步骤与影响范围的填写说明。',
    status: 'todo',
    blockReason: null,
    priority: 'low',
    projectId: 'proj_tools',
    dueLabel: '12-29',
    sourceType: 'inbox',
    sourceLabel: '禅道 #4817',
    createdByLabel: '我',
    acceptanceCriteria: [],
    updatedLabel: '昨天',
    sortOrder: 7
  },
  {
    id: 'task_field_mapping',
    title: '整理飞书多维表格字段映射文档',
    description: '记录客户反馈表与收件箱事项字段的对应关系与默认值。',
    status: 'todo',
    blockReason: null,
    priority: 'medium',
    projectId: 'proj_feedback',
    dueLabel: '明天 16:00',
    sourceType: 'manual',
    sourceLabel: '手动创建',
    createdByLabel: '我',
    acceptanceCriteria: [],
    updatedLabel: '昨天',
    sortOrder: 8
  },
  {
    id: 'task_done_channels',
    title: '整理客户反馈渠道清单',
    description: '梳理 5 个客户反馈渠道及负责人。',
    status: 'done',
    blockReason: null,
    priority: 'medium',
    projectId: 'proj_feedback',
    agentId: 'agent_research',
    sourceType: 'manual',
    sourceLabel: '手动创建',
    createdByLabel: '我',
    acceptanceCriteria: ['覆盖 5 个渠道', '标注负责人'],
    acceptanceMethod: '验收通过',
    updatedLabel: '昨天 17:20',
    sortOrder: 9
  },
  {
    id: 'task_done_annual',
    title: '校对 2025 年度总结初稿',
    description: '核对错别字与数据口径。',
    status: 'done',
    blockReason: null,
    priority: 'medium',
    projectId: 'proj_weekly',
    agentId: 'agent_weekly',
    sourceType: 'manual',
    sourceLabel: '手动创建',
    createdByLabel: '我',
    acceptanceCriteria: ['错别字与数据口径已核对'],
    acceptanceMethod: '验收通过',
    updatedLabel: '12-23 16:05',
    sortOrder: 10
  },
  {
    id: 'task_done_weekly_nov',
    title: '归档 11 月周报',
    description: '将 11 月周报归档到项目文档目录。',
    status: 'done',
    blockReason: null,
    priority: 'low',
    projectId: 'proj_weekly',
    sourceType: 'manual',
    sourceLabel: '手动创建',
    createdByLabel: '我',
    acceptanceCriteria: [],
    acceptanceMethod: '人工勾选',
    updatedLabel: '12-22 11:30',
    sortOrder: 11
  },
  {
    id: 'task_cancel_migrate',
    title: '迁移旧版知识库页面',
    description: 'V1 不包含知识库迁移，已取消。',
    status: 'canceled',
    blockReason: null,
    priority: 'low',
    projectId: 'proj_tools',
    sourceType: 'manual',
    sourceLabel: '手动创建',
    createdByLabel: '我',
    acceptanceCriteria: [],
    updatedLabel: '12-21 09:12',
    sortOrder: 12
  }
];

/* ------------------------------ Sessions ------------------------------ */

const SESSION_FIXTURE_NOW = Date.now();
const fixtureMinutesAgo = (minutes: number): number => SESSION_FIXTURE_NOW - minutes * 60_000;
const fixtureYesterdayAt = (hours: number, minutes: number): number => {
  const date = new Date(SESSION_FIXTURE_NOW);
  date.setDate(date.getDate() - 1);
  date.setHours(hours, minutes, 0, 0);
  return date.getTime();
};

export const SESSIONS: Session[] = [
  {
    id: 's_weekly',
    title: '汇总本周进度并提交周报',
    agentId: 'agent_weekly',
    taskId: 'task_weekly_review',
    origin: 'local',
    status: 'idle',
    permissionMode: 'ask',
    cwd: 'D:\\CoTask\\workspaces\\weekly',
    model: 'qwen-plus',
    summary: '已生成周报草稿并提交验收。',
    updatedLabel: '12 分钟前',
    updatedAt: fixtureMinutesAgo(12),
    usage: {
      contextUsed: 18400,
      contextSize: 200000,
      costs: [{ amount: 0.18, currency: 'USD', source: 'agent_reported' }],
      snapshotAtLabel: '12 分钟前'
    }
  },
  {
    id: 's_contracts',
    title: '核对 Q4 客户续约名单与折扣审批',
    agentId: 'agent_research',
    taskId: 'task_contracts',
    origin: 'local',
    status: 'waiting_user',
    permissionMode: 'ask',
    cwd: 'D:\\CoTask\\workspaces\\research',
    summary: '等待授权运行核对脚本，并确认折扣超阈值客户的处理方式。',
    updatedLabel: '3 分钟前',
    updatedAt: fixtureMinutesAgo(3),
    usage: {
      contextUsed: 34120,
      contextSize: 128000,
      snapshotAtLabel: '3 分钟前'
    },
    pendingQuestion: {
      text: '续约名单中有 2 家客户（云杉科技、恒达物流）折扣为 18%，超过 15% 的审批阈值。需要我按标准价重新测算续约金额，还是保留原折扣并标注审批人？',
      quickReplies: ['按标准价重新测算', '保留原折扣并标注审批人']
    }
  },
  {
    id: 's_feedback',
    title: '整理 12 月客户反馈 Top 5',
    agentId: 'agent_research',
    taskId: 'task_feedback_top5',
    origin: 'local',
    status: 'running',
    permissionMode: 'read_only',
    cwd: 'D:\\CoTask\\workspaces\\research',
    summary: '正在聚类 14 条紧急反馈。',
    updatedLabel: '刚刚',
    updatedAt: SESSION_FIXTURE_NOW,
    usage: {
      contextUsed: 21600,
      contextSize: 128000,
      snapshotAtLabel: '刚刚'
    }
  },
  {
    id: 's_csv',
    title: '修复导出周报 CSV 的中文乱码',
    agentId: 'agent_code',
    taskId: 'task_csv',
    origin: 'local',
    status: 'waiting_user',
    permissionMode: 'auto_edit',
    cwd: 'D:\\CoTask\\workspaces\\tools\\report-export',
    model: 'codex-mini',
    summary: '补丁已写入工作区，等待授权运行导出回归脚本。',
    updatedLabel: '8 分钟前',
    updatedAt: fixtureMinutesAgo(8),
    usage: {
      contextUsed: 52400,
      contextSize: 128000,
      costs: [{ amount: 0.23, currency: 'USD', source: 'agent_reported' }],
      tokens: { input: 12480, output: 1920, cacheRead: 6400, cacheWrite: 0, thought: 860, total: 21660 },
      tokensModel: 'codex-mini',
      tokensReportedAtLabel: '8 分钟前',
      snapshotAtLabel: '8 分钟前'
    }
  },
  {
    id: 's_competitor',
    title: '调研竞品周报模板',
    agentId: 'agent_research',
    origin: 'acp_imported',
    resumeMode: 'load',
    status: 'idle',
    permissionMode: 'read_only',
    cwd: 'D:\\CoTask\\workspaces\\research',
    summary: '已通过 session/load 回放导入的厂商会话副本。',
    updatedLabel: '昨天 18:20',
    updatedAt: fixtureYesterdayAt(18, 20),
    importedAtLabel: '今天 09:05 导入',
    usage: {
      contextUsed: 28900,
      contextSize: 128000,
      snapshotAtLabel: '导入时快照'
    }
  },
  {
    id: 's_minutes',
    title: '整理设计评审会议纪要',
    agentId: 'agent_weekly',
    origin: 'local',
    status: 'idle',
    permissionMode: 'ask',
    cwd: 'D:\\CoTask\\workspaces\\weekly',
    model: 'qwen-plus',
    summary: '已整理 3 条结论与 2 条待办。',
    updatedLabel: '昨天 15:10',
    updatedAt: fixtureYesterdayAt(15, 10),
    usage: {
      contextUsed: 9200,
      contextSize: 200000,
      snapshotAtLabel: '昨天 15:10'
    }
  }
];

export const TIMELINES: Record<string, TimelineItem[]> = {
  s_weekly: [
    { kind: 'user_message', id: 'ev_weekly_u1', text: '汇总本周进度并提交周报，按项目分组，标注风险项。', createdAt: '2026-12-27T15:40:00' },
    {
      kind: 'thought',
      id: 'ev_weekly_t1',
      title: '思考过程 · 3 步',
      text: '1. 读取任务看板中本周完成与进行中的任务。\n2. 按项目归并，提取风险与阻塞。\n3. 生成周报草稿并提交验收。'
    },
    {
      kind: 'tool_call',
      id: 'ev_weekly_tool1',
      tool: 'read_file',
      title: '读取任务看板导出',
      status: 'completed',
      summary: 'tasks-export.json · 42 条记录',
      params: '{"path":"artifacts/tasks-export.json"}',
      output: '读取成功 · 42 条任务，其中本周完成 11 条、进行中 4 条'
    },
    {
      kind: 'plan',
      id: 'ev_weekly_plan',
      title: '周报结构',
      steps: [
        { text: '本周完成汇总', done: true },
        { text: '风险与阻塞', done: true },
        { text: '下周关注项', done: true },
        { text: '提交验收', done: true }
      ]
    },
    {
      kind: 'agent_message',
      id: 'ev_weekly_a1',
      createdAt: '2026-12-27T15:42:00',
      text: [
        '本周共完成 **11 项**任务，正在推进 4 项，整体进度符合预期。',
        '',
        '### 本周完成',
        '- 客户反馈渠道清单整理（已验收）',
        '- 2025 年度总结初稿校对（已验收）',
        '- 归档 11 月周报（已验收）',
        '',
        '### 风险与阻塞',
        '- 「核对 Q4 客户续约名单与折扣审批」有 2 家客户折扣超过审批阈值，等待你的确认。',
        '- 「修复导出周报 CSV 的中文乱码」已定位原因，等待终端授权后回归验证。',
        '',
        '### 下周关注',
        '1. 客户续约回访（3 家 Q4 到期客户）',
        '2. 周报导出按项目分组（禅道需求 #4827）'
      ].join('\n')
    },
    {
      kind: 'tool_call',
      id: 'ev_weekly_tool2',
      tool: 'mcp_task_update',
      title: '更新任务状态 → 待验收',
      status: 'completed',
      summary: '汇总本周进度并提交周报 · 待验收',
      params: '{"task_id":"task_weekly_review","status":"waiting_acceptance"}',
      output: '已更新，等待人工验收'
    },
    {
      kind: 'tool_call',
      id: 'ev_weekly_tool3',
      tool: 'mcp_task_create',
      title: 'task_create · 主动建任务（待确认）',
      status: 'pending',
      summary: '未开启「允许主动建任务」，已转为待确认草稿：为「客户续约」补充回访待办',
      params: '{"title":"为「客户续约」补充回访待办","project_id":"proj_feedback"}',
      output: '草稿 pending 已写入总览「需要我」队列，等待你确认或忽略'
    },
    {
      kind: 'agent_message',
      id: 'ev_weekly_a2',
      createdAt: '2026-12-27T15:42:00',
      text: '周报草稿已提交验收，请在任务详情中确认；另外「为「客户续约」补充回访待办」需要你在总览里确认后才会创建。'
    },
    {
      kind: 'turn_footer',
      id: 'ev_weekly_footer',
      stopReason: 'end_turn',
      durationLabel: '42.6 秒',
      tokensLabel: '未上报',
      costLabel: 'Agent 上报 USD 0.18',
      timeLabel: '2026-12-27 15:42'
    }
  ],
  s_contracts: [
    {
      kind: 'user_message',
      id: 'ev_contracts_u1',
      text: '核对 Q4 客户续约名单，标记折扣超过审批阈值的客户，并给出续约建议。',
      createdAt: '2026-12-26T10:16:00'
    },
    {
      kind: 'thought',
      id: 'ev_contracts_t1',
      title: '思考过程 · 2 步',
      text: '1. 比对 CRM 导出与审批表口径。\n2. 对超过 15% 阈值的客户生成差异明细并给出建议。'
    },
    {
      kind: 'tool_call',
      id: 'ev_contracts_tool1',
      tool: 'read_file',
      title: '读取续约名单',
      status: 'completed',
      summary: 'renewals-q4.csv · 18 家客户',
      params: '{"path":"data/renewals-q4.csv"}',
      output: '读取成功 · 18 家 Q4 到期客户'
    },
    {
      kind: 'tool_call',
      id: 'ev_contracts_tool2',
      tool: 'read_file',
      title: '读取折扣审批表',
      status: 'completed',
      summary: 'discount-approvals.csv · 15% 阈值',
      params: '{"path":"data/discount-approvals.csv"}',
      output: '读取成功 · 审批阈值 15%，共 6 条已批准记录'
    },
    {
      kind: 'agent_message',
      id: 'ev_contracts_a1',
      createdAt: '2026-12-26T10:18:00',
      text: [
        '已比对 18 家 Q4 到期客户，发现 **2 家**折扣超过 15% 审批阈值：',
        '- 云杉科技：18%（对接人 陈经理）',
        '- 恒达物流：18%（对接人 周主管）',
        '',
        '其余 16 家均在阈值内。下一步需要运行核对脚本生成差异明细。'
      ].join('\n')
    },
    {
      kind: 'permission_request',
      id: 'perm_contracts_1',
      sessionId: 's_contracts',
      tool: 'terminal',
      risk: 'terminal',
      title: '请求运行终端命令',
      description: '研究助理希望运行本地核对脚本，生成折扣差异明细。',
      target: 'python scripts/check_contracts.py --month 2025-12 --dry-run',
      scopeNote: '脚本只读取工作区内的续约名单与审批表；授权可仅限本次或本会话。',
      status: 'pending'
    }
  ],
  s_feedback: [
    { kind: 'user_message', id: 'ev_feedback_u1', text: '从收件箱和工单里整理 12 月客户反馈 Top 5，按影响面排序。', createdAt: '2026-12-27T09:28:00' },
    {
      kind: 'tool_call',
      id: 'ev_feedback_tool1',
      tool: 'mcp_inbox_list',
      title: 'inbox_list · 读取收件箱摘要',
      status: 'completed',
      summary: '返回 7 条外部事项摘要（已去除凭据与原始链接）',
      params: '{"source_id":["feishu","zentao"],"limit":50}',
      output: '7 条事项，其中 2 条标记为高优先级'
    },
    {
      kind: 'tool_call',
      id: 'ev_feedback_tool2',
      tool: 'search',
      title: '检索工单并聚类',
      status: 'running',
      summary: '正在按关键词聚类 14 条反馈…',
      params: '{"query":"12月 紧急 反馈"}'
    },
    {
      kind: 'agent_message',
      id: 'ev_feedback_a1',
      createdAt: '2026-12-27T09:30:00',
      text: '正在汇总「导出乱码」相关反馈并核对重复项…',
      streaming: true
    }
  ],
  s_csv: [
    { kind: 'user_message', id: 'ev_csv_u1', text: '禅道 #4821：导出周报 CSV 中文乱码，请定位并修复。', createdAt: '2026-12-27T11:03:00' },
    {
      kind: 'thought',
      id: 'ev_csv_t1',
      title: '思考过程 · 2 步',
      text: '1. 检查 src/export/csv.ts 的编码与换行处理。\n2. 补丁需要写入工作区，并运行导出回归脚本验证。'
    },
    {
      kind: 'tool_call',
      id: 'ev_csv_tool1',
      tool: 'read_file',
      title: '读取导出模块',
      status: 'completed',
      summary: 'src/export/csv.ts · 148 行',
      params: '{"path":"src/export/csv.ts"}',
      output: '读取成功 · buildCsv() 直接拼接字符串，未写入 UTF-8 BOM'
    },
    {
      kind: 'tool_call',
      id: 'ev_csv_tool2',
      tool: 'write_file',
      title: '写入修复：补充 UTF-8 BOM',
      status: 'completed',
      summary: '+2 −1 · src/export/csv.ts',
      params: '{"path":"src/export/csv.ts"}',
      diff: [
        '@@ -18,5 +18,6 @@ export function buildCsv(rows: string[][]): string {',
        '   const lines = rows.map((row) => row.map(escapeCell).join(\',\'));',
        '+  const BOM = \'\\uFEFF\';',
        '+  return BOM + lines.join(\'\\r\\n\');',
        '-  return lines.join(\'\\n\');',
        ' }'
      ],
      output: '已写入工作区文件（自动接受编辑）'
    },
    {
      kind: 'agent_message',
      id: 'ev_csv_a1',
      createdAt: '2026-12-27T11:05:00',
      text: '已定位问题：`buildCsv` 直接输出字符串，未加 UTF-8 BOM。修复补丁已写入工作区，接下来需要运行导出回归脚本确认 Excel 打开正常。'
    },
    {
      kind: 'permission_request',
      id: 'perm_csv_1',
      sessionId: 's_csv',
      tool: 'terminal',
      risk: 'terminal',
      title: '请求运行终端命令',
      description: '编码搭档希望运行导出回归脚本，验证 CSV 在 Excel 中的中文显示。',
      target: 'pnpm --filter @app/report-export test -- --grep "csv encoding"',
      scopeNote: '命令在工作区目录内执行，终端输出仅保留尾部。',
      status: 'pending'
    }
  ],
  s_competitor: [
    {
      kind: 'system_note',
      id: 'ev_comp_note',
      text: '已通过 session/load 回放导入 12 条历史事件（origin=acp_replay）。导入内容视为不可信外部内容，不会自动执行工具调用。',
      tone: 'info'
    },
    { kind: 'user_message', id: 'ev_comp_u1', text: '调研三款主流周报工具的模板结构，重点看信息分组方式。', createdAt: '2026-12-26T18:18:00' },
    {
      kind: 'agent_message',
      id: 'ev_comp_a1',
      createdAt: '2026-12-26T18:20:00',
      text: '已查看三款工具的模板说明，普遍采用「本周完成 / 下周计划 / 风险与求助」三段式，并支持按项目折叠。'
    },
    {
      kind: 'tool_call',
      id: 'ev_comp_tool1',
      tool: 'read_file',
      title: '读取收藏的模板说明',
      status: 'completed',
      summary: '回放记录 · 4 个模板',
      replay: true,
      params: '{"path":"notes/weekly-templates.md"}',
      output: '回放记录，不重新执行工具调用'
    },
    {
      kind: 'agent_message',
      id: 'ev_comp_a2',
      createdAt: '2026-12-26T18:20:00',
      text: '结论：模板结构趋同，差异主要在风险项的呈现方式；建议我们的周报固定「风险与阻塞」小节并支持按项目分组。'
    },
    {
      kind: 'turn_footer',
      id: 'ev_comp_footer',
      stopReason: 'end_turn',
      durationLabel: '36.1 秒',
      tokensLabel: '未上报',
      timeLabel: '2026-12-26 18:20'
    }
  ],
  s_minutes: [
    { kind: 'user_message', id: 'ev_minutes_u1', text: '把今天的评审记录整理成纪要和待办。', createdAt: '2026-12-26T15:08:00' },
    {
      kind: 'agent_message',
      id: 'ev_minutes_a1',
      createdAt: '2026-12-26T15:10:00',
      text: '已整理 3 条结论与 2 条待办：折叠胶囊高度改为 44px；低不透明度时增加细描边；待办条目最多展示 8 条。'
    },
    {
      kind: 'turn_footer',
      id: 'ev_minutes_footer',
      stopReason: 'end_turn',
      durationLabel: '18.4 秒',
      tokensLabel: '未上报',
      timeLabel: '2026-12-26 15:10'
    }
  ]
};

export const DISCOVERED_SESSIONS: DiscoveredSession[] = [
  {
    id: 'disc_weekly_nov',
    agentId: 'agent_weekly',
    title: '11 月周报汇总',
    cwd: 'D:\\CoTask\\workspaces\\weekly',
    updatedLabel: '12-01 10:20',
    imported: true,
    supportsLoad: true,
    supportsResume: true,
    messageCount: 9
  },
  {
    id: 'disc_research_pricing',
    agentId: 'agent_research',
    title: '竞品定价页信息整理',
    cwd: 'D:\\CoTask\\workspaces\\research',
    updatedLabel: '12-24 16:40',
    imported: false,
    supportsLoad: true,
    supportsResume: true,
    messageCount: 18
  },
  {
    id: 'disc_research_interview',
    agentId: 'agent_research',
    title: '客户访谈纪要要点提取',
    cwd: 'D:\\CoTask\\workspaces\\research',
    updatedLabel: '12-23 09:15',
    imported: false,
    supportsLoad: true,
    supportsResume: true,
    messageCount: 12
  },
  {
    id: 'disc_code_deps',
    agentId: 'agent_code',
    title: '依赖升级影响评估',
    cwd: 'D:\\CoTask\\workspaces\\tools',
    updatedLabel: '12-23 11:05',
    imported: false,
    supportsLoad: true,
    supportsResume: true,
    messageCount: 24
  },
  {
    id: 'disc_code_legacy_export',
    agentId: 'agent_code',
    title: '旧版导出脚本排查',
    cwd: 'D:\\CoTask\\workspaces\\tools',
    updatedLabel: '12-22 09:30',
    imported: false,
    supportsLoad: true,
    supportsResume: false,
    messageCount: 7
  }
];

/* ------------------------------- Inbox -------------------------------- */

export const INBOX_SOURCES: InboxSource[] = [
  {
    id: 'zentao',
    name: '禅道',
    pluginId: 'zentao',
    status: 'synced',
    lastSyncLabel: '今天 10:42'
  },
  {
    id: 'github',
    name: 'GitHub Issues',
    pluginId: 'github-issues',
    status: 'synced',
    lastSyncLabel: '今天 10:47'
  }
];

export const INBOX_ITEMS: InboxItem[] = [
  {
    id: 'in_zt_4821',
    sourceId: 'zentao',
    externalId: '4821',
    type: 'bug',
    title: '【缺陷】导出周报 CSV 中文乱码',
    body: '导出周报 CSV 后，用 Excel 打开中文列名显示为乱码，疑似缺少 UTF-8 BOM 头。复现步骤：任务 → 导出周报 → 选择 CSV。',
    urlLabel: 'zentao.local/bug-view-4821.html',
    externalStatus: '处理中',
    priority: 'high',
    assignees: ['王工'],
    labels: ['周报', '导出'],
    receivedLabel: '今天 09:30',
    status: 'converted',
    convertedTaskId: 'task_csv'
  },
  {
    id: 'in_zt_4827',
    sourceId: 'zentao',
    externalId: '4827',
    type: 'story',
    title: '需求：周报支持按项目分组导出',
    body: '希望周报导出时可按项目拆分 sheet，并在总览保留汇总页。',
    urlLabel: 'zentao.local/story-view-4827.html',
    externalStatus: '评审中',
    priority: 'medium',
    assignees: ['李敏'],
    labels: ['周报', '需求'],
    receivedLabel: '今天 09:31',
    status: 'unread'
  },
  {
    id: 'in_gh_128',
    sourceId: 'github',
    externalId: '128',
    type: 'issue',
    title: '支持 ACP session/resume 能力探测',
    body: '部分 Agent 仅声明 sessionCapabilities.resume 而未声明 loadSession，建议在能力矩阵中区分展示，并在会话中心标注「历史未回放」。',
    urlLabel: 'github.com/cotask/cotask/issues/128',
    externalStatus: 'open',
    priority: 'medium',
    assignees: ['wangzhen'],
    labels: ['enhancement', 'acp'],
    receivedLabel: '今天 10:40',
    status: 'unread'
  },
  {
    id: 'in_gh_131',
    sourceId: 'github',
    externalId: '131',
    type: 'issue',
    title: '高对比度模式下待办窗体文字可读性',
    body: 'Windows 高对比度开启时，透明待办窗的次级文字对比度不足，建议提高不透明度下限并加细描边。',
    urlLabel: 'github.com/cotask/cotask/issues/131',
    externalStatus: 'open',
    priority: 'high',
    assignees: ['wangzhen'],
    labels: ['accessibility', 'widget'],
    receivedLabel: '今天 10:41',
    status: 'unread'
  },
  {
    id: 'in_gh_135',
    sourceId: 'github',
    externalId: '135',
    type: 'issue',
    title: '文档：补充插件 SDK 错误码说明',
    body: '插件开发文档缺少鉴权失败、限流与超时三类错误码的说明及重试建议。',
    urlLabel: 'github.com/cotask/cotask/issues/135',
    externalStatus: 'open',
    priority: 'low',
    assignees: [],
    labels: ['docs', 'sdk'],
    receivedLabel: '昨天 16:08',
    status: 'ignored'
  }
];

/* --------------------------- Proactive & audit ------------------------ */

export const PROACTIVE_DRAFTS: ProactiveDraft[] = [
  {
    id: 'pdraft_1',
    agentId: 'agent_weekly',
    sessionId: 's_weekly',
    tool: 'task_create',
    title: '为「客户续约」补充回访待办',
    description: '在「客户反馈」项目下创建待办：回访 3 家 Q4 到期客户并记录续约意向。',
    priority: 'medium',
    projectId: 'proj_feedback',
    createdAtLabel: '12 分钟前'
  }
];

export const AUDIT_RECORDS: AuditRecord[] = [
  {
    id: 'aud_1',
    agentId: 'agent_weekly',
    sessionId: 's_weekly',
    tool: 'task_create',
    paramsSummary: '创建任务「为「客户续约」补充回访待办」',
    result: 'draft_pending',
    atLabel: '今天 10:36'
  },
  {
    id: 'aud_2',
    agentId: 'agent_research',
    sessionId: 's_feedback',
    tool: 'inbox_list',
    paramsSummary: '读取收件箱摘要（7 条）',
    result: 'auto_allowed',
    atLabel: '今天 10:25'
  },
  {
    id: 'aud_3',
    agentId: 'agent_code',
    sessionId: 's_csv',
    tool: 'task_update',
    paramsSummary: '更新任务状态：执行中 → 待验收（已回滚）',
    result: 'auto_allowed',
    atLabel: '昨天 17:42'
  }
];

/* ------------------------------- Todos -------------------------------- */

export const TODOS: TodoItem[] = [
  {
    id: 'todo_1',
    title: '汇总本周进度并提交周报',
    done: false,
    priority: 'high',
    dueLabel: '今天 15:00',
    agentId: 'agent_weekly',
    waitingUser: true
  },
  {
    id: 'todo_2',
    title: '核对 Q4 客户续约名单与折扣审批',
    done: false,
    priority: 'high',
    dueLabel: '今天 17:00',
    agentId: 'agent_research',
    waitingUser: true
  },
  { id: 'todo_3', title: '回复设计评审意见', done: false, priority: 'high', dueLabel: '今天 18:00' },
  { id: 'todo_4', title: '审阅客户反馈 Top 5', done: false, priority: 'medium', dueLabel: '明天 12:00' },
  { id: 'todo_5', title: '准备下周迭代计划会议材料', done: false, priority: 'medium', dueLabel: '明天 10:00' },
  { id: 'todo_6', title: '整理飞书多维表格字段映射文档', done: false, priority: 'low', dueLabel: '12-27' },
  { id: 'todo_7', title: '归档 11 月周报', done: true, priority: 'low', dueLabel: '已完成' },
  { id: 'todo_8', title: '整理客户反馈渠道清单', done: true, priority: 'medium', dueLabel: '已完成' }
];

export const INITIAL_MODEL_PRICES: ModelPrice[] = [];

export const SAMPLE_MODEL_PRICES: ModelPrice[] = [
  {
    id: 'price_qwen_plus',
    provider: '通义千问',
    model: 'qwen-plus',
    currency: 'CNY',
    inputPerMtok: 0.8,
    outputPerMtok: 2,
    cacheReadPerMtok: 0.2,
    cacheWritePerMtok: 0,
    effectiveFromLabel: '2026-12-01'
  },
  {
    id: 'price_codex_mini',
    provider: 'OpenAI',
    model: 'codex-mini',
    currency: 'USD',
    inputPerMtok: 1.5,
    outputPerMtok: 6,
    cacheReadPerMtok: 0.375,
    cacheWritePerMtok: 0,
    effectiveFromLabel: '2026-12-01'
  }
];

/* ------------------------------- Usage -------------------------------- */

function makeTokens(input: number, output: number, cacheRead: number, thought: number, cacheWrite = 0): TokenCounts {
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    thought,
    total: input + output + cacheRead + cacheWrite + thought
  };
}

function usd(amount: number): CostEntry {
  return { amount: Math.round(amount * 100) / 100, currency: 'USD', source: 'agent_reported' };
}

/**
 * Builds 30 days of deterministic usage records (day 0 = today).
 * - 周报助手: metadata + context snapshots + agent-reported cost, no token detail.
 * - 研究助理: metadata only (no snapshots/tokens/cost).
 * - 编码搭档: partial token detail coverage (~50-67%) + agent-reported cost.
 * - 任务助手 (app_llm): task_draft calls with qwen-plus token details.
 */
export function buildUsageRecords(): UsageRecord[] {
  const records: UsageRecord[] = [];
  for (let day = 0; day < 30; day += 1) {
    const dayId = String(day).padStart(2, '0');

    // 周报助手
    {
      const turns = (day % 3 === 0 ? 3 : 2) + (day % 5 === 0 ? 1 : 0);
      const cancelled = day === 4 ? 1 : 0;
      const ok = turns - cancelled;
      records.push({
        id: `usage_weekly_d${dayId}`,
        dayOffset: day,
        agentId: 'agent_weekly',
        model: 'qwen-plus',
        projectId: 'proj_weekly',
        sessionIds: ['s_weekly', 's_minutes'],
        source: 'acp_usage_update',
        turns,
        ok,
        cancelled,
        failed: 0,
        avgDurationMs: 24000 + ((day * 1300) % 9000),
        p95DurationMs: 48000 + ((day * 700) % 8000),
        ttftMs: 1400 + ((day * 97) % 600),
        costs: ok > 0 ? [usd(0.04 + (day % 4) * 0.01)] : [],
        contextSnapshots: ok,
        tokenDetailTurns: 0
      });
    }

    // 研究助理 (metadata only)
    {
      const turns = day % 2 === 0 ? 2 : 1;
      const failed = day === 9 ? 1 : 0;
      const ok = turns - failed;
      records.push({
        id: `usage_research_d${dayId}`,
        dayOffset: day,
        agentId: 'agent_research',
        projectId: day % 2 === 0 ? 'proj_feedback' : 'proj_weekly',
        sessionIds: day % 2 === 0 ? ['s_contracts', 's_competitor'] : ['s_feedback'],
        source: 'turn_meta',
        turns,
        ok,
        cancelled: 0,
        failed,
        avgDurationMs: 36000 + ((day * 1700) % 12000),
        p95DurationMs: 71000 + ((day * 900) % 9000),
        ttftMs: 1900 + ((day * 61) % 700),
        costs: [],
        contextSnapshots: 0,
        tokenDetailTurns: 0
      });
    }

    // 编码搭档 (partial token detail)
    {
      const turns = day % 3 === 0 ? 2 : 1;
      const detailed = day % 2 === 0 ? turns : turns - 1;
      const tokens =
        detailed > 0
          ? makeTokens(
              3200 + ((day * 173) % 2100) + detailed * 600,
              640 + ((day * 71) % 420) + detailed * 120,
              1500 + ((day * 113) % 900),
              220 + ((day * 37) % 180),
              0
            )
          : undefined;
      records.push({
        id: `usage_code_d${dayId}`,
        dayOffset: day,
        agentId: 'agent_code',
        model: 'codex-mini',
        projectId: 'proj_tools',
        sessionIds: ['s_csv'],
        source: 'acp_token_usage_draft',
        turns,
        ok: turns,
        cancelled: 0,
        failed: 0,
        avgDurationMs: 52000 + ((day * 2100) % 16000),
        p95DurationMs: 98000 + ((day * 1100) % 12000),
        ttftMs: 1200 + ((day * 83) % 500),
        tokens,
        costs: [usd(0.02 + (day % 3) * 0.01)],
        contextSnapshots: turns,
        tokenDetailTurns: detailed
      });
    }

    // 任务助手 (app_llm, qwen-plus)
    {
      const calls = day === 3 ? 2 : day % 2 === 0 ? 1 : 0;
      if (calls > 0) {
        const failed = day === 3 ? 1 : 0;
        const ok = calls - failed;
        const tokens =
          ok > 0
            ? makeTokens(1400 + ok * 320 + ((day * 29) % 200), 380 + ok * 110 + ((day * 17) % 80), 0, 0)
            : undefined;
        records.push({
          id: `usage_assistant_d${dayId}`,
          dayOffset: day,
          model: 'qwen-plus',
          sessionIds: [],
          source: 'app_llm',
          purpose: 'task_draft',
          turns: calls,
          ok,
          cancelled: 0,
          failed,
          avgDurationMs: 2100 + ((day * 130) % 900),
          p95DurationMs: 3900 + ((day * 210) % 1200),
          ttftMs: 520 + ((day * 43) % 240),
          tokens,
          costs: [],
          contextSnapshots: 0,
          tokenDetailTurns: ok
        });
      }
    }
  }
  return records;
}

/** Deterministic drafts created by the task assistant that were later adopted. */
export const ADOPTED_DRAFT_COUNT = 4;
