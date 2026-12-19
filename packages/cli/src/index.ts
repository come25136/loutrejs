import {
  sourceFileReference,
  sourceLine,
  sourceColumn,
  type ModelNodeId,
  type ModuleId,
  type CapabilityId,
} from '@loutrejs/loutre'
import {
  httpProcedureName,
  type HttpProcedureName,
} from '@loutrejs/loutre/http'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type {
  ApplicationModelGraphIR,
  GraphEdgeIR,
  GraphNodeIR,
  JsonValue,
} from '@loutrejs/loutre/graph'
import { hasErrorDiagnostics } from '@loutrejs/loutre'
import { devtoolsOptionsOf } from '@loutrejs/loutre/devtools'
import {
  assertSupportedBunVersion,
  checkRuntimeSupport,
  detectRuntimeEngine,
  nodeRuntimeSupport,
  type RuntimeSupportProfile,
} from '@loutrejs/loutre/runtime'
import { bunRuntime } from '@loutrejs/loutre/runtime/bun'
import { electronRuntime } from '@loutrejs/loutre/runtime/electron'
import { awsLambdaRuntime } from '@loutrejs/loutre/runtime/aws-lambda'
import { cloudflareWorkersRuntime } from '@loutrejs/loutre/runtime/cloudflare-workers'
import { match } from 'ts-pattern'
import {
  emitApplication,
  loadApplicationDefinition,
  loadApplicationGraph,
  loadApplicationGraphWithFiles,
} from './application-loader.js'
import {
  DEFAULT_DEVTOOLS_ORIGINS,
  DEFAULT_DEVTOOLS_PORT,
  DEVTOOLS_PROTOCOL_VERSION,
  startDevServer,
} from './dev/server.js'
import { startDevApplicationSupervisor } from './dev/run-supervisor.js'

import {
  collectTypeDiagnostics,
  formatTypeDiagnostic,
} from './type-diagnostics.js'
import type { CliIO } from './cli-io.js'
export type { CliIO } from './cli-io.js'
export type { GraphQLCodegenConfig } from './graphql-config.js'

const runtimes: Readonly<Record<string, RuntimeSupportProfile>> = {
  node: nodeRuntimeSupport,
  bun: bunRuntime,
  'cloudflare-workers': cloudflareWorkersRuntime,
  electron: electronRuntime,
  'aws-lambda': awsLambdaRuntime,
}

const runtimeNames = Object.keys(runtimes)
const deploymentRuntimes = ['aws-lambda', 'cloudflare-workers'] as const
type DeploymentRuntime = (typeof deploymentRuntimes)[number]
type GraphSubject = 'all' | 'modules' | 'di' | 'http' | 'runtime' | 'executions'
type MermaidThemeName = 'light' | 'dark'

const mermaidThemes = {
  light: {
    canvasBackground: '#FFFFFF',
    foreground: '#111827',
    defaultEdge: '#64748B',
    edgeLabelText: '#111827',
    edgeLabelBackground: '#FFFFFF',
    nodes: {
      moduleNode: { fill: '#EDE9FE', stroke: '#6D28D9', text: '#2E1065' },
      provider: { fill: '#DCFCE7', stroke: '#15803D', text: '#14532D' },
      controller: { fill: '#DBEAFE', stroke: '#1D4ED8', text: '#1E3A8A' },
      execution: { fill: '#CFFAFE', stroke: '#0E7490', text: '#164E63' },
      route: { fill: '#FEF3C7', stroke: '#B45309', text: '#78350F' },
      middleware: { fill: '#F3E8FF', stroke: '#7E22CE', text: '#581C87' },
      handler: { fill: '#FFEDD5', stroke: '#C2410C', text: '#7C2D12' },
      runtimeCapability: {
        fill: '#F3F4F6',
        stroke: '#4B5563',
        text: '#111827',
      },
    },
    moduleSubgraph: { fill: '#F8FAFC', stroke: '#6D28D9', text: '#111827' },
    endpointSubgraph: { fill: '#FFFBEB', stroke: '#B45309', text: '#111827' },
  },
  dark: {
    canvasBackground: '#020617',
    foreground: '#F8FAFC',
    defaultEdge: '#94A3B8',
    edgeLabelText: '#F8FAFC',
    edgeLabelBackground: '#111827',
    nodes: {
      moduleNode: { fill: '#312E81', stroke: '#818CF8', text: '#FFFFFF' },
      provider: { fill: '#14532D', stroke: '#4ADE80', text: '#FFFFFF' },
      controller: { fill: '#1E3A8A', stroke: '#60A5FA', text: '#FFFFFF' },
      execution: { fill: '#164E63', stroke: '#22D3EE', text: '#FFFFFF' },
      route: { fill: '#78350F', stroke: '#FBBF24', text: '#FFFFFF' },
      middleware: { fill: '#581C87', stroke: '#C084FC', text: '#FFFFFF' },
      handler: { fill: '#7C2D12', stroke: '#FB923C', text: '#FFFFFF' },
      runtimeCapability: {
        fill: '#374151',
        stroke: '#9CA3AF',
        text: '#FFFFFF',
      },
    },
    moduleSubgraph: { fill: '#0F172A', stroke: '#818CF8', text: '#FFFFFF' },
    endpointSubgraph: { fill: '#1C1917', stroke: '#F59E0B', text: '#FFFFFF' },
  },
} as const

function isMermaidThemeName(value: string): value is MermaidThemeName {
  return value === 'light' || value === 'dark'
}

type GraphViewNodeKind =
  | 'module'
  | 'provider'
  | 'execution'
  | 'entrypoint'
  | 'middleware'
  | 'handler'
  | 'runtime-capability'

interface GraphViewNodeBase {
  readonly label: string
  readonly module?: ModuleId | 'application'
  readonly executionKind?: string
  readonly capabilities?: readonly string[]
  readonly extension?: GraphNodeIR['extension']
  readonly entrypointKind?:
    | 'http-route'
    | 'message-port-method'
    | 'websocket-route'
  readonly attributes?: Readonly<Record<string, JsonValue>>
  readonly source?: GraphNodeIR['source']
}

type EntrypointNodeId = string & { readonly '~loutre.cli-node': 'entrypoint' }
type MiddlewareStepNodeId = string & {
  readonly '~loutre.cli-node': 'middleware'
}
type HandlerNodeId = string & { readonly '~loutre.cli-node': 'handler' }
type GraphViewNodeId =
  | ModelNodeId
  | EntrypointNodeId
  | MiddlewareStepNodeId
  | HandlerNodeId
type ViewId<Kind extends GraphViewNodeKind> = Kind extends 'entrypoint'
  ? EntrypointNodeId
  : Kind extends 'middleware'
    ? MiddlewareStepNodeId
    : Kind extends 'handler'
      ? HandlerNodeId
      : Kind extends 'runtime-capability'
        ? ModelNodeId
        : Extract<GraphNodeIR, { kind: Kind }>['id']
