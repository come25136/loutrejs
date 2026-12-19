// ESLint v9 互換 API で書くことで、oxlint の jsPlugins と ESLint の
// どちらからも同じルールを使えるようにする。型は依存を増やさないため
// このファイル内で構造的に定義する。

interface AstNode {
  readonly type: string
  readonly parent?: AstNode
}

interface IdentifierNode extends AstNode {
  readonly type: 'Identifier'
  readonly name: string
}

interface LiteralNode extends AstNode {
  readonly type: 'Literal'
  readonly value: unknown
}

interface MemberExpressionNode extends AstNode {
  readonly type: 'MemberExpression'
  readonly object: AstNode
  readonly property: AstNode
  readonly computed: boolean
}

interface CallExpressionNode extends AstNode {
  readonly type: 'CallExpression'
  readonly callee: AstNode
  readonly arguments: readonly AstNode[]
}

interface UnwrapNode extends AstNode {
  readonly expression: AstNode
}

interface AssertionNode extends AstNode {
  readonly typeAnnotation: AstNode
}

interface VariableDeclaratorNode extends AstNode {
  readonly type: 'VariableDeclarator'
  readonly id: AstNode
  readonly init: AstNode | null
}

interface PropertyNode extends AstNode {
  readonly type: 'Property'
  readonly key: AstNode
  readonly value: AstNode
  readonly computed: boolean
}

interface ObjectExpressionNode extends AstNode {
  readonly type: 'ObjectExpression'
  readonly properties: readonly AstNode[]
}

interface ImportSpecifierNode extends AstNode {
  readonly type: 'ImportSpecifier'
  readonly imported: AstNode
  readonly local: IdentifierNode
}

interface ImportDeclarationNode extends AstNode {
  readonly type: 'ImportDeclaration'
  readonly source: LiteralNode
  readonly specifiers: readonly AstNode[]
}

interface ReportDescriptor {
  readonly node: AstNode
  readonly messageId: string
  readonly data?: Readonly<Record<string, string>>
}

interface RuleContext {
  readonly filename?: string
  readonly options: readonly unknown[]
  report(descriptor: ReportDescriptor): void
  getFilename?(): string
}

type Visitor = Readonly<Record<string, (node: never) => void>>

interface Rule {
  readonly meta: {
    readonly type: 'problem' | 'suggestion'
    readonly docs: { readonly description: string }
    readonly schema: readonly unknown[]
    readonly messages: Readonly<Record<string, string>>
  }
  create(context: RuleContext): Visitor
}

function isIdentifier(node: AstNode): node is IdentifierNode {
  return node.type === 'Identifier'
}

function isMemberExpression(node: AstNode): node is MemberExpressionNode {
  return node.type === 'MemberExpression'
}

function isCallExpression(node: AstNode): node is CallExpressionNode {
  return node.type === 'CallExpression'
}

// メンバー式の末端の名前を返す。`ws.websocket.contract` なら `contract`。
function memberName(node: AstNode): string | undefined {
  if (isIdentifier(node)) return node.name
  if (!isMemberExpression(node)) return undefined
  if (!node.computed && isIdentifier(node.property)) return node.property.name
  if (node.computed && node.property.type === 'Literal') {
    const value = (node.property as LiteralNode).value
    return typeof value === 'string' ? value : undefined
  }
  return undefined
}

function unwrapExpression(node: AstNode): AstNode {
  let current = node
  while (
    current.type === 'TSAsExpression' ||
    current.type === 'TSSatisfiesExpression' ||
    current.type === 'TSNonNullExpression' ||
    current.type === 'TSInstantiationExpression'
  ) {
    current = (current as UnwrapNode).expression
  }
  return current
}

const noUnknownAssertion: Rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow type assertions to unknown' },
    schema: [],
    messages: {
      forbidden:
        'Type assertions to unknown are not allowed. Validate the input, construct a typed value, or fix the type declaration instead.',
    },
  },
  create(context) {
    const check = (node: AssertionNode): void => {
      let annotation = node.typeAnnotation
      while (annotation.type === 'TSParenthesizedType') {
        annotation = (annotation as AssertionNode).typeAnnotation
      }
      if (annotation.type === 'TSUnknownKeyword') {
        context.report({ node, messageId: 'forbidden' })
      }
    }
    return { TSAsExpression: check, TSTypeAssertion: check }
  },
}

const contractProtocols = new Set(['http', 'mcp', 'websocket', 'messagePort'])

function createsContract(initializer: AstNode): boolean {
  const call = unwrapExpression(initializer)
  if (!isCallExpression(call)) return false
  const factory = unwrapExpression(call.callee)
  const name = memberName(factory)
  if (name === undefined) return false
  if (name === 'contract') {
    if (isIdentifier(factory)) return true
    if (!isMemberExpression(factory)) return false
    const owner = memberName(factory.object)
    return owner !== undefined && contractProtocols.has(owner)
  }
  return /^(?:define(?:Http|Mcp|WebSocket|MessagePort)|create[A-Z]\w*)Contract$/.test(
    name,
  )
}

function isValidContractName(name: string): boolean {
  return name === 'contract' || name.endsWith('Contract')
}

