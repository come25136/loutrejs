import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { collectTypeDiagnostics } from '../packages/cli/src/type-diagnostics.js'

const repository = resolve(import.meta.dirname, '..')

describe('loutre check の型診断', () => {
  it('プロジェクトのTypeScript APIで型エラーを取得する', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'loutre-type-diag-'))
    try {
      await mkdir(join(directory, 'node_modules'), { recursive: true })
      await symlink(
        join(repository, 'node_modules/typescript'),
        join(directory, 'node_modules/typescript'),
        'dir',
      )
      await writeFile(
        join(directory, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: { strict: true, noEmit: true },
          include: ['app.ts'],
        }),
      )
      await writeFile(
        join(directory, 'app.ts'),
        'const count: number = "not a number"\nexport { count }\n',
      )
      const result = await collectTypeDiagnostics({
        cwd: directory,
        entry: join(directory, 'app.ts'),
      })
      expect(result.status).toBe('checked')
      if (result.status === 'checked') {
        expect(
          result.diagnostics.some(
            (diagnostic) =>
              diagnostic.code === 2322 && diagnostic.category === 'error',
          ),
        ).toBe(true)
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 60_000)

  it('typescriptが無いプロジェクトではunavailableを返して従来動作へ倒す', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'loutre-type-diag-'))
    try {
      await writeFile(
        join(directory, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { strict: true } }),
      )
      await writeFile(join(directory, 'app.ts'), 'export {}\n')
      const result = await collectTypeDiagnostics({
        cwd: directory,
        entry: join(directory, 'app.ts'),
      })
      expect(result.status).toBe('unavailable')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