type GraphViewNode = {
  [Kind in GraphViewNodeKind]: GraphViewNodeBase & {
    readonly kind: Kind
    readonly id: ViewId<Kind>
  }
}[GraphViewNodeKind]

interface GraphViewEdge {
  readonly from: GraphViewNodeId
  readonly to: GraphViewNodeId
  readonly kind: GraphEdgeIR['kind'] | 'handles' | 'flows-to'
  readonly label?: string
}

interface GraphView {
  readonly nodes: readonly GraphViewNode[]
  readonly edges: readonly GraphViewEdge[]
}

export async function runCli(
  rawArgs: readonly string[],
  io: CliIO,
): Promise<number> {
  assertSupportedBunVersion()
  if (rawArgs[0] === 'graphql') {
    const { runGraphQLCli } = await import('./graphql-cli.js')
    return runGraphQLCli(rawArgs.slice(1), io)
  }
  const separator = rawArgs.indexOf('--')
  const args = separator < 0 ? rawArgs : rawArgs.slice(0, separator)
  const passthroughArgs = separator < 0 ? [] : rawArgs.slice(separator + 1)
  const [command, subject] = readPositionals(args)
  if (
    !command ||
    command === 'help' ||
    command === '--help' ||
    command === '-h'
  ) {
    io.stdout(helpText())
    return 0
  }

  const entry = () => {
    const requested = readOption(args, '--entry')
    if (!requested) {
      io.stderr(
        `${command} requires --entry <entry>. Filesystem discovery is not supported.`,
      )
      return undefined
    }
    return resolve(io.cwd, requested)
  }

  switch (command) {
    case 'check': {
      const target = entry()
      if (!target) return 2
      const graph = await loadApplicationGraph(target, { projectRoot: io.cwd })
      if (graph.diagnostics.length > 0) writeDiagnostics(graph, io)
      let typeErrorCount = 0
      if (!args.includes('--no-types')) {
        const tsconfig = readOption(args, '--tsconfig')
        const typeResult = await collectTypeDiagnostics({
          cwd: io.cwd,
          entry: target,
          ...(tsconfig ? { tsconfigPath: tsconfig } : {}),
        })
        if (typeResult.status === 'checked') {
          for (const diagnostic of typeResult.diagnostics) {
            io.stderr(formatTypeDiagnostic(diagnostic))
            if (diagnostic.category === 'error') typeErrorCount += 1
          }
        } else if (tsconfig) {
          // --tsconfig を明示したのに型診断できない場合だけ知らせる。
          // 既定では従来動作へ静かに倒す（tsconfig の無いプロジェクトを騒がせない）。
          io.stderr(`Type diagnostics skipped: ${typeResult.reason}`)
        }
      }
      if (!hasErrorDiagnostics(graph.diagnostics) && typeErrorCount === 0) {
        io.stdout('Loutre Application Model is valid.')
        return 0
      }
      return 1
    }

    case 'doctor': {
      if (subject) {
        io.stderr(`Unexpected argument: ${subject}`)
        return 2
      }
      const runtimeOption = readOption(args, '--runtime')
      const runtimeName = runtimeOption ?? detectRuntimeEngine()
      const runtime = runtimes[runtimeName]
      if (!runtime) {
        io.stderr(
          runtimeOption
            ? `doctor --runtime must be one of: ${runtimeNames.join(', ')}.`
            : 'Could not detect the current runtime. Use --runtime <runtime>.',
        )
        return 2
      }
      const target = entry()
      if (!target) return 2
      const graph = await loadApplicationGraph(target, { projectRoot: io.cwd })
      const required = requiredCapabilities(graph)
      const check = checkRuntimeSupport(required, runtime)
      io.stdout(`Runtime: ${runtime.runtime}`)
      io.stdout(`Required: ${check.required.join(', ') || '(none)'}`)
      io.stdout(`Missing: ${check.missing.join(', ') || '(none)'}`)
      renderApplicationSummary(graph, io.stdout)
      renderCapabilityReasons(graph, check.missing, io.stdout)
      if (graph.diagnostics.length > 0) writeDiagnostics(graph, io)
      return check.ok && !hasErrorDiagnostics(graph.diagnostics) ? 0 : 1
    }

    case 'graph': {
      if (!isGraphSubject(subject)) {
        io.stderr(
          'graph requires one of: all, modules, di, executions, http, runtime.',
        )
        io.stderr(
          'Usage: loutre graph <subject> --entry <entry> [--format text|json|mermaid] [--theme light|dark]',
        )
        return 2
      }
      const target = entry()
      if (!target) return 2
      const graph = await loadApplicationGraph(target, {
        projectRoot: io.cwd,
        sourceLocations: true,
      })
      const format = readOption(args, '--format') ?? 'text'
      if (!['text', 'json', 'mermaid'].includes(format)) {
        io.stderr('graph --format must be one of: text, json, mermaid.')
        return 2
      }
      const themeOption = readOption(args, '--theme')
      let mermaidTheme: MermaidThemeName = 'light'
      if (themeOption !== undefined) {
        if (!isMermaidThemeName(themeOption)) {
          io.stderr('graph --theme must be one of: light, dark.')
          return 2
        }
        if (format !== 'mermaid') {
          io.stderr('graph --theme is only supported with --format mermaid.')
          return 2
        }
        mermaidTheme = themeOption
      }
      if (format === 'json') {
        io.stdout(`${JSON.stringify(graphData(graph, subject), null, 2)}\n`)
      } else if (format === 'mermaid') {
        io.stdout(renderMermaidGraph(graph, subject, mermaidTheme))
      } else {
        renderTextGraph(graph, subject, io.stdout)
      }
      if (graph.diagnostics.length > 0) writeDiagnostics(graph, io)
      return hasErrorDiagnostics(graph.diagnostics) ? 1 : 0
    }

    case 'dev': {
      if (subject) {
        io.stderr(`Unexpected argument: ${subject}`)
        return 2
      }
      const target = entry()
      if (!target) return 2
      if (passthroughArgs.length === 0) {
        io.stderr(
          'dev requires an Application command after --, for example: loutre dev --entry src/app.ts -- npm run dev',
        )
        return 2
      }
      const port = parseDevPort(readOption(args, '--port'))
      if (port === undefined) {
        io.stderr('dev --port must be an integer from 0 to 65535.')
        return 2
      }
      const requestedOrigins = readOptions(args, '--origin')
      const origins = [
        ...new Set([...DEFAULT_DEVTOOLS_ORIGINS, ...requestedOrigins]),
      ]
      const ignore = readOptions(args, '--ignore')
      for (const origin of origins) {
        if (!isOrigin(origin)) {
          io.stderr(`dev --origin must be a URL origin: ${origin}`)
          return 2
        }
      }

      const definition = await loadApplicationDefinition(target, {
        projectRoot: io.cwd,
      })
      let applicationModelValid = !hasErrorDiagnostics(
        definition.model.diagnostics,
      )
      const devtoolsOptions = devtoolsOptionsOf(definition.model)
      if (!devtoolsOptions || devtoolsOptions.enabled === false) {
        io.stderr(
          'loutre dev requires DevtoolsModule() in the Application imports.',
        )
        return 2
      }

      const runId = `run_${randomUUID()}`
      let supervisor:
        | ReturnType<typeof startDevApplicationSupervisor>
        | undefined
      const server = await startDevServer({
        projectRoot: io.cwd,
        entry: requestedEntry(args)!,
        port,
        origins,
        ignore,
        onSourceGraphReload: () => {
          if (applicationModelValid) supervisor?.restartIfStopped()
        },
        loadGraph: async () => {
          const loaded = await loadApplicationGraphWithFiles(target, {
            projectRoot: io.cwd,
            sourceLocations: true,
          })
          applicationModelValid = !hasErrorDiagnostics(loaded.graph.diagnostics)
          const view = buildGraphView(loaded.graph, 'all')
          return {
            snapshot: {
              schemaVersion: DEVTOOLS_PROTOCOL_VERSION,
              nodes: view.nodes,
              edges: view.edges,
              diagnostics: loaded.graph.diagnostics,
            },
            watchFiles: loaded.files,
          }
        },
      })

      io.stdout(`Loutre Dev: ${server.url}`)
      io.stdout(`Project: ${io.cwd}`)
      io.stdout(`Entry: ${requestedEntry(args)}`)
      io.stdout(`Control channel: ${server.clientEndpoint}`)
      io.stdout(`Application channel: ${server.applicationEndpoint}`)
      io.stdout('Devtools UI: https://loutrejs.come25136.id/devtools/')
      io.stdout(`Command: ${passthroughArgs.join(' ')}`)

      try {
        supervisor = startDevApplicationSupervisor({
          command: passthroughArgs as [string, ...string[]],
          cwd: io.cwd,
          environment: {
            LOUTRE_DEV_ENDPOINT: server.applicationEndpoint,
            LOUTRE_DEV_RUN_ID: runId,
          },
          startImmediately: applicationModelValid,
          onStopped: ({ code, signal }) => {
            const reason =
              code === null ? `signal ${signal ?? 'unknown'}` : `code ${code}`
            io.stderr(
              `Application exited with ${reason}. DevTools remains available; waiting for source changes.`,
            )
          },
        })
        return await supervisor.result
      } finally {
        await supervisor?.close()
        await server.close()
      }
    }

    case 'explain': {
      if (!subject) {
        io.stderr('explain requires a target.')
        return 2
      }
      const target = entry()
      if (!target) return 2
      const graph = await loadApplicationGraph(target, {
        projectRoot: io.cwd,
        sourceLocations: true,
      })
      if (!renderExplanation(graph, subject, io.stdout)) {
        io.stderr(`Target not found: ${subject}`)
        return 1
      }
      if (graph.diagnostics.length > 0) writeDiagnostics(graph, io)
      return hasErrorDiagnostics(graph.diagnostics) ? 1 : 0
    }

    case 'build': {
      if (subject) {
        io.stderr(`Unexpected argument: ${subject}. Use build --entry <entry>.`)
        return 2
      }
      const runtimeOption = readOption(args, '--runtime')
      const deploymentRuntime = runtimeOption
        ? parseDeploymentRuntime(runtimeOption)
        : undefined
      if (runtimeOption && !deploymentRuntime) {
        io.stderr(
          `build --runtime must be one of: ${deploymentRuntimes.join(', ')}.`,
        )
        return 2
      }
      const applicationEntry = entry()
      if (!applicationEntry) return 2
      const graph = await loadApplicationGraph(applicationEntry, {
        projectRoot: io.cwd,
      })
      if (hasErrorDiagnostics(graph.diagnostics)) {
        writeDiagnostics(graph, io)
        return 1
      }
      if (graph.diagnostics.length > 0) writeDiagnostics(graph, io)
      if (deploymentRuntime && !hasHostNamespace(graph, 'http')) {
        io.stderr(
          `Runtime ${deploymentRuntime} entry generation requires an HTTP-capable Application.`,
        )
        return 1
      }
      if (deploymentRuntime) {
        const compatibility = checkRuntimeSupport(
          requiredCapabilities(graph),
          runtimes[deploymentRuntime]!,
        )
        if (!compatibility.ok) {
          io.stderr(
            `Runtime ${deploymentRuntime} is missing: ${compatibility.missing.join(', ')}`,
          )
          renderCapabilityReasons(graph, compatibility.missing, io.stderr)
          return 1
        }
      }
      renderApplicationSummary(graph, io.stdout, deploymentRuntime)
      const outputDirectory = resolve(
        io.cwd,
        readOption(args, '--out-dir') ?? 'dist/loutre',
      )
      await mkdir(outputDirectory, { recursive: true })
      const applicationOutput = join(outputDirectory, 'application.mjs')
      await emitApplication(applicationEntry, applicationOutput, {
        projectRoot: io.cwd,
        sourceLocations: false,
      })
      io.stdout(`Wrote Application: ${applicationOutput}`)
      if (deploymentRuntime) {
        const deploymentOutput = join(outputDirectory, 'entry.mjs')
        await writeFile(
          deploymentOutput,
          renderDeploymentEntry(deploymentRuntime),
          'utf8',
        )
        io.stdout(`Wrote runtime entry: ${deploymentOutput}`)
      }
      return 0
    }

    default:
      io.stderr(`Unknown command: ${command}`)
      return 2
  }
}

