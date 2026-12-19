import { runtimeSupportFeatures } from './capability.js'
import type { RuntimeSupportProfile } from './capability.js'

/** If the CLI depended on `@loutrejs/node`, Node.js-only modules would be evaluated under Bun too, so only the capability metadata lives on the runtime-neutral side. */
export const nodeRuntimeSupport = {
  runtime: 'node',
  capabilities: runtimeSupportFeatures([
    'http.server',
    'websocket.server',
    'http.request.streaming',
    'http.response.streaming',
    'stream.readable',
    'stream.writable',
    'messagePort.send',
    'messagePort.receive',
    'messagePort.transfer',
    'runtime.longLived',
    'runtime.shutdownHook',
    'env.runtime',
    'crypto.random',
  ]),
} as const satisfies RuntimeSupportProfile
