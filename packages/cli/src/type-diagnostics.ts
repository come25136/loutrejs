import { detectRuntimeEngine } from '@loutrejs/loutre/runtime'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

export interface TypeDiagnostic {
  readonly code: number
  readonly category: 'error' | 'warning' | 'suggestion' | 'message'
  readonly message: string
  readonly fileName?: string
  readonly line?: number
  readonly character?: number
  readonly source?: string
}

export type TypeDiagnosticsResult =
  | {
      readonly status: 'checked'
      readonly diagnostics: readonly TypeDiagnostic[]
      readonly tsconfigPath: string
    }
  | { readonly status: 'unavailable'; readonly reason: string }

interface TsDiagnostic {
  readonly fileName?: string
  readonly startPosition?: { readonly line: number; readonly character: number }
  readonly code: number
  readonly category: number
  readonly source?: string
  readonly text: string
}

interface TsProgram {
  getSemanticDiagnostics(): readonly TsDiagnostic[]
  getSyntacticDiagnostics(): readonly TsDiagnostic[]
  getProgramDiagnostics(): readonly TsDiagnostic[]
}

interface TsSnapshot {
  getProjects(): readonly { readonly program: TsProgram }[]
  [Symbol.dispose](): void
}

interface TsApi {
  parseConfigFile(file: string): {
    readonly options: Record<string, unknown>
    readonly errors: readonly TsDiagnostic[]
  }
  createSnapshot(params: {
    readonly createPrograms: readonly {
      readonly rootFiles: readonly string[]
      readonly compilerOptions: Record<string, unknown>
    }[]
  }): TsSnapshot
  [Symbol.dispose](): void
}