function parseDeploymentRuntime(value: string): DeploymentRuntime | undefined {
  return deploymentRuntimes.find((runtime) => runtime === value)
}

function hasHostNamespace(
  graph: ApplicationModelGraphIR,
  namespace: string,
): boolean {
  return graph.executions.some(
    (execution) => execution.extension?.hostNamespace === namespace,
  )
}

function renderDeploymentEntry(runtime: DeploymentRuntime): string {
  return match(runtime)
    .with('aws-lambda', () =>
      [
        "import application from './application.mjs'",
        "import { awsLambdaRuntime } from '@loutrejs/loutre/runtime/aws-lambda'",
        '',
        'export const handler = awsLambdaRuntime.bind({ application })',
        '',
      ].join('\n'),
    )
    .with('cloudflare-workers', () =>
      [
        "import application from './application.mjs'",
        "import { cloudflareWorkersRuntime } from '@loutrejs/loutre/runtime/cloudflare-workers'",
        '',
        'export default cloudflareWorkersRuntime.bind({ application })',
        '',
      ].join('\n'),
    )
    .exhaustive()
}

function isGraphSubject(value: string | undefined): value is GraphSubject {
  return (
    value === 'all' ||
    value === 'modules' ||
    value === 'di' ||
    value === 'http' ||
    value === 'runtime' ||
    value === 'executions'
  )
}

function writeDiagnostics(graph: ApplicationModelGraphIR, io: CliIO): void {
  for (const diagnostic of graph.diagnostics) {
    io.stderr(`${diagnostic.code} ${diagnostic.path}\n${diagnostic.message}`)
  }
}

