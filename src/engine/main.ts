import type { EngineReply, EngineRequest } from '../shared/engineCalls.ts';
import { checkDisk } from './checkDisk.ts';

function answer(request: EngineRequest): EngineReply {
  try {
    switch (request.method) {
      case 'checkDisk':
        return { id: request.id, ok: true, result: checkDisk(request.params.directory) };
    }
  } catch (error) {
    return {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

process.parentPort.on('message', (event) => {
  process.parentPort.postMessage(answer(event.data as EngineRequest));
});
