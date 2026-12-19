import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { transformGraphQL } from '../packages/graphql-content-mapper/src/transform.js'

const execFileAsync = promisify(execFile)
const repository = resolve(import.meta.dirname, '..')
const tsc = join(repository, 'node_modules/.bin/tsc')

async function runTsc(cwd: string): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      tsc,
      ['-p', 'tsconfig.json', '--runExternalCode'],
      { cwd },
    )
    return { code: 0, output: `${stdout}${stderr}` }
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string }
    return {
      code: failure.code ?? 1,
      output: `${failure.stdout ?? ''}${failure.stderr ?? ''}`,
    }
  }
}

describe('GraphQL Content Mapper', () => {
  it('operationから結果型と変数型を生成する', () => {
    const output = transformGraphQL(
      'get-user.graphql',
      'query GetUser($id: ID!) { user(id: $id) { id name } }',
      {
        schema: undefined,
      },
    )
    expect(output.diagnostics[0]?.code).toBe(1003)
  })

  it('tsc --runExternalCodeで型付きimportと存在しないフィールドのエラーを出す', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'loutre-mapper-'))
    try {
      // mapper 本体をフィクスチャから解決できるよう dist を用意する。
      await execFileAsync(
        tsc,
        [
          '--ignoreConfig',
          'packages/graphql-content-mapper/src/index.ts',
          'packages/graphql-content-mapper/src/server.ts',
          'packages/graphql-content-mapper/src/transform.ts',
          '--outDir',
          'packages/graphql-content-mapper/dist',
          '--rootDir',
          'packages/graphql-content-mapper/src',
          '--module',
          'NodeNext',
          '--moduleResolution',
          'NodeNext',
          '--target',
          'ES2024',
          '--strict',
          '--declaration',
          '--skipLibCheck',
          '--types',
          'node',
        ],
        { cwd: repository },
      )
      await mkdir(join(directory, 'src'), { recursive: true })
      await mkdir(join(directory, 'node_modules/@loutrejs'), {
        recursive: true,
      })
      await symlink(
        join(repository, 'packages/graphql-content-mapper'),
        join(directory, 'node_modules/@loutrejs/graphql-content-mapper'),
        'dir',
      )
      await symlink(
        join(repository, 'node_modules/graphql'),
        join(directory, 'node_modules/graphql'),
        'dir',
      )
      await writeFile(
        join(directory, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'ES2024',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          contentMappers: [
            {
              package: '@loutrejs/graphql-content-mapper',
              extensions: ['.graphql', '.gql'],
              options: { schema: ['src/schema.graphql'] },
            },
          ],
          include: ['src'],
        }),
      )
      await writeFile(
        join(directory, 'src/schema.graphql'),
        'type Query { user(id: ID!): User }\ntype User { id: ID! name: String }\n',
      )
      await writeFile(
        join(directory, 'src/get-user.graphql'),
        'query GetUser($id: ID!) { user(id: $id) { id name } }\n',
      )
      await writeFile(
        join(directory, 'src/main.ts'),
        [
          "import document, { type GetUserQuery, type GetUserQueryVariables } from './get-user.graphql'",
          "const variables: GetUserQueryVariables = { id: '1' }",
          'declare const result: GetUserQuery',
          'const id: string | undefined = result.user?.id',
          'export { document, variables, id }',
          '',
        ].join('\n'),
      )
      const valid = await runTsc(directory)
      expect(valid.output).toBe('')
      expect(valid.code).toBe(0)

      await writeFile(
        join(directory, 'src/main.ts'),
        [
          "import { type GetUserQuery } from './get-user.graphql'",
          'declare const result: GetUserQuery',
          'const bad = result.user?.nonexistent',
          'export { bad }',
          '',
        ].join('\n'),
      )
      const invalidField = await runTsc(directory)
      expect(invalidField.code).not.toBe(0)
      expect(invalidField.output).toContain('nonexistent')

      await writeFile(
        join(directory, 'src/main.ts'),
        "import document from './bad.graphql'\nexport { document }\n",
      )
      await writeFile(
        join(directory, 'src/bad.graphql'),
        'query Bad { user(id: "1") { nonexistentField } }\n',
      )
      const invalidOperation = await runTsc(directory)
      expect(invalidOperation.code).not.toBe(0)
      expect(invalidOperation.output).toContain('loutre-graphql1002')
      expect(invalidOperation.output).toContain('nonexistentField')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 60_000)
})