function graphData(
  graph: ApplicationModelGraphIR,
  subject: GraphSubject,
): unknown {
  return match(subject)
    .with('all', () => {
      const view = buildGraphView(graph, subject)
      return {
        nodes: view.nodes,
        edges: view.edges,
        diagnostics: graph.diagnostics,
      }
    })
    .with('modules', () => ({
      modules: graph.modules.map((module) => moduleData(graph, module)),
      diagnostics: graph.diagnostics,
    }))
    .with('di', () => ({
      nodes: graph.nodes,
      edges: graph.edges,
      diagnostics: graph.diagnostics,
    }))
    .with('http', () => ({
      executions: httpExecutions(graph),
      routes: httpRoutes(graph),
      diagnostics: graph.diagnostics,
    }))
    .with('runtime', () => ({
      capabilities: requiredCapabilities(graph),
      diagnostics: graph.diagnostics,
    }))
    .with('executions', () => ({
      executions: graph.executions,
      diagnostics: graph.diagnostics,
    }))
    .exhaustive()
}

function renderTextGraph(
  graph: ApplicationModelGraphIR,
  subject: GraphSubject,
  write: (value: string) => void,
): void {
  if (subject === 'all') {
    renderGraphViewText(buildGraphView(graph, subject), write)
    return
  }

  if (subject === 'modules') {
    for (const module of graph.modules) {
      const data = moduleData(graph, module)
      write(
        module.name === undefined ? module.id : `${module.name} [${module.id}]`,
      )
      if (module.source)
        write(`  source: ${formatSourceLocation(module.source)}`)
      const description = stringAttribute(module, 'description')
      if (description !== undefined) write(`  description: ${description}`)
      write(`  imports: ${data.imports.join(', ') || '(none)'}`)
      write(`  providers: ${data.providers.join(', ') || '(none)'}`)
      write(`  executions: ${data.executions.join(', ') || '(none)'}`)
    }
    return
  }

  if (subject === 'http') {
    const executions = new Map(
      httpExecutions(graph).map((execution) => [
        execution.name ?? execution.id,
        execution,
      ]),
    )
    for (const route of httpRoutes(graph)) {
      write(`${route.execution}.${route.name} [http]`)
      const execution = executions.get(route.execution)
      if (execution?.source) {
        write(`  controller source: ${formatSourceLocation(execution.source)}`)
      }
      if (route.source) {
        write(`  route source: ${formatSourceLocation(route.source)}`)
      }
      write(`  ${route.method} ${route.path}`)
      for (const middleware of route.middlewares) {
        if (middleware.source) {
          write(
            `  middleware ${middleware.name} source: ${formatSourceLocation(middleware.source)}`,
          )
        }
      }
      if (execution?.source) {
        write(`  handler source: ${formatSourceLocation(execution.source)}`)
      }
      write(
        `  flow: ${[...route.middlewares.map((middleware) => middleware.name), 'handler'].join(' -> ')}`,
      )
    }
    if (httpRoutes(graph).length === 0) write('(no HTTP executions)')
    return
  }

  if (subject === 'runtime') {
    for (const capability of requiredCapabilities(graph)) write(capability)
    if (requiredCapabilities(graph).length === 0) write('(none)')
    return
  }

  if (subject === 'executions') {
    for (const execution of graph.executions) {
      write(`${execution.executionKind}: ${execution.name ?? execution.id}`)
      if (execution.source) {
        write(`  source: ${formatSourceLocation(execution.source)}`)
      }
    }
    if (graph.executions.length === 0) write('(no executions)')
    return
  }

  renderDiText(graph, write)
}

function renderDiText(
  graph: ApplicationModelGraphIR,
  write: (value: string) => void,
): void {
  const relevant = graph.nodes.filter(
    (node) => node.kind === 'provider' || node.kind === 'execution',
  )
  const ids = new Set<ModelNodeId>(relevant.map((node) => node.id))
  const edges = graph.edges.filter(
    (edge) => edge.kind === 'injects' && ids.has(edge.from) && ids.has(edge.to),
  )
  const byId = new Map<ModelNodeId, GraphNodeIR>(
    relevant.map((node) => [node.id, node]),
  )
  const outgoing = groupEdges(edges)
  const incoming = new Set(edges.map((edge) => edge.to))
  const roots = relevant.filter(
    (node) =>
      !incoming.has(node.id) && (outgoing.get(node.id)?.length ?? 0) > 0,
  )
  const rendered = new Set<ModelNodeId>()

  const render = (
    id: ModelNodeId,
    prefix: string,
    lineage: readonly ModelNodeId[],
  ) => {
    for (const [index, edge] of (outgoing.get(id) ?? []).entries()) {
      const child = byId.get(edge.to)
      if (!child) continue
      const last = index === (outgoing.get(id)?.length ?? 0) - 1
      const cycle = lineage.includes(edge.to)
      rendered.add(child.id)
      write(
        `${prefix}${last ? '└──' : '├──'} ${textNodeLabel(child)}${cycle ? ' ↺ cycle' : ''}`,
      )
      if (!cycle) {
        render(edge.to, `${prefix}${last ? '    ' : '│   '}`, [
          ...lineage,
          edge.to,
        ])
      }
    }
  }

  for (const root of roots) {
    rendered.add(root.id)
    write(textNodeLabel(root))
    render(root.id, '', [root.id])
  }
  for (const node of relevant) {
    if (rendered.has(node.id)) continue
    rendered.add(node.id)
    write(textNodeLabel(node))
    render(node.id, '', [node.id])
  }
  if (relevant.length === 0) write('(no DI nodes)')
}

