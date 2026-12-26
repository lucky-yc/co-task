import {
  AppError,
  INTERNAL_ERROR_MESSAGE,
  IPC_CONTRACTS,
  isIpcInvokeChannel,
  serializeAppError,
  type IpcInput,
  type IpcInvokeChannel,
  type IpcOutput,
  type IpcResult
} from '@cotask/core';

export type IpcHandlers = {
  [C in IpcInvokeChannel]?: (input: IpcInput<C>) => IpcOutput<C> | Promise<IpcOutput<C>>;
};

export interface IpcRouterOptions {
  onInternalError?: (info: { channel: string; error: unknown }) => void;
}

export interface IpcRouter {
  invoke(channel: string, rawInput: unknown): Promise<IpcResult<unknown>>;
}

interface IssueLike {
  path: ReadonlyArray<PropertyKey>;
  code: string;
}

function summarizeIssues(issues: ReadonlyArray<IssueLike>): Array<{ path: string; code: string }> {
  return issues.map((issue) => ({
    path: issue.path.map((part) => String(part)).join('.'),
    code: issue.code
  }));
}

export function createIpcRouter(handlers: IpcHandlers, options: IpcRouterOptions = {}): IpcRouter {
  return {
    async invoke(channel: string, rawInput: unknown): Promise<IpcResult<unknown>> {
      if (!isIpcInvokeChannel(channel)) {
        return {
          ok: false,
          error: serializeAppError(new AppError('UNSUPPORTED', '不支持的 IPC 通道', { details: { channel } }))
        };
      }
      const contract = IPC_CONTRACTS[channel];
      const parsedInput = contract.input.safeParse(rawInput);
      if (!parsedInput.success) {
        return {
          ok: false,
          error: serializeAppError(
            new AppError('VALIDATION_FAILED', 'IPC 参数校验失败', {
              details: { channel, issues: summarizeIssues(parsedInput.error.issues) }
            })
          )
        };
      }
      const handler = handlers[channel] as unknown as ((input: unknown) => unknown) | undefined;
      if (!handler) {
        return {
          ok: false,
          error: serializeAppError(new AppError('UNSUPPORTED', 'IPC 通道未实现', { details: { channel } }))
        };
      }
      try {
        const result = await handler(parsedInput.data);
        const parsedOutput = contract.output.safeParse(result);
        if (!parsedOutput.success) {
          options.onInternalError?.({ channel, error: parsedOutput.error });
          return {
            ok: false,
            error: serializeAppError(new AppError('INTERNAL', INTERNAL_ERROR_MESSAGE))
          };
        }
        return { ok: true, data: parsedOutput.data };
      } catch (caught) {
        if (caught instanceof AppError) {
          return { ok: false, error: serializeAppError(caught) };
        }
        options.onInternalError?.({ channel, error: caught });
        return {
          ok: false,
          error: serializeAppError(new AppError('INTERNAL', INTERNAL_ERROR_MESSAGE))
        };
      }
    }
  };
}