interface TsApiModule {
  readonly API: new (options: {
    readonly cwd: string
    readonly runExternalCode: boolean
  }) => TsApi
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isTsApiModule(value: unknown): value is TsApiModule {
  return isRecord(value) && typeof value['API'] === 'function'
}

function findTsconfig(
  startDirectory: string,
  boundary: string,
): string | undefined {
  let directory = resolve(startDirectory)
  const boundaryDirectory = resolve(boundary)
  for (;;) {
    const candidate = resolve(directory, 'tsconfig.json')
    if (existsSync(candidate)) return candidate
    if (directory === boundaryDirectory) return undefined
    const parent = dirname(directory)
    if (parent === directory) return undefined
    // プロジェクト境界の外へは遡らない。親リポジトリの設定を誤って使うため。
    const relation = relative(boundaryDirectory, parent)
    if (relation.startsWith(`..${sep}`) || relation === '..') return undefined
    directory = parent
  }
}

function resolveTypeScriptSync(
  cwd: string,
  entryDirectory: string,
): string | undefined {
  for (const base of [cwd, entryDirectory]) {
    try {
      const requireFrom = createRequire(resolve(base, 'package.json'))
      return requireFrom.resolve('typescript/sync')
    } catch {
      // 次の候補を探す。見つからなければ型診断なしで従来動作へ倒す。
    }
  }
  return undefined
}

const categories = ['warning', 'error', 'suggestion', 'message'] as const

function toTypeDiagnostic(diagnostic: TsDiagnostic): TypeDiagnostic {
  return {
    code: diagnostic.code,
    category: categories[diagnostic.category] ?? 'error',
    message: diagnostic.text,
    ...(diagnostic.fileName ? { fileName: diagnostic.fileName } : {}),
    ...(diagnostic.startPosition
      ? {
          line: diagnostic.startPosition.line + 1,
          character: diagnostic.startPosition.character + 1,
        }
      : {}),
    ...(diagnostic.source ? { source: diagnostic.source } : {}),
  }
}

export interface CollectTypeDiagnosticsOptions {
  readonly cwd: string
  readonly entry: string
  readonly tsconfigPath?: string
}

/**
 * プロジェクト側にインストールされた TypeScript 7.1 API で entry の型診断を取得する。
 * CLI へ typescript を同梱しないのは、エディタが使うワークスペース側の版と
 * 診断を一致させるため。取得できない場合は unavailable を返し、呼び出し側が従来動作へ倒す。
 */
export async function collectTypeDiagnostics(
  options: CollectTypeDiagnosticsOptions,
): Promise<TypeDiagnosticsResult> {
  // Bun では typescript/sync の API 生成が Node 内部 API（stdout._handle）に触れて
  // 例外になるうえ、生成途中の子プロセスが残って CLI が終了しなくなる。
  // catch で拾っても後始末できないため、Bun では最初から型診断を諦める。
  if (detectRuntimeEngine() === 'bun') {
    return {
      status: 'unavailable',
      reason: 'Bun では TypeScript API による型診断を利用できません。',
    }
  }
  const cwd = resolve(options.cwd)
  const entry = isAbsolute(options.entry)
    ? options.entry
    : resolve(cwd, options.entry)
  const tsconfigPath = options.tsconfigPath
    ? resolve(cwd, options.tsconfigPath)
    : findTsconfig(dirname(entry), cwd)
  if (!tsconfigPath || !existsSync(tsconfigPath)) {
    return { status: 'unavailable', reason: 'tsconfig.json が見つかりません。' }
  }
  const syncPath = resolveTypeScriptSync(cwd, dirname(entry))
  if (!syncPath) {
    return {
      status: 'unavailable',
      reason: 'プロジェクトに typescript がインストールされていません。',
    }
  }
  let moduleValue: unknown
  try {
    moduleValue = await import(pathToFileURL(syncPath).href)
  } catch (error) {
    return {
      status: 'unavailable',
      reason: `typescript/sync を読み込めません: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (!isTsApiModule(moduleValue)) {
    return {
      status: 'unavailable',
      reason:
        'typescript/sync に API がありません。TypeScript 7.1 以降が必要です。',
    }
  }
  // dependency-cruiser が using 宣言を解釈できないため、明示的な dispose で後始末する。
  // API 生成自体が失敗する環境でも check 全体を落とさず、型診断だけを諦める。
  let api: InstanceType<typeof moduleValue.API>
  try {
    api = new moduleValue.API({ cwd, runExternalCode: true })
  } catch (error) {
    return {
      status: 'unavailable',
      reason: `型診断の取得に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  try {
    const parsed = api.parseConfigFile(tsconfigPath)
    // composite のまま entry だけを root にすると TS6307 になるため、診断専用に emit 系を落とす。
    const compilerOptions: Record<string, unknown> = {
      ...parsed.options,
      composite: false,
      declaration: false,
      declarationMap: false,
      emitDeclarationOnly: false,
      incremental: false,
      noEmit: true,
    }
    delete compilerOptions['tsBuildInfoFile']
    const snapshot = api.createSnapshot({
      createPrograms: [{ rootFiles: [entry], compilerOptions }],
    })
    try {
      const diagnostics: TypeDiagnostic[] = parsed.errors.map(toTypeDiagnostic)
      for (const project of snapshot.getProjects()) {
        const program = project.program
        for (const diagnostic of [
          ...program.getSyntacticDiagnostics(),
          ...program.getSemanticDiagnostics(),
          ...program.getProgramDiagnostics(),
        ]) {
          if (
            diagnostic.fileName &&
            diagnostic.fileName.split(sep).includes('node_modules')
          ) {
            continue
          }
          diagnostics.push(toTypeDiagnostic(diagnostic))
        }
      }
      const seen = new Set<string>()
      const unique = diagnostics.filter((diagnostic) => {
        const key = [
          diagnostic.fileName ?? '',
          diagnostic.line ?? '',
          diagnostic.character ?? '',
          diagnostic.code,
          diagnostic.message,
        ].join(':')
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      return { status: 'checked', diagnostics: unique, tsconfigPath }
    } finally {
      snapshot[Symbol.dispose]()
    }
  } catch (error) {
    return {
      status: 'unavailable',
      reason: `型診断の取得に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
    }
  } finally {
    api[Symbol.dispose]()
  }
}

export function formatTypeDiagnostic(diagnostic: TypeDiagnostic): string {
  const location = diagnostic.fileName
    ? `${diagnostic.fileName}${diagnostic.line ? `:${diagnostic.line}:${diagnostic.character ?? 1}` : ''} - `
    : ''
  const source = diagnostic.source ?? 'TS'
  return `${location}${diagnostic.category} ${source}${diagnostic.code}: ${diagnostic.message}`
}