function renderMermaidGraph(
  graph: ApplicationModelGraphIR,
  subject: GraphSubject,
  themeName: MermaidThemeName,
): string {
  const theme = mermaidThemes[themeName]
  const lines = [
    `%%{init: ${JSON.stringify({
      theme: 'base',
      markdownAutoWrap: false,
      themeVariables: {
        background: theme.canvasBackground,
        primaryTextColor: theme.foreground,
        lineColor: theme.defaultEdge,
        edgeLabelBackground: theme.edgeLabelBackground,
      },
    })}}%%`,
    'flowchart LR',
  ]
  const view = buildGraphView(graph, subject)
  const ids = new Map(
    view.nodes.map((candidate, index) => [candidate.id, `n${index}`]),
  )
  const moduleNames = new Map(
    graph.modules.map((module) => [module.id, module.name ?? module.id]),
  )
  const moduleGroups = new Map<ModuleId, GraphViewNode[]>()

  for (const candidate of view.nodes) {
    const moduleId =
      candidate.kind === 'module' ? candidate.id : candidate.module
    if (!moduleId || moduleId === 'application' || !moduleNames.has(moduleId))
      continue
    if (
      candidate.kind === 'entrypoint' ||
      candidate.kind === 'middleware' ||
      candidate.kind === 'handler'
    ) {
      continue
    }
    const current = moduleGroups.get(moduleId) ?? []
    current.push(candidate)
    moduleGroups.set(moduleId, current)
  }

  const endpointGroups = groupHttpEndpointNodes(view.nodes)
  const declared = new Set<GraphViewNodeId>()
  const declareNode = (candidate: GraphViewNode, indent: string) => {
    const id = ids.get(candidate.id)!
    lines.push(`${indent}${id}["${mermaidNodeLabel(candidate)}"]`)
    declared.add(candidate.id)
  }

  let subgraphIndex = 0
  const moduleSubgraphs: string[] = []
  const endpointSubgraphs: string[] = []

  for (const [moduleId, candidates] of moduleGroups) {
    const subgraphId = `sg${subgraphIndex++}`
    moduleSubgraphs.push(subgraphId)
    lines.push(
      `  subgraph ${subgraphId}["Module: ${mermaidText(moduleNames.get(moduleId)!)}"]`,
    )
    lines.push('    direction LR')
    for (const candidate of candidates) declareNode(candidate, '    ')
    lines.push('  end')
  }

  for (const group of endpointGroups.values()) {
    const subgraphId = `sg${subgraphIndex++}`
    endpointSubgraphs.push(subgraphId)
    lines.push(`  subgraph ${subgraphId}["API: ${mermaidText(group.label)}"]`)
    lines.push('    direction LR')
    for (const candidate of group.nodes) declareNode(candidate, '    ')
    lines.push('  end')
  }

  for (const candidate of view.nodes) {
    if (!declared.has(candidate.id)) declareNode(candidate, '  ')
  }

  const byId = new Map(view.nodes.map((candidate) => [candidate.id, candidate]))
  const edgeColors: string[] = []
  for (const relationship of view.edges) {
    const from = ids.get(relationship.from)
    const to = ids.get(relationship.to)
    if (!from || !to) continue
    const label = mermaidEdgeLabel(relationship, byId)
    lines.push(
      label === undefined
        ? `  ${from} --> ${to}`
        : `  ${from} -->|"${mermaidText(label)}"| ${to}`,
    )
    const source = byId.get(relationship.from)
    edgeColors.push(
      source ? mermaidNodeStrokeColor(source, themeName) : theme.defaultEdge,
    )
  }

  for (const [className, style] of Object.entries(theme.nodes)) {
    lines.push(
      `  classDef ${className} fill:${style.fill},stroke:${style.stroke},color:${style.text},stroke-width:2px,white-space:nowrap`,
    )
  }

  const classes = new Map<string, string[]>()
  for (const candidate of view.nodes) {
    const className = mermaidNodeClass(candidate)
    const current = classes.get(className) ?? []
    current.push(ids.get(candidate.id)!)
    classes.set(className, current)
  }
  for (const [className, nodeIds] of classes) {
    lines.push(`  class ${nodeIds.join(',')} ${className}`)
  }
  for (const [index, color] of edgeColors.entries()) {
    lines.push(
      `  linkStyle ${index} stroke:${color},color:${theme.edgeLabelText},stroke-width:2px`,
    )
  }
  for (const subgraphId of moduleSubgraphs) {
    lines.push(
      `  style ${subgraphId} fill:${theme.moduleSubgraph.fill},stroke:${theme.moduleSubgraph.stroke},color:${theme.moduleSubgraph.text},stroke-width:2px`,
    )
  }
  for (const subgraphId of endpointSubgraphs) {
    lines.push(
      `  style ${subgraphId} fill:${theme.endpointSubgraph.fill},stroke:${theme.endpointSubgraph.stroke},color:${theme.endpointSubgraph.text},stroke-width:2px`,
    )
  }

  return lines.join('\n')
}

interface MermaidEndpointGroup {
  readonly label: string
  readonly nodes: readonly GraphViewNode[]
}

function groupHttpEndpointNodes(
  candidates: readonly GraphViewNode[],
): ReadonlyMap<HttpProcedureName, MermaidEndpointGroup> {
  const routes = new Map<HttpProcedureName, GraphViewNode>()
  for (const candidate of candidates) {
    if (
      candidate.kind === 'entrypoint' &&
      candidate.entrypointKind === 'http-route'
    ) {
      const routeName = candidate.attributes?.name
      if (typeof routeName === 'string')
        routes.set(httpProcedureName(routeName), candidate)
    }
  }

  const grouped = new Map<HttpProcedureName, MermaidEndpointGroup>()
  for (const [routeName, route] of routes) {
    const nodes = [route]
    nodes.push(
      ...candidates.filter(
        (candidate) =>
          (candidate.kind === 'middleware' || candidate.kind === 'handler') &&
          candidate.attributes?.route === routeName,
      ),
    )
    grouped.set(routeName, { label: route.label, nodes })
  }
  return grouped
}

function renderExplanation(
  graph: ApplicationModelGraphIR,
  subject: string,
  write: (value: string) => void,
): boolean {
  const node = graph.nodes.find(
    (candidate) => candidate.name === subject || candidate.id === subject,
  )
  if (!node) return false

  write(nodeLabel(node))
  write(`kind: ${node.kind}`)
  if (node.module) write(`managed by: ${node.module}`)
  if (node.executionKind) write(`execution: ${node.executionKind}`)
  if (node.extension) write(`extension: ${node.extension.name}`)
  if (node.source) write(`source: ${formatSourceLocation(node.source)}`)
  for (const [key, value] of Object.entries(node.attributes ?? {})) {
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      write(`${key}: ${String(value)}`)
    }
  }
  const edges = graph.edges.filter((edge) => edge.from === node.id)
  write('dependencies:')
  const dependencies = edges.filter((edge) => edge.kind === 'injects')
  if (dependencies.length === 0) write('  (none)')
  for (const dependency of dependencies) {
    const target = graph.nodes.find(
      (candidate) => candidate.id === dependency.to,
    )
    if (target) write(`  ${nodeLabel(target)}`)
  }
  write('dependency graph:')
  renderDependencyTree(graph, node.id, write, '  ', new Set([node.id]))
  return true
}

function renderDependencyTree(
  graph: ApplicationModelGraphIR,
  nodeId: ModelNodeId,
  write: (value: string) => void,
  indent: string,
  lineage: ReadonlySet<ModelNodeId>,
): void {
  const edges = graph.edges.filter(
    (edge) => edge.from === nodeId && edge.kind === 'injects',
  )
  if (edges.length === 0) {
    write(`${indent}(none)`)
    return
  }
  for (const edge of edges) {
    const dependency = graph.nodes.find((candidate) => candidate.id === edge.to)
    if (!dependency) continue
    const cycle = lineage.has(dependency.id)
    write(`${indent}${nodeLabel(dependency)}${cycle ? ' (cycle)' : ''}`)
    if (cycle) continue
    renderDependencyTree(
      graph,
      dependency.id,
      write,
      `${indent}  `,
      new Set([...lineage, dependency.id]),
    )
  }
}

