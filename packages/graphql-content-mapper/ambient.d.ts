/**
 * import attributes 付き GraphQL import のための ambient 宣言。
 *
 * Content Mapper を有効化していないプロジェクトで
 * `import document from './query.graphql' with { type: 'graphql' }`
 * と書く場合に、プロジェクトの型宣言ファイルへコピーするか、
 * tsconfig の types / include からこのファイルを参照する。
 * Content Mapper 有効時は属性なし import が仮想モジュールとして型付けされるため、
 * この宣言は不要であり、併用すると属性付き import だけが粗い型になる。
 */
declare module '*.graphql' with { type: 'graphql' } {
  import type { TypedDocumentNode } from '@loutrejs/graphql-content-mapper'

  const document: TypedDocumentNode<Record<string, unknown>, Record<string, unknown>>
  export default document
}

declare module '*.gql' with { type: 'graphql' } {
  import type { TypedDocumentNode } from '@loutrejs/graphql-content-mapper'

  const document: TypedDocumentNode<Record<string, unknown>, Record<string, unknown>>
  export default document
}
