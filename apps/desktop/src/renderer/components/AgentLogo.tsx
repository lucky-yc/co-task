import type { ReactNode } from 'react';
import { cn } from '@cotask/ui';

const logoModules = import.meta.glob<string>('../assets/agent-logo/*.png', {
  eager: true,
  import: 'default'
});

const LOGO_RULES: ReadonlyArray<{ key: string; file: string; keywords: readonly string[] }> = [
  { key: 'qoder', file: '国内-17_Qoder', keywords: ['qoder', 'qodercn', 'qoder-cn'] },
  { key: 'codex', file: '国际-11_Codex', keywords: ['codex'] },
  { key: 'claude-code', file: '国际-10_Claude_Code', keywords: ['claude code', 'claude-code', 'claudecode'] },
  { key: 'microsoft-copilot', file: '国际-04_Microsoft_Copilot', keywords: ['microsoft copilot', 'microsoft-copilot'] },
  { key: 'github-copilot', file: '国际-12_GitHub_Copilot', keywords: ['github copilot', 'github-copilot', 'copilot'] },
  { key: 'cursor', file: '国际-09_Cursor', keywords: ['cursor'] },
  { key: 'deepseek', file: '国内-01_DeepSeek', keywords: ['deepseek', '深度求索'] },
  { key: 'doubao', file: '国内-02_Doubao', keywords: ['doubao', '豆包'] },
  { key: 'kimi', file: '国内-03_Kimi', keywords: ['kimi', 'moonshot', '月之暗面'] },
  { key: 'qwen', file: '国内-04_Qwen', keywords: ['qwen', 'tongyi', '通义', '千问'] },
  { key: 'wenxin', file: '国内-05_Wenxin', keywords: ['wenxin', 'ernie', '文心'] },
  { key: 'qingyan', file: '国内-06_Qingyan', keywords: ['qingyan', 'glm', 'zhipu', '智谱'] },
  { key: 'yuanbao', file: '国内-07_Yuanbao', keywords: ['yuanbao', '元宝'] },
  { key: 'spark', file: '国内-08_Spark', keywords: ['spark', '讯飞', '星火'] },
  { key: 'tiangong', file: '国内-09_Tiangong', keywords: ['tiangong', '天工'] },
  { key: 'hailuo', file: '国内-10_Hailuo', keywords: ['hailuo', 'minimax', '海螺'] },
  { key: 'stepfun', file: '国内-11_StepFun', keywords: ['stepfun', 'step-', '阶跃'] },
  { key: 'baichuan', file: '国内-12_Baichuan', keywords: ['baichuan', '百川'] },
  { key: 'hunyuan', file: '国内-13_Hunyuan', keywords: ['hunyuan', '混元'] },
  { key: 'manus', file: '国内-14_Manus', keywords: ['manus'] },
  { key: 'coze', file: '国内-15_Coze', keywords: ['coze', '扣子'] },
  { key: 'trae', file: '国内-16_Trae', keywords: ['trae'] },
  { key: 'codebuddy', file: '国内-18_CodeBuddy', keywords: ['codebuddy'] },
  { key: 'workbuddy', file: '国内-19_WorkBuddy', keywords: ['workbuddy'] },
  { key: 'longcat', file: '国内-20_LongCat', keywords: ['longcat'] },
  { key: 'sensenova', file: '国内-21_SenseNova', keywords: ['sensenova', '日日新'] },
  { key: 'chatgpt', file: '国际-01_ChatGPT', keywords: ['chatgpt', 'openai', 'gpt'] },
  { key: 'claude', file: '国际-02_Claude', keywords: ['claude', 'anthropic'] },
  { key: 'gemini', file: '国际-03_Gemini', keywords: ['gemini', 'google'] },
  { key: 'perplexity', file: '国际-05_Perplexity', keywords: ['perplexity'] },
  { key: 'grok', file: '国际-06_Grok', keywords: ['grok', 'xai'] },
  { key: 'meta-ai', file: '国际-07_Meta_AI', keywords: ['meta ai', 'llama'] },
  { key: 'lechat', file: '国际-08_LeChat', keywords: ['lechat', 'mistral'] },
  { key: 'devin', file: '国际-13_Devin', keywords: ['devin', 'cognition'] },
  { key: 'windsurf', file: '国际-14_Windsurf', keywords: ['windsurf'] }
];

const logoByKey = new Map<string, string>();
for (const [path, src] of Object.entries(logoModules)) {
  const file = path.split('/').pop()?.replace(/\.png$/i, '') ?? '';
  const rule = LOGO_RULES.find((item) => file.startsWith(item.file));
  if (rule) logoByKey.set(rule.key, src);
}

export interface AgentLogoMatch {
  key: string;
  src: string;
}

export function resolveAgentLogo(
  agent: { id?: string; name?: string; command?: string },
  providerId?: string
): AgentLogoMatch | null {
  const haystack = [providerId, agent.id, agent.name, agent.command]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join(' ')
    .toLowerCase();
  if (!haystack) return null;
  for (const rule of LOGO_RULES) {
    if (rule.keywords.some((keyword) => haystack.includes(keyword))) {
      const src = logoByKey.get(rule.key);
      if (src) return { key: rule.key, src };
    }
  }
  return null;
}

const LOGO_SIZE_PX = { xs: 16, sm: 18, md: 24, lg: 34 } as const;

export function AgentLogo({
  agent,
  providerId,
  name,
  size = 'md',
  fallback,
  className,
  testId
}: {
  agent?: { id?: string; name?: string; command?: string };
  providerId?: string;
  name?: string;
  size?: keyof typeof LOGO_SIZE_PX;
  fallback?: ReactNode;
  className?: string;
  testId?: string;
}) {
  const match = resolveAgentLogo(agent ?? { name }, providerId);
  if (!match) return <>{fallback ?? null}</>;
  const label = name ?? agent?.name ?? providerId ?? agent?.id ?? '智能体';
  const px = LOGO_SIZE_PX[size];
  return (
    <span
      className={cn('agent-logo', `agent-logo--${size}`, className)}
      data-agent-logo={match.key}
      data-testid={testId}
      style={{ width: px, height: px }}
    >
      <img src={match.src} alt={`${label} 图标`} width={px} height={px} draggable={false} />
    </span>
  );
}
