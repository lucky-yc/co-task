/**
 * Deterministic in-memory datasets for the mock services plus the mutation /
 * reset logic backing `POST /__control/mutate` and `POST /__control/reset`.
 *
 * All timestamps are derived from fixed base instants (never from Date.now())
 * so every run produces byte-identical payloads.
 */

/** 2026-12-10T12:00:00.000Z: base timestamp for mutation #1 (+1 min per mutation). */
const MUTATION_BASE_MS = Date.UTC(2026, 11, 10, 12, 0, 0);

/** 2026-12-01..2026-12-05T00:00:00.000Z as epoch ms strings for Feishu last_modified_time. */
const FEISHU_LAST_MODIFIED = [
  '1796083200000',
  '1796169600000',
  '1796256000000',
  '1796342400000',
  '1796428800000'
];

/** Feishu due dates (epoch ms): 2027-01-01 down to 2026-12-28. */
const FEISHU_DUE_DATES = [1798761600000, 1798675200000, 1798588800000, 1798502400000, 1798416000000];

export const MUTATION_SOURCES = Object.freeze(['zentao', 'feishu', 'github', 'all']);

function computeMutationTimestamp(mutationNumber) {
  return MUTATION_BASE_MS + (mutationNumber - 1) * 60_000;
}

/** Formats epoch ms as `YYYY-MM-DD HH:mm:ss` in UTC (ZenTao style). */
export function formatZentaoDate(epochMs) {
  const date = new Date(epochMs);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

function zentaoTask(definition) {
  const assignedTo = definition.assignedTo ?? null;
  return {
    id: definition.id,
    project: 1,
    execution: 1,
    module: 0,
    story: 0,
    type: 'task',
    name: definition.name,
    pri: definition.pri ?? 3,
    estimate: 0,
    left: 0,
    deadline: null,
    consumed: 0,
    status: definition.status,
    desc: definition.desc ?? '',
    openedBy: { account: 'admin', realname: '管理员' },
    openedDate: '2026-11-30T02:00:00.000Z',
    assignedTo,
    assignedToRealName: assignedTo === null ? null : assignedTo.realname,
    lastEditedDate: definition.lastEditedDate,
    storyID: 0,
    storyTitle: '',
    progress: 0,
    deleted: '0'
  };
}

function createZentaoTasks() {
  return [
    zentaoTask({
      id: 101,
      name: '整理本周评审待办',
      status: 'wait',
      assignedTo: { account: 'mock-user', realname: '张三' },
      desc: '汇总本周待评审事项',
      lastEditedDate: '2026-12-01T10:00:00.000Z'
    }),
    zentaoTask({
      id: 102,
      name: '修复登录页偶发白屏',
      status: 'doing',
      assignedTo: { account: 'mock-user', realname: '张三' },
      lastEditedDate: '2026-12-01T11:30:00.000Z'
    }),
    zentaoTask({
      id: 103,
      name: '补充回归测试用例',
      status: 'wait',
      assignedTo: { account: 'dev2', realname: '李四' },
      lastEditedDate: '2026-12-02T09:15:00.000Z'
    }),
    zentaoTask({
      id: 104,
      name: '更新发布说明',
      status: 'done',
      assignedTo: { account: 'dev2', realname: '李四' },
      lastEditedDate: '2026-12-02T14:20:00.000Z'
    }),
    zentaoTask({
      id: 105,
      name: '清理旧版接口文档',
      status: 'closed',
      assignedTo: null,
      lastEditedDate: '2026-12-03T08:45:00.000Z'
    }),
    zentaoTask({
      id: 106,
      name: '优化任务看板加载速度',
      status: 'doing',
      assignedTo: { account: 'dev3', realname: '王五' },
      lastEditedDate: '2026-12-03T16:05:00.000Z'
    }),
    zentaoTask({
      id: 107,
      name: '核对迭代排期',
      status: 'wait',
      assignedTo: { account: 'mock-user', realname: '张三' },
      lastEditedDate: '2026-12-04T10:10:00.000Z'
    })
  ];
}

function feishuRecord(index, { title, status, assignee, dueDate, lastModified }) {
  const sequence = String(index).padStart(3, '0');
  const recordId = `rec${sequence}`;
  return {
    record_id: recordId,
    fields: {
      Title: title,
      Status: status,
      Assignee: assignee,
      DueDate: dueDate,
      Link: { link: `https://example.feishu.cn/record/${recordId}`, text: '查看' }
    },
    last_modified_time: lastModified
  };
}

function createFeishuRecords() {
  const definitions = [
    { title: '整理本周评审待办', status: '待处理', assignee: [{ name: '李四', id: 'ou_1' }] },
    { title: '修复登录页偶发白屏', status: '进行中', assignee: [{ name: '王五', id: 'ou_2' }] },
    { title: '补充回归测试用例', status: '待处理', assignee: [{ name: '李四', id: 'ou_1' }] },
    { title: '更新发布说明', status: '已完成', assignee: [{ name: '赵六', id: 'ou_3' }] },
    { title: '优化任务看板加载速度', status: '进行中', assignee: [{ name: '王五', id: 'ou_2' }] }
  ];
  return definitions.map((definition, index) =>
    feishuRecord(index + 1, {
      ...definition,
      dueDate: FEISHU_DUE_DATES[index],
      lastModified: FEISHU_LAST_MODIFIED[index]
    })
  );
}

function createGithubIssues() {
  return [
    {
      id: 1001,
      number: 1,
      title: '修复登录页偶发白屏',
      state: 'open',
      updated_at: '2026-12-01T08:00:00Z',
      assignee: { login: 'dev1' },
      labels: [{ name: 'bug' }, { name: 'p1' }],
      isPullRequest: false
    },
    {
      id: 1002,
      number: 2,
      title: '补充回归测试用例',
      state: 'open',
      updated_at: '2026-12-01T12:30:00Z',
      assignee: { login: 'dev2' },
      labels: [{ name: 'test' }],
      isPullRequest: false
    },
    {
      id: 1003,
      number: 3,
      title: '更新发布说明',
      state: 'open',
      updated_at: '2026-12-02T09:00:00Z',
      assignee: null,
      labels: [{ name: 'docs' }],
      isPullRequest: false
    },
    {
      id: 1004,
      number: 4,
      title: '优化任务看板加载速度',
      state: 'open',
      updated_at: '2026-12-02T15:45:00Z',
      assignee: { login: 'dev3' },
      labels: [{ name: 'perf' }, { name: 'p2' }],
      isPullRequest: false
    },
    {
      id: 1005,
      number: 5,
      title: 'chore: 升级依赖版本',
      state: 'open',
      updated_at: '2026-12-03T10:00:00Z',
      assignee: { login: 'dev1' },
      labels: [{ name: 'deps' }],
      isPullRequest: true
    },
    {
      id: 1006,
      number: 6,
      title: '核对迭代排期',
      state: 'open',
      updated_at: '2026-12-04T11:20:00Z',
      assignee: { login: 'dev1' },
      labels: [{ name: 'planning' }],
      isPullRequest: false
    }
  ];
}

export function createInitialState() {
  return {
    mutationCount: 0,
    githubVersion: 0,
    zentaoAudit: [],
    zentao: createZentaoTasks(),
    feishu: createFeishuRecords(),
    github: createGithubIssues()
  };
}

export function resetState(state) {
  const fresh = createInitialState();
  for (const key of Object.keys(state)) {
    delete state[key];
  }
  Object.assign(state, fresh);
}

function mutateZentao(state, mutationNumber) {
  const stamp = new Date(computeMutationTimestamp(mutationNumber)).toISOString();
  const newId = 101 + state.zentao.length;
  const added = zentaoTask({
    id: newId,
    name: `增量任务 #${mutationNumber}`,
    status: 'wait',
    assignedTo: { account: 'dev1', realname: '张三' },
    desc: '',
    lastEditedDate: stamp
  });
  state.zentao.push(added);

  const updated = state.zentao.find((task) => task.id === 102) ?? state.zentao[0];
  updated.name = `修复登录页偶发白屏（已更新 #${mutationNumber}）`;
  updated.lastEditedDate = stamp;

  return {
    addedIds: [added.id],
    updatedIds: [updated.id],
    timestamp: stamp
  };
}

function mutateFeishu(state, mutationNumber, timestampMs) {
  const lastModified = String(timestampMs);
  const nextIndex = state.feishu.length + 1;
  const added = feishuRecord(nextIndex, {
    title: `增量多维表格记录 #${mutationNumber}`,
    status: '待处理',
    assignee: [{ name: '李四', id: 'ou_1' }],
    dueDate: FEISHU_DUE_DATES[0],
    lastModified
  });
  state.feishu.push(added);

  const updated = state.feishu[0];
  updated.fields.Title = `整理本周评审待办（已更新 #${mutationNumber}）`;
  updated.last_modified_time = lastModified;

  return {
    addedIds: [added.record_id],
    updatedIds: [updated.record_id],
    timestamp: new Date(timestampMs).toISOString(),
    lastModifiedTime: lastModified
  };
}

function mutateGithub(state, mutationNumber, timestampMs) {
  const updatedAt = new Date(timestampMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const number = state.github.length + 1;
  const added = {
    id: 1000 + number,
    number,
    title: `增量 Issue #${mutationNumber}`,
    state: 'open',
    updated_at: updatedAt,
    assignee: { login: 'dev1' },
    labels: [{ name: 'incremental' }],
    isPullRequest: false
  };
  state.github.push(added);

  const updated = state.github.find((issue) => issue.number === 2) ?? state.github[0];
  updated.title = `补充回归测试用例（已更新 #${mutationNumber}）`;
  updated.updated_at = updatedAt;

  state.githubVersion += 1;
  return {
    addedIds: [added.id],
    addedNumbers: [added.number],
    updatedIds: [updated.id],
    updatedNumbers: [updated.number],
    updatedAt,
    etag: `"mock-etag-${state.githubVersion + 1}"`
  };
}

/**
 * Applies one mutation to the requested source(s) (`null` means all sources).
 * Mutation numbering and timestamps advance deterministically per instance.
 */
export function mutateState(state, source = null) {
  if (state.mutationCount >= 10_000) {
    throw new Error('mutation limit reached');
  }
  const mutationNumber = state.mutationCount + 1;
  const timestampMs = computeMutationTimestamp(mutationNumber);
  const targets = source === null ? ['zentao', 'feishu', 'github'] : [source];
  const mutated = {};
  for (const target of targets) {
    if (target === 'zentao') {
      mutated.zentao = mutateZentao(state, mutationNumber);
    } else if (target === 'feishu') {
      mutated.feishu = mutateFeishu(state, mutationNumber, timestampMs);
    } else if (target === 'github') {
      mutated.github = mutateGithub(state, mutationNumber, timestampMs);
    }
  }
  state.mutationCount = mutationNumber;
  return {
    mutation: mutationNumber,
    timestamp: new Date(timestampMs).toISOString(),
    mutated
  };
}
