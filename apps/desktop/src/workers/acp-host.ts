import { ACP_PROTOCOL_VERSION } from '@cotast/acp-host';

const parentPort = process.parentPort;

if (parentPort) {
  parentPort.on('message', (event) => {
    const data = event.data as { id?: unknown; type?: unknown } | null;
    if (data && typeof data === 'object' && data.type === 'ping') {
      parentPort.postMessage({
        id: data.id,
        type: 'pong',
        service: 'acp-host',
        protocolVersion: ACP_PROTOCOL_VERSION
      });
    }
  });
}
