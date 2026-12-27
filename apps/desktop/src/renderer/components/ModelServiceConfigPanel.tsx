import { useState } from 'react';
import { CircleCheck, KeySquare, Plug } from 'lucide-react';
import { Button } from '@cotask/ui';
import { usePrototypeStore } from '../store';

export function ModelServiceConfigPanel() {
  const store = usePrototypeStore();
  const [baseUrl, setBaseUrl] = useState('https://api.example.com/v1');
  const [model, setModel] = useState('qwen-plus');
  const [tested, setTested] = useState(false);

  return (
    <section className="panel" aria-label="模型服务配置">
      <div className="panel__head">
        <div className="panel__titles">
          <h2 className="panel__title">模型服务（OpenAI 兼容）</h2>
          <p className="panel__sub">
            仅用于任务助手（一句话生成草稿）与上下文摘要；不转售额度、不内置固定价格。
          </p>
        </div>
      </div>
      <div className="form-stack">
        <label className="field">
          <span className="field__label">服务名称</span>
          <input className="ui-input" value="通义千问（示例）" readOnly aria-label="模型服务名称" />
        </label>
        <div className="form-row">
          <label className="field">
            <span className="field__label">Base URL</span>
            <input
              className="ui-input ui-mono"
              value={baseUrl}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                setTested(false);
              }}
              aria-label="模型服务 Base URL"
            />
          </label>
          <label className="field">
            <span className="field__label">默认模型</span>
            <input
              className="ui-input ui-mono"
              value={model}
              onChange={(event) => {
                setModel(event.target.value);
                setTested(false);
              }}
              aria-label="默认模型"
            />
          </label>
        </div>
        <label className="field">
          <span className="field__label">
            API Key
            <span className="field__suffix">
              <KeySquare size={12} aria-hidden="true" />
              系统安全存储加密
            </span>
          </span>
          <input
            className="ui-input ui-mono"
            value="sk-••••••••••••3f2a"
            readOnly
            aria-label="API Key（已脱敏）"
          />
          <span className="hint">
            密钥由主进程经 safeStorage 加密保存，永不下发到渲染进程；日志自动脱敏。
          </span>
        </label>
        <div className="model-actions">
          <Button
            variant="primary"
            onClick={() => {
              setTested(true);
              store.pushToast('模型服务连接正常（延迟 412 毫秒，原型演示）', 'success');
            }}
          >
            <Plug size={15} aria-hidden="true" />
            测试连接
          </Button>
          {tested ? (
            <span className="model-status">
              <CircleCheck size={14} aria-hidden="true" />
              已连通 · {model}
            </span>
          ) : (
            <span className="hint">未测试。测试连接会发起一次最小补全请求，不发送任何本地数据。</span>
          )}
        </div>
      </div>
    </section>
  );
}
