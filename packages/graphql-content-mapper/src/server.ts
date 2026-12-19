import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import type { GraphQLSchema } from 'graphql'
import { buildSchemaFromSources, transformGraphQL } from './transform.js'

interface ProjectState {
  readonly schema: GraphQLSchema | undefined
  readonly scalars: Readonly<Record<string, string>> | undefined
  readonly optionDiagnostics: readonly {
    readonly path: readonly (string | number)[]
    readonly messageText: string
    readonly code: number
  }[]
}

const projects = new Map<string, ProjectState>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown): string[] | undefined {
  if (typeof value === 'string') return [value]
  if (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === 'string')
  ) {
    return value
  }
  return undefined
}

function openProject(params: Record<string, unknown>): Record<string, unknown> {
  const projectHandle = String(params['projectHandle'] ?? '')
  const configFileName = String(params['configFileName'] ?? '')
  const options = isRecord(params['options']) ? params['options'] : {}
  const optionDiagnostics: ProjectState['optionDiagnostics'][number][] = []
  const schemaPaths = stringArray(options['schema'])
  if (options['schema'] !== undefined && !schemaPaths) {
    optionDiagnostics.push({
      path: ['schema'],
      messageText: 'schema は SDL ファイルパスかその配列で指定してください。',
      code: 2001,
    })
  }
  const scalarsValue = options['scalars']
  const scalars =
    isRecord(scalarsValue) &&
    Object.values(scalarsValue).every((value) => typeof value === 'string')
      ? Object.fromEntries(
          Object.entries(scalarsValue).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      : undefined
  if (scalarsValue !== undefined && !scalars) {
    optionDiagnostics.push({
      path: ['scalars'],
      messageText:
        'scalars は scalar 名から TypeScript 型への対応表で指定してください。',
      code: 2002,
    })
  }

  const baseDirectory = configFileName ? dirname(configFileName) : process.cwd()
  const watchedFiles: string[] = []
  let schema: GraphQLSchema | undefined
  const hash = createHash('sha256')
  hash.update(JSON.stringify(options))
  if (schemaPaths) {
    const sources = schemaPaths.map((path) => {
      const absolute = isAbsolute(path) ? path : resolve(baseDirectory, path)
      watchedFiles.push(absolute)
      const content = readFileSync(absolute, 'utf8')
      hash.update(absolute)
      hash.update(content)
      return { fileName: absolute, content }
    })
    schema = buildSchemaFromSources(sources)
  }
  projects.set(projectHandle, { schema, scalars, optionDiagnostics })
  return {
    configIdentity: hash.digest('hex'),
    watchedFiles,
    ...(optionDiagnostics.length > 0 ? { optionDiagnostics } : {}),
  }
}

function handle(method: string, params: unknown): unknown {
  const record = isRecord(params) ? params : {}
  switch (method) {
    case 'initialize':
      return { positionEncoding: 'utf-16', diagnosticSource: 'loutre-graphql' }
    case 'openProject':
      return openProject(record)
    case 'closeProject':
      projects.delete(String(record['projectHandle'] ?? ''))
      return null
    case 'transform': {
      const project = projects.get(String(record['projectHandle'] ?? ''))
      const output = transformGraphQL(
        String(record['fileName'] ?? ''),
        String(record['content'] ?? ''),
        { schema: project?.schema, scalars: project?.scalars },
      )
      return {
        text: output.text,
        extension: output.extension,
        mappings: output.mappings,
        ...(output.diagnostics.length > 0
          ? { diagnostics: output.diagnostics }
          : {}),
      }
    }
    default:
      throw new Error(`未対応の content mapper メソッドです: ${method}`)
  }
}

function send(payload: unknown): void {
  const body = JSON.stringify(payload)
  process.stdout.write(
    `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`,
  )
}

let buffer = Buffer.alloc(0)
process.stdin.on('data', (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const headerEnd = buffer.indexOf('\r\n\r\n')
    if (headerEnd < 0) return
    const header = buffer.subarray(0, headerEnd).toString('utf8')
    const match = /Content-Length:\s*(\d+)/i.exec(header)
    if (!match) {
      buffer = buffer.subarray(headerEnd + 4)
      continue
    }
    const length = Number(match[1])
    const bodyStart = headerEnd + 4
    if (buffer.length < bodyStart + length) return
    const body = buffer.subarray(bodyStart, bodyStart + length).toString('utf8')
    buffer = buffer.subarray(bodyStart + length)
    let id: unknown
    try {
      const message: unknown = JSON.parse(body)
      if (!isRecord(message)) continue
      id = message['id']
      const result = handle(String(message['method'] ?? ''), message['params'])
      if (id !== undefined) send({ jsonrpc: '2.0', id, result })
    } catch (error) {
      if (id !== undefined) {
        send({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        })
      }
    }
  }
})
