import { defineMcpContract, defineMcpImplementation } from './declaration.js'
import { toolError } from './tool.js'

export type { McpImplementation } from './declaration.js'
export type {
  McpImplementationOptions,
  McpContract,
  McpToolOptions,
  McpToolHandlers,
  McpRuntime,
} from './contract.js'
export type {
  McpOAuthOptions,
  McpOAuthRuntime,
  McpVerifiedAccessToken,
} from './oauth.js'

/**
 * The MCP Extension's public API (`mcp` from `@loutrejs/mcp`). Contract
 * declarations, endpoint implementations, and user-facing errors all live
 * here.
 */
export const mcp = Object.freeze({
  contract: defineMcpContract,
  implementation: defineMcpImplementation,
  toolError,
})

export type { McpPrincipal, McpToolContext } from './types.js'