function renderApplicationSummary(
  graph: ApplicationModelGraphIR,
  write: (value: string) => void,
  target?: string,
): void {
  write('Application:')
  if (target) write(`  Target: ${target}`)
  write(
    `  Graph: ${hasErrorDiagnostics(graph.diagnostics) ? 'invalid' : 'valid'}`,
  )
  write(`  Modules: ${graph.modules.length}`)
  write(`  Providers: ${graph.providers.length}`)
  write(`  Executions: ${graph.executions.length}`)
  write(`  Diagnostics: ${graph.diagnostics.length}`)
}

function renderCapabilityReasons(
  graph: ApplicationModelGraphIR,
  capabilities: readonly string[],
  write: (value: string) => void,
): void {
  if (capabilities.length === 0) return
  write('Capability reasons:')
  for (const capability of capabilities) {
    const requiredBy = graph.executions
      .filter((execution) =>
        execution.capabilities?.some((id) => id === capability),
      )
      .map((execution) => execution.name ?? execution.id)
    write(`  ${capability}: ${requiredBy.join(', ') || '(unknown)'}`)
  }
}

function moduleData(graph: ApplicationModelGraphIR, module: GraphNodeIR) {
  const owned = graph.edges.filter(
    (edge) => edge.from === module.id && edge.kind === 'owns',
  )
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  return {
    id: module.id,
    name: module.name,
    ...(module.source === undefined ? {} : { source: module.source }),
    description: stringAttribute(module, 'description'),
    imports: graph.edges
      .filter((edge) => edge.from === module.id && edge.kind === 'imports')
      .map((edge) => byId.get(edge.to)?.name ?? edge.to),
    providers: owned
      .map((edge) => byId.get(edge.to))
      .filter((node): node is GraphNodeIR => node?.kind === 'provider')
      .map(nodeLabel),
    executions: owned
      .map((edge) => byId.get(edge.to))
      .filter((node): node is GraphNodeIR => node?.kind === 'execution')
      .map(nodeLabel),
  }
}

interface HttpMiddlewareProjection {
  readonly name: string
  readonly capabilities: readonly string[]
  readonly source?: GraphNodeIR['source']
}

interface HttpRouteProjection {
  readonly execution: string
  readonly name: string
  readonly method: string
  readonly path: string
  readonly middlewares: readonly HttpMiddlewareProjection[]
  readonly responses?: JsonValue
  readonly source?: GraphNodeIR['source']
}

function httpExecutions(
  graph: ApplicationModelGraphIR,
): readonly GraphNodeIR[] {
  return graph.executions.filter(
    (execution) => execution.extension?.hostNamespace === 'http',
  )
}

function httpRoutes(graph: ApplicationModelGraphIR): HttpRouteProjection[] {
  return httpExecutions(graph).flatMap((execution) => {
    const metadata: unknown = execution.extension?.metadata
    if (!isRecord(metadata)) return []
    const routes: unknown = metadata.routes
    if (!Array.isArray(routes)) return []
    return routes.flatMap((route: unknown) => {
      if (!isRecord(route)) return []
      const name = typeof route.name === 'string' ? route.name : undefined
      const method = typeof route.method === 'string' ? route.method : undefined
      const path = typeof route.path === 'string' ? route.path : undefined
      if (!name || !method || !path) return []
      const middlewares = Array.isArray(route.middlewares)
        ? route.middlewares.flatMap(
            (middleware): HttpMiddlewareProjection[] => {
              if (!isRecord(middleware) || typeof middleware.name !== 'string')
                return []
              return [
                {
                  name: middleware.name,
                  capabilities: Array.isArray(middleware.capabilities)
                    ? middleware.capabilities.filter(
                        (capability): capability is string =>
                          typeof capability === 'string',
                      )
                    : [],
                  ...(sourceLocation(middleware.source) === undefined
                    ? {}
                    : { source: sourceLocation(middleware.source) }),
                },
              ]
            },
          )
        : []
      return [
        {
          execution: execution.name ?? execution.id,
          name,
          method,
          path,
          middlewares,
          ...(sourceLocation(route.source) === undefined
            ? {}
            : { source: sourceLocation(route.source) }),
          ...(route.responses === undefined
            ? {}
            : { responses: route.responses }),
        },
      ]
    })
  })
}

function renderGraphViewText(
  view: GraphView,
  write: (value: string) => void,
): void {
  for (const node of view.nodes) {
    write(`${node.kind}: ${node.label} [${node.id}]`)
    if (node.source) write(`  source: ${formatSourceLocation(node.source)}`)
  }
  if (view.nodes.length === 0) write('(no graph nodes)')
  write('edges:')
  if (view.edges.length === 0) write('  (none)')
  for (const edge of view.edges) {
    write(`  ${edge.from} --${edge.label ?? edge.kind}--> ${edge.to}`)
  }
}

function buildGraphView(
  graph: ApplicationModelGraphIR,
  subject: GraphSubject,
): GraphView {
  if (subject === 'http') return buildHttpGraphView(graph)

  const selected = selectApplicationNodes(graph, subject)
  const nodes = selected.map(projectGraphViewNode)
  const selectedIds = new Set(nodes.map((node) => node.id))
  const edges: GraphViewEdge[] = graph.edges
    .filter((edge) => selectedIds.has(edge.from) && selectedIds.has(edge.to))
    .map((edge) => ({ ...edge }))

  if (subject === 'all') {
    const entrypoints = projectEntrypoints(graph)
    nodes.push(...entrypoints.nodes)
    edges.push(...entrypoints.edges)
  }

  return { nodes, edges }
}

function buildHttpGraphView(graph: ApplicationModelGraphIR): GraphView {
  const executions = httpExecutions(graph).map(projectGraphViewNode)
  const entrypoints = projectHttpEntrypoints(graph)
  return {
    nodes: [...executions, ...entrypoints.nodes],
    edges: entrypoints.edges,
  }
}

function selectApplicationNodes(
  graph: ApplicationModelGraphIR,
  subject: Exclude<GraphSubject, 'http'>,
): GraphNodeIR[] {
  return match(subject)
    .with('all', () =>
      graph.nodes.filter(
        (node) =>
          node.kind === 'module' ||
          node.kind === 'provider' ||
          node.kind === 'execution' ||
          isRuntimeCapabilityNode(node),
      ),
    )
    .with('modules', () => [...graph.modules])
    .with('di', () =>
      graph.nodes.filter(
        (node) => node.kind === 'provider' || node.kind === 'execution',
      ),
    )
    .with('executions', () => [...graph.executions])
    .with('runtime', () => graph.nodes.filter(isRuntimeCapabilityNode))
    .exhaustive()
}

