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
 * MCP Extensionの公開API（`@loutrejs/mcp` の `mcp`）。
 * Contract宣言・endpoint実装・利用者向けエラーをここから使う。
 */
export const mcp = Object.freeze({
  contract: defineMcpContract,
  implementation: defineMcpImplementation,
  toolError,
})

export type { McpPrincipal, McpToolContext } from './types.js'
