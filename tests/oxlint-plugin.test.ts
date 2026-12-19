import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const repository = resolve(import.meta.dirname, '..')
const pluginPath = resolve(repository, 'packages/oxlint-plugin/src/index.ts')
const oxlintPath = resolve(repository, 'node_modules/oxlint/bin/oxlint')

interface LintResult {
  readonly status: number | null
  readonly output: string
}

async function lint(
  files: Readonly<Record<string, string>>,
  rules: Readonly<Record<string, unknown>>,
): Promise<LintResult> {
  const directory = await mkdtemp(join(tmpdir(), 'loutre-oxlint-plugin-'))
  try {
    await writeFile(
      join(directory, '.oxlintrc.json'),
      JSON.stringify({
        jsPlugins: [pluginPath],
        rules: { 'eslint/no-unused-vars': 'off', ...rules },
      }),
    )
    for (const [name, source] of Object.entries(files)) {
      await writeFile(join(directory, name), source)
    }
    const result = spawnSync(
      oxlintPath,
      ['--format', 'unix', ...Object.keys(files)],
      { cwd: directory, encoding: 'utf8', timeout: 30_000 },
    )
    return { status: result.status, output: `${result.stdout}${result.stderr}` }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

describe('oxlint plugin', () => {
  it('unknownへの型assertionを拒否し、通常のassertionは許可する', async () => {
    const result = await lint(
      {
        'bad.ts': 'export const value = input as unknown\n',
        'good.ts': 'export const value = input as string\n',
      },
      { 'loutre/no-unknown-assertion': 'error' },
    )
    expect(result.status).toBe(1)
    expect(result.output).toContain('bad.ts')
    expect(result.output).toContain('loutre(no-unknown-assertion)')
    expect(result.output).not.toContain('good.ts')
  })

  it('契約全体の束縛名を検査し、個別ルートは許可する', async () => {
    const result = await lint(
      {
        'bad.ts': [
          'const read = mcp.contract({})',
          'const api = http.contract({}) satisfies Contract',
          'mcp.implementation({ route: Api.routes.mcp })',
          '',
        ].join('\n'),
        'good.ts': [
          'const contract = http.contract({})',
          'const OrdersContract = mcp.contract({})',
          'const route = OrdersContract.routes.get',
          'const shape = geometry.contract()',
          '',
        ].join('\n'),
      },
      { 'loutre/contract-naming': 'error' },
    )
    expect(result.status).toBe(1)
    expect(result.output).toContain('read binds a whole contract')
    expect(result.output).toContain('api binds a whole contract')
    expect(result.output).toContain('Api binds a whole contract')
    expect(result.output).not.toContain('good.ts')
  })

  it('公開APIの別名importを拒否し、そのままのimportは許可する', async () => {
    const result = await lint(
      {
        'bad.ts': [
          "import { module as dm, env } from '@loutrejs/loutre'",
          "import { http as h } from '@loutrejs/loutre/http'",
          'export { dm, env, h }',
          '',
        ].join('\n'),
        'good.ts': [
          "import { module, env } from '@loutrejs/loutre'",
          "import { something as other } from 'other-package'",
          'export { module, env, other }',
          '',
        ].join('\n'),
      },
      { 'loutre/no-public-api-alias': 'error' },
    )
    expect(result.status).toBe(1)
    expect(result.output).toContain('currently aliased as dm')
    expect(result.output).toContain('currently aliased as h')
    expect(result.output).not.toContain('good.ts')
  })

  it('process.envの直接参照を拒否し、allowPatternsで許可できる', async () => {
    const result = await lint(
      {
        'app.ts': 'export const port = process.env.PORT\n',
        'app.config.ts': 'export const port = process.env.PORT\n',
      },
      {
        'loutre/no-process-env': [
          'error',
          { allowPatterns: ['\\.config\\.ts$'] },
        ],
      },
    )
    expect(result.status).toBe(1)
    expect(result.output).toContain('app.ts')
    expect(result.output).toContain('loutre(no-process-env)')
    expect(result.output).not.toContain('app.config.ts')
  })
})