function projectGraphViewNode(node: GraphNodeIR): GraphViewNode {
  return {
    id: node.id,
    kind: isRuntimeCapabilityNode(node)
      ? 'runtime-capability'
      : (node.kind as GraphViewNodeKind),
    label: nodeLabel(node),
    ...(node.module === undefined ? {} : { module: node.module }),
    ...(node.executionKind === undefined
      ? {}
      : { executionKind: node.executionKind }),
    ...(node.capabilities === undefined
      ? {}
      : { capabilities: node.capabilities }),
    ...(node.extension === undefined ? {} : { extension: node.extension }),
    ...(node.attributes === undefined ? {} : { attributes: node.attributes }),
    ...(node.source === undefined ? {} : { source: node.source }),
  } as GraphViewNode
}

function isRuntimeCapabilityNode(node: GraphNodeIR): boolean {
  return (
    node.kind === 'framework' &&
    node.attributes?.frameworkKind === 'runtime-capability'
  )
}

function projectEntrypoints(graph: ApplicationModelGraphIR): GraphView {
  const http = projectHttpEntrypoints(graph)
  const messagePort = projectMessagePortEntrypoints(graph)
  const websocket = projectWebSocketEntrypoints(graph)
  return {
    nodes: [...http.nodes, ...messagePort.nodes, ...websocket.nodes],
    edges: [...http.edges, ...messagePort.edges, ...websocket.edges],
  }
}

function projectHttpEntrypoints(graph: ApplicationModelGraphIR): GraphView {
  const nodes: GraphViewNode[] = []
  const edges: GraphViewEdge[] = []
  for (const execution of httpExecutions(graph)) {
    const metadata: unknown = execution.extension?.metadata
    if (!isRecord(metadata) || !Array.isArray(metadata.routes)) continue
    for (const route of metadata.routes) {
      if (!isRecord(route)) continue
      const name = typeof route.name === 'string' ? route.name : undefined
      const method = typeof route.method === 'string' ? route.method : undefined
      const path = typeof route.path === 'string' ? route.path : undefined
      if (!name || !method || !path) continue
      const routeId = entrypointId('http', execution.id, name)
      const routeSource = sourceLocation(route.source)
      nodes.push({
        id: routeId,
        kind: 'entrypoint',
        entrypointKind: 'http-route',
        label: `${method} ${path}`,
        ...(execution.module === undefined ? {} : { module: execution.module }),
        ...(routeSource === undefined ? {} : { source: routeSource }),
        attributes: { name, method, path },
      })
      edges.push({
        from: execution.id,
        to: routeId,
        kind: 'handles',
        label: name,
      })

      let previousId: EntrypointNodeId | MiddlewareStepNodeId = routeId
      const middlewares = Array.isArray(route.middlewares)
        ? route.middlewares
        : []
      for (const [index, middleware] of middlewares.entries()) {
        if (!isRecord(middleware) || typeof middleware.name !== 'string')
          continue
        const middlewareId = httpMiddlewareStepId(execution.id, name, index)
        const capabilities = Array.isArray(middleware.capabilities)
          ? middleware.capabilities.filter(
              (capability): capability is string =>
                typeof capability === 'string',
            )
          : []
        const middlewareSource = sourceLocation(middleware.source)
        nodes.push({
          id: middlewareId,
          kind: 'middleware',
          label: middleware.name,
          ...(execution.module === undefined
            ? {}
            : { module: execution.module }),
          ...(capabilities.length === 0 ? {} : { capabilities }),
          ...(middlewareSource === undefined
            ? {}
            : { source: middlewareSource }),
          attributes: { route: name, index },
        })
        edges.push({ from: previousId, to: middlewareId, kind: 'flows-to' })
        for (const capability of capabilities) {
          const target = graph.nodes.find(
            (node) =>
              node.kind === 'framework' &&
              node.name === capability &&
              node.attributes?.frameworkKind === 'runtime-capability',
          )
          if (target)
            edges.push({ from: middlewareId, to: target.id, kind: 'requires' })
        }
        previousId = middlewareId
      }

      const handlerId = httpHandlerId(execution.id, name)
      nodes.push({
        id: handlerId,
        kind: 'handler',
        label: `${execution.name ?? execution.id}.${name}`,
        ...(execution.module === undefined ? {} : { module: execution.module }),
        ...(execution.source === undefined ? {} : { source: execution.source }),
        attributes: { route: name },
      })
      edges.push({ from: previousId, to: handlerId, kind: 'flows-to' })
    }
  }
  return { nodes, edges }
}

function projectMessagePortEntrypoints(
  graph: ApplicationModelGraphIR,
): GraphView {
  const nodes: GraphViewNode[] = []
  const edges: GraphViewEdge[] = []
  for (const execution of graph.executions) {
    if (execution.extension?.hostNamespace !== 'messagePort') continue
    const metadata: unknown = execution.extension.metadata
    if (!isRecord(metadata) || !Array.isArray(metadata.methods)) continue
    for (const method of metadata.methods) {
      if (typeof method !== 'string') continue
      const id = entrypointId('message-port', execution.id, method)
      nodes.push({
        id,
        kind: 'entrypoint',
        entrypointKind: 'message-port-method',
        label: `MessagePort ${method}`,
        ...(execution.module === undefined ? {} : { module: execution.module }),
        attributes: { method },
      })
      edges.push({
        from: execution.id,
        to: id,
        kind: 'handles',
        label: method,
      })
    }
  }
  return { nodes, edges }
}

function projectWebSocketEntrypoints(
  graph: ApplicationModelGraphIR,
): GraphView {
  const nodes: GraphViewNode[] = []
  const edges: GraphViewEdge[] = []
  for (const execution of graph.executions) {
    if (execution.extension?.hostNamespace !== 'websocket') continue
    const metadata: unknown = execution.extension.metadata
    if (!isRecord(metadata) || !Array.isArray(metadata.routes)) continue
    for (const route of metadata.routes) {
      if (!isRecord(route)) continue
      const name = typeof route.name === 'string' ? route.name : undefined
      const path = typeof route.path === 'string' ? route.path : undefined
      if (!name || !path) continue
      const id = entrypointId('websocket', execution.id, name)
      nodes.push({
        id,
        kind: 'entrypoint',
        entrypointKind: 'websocket-route',
        label: `WebSocket ${path}`,
        ...(execution.module === undefined ? {} : { module: execution.module }),
        attributes: { name, path },
      })
      edges.push({
        from: execution.id,
        to: id,
        kind: 'handles',
        label: name,
      })
    }
  }
  return { nodes, edges }
}

function entrypointId(
  namespace: string,
  executionId: string,
  localId: string,
): EntrypointNodeId {
  return `entrypoint:${namespace}:${encodeURIComponent(executionId)}:${encodeURIComponent(localId)}` as EntrypointNodeId
}

function httpMiddlewareStepId(
  executionId: string,
  routeName: string,
  index: number,
): MiddlewareStepNodeId {
  return `middleware:http:${encodeURIComponent(executionId)}:${encodeURIComponent(routeName)}:${index}` as MiddlewareStepNodeId
}

function httpHandlerId(executionId: string, routeName: string): HandlerNodeId {
  return `handler:http:${encodeURIComponent(executionId)}:${encodeURIComponent(routeName)}` as HandlerNodeId
}