const contractNaming: Rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Name variables that bind a whole contract contract or XxxContract',
    },
    schema: [],
    messages: {
      invalidName:
        '{{name}} binds a whole contract; name it contract or suffix the subject name with Contract.',
    },
  },
  create(context) {
    return {
      VariableDeclarator(node: VariableDeclaratorNode) {
        if (!isIdentifier(node.id) || node.init === null) return
        if (!createsContract(node.init)) return
        if (isValidContractName(node.id.name)) return
        context.report({
          node: node.id,
          messageId: 'invalidName',
          data: { name: node.id.name },
        })
      },
      // mcp.implementation({ route: Api.routes.mcp }) の Api も契約全体を
      // 指すため、同じ命名規約の対象にする。parent ポインタは実行環境で
      // 保証されないため、呼び出し側から辿る。
      CallExpression(node: CallExpressionNode) {
        const factory = unwrapExpression(node.callee)
        if (!isMemberExpression(factory)) return
        if (memberName(factory) !== 'implementation') return
        const owner = memberName(factory.object)
        if (owner !== 'mcp' && owner !== 'graphql') return
        for (const argument of node.arguments) {
          const options = unwrapExpression(argument)
          if (options.type !== 'ObjectExpression') continue
          const properties = (options as ObjectExpressionNode).properties
          for (const property of properties) {
            if (property.type !== 'Property') continue
            const route = property as PropertyNode
            if (route.computed || memberName(route.key) !== 'route') continue
            const value = unwrapExpression(route.value)
            if (!isMemberExpression(value)) continue
            const routes = unwrapExpression(value.object)
            if (!isMemberExpression(routes)) continue
            if (memberName(routes) !== 'routes') continue
            if (!isIdentifier(routes.object)) continue
            if (isValidContractName(routes.object.name)) continue
            context.report({
              node: routes.object,
              messageId: 'invalidName',
              data: { name: routes.object.name },
            })
          }
        }
      },
    }
  },
}

const publicApiNames: ReadonlyMap<string, readonly string[]> = new Map([
  ['@loutrejs/loutre', ['application', 'module', 'env', 'args', 'domainError']],
  ['@loutrejs/loutre/http', ['http']],
  ['@loutrejs/loutre/tasks', ['task', 'queue', 'trigger']],
  ['@loutrejs/mcp', ['mcp']],
])

function publicApiEntry(source: string): string {
  // リポジトリ内部の相対 import も公開 API として扱う。
  return source.replace(
    /^(?:\.\.\/)+packages\/(loutre|mcp)\/src(\/(?:tasks|http))?\/index\.[jt]s$/,
    '@loutrejs/$1$2',
  )
}

const noPublicApiAlias: Rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow aliased imports of the Loutre public API' },
    schema: [],
    messages: {
      aliased:
        'Import the {{source}} public API as {{name}} (currently aliased as {{alias}}).',
    },
  },
  create(context) {
    return {
      ImportDeclaration(node: ImportDeclarationNode) {
        const source = node.source.value
        if (typeof source !== 'string') return
        const names = publicApiNames.get(publicApiEntry(source))
        if (names === undefined) return
        for (const specifier of node.specifiers) {
          if (specifier.type !== 'ImportSpecifier') continue
          const { imported, local } = specifier as ImportSpecifierNode
          const name = memberName(imported)
          if (name === undefined || !names.includes(name)) continue
          if (local.name === name) continue
          context.report({
            node: specifier,
            messageId: 'aliased',
            data: { source, name, alias: local.name },
          })
        }
      },
    }
  },
}

interface NoProcessEnvOptions {
  readonly allowPatterns?: readonly string[]
}

function noProcessEnvOptions(context: RuleContext): NoProcessEnvOptions {
  const [first] = context.options
  if (typeof first !== 'object' || first === null) return {}
  const allowPatterns = (first as NoProcessEnvOptions).allowPatterns
  if (!Array.isArray(allowPatterns)) return {}
  return {
    allowPatterns: allowPatterns.filter(
      (pattern): pattern is string => typeof pattern === 'string',
    ),
  }
}

function isProcessEnvAccess(node: MemberExpressionNode): boolean {
  if (memberName(node) !== 'env') return false
  if (isIdentifier(node.object)) return node.object.name === 'process'
  // globalThis.process.env の形も対象にする。
  return (
    isMemberExpression(node.object) &&
    memberName(node.object) === 'process' &&
    isIdentifier(node.object.object) &&
    node.object.object.name === 'globalThis'
  )
}

const noProcessEnv: Rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Disallow direct process.env access in favour of env()',
    },
    schema: [
      {
        type: 'object',
        properties: {
          allowPatterns: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Regular expressions for file paths to allow (config files, etc.)',
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      forbidden:
        'Do not access process.env directly; use environment variables declared with env(). Allow legitimate cases such as config files via allowPatterns.',
    },
  },
  create(context) {
    const filename = context.filename ?? context.getFilename?.() ?? ''
    const { allowPatterns = [] } = noProcessEnvOptions(context)
    const allowed = allowPatterns.some((pattern) =>
      new RegExp(pattern).test(filename),
    )
    if (allowed) return {}
    return {
      MemberExpression(node: MemberExpressionNode) {
        if (!isProcessEnvAccess(node)) return
        // globalThis.process.env では内側の process.env 相当を二重に
        // 報告しないよう、外側の .env だけを報告する。
        context.report({ node, messageId: 'forbidden' })
      },
    }
  },
}

const rules = {
  'no-unknown-assertion': noUnknownAssertion,
  'contract-naming': contractNaming,
  'no-public-api-alias': noPublicApiAlias,
  'no-process-env': noProcessEnv,
} as const

const recommendedRules = {
  'loutre/no-unknown-assertion': 'error',
  'loutre/contract-naming': 'error',
  'loutre/no-public-api-alias': 'error',
  'loutre/no-process-env': 'error',
} as const

const plugin = {
  meta: { name: 'loutre', version: '0.12.1' },
  rules,
  configs: {} as Record<string, unknown>,
}

// ESLint flat config 用の recommended。oxlint では .oxlintrc.json の
// jsPlugins にこのパッケージを指定し、同じルール名を有効化する。
plugin.configs = {
  recommended: {
    plugins: { loutre: plugin },
    rules: recommendedRules,
  },
}

export default plugin
