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

function createZentaoTasks() {
  return [
    {
      id: 101,
      name: '整理本周评审待办',
      status: 'wait',
      assignedTo: { account: 'dev1', realname: '张三' },
      url: 'http://zentao.local/task/101',
      lastEditedDate: '2026-12-01 10:00:00'
    },
    {
      id: 102,
      name: '修复登录页偶发白屏',
      status: 'doing',
      assignedTo: { account: 'dev1', realname: '张三' },
      url: 'http://zentao.local/task/102',
      lastEditedDate: '2026-12-01 11:30:00'
    },
    {
      id: 103,
      name: '补充回归测试用例',
      status: 'wait',
      assignedTo: { account: 'dev2', realname: '李四' },
      url: 'http://zentao.local/task/103',
      lastEditedDate: '2026-12-02 09:15:00'
    },
    {
      id: 104,
      name: '更新发布说明',
      status: 'done',
      assignedTo: { account: 'dev2', realname: '李四' },
      url: 'http://zentao.local/task/104',
      lastEditedDate: '2026-12-02 14:20:00'
    },
    {
      id: 105,
      name: '清理旧版接口文档',
      status: 'closed',
      assignedTo: null,
      url: 'http://zentao.local/task/105',
      lastEditedDate: '2026-12-03 08:45:00'
    },
    {
      id: 106,
      name: '优化任务看板加载速度',
      status: 'doing',
      assignedTo: { account: 'dev3', realname: '王五' },
      url: 'http://zentao.local/task/106',
      lastEditedDate: '2026-12-03 16:05:00'
    },
    {
      id: 107,
      name: '核对迭代排期',
      status: 'wait',
      assignedTo: { account: 'dev1', realname: '张三' },
      url: 'http://zentao.local/task/107',
      lastEditedDate: '2026-12-04 10:10:00'
    }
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

function mutateZentao(state, mutationNumber, timestampMs) {
  const stamp = formatZentaoDate(timestampMs);
  const newId = 101 + state.zentao.length;
  const added = {
    id: newId,
    name: `增量任务 #${mutationNumber}`,
    status: 'wait',
    assignedTo: { account: 'dev1', realname: '张三' },
    url: `http://zentao.local/task/${newId}`,
    lastEditedDate: stamp
  };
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
      mutated.zentao = mutateZentao(state, mutationNumber, timestampMs);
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