function mermaidNodeLabel(node: GraphViewNode): string {
  const role = match(node)
    .with({ kind: 'module' }, () => 'Module')
    .with({ kind: 'provider' }, () => 'Provider')
    .with({ kind: 'execution' }, (candidate) =>
      candidate.extension?.hostNamespace === 'http'
        ? 'HTTP Controller'
        : 'Execution',
    )
    .with({ kind: 'entrypoint' }, () => 'Route')
    .with({ kind: 'middleware' }, () => 'Middleware')
    .with({ kind: 'handler' }, () => 'Handler')
    .with({ kind: 'runtime-capability' }, () => 'Runtime Capability')
    .exhaustive()
  const label = mermaidText(`${role}: ${node.label}`)
  if (node.source === undefined) return label
  const source = mermaidText(formatMermaidSourceLocation(node.source))
  return `\`**${label}**<br/>*↳ ${source}*\``
}

type MermaidNodeClass =
  | 'moduleNode'
  | 'provider'
  | 'controller'
  | 'execution'
  | 'route'
  | 'middleware'
  | 'handler'
  | 'runtimeCapability'

function mermaidNodeClass(node: GraphViewNode): MermaidNodeClass {
  return match(node)
    .with({ kind: 'module' }, () => 'moduleNode' as const)
    .with({ kind: 'provider' }, () => 'provider' as const)
    .with({ kind: 'execution' }, (candidate) =>
      candidate.extension?.hostNamespace === 'http'
        ? 'controller'
        : 'execution',
    )
    .with({ kind: 'entrypoint' }, () => 'route' as const)
    .with({ kind: 'middleware' }, () => 'middleware' as const)
    .with({ kind: 'handler' }, () => 'handler' as const)
    .with({ kind: 'runtime-capability' }, () => 'runtimeCapability' as const)
    .exhaustive()
}

function mermaidNodeStrokeColor(
  node: GraphViewNode,
  themeName: MermaidThemeName,
): string {
  return mermaidThemes[themeName].nodes[mermaidNodeClass(node)].stroke
}

function mermaidEdgeLabel(
  edge: GraphViewEdge,
  byId: ReadonlyMap<GraphViewNodeId, GraphViewNode>,
): string | undefined {
  if (edge.kind === 'flows-to') return undefined
  if (edge.kind !== 'owns') return edge.label ?? edge.kind
  const target = byId.get(edge.to)
  if (!target) return edge.kind
  return match(target)
    .with({ kind: 'provider' }, () => 'provider')
    .with({ kind: 'execution' }, (candidate) =>
      candidate.extension?.hostNamespace === 'http'
        ? 'controller'
        : 'execution',
    )
    .otherwise(() => edge.kind)
}

function groupEdges(
  edges: readonly GraphEdgeIR[],
): Map<ModelNodeId, GraphEdgeIR[]> {
  const grouped = new Map<ModelNodeId, GraphEdgeIR[]>()
  for (const edge of edges) {
    const current = grouped.get(edge.from) ?? []
    current.push(edge)
    grouped.set(edge.from, current)
  }
  return grouped
}

function nodeLabel(node: GraphNodeIR): string {
  return node.name ?? node.id
}

function textNodeLabel(node: GraphNodeIR): string {
  const label = nodeLabel(node)
  return node.source === undefined
    ? label
    : `${label} [source: ${formatSourceLocation(node.source)}]`
}

function stringAttribute(node: GraphNodeIR, name: string): string | undefined {
  const value = node.attributes?.[name]
  return typeof value === 'string' ? value : undefined
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sourceLocation(value: unknown): GraphNodeIR['source'] | undefined {
  if (!isRecord(value) || typeof value.file !== 'string') return undefined
  const line =
    typeof value.line === 'number' ? sourceLine(value.line) : undefined
  const column =
    typeof value.column === 'number' ? sourceColumn(value.column) : undefined
  return {
    file: sourceFileReference(value.file),
    ...(line === undefined ? {} : { line }),
    ...(column === undefined ? {} : { column }),
  }
}

function formatSourceLocation(
  source: NonNullable<GraphNodeIR['source']>,
): string {
  if (source.line === undefined) return source.file
  if (source.column === undefined) return `${source.file}:${source.line}`
  return `${source.file}:${source.line}:${source.column}`
}

function formatMermaidSourceLocation(
  source: NonNullable<GraphNodeIR['source']>,
): string {
  const path = source.file.replaceAll('\\', '/')
  const segments = path.split('/')
  const compactPath =
    segments.length <= 3 ? path : `…/${segments.slice(-3).join('/')}`
  return source.line === undefined
    ? compactPath
    : `${compactPath}:${source.line}`
}

function requiredCapabilities(graph: ApplicationModelGraphIR): CapabilityId[] {
  return [
    ...new Set(
      graph.executions.flatMap((execution) => execution.capabilities ?? []),
    ),
  ]
}

function mermaidText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('`', '#96;')
    .replaceAll('\n', '<br/>')
}

const valueOptions = new Set([
  '--entry',
  '--format',
  '--theme',
  '--runtime',
  '--out-dir',
  '--port',
  '--origin',
  '--ignore',
  '--tsconfig',
])

function readPositionals(args: readonly string[]): string[] {
  const positionals: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!
    if (valueOptions.has(argument)) {
      index += 1
      continue
    }
    positionals.push(argument)
  }
  return positionals
}

function readOption(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

function readOptions(args: readonly string[], name: string): string[] {
  return args.flatMap((argument, index) =>
    argument === name && args[index + 1] !== undefined
      ? [args[index + 1]!]
      : [],
  )
}

function requestedEntry(args: readonly string[]): string | undefined {
  return readOption(args, '--entry')
}

function parseDevPort(value: string | undefined): number | undefined {
  if (value === undefined) return DEFAULT_DEVTOOLS_PORT
  if (!/^\d+$/.test(value)) return undefined
  const port = Number(value)
  return port >= 0 && port <= 65_535 ? port : undefined
}

function isOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.origin === value &&
      (url.protocol === 'http:' || url.protocol === 'https:')
    )
  } catch {
    return false
  }
}

function helpText(): string {
  return [
    'Loutre CLI',
    '  loutre graphql generate|validate|diff --help',
    '  loutre check --entry <entry> [--tsconfig <path>] [--no-types]',
    '  loutre doctor [--runtime node|bun|cloudflare-workers|electron|aws-lambda] --entry <entry>',
    '  loutre graph all|modules|di|executions|http|runtime --entry <entry> [--format text|json|mermaid] [--theme light|dark]',
    '  loutre dev --entry <entry> [--port 25136] [--origin <origin>] [--ignore <path>] -- <application command>',
    '  loutre explain <target> --entry <entry>',
    '  loutre build --entry <entry> [--runtime aws-lambda|cloudflare-workers] [--out-dir <directory>]',
    '',
    'The dev command supervises your Host command and connects an opt-in DevtoolsModule to the local DevTools session.',
  ].join('\n')
}
