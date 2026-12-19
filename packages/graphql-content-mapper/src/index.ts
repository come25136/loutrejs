import type { DocumentNode } from 'graphql'

/**
 * 結果型と変数型を保持する GraphQL ドキュメント。
 * Content Mapper が生成する仮想モジュールの宣言と対応する。
 */
export interface TypedDocumentNode<Result, Variables> extends DocumentNode {
  readonly __resultType?: Result
  readonly __variablesType?: Variables
}

export {
  buildSchemaFromSources,
  transformGraphQL,
  type MapperDiagnostic,
  type SpanMapSegment,
  type TransformOptions,
  type TransformOutput,
} from './transform.js'
