import {
  buildASTSchema,
  concatAST,
  getNamedType,
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
  isUnionType,
  Kind,
  parse,
  Source,
  validate,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLInputType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
  type TypeNode,
} from 'graphql'

export interface MapperDiagnostic {
  readonly messageText: string
  readonly start: number
  readonly length: number
  readonly code: number
}

/** [virtualStart, virtualLength, originalStart, originalLength, kind] */
export type SpanMapSegment = readonly [number, number, number, number, number]

export interface TransformOutput {
  readonly text: string
  readonly extension: '.ts'
  readonly mappings: readonly SpanMapSegment[]
  readonly diagnostics: readonly MapperDiagnostic[]
}

export interface TransformOptions {
  /** operation の検証と型生成に使う schema。SDL 自体の変換では省略できる。 */
  readonly schema?: GraphQLSchema | undefined
  /** カスタム scalar 名から TypeScript 型への対応。 */
  readonly scalars?: Readonly<Record<string, string>> | undefined
}

const diagnosticCode = {
  parse: 1001,
  validation: 1002,
  schemaMissing: 1003,
  unsupported: 1004,
} as const

const builtinScalars: Readonly<Record<string, string>> = {
  String: 'string',
  ID: 'string',
  Int: 'number',
  Float: 'number',
  Boolean: 'boolean',
}

class VirtualText {
  #text = ''
  readonly mappings: SpanMapSegment[] = []

  append(text: string): void {
    this.#text += text
  }

  /** 元ファイルの識別子に対応する仮想テキストを書き、alias span として対応付ける。 */
  appendMapped(
    text: string,
    originalStart: number,
    originalLength: number,
  ): void {
    const virtualStart = this.#text.length
    this.#text += text
    if (originalLength > 0) {
      this.mappings.push([
        virtualStart,
        text.length,
        originalStart,
        originalLength,
        2,
      ])
    }
  }

  get text(): string {
    return this.#text
  }
}

function locationOf(node: {
  readonly loc?: { readonly start: number; readonly end: number } | undefined
}): {
  readonly start: number
  readonly length: number
} {
  if (!node.loc) return { start: 0, length: 0 }
  return { start: node.loc.start, length: node.loc.end - node.loc.start }
}

function scalarType(
  name: string,
  scalars: Readonly<Record<string, string>> | undefined,
): string {
  return scalars?.[name] ?? builtinScalars[name] ?? 'unknown'
}

function outputType(
  type: GraphQLOutputType,
  scalars: Readonly<Record<string, string>> | undefined,
): string {
  if (isNonNullType(type)) return outputTypeNonNull(type.ofType, scalars)
  return `${outputTypeNonNull(type, scalars)} | null`
}

function outputTypeNonNull(
  type:
    | Exclude<GraphQLOutputType, { readonly ofType: GraphQLOutputType }>
    | GraphQLOutputType,
  scalars: Readonly<Record<string, string>> | undefined,
): string {
  if (isListType(type)) {
    return `ReadonlyArray<${outputType(type.ofType, scalars)}>`
  }
  if (isScalarType(type)) return scalarType(type.name, scalars)
  if (isEnumType(type)) {
    const values = type
      .getValues()
      .map((value) => JSON.stringify(value.name))
      .join(' | ')
    return values || 'never'
  }
  if (isNonNullType(type)) return outputTypeNonNull(type.ofType, scalars)
  return type.name
}

function inputTypeFromNode(
  node: TypeNode,
  scalars: Readonly<Record<string, string>> | undefined,
): string {
  if (node.kind === Kind.NON_NULL_TYPE) {
    return inputTypeFromNode(node.type, scalars).replace(/ \| null$/, '')
  }
  if (node.kind === Kind.LIST_TYPE) {
    return `ReadonlyArray<${inputTypeFromNode(node.type, scalars)}> | null`
  }
  const name = node.name.value
  return `${builtinScalars[name] ? scalarType(name, scalars) : name} | null`
}

function inputType(
  type: GraphQLInputType,
  scalars: Readonly<Record<string, string>> | undefined,
): string {
  if (isNonNullType(type)) return inputTypeNonNull(type.ofType, scalars)
  return `${inputTypeNonNull(type, scalars)} | null`
}

function inputTypeNonNull(
  type: GraphQLInputType,
  scalars: Readonly<Record<string, string>> | undefined,
): string {
  if (isListType(type)) {
    return `ReadonlyArray<${inputType(type.ofType, scalars)}>`
  }
  if (isScalarType(type)) return scalarType(type.name, scalars)
  if (isEnumType(type)) {
    const values = type
      .getValues()
      .map((value) => JSON.stringify(value.name))
      .join(' | ')
    return values || 'never'
  }
  if (isNonNullType(type)) return inputTypeNonNull(type.ofType, scalars)
  return type.name
}

interface SelectionContext {
  readonly schema: GraphQLSchema
  readonly fragments: ReadonlyMap<string, FragmentDefinitionNode>
  readonly scalars: Readonly<Record<string, string>> | undefined
  readonly out: VirtualText
  readonly diagnostics: MapperDiagnostic[]
}

function hasConditionalDirective(node: FieldNode): boolean {
  return (node.directives ?? []).some(
    (directive) =>
      directive.name.value === 'skip' || directive.name.value === 'include',
  )
}

function writeSelectionSet(
  context: SelectionContext,
  selectionSet: SelectionSetNode,
  parentTypeName: string,
): void {
  const parent = context.schema.getType(parentTypeName)
  context.out.append('{\n')
  const seen = new Set<string>()
  const writeSelections = (
    selections: readonly SelectionNode[],
    typeName: string,
  ): void => {
    const type = context.schema.getType(typeName)
    for (const selection of selections) {
      if (selection.kind === Kind.FIELD) {
        const responseName = selection.alias?.value ?? selection.name.value
        if (seen.has(responseName)) continue
        seen.add(responseName)
        const optional = hasConditionalDirective(selection) ? '?' : ''
        const nameLocation = locationOf(selection.alias ?? selection.name)
        context.out.append('  ')
        context.out.appendMapped(
          responseName,
          nameLocation.start,
          nameLocation.length,
        )
        context.out.append(`${optional}: `)
        if (selection.name.value === '__typename') {
          context.out.append(JSON.stringify(typeName))
        } else if (type && (isObjectType(type) || isInterfaceType(type))) {
          const field = type.getFields()[selection.name.value]
          if (!field) {
            // 存在しないフィールドは検証診断で報告済みのため、型は unknown に倒す。
            context.out.append('unknown')
          } else if (selection.selectionSet) {
            const named = getNamedType(field.type)
            const nullable = !isNonNullType(field.type)
            const list = isListType(
              isNonNullType(field.type) ? field.type.ofType : field.type,
            )
            if (list) context.out.append('ReadonlyArray<')
            writeSelectionSet(context, selection.selectionSet, named.name)
            if (list) context.out.append('>')
            if (nullable) context.out.append(' | null')
          } else {
            context.out.append(outputType(field.type, context.scalars))
          }
        } else {
          context.out.append('unknown')
        }
        context.out.append('\n')
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        writeSelections(
          selection.selectionSet.selections,
          selection.typeCondition?.name.value ?? typeName,
        )
      } else {
        const fragment = context.fragments.get(selection.name.value)
        if (fragment) {
          writeSelections(
            fragment.selectionSet.selections,
            fragment.typeCondition.name.value,
          )
        }
      }
    }
  }
  void parent
  writeSelections(selectionSet.selections, parentTypeName)
  context.out.append('}')
}

function operationTypeName(operation: OperationDefinitionNode): string {
  const suffix =
    operation.operation === 'query'
      ? 'Query'
      : operation.operation === 'mutation'
        ? 'Mutation'
        : 'Subscription'
  return `${operation.name?.value ?? 'Anonymous'}${suffix}`
}

function writeOperation(
  context: SelectionContext,
  operation: OperationDefinitionNode,
): string {
  const rootType =
    operation.operation === 'query'
      ? context.schema.getQueryType()
      : operation.operation === 'mutation'
        ? context.schema.getMutationType()
        : context.schema.getSubscriptionType()
  const typeName = operationTypeName(operation)
  context.out.append('export type ')
  if (operation.name) {
    const nameLocation = locationOf(operation.name)
    context.out.appendMapped(typeName, nameLocation.start, nameLocation.length)
  } else {
    context.out.append(typeName)
  }
  context.out.append(' = ')
  if (rootType) {
    writeSelectionSet(context, operation.selectionSet, rootType.name)
  } else {
    context.out.append('Record<string, never>')
    context.diagnostics.push({
      messageText: `schema に ${operation.operation} の root type がありません。`,
      ...locationOf(operation),
      code: diagnosticCode.unsupported,
    })
  }
  context.out.append('\n')
  const variables = operation.variableDefinitions ?? []
  context.out.append(`export type ${typeName}Variables = `)
  if (variables.length === 0) {
    context.out.append('Record<string, never>\n')
  } else {
    context.out.append('{\n')
    for (const variable of variables) {
      const required =
        variable.type.kind === Kind.NON_NULL_TYPE && !variable.defaultValue
      const nameLocation = locationOf(variable.variable.name)
      context.out.append('  ')
      context.out.appendMapped(
        variable.variable.name.value,
        nameLocation.start,
        nameLocation.length,
      )
      context.out.append(
        `${required ? '' : '?'}: ${inputTypeFromNode(variable.type, context.scalars)}\n`,
      )
    }
    context.out.append('}\n')
  }
  const documentName = `${operation.name?.value ?? 'Anonymous'}Document`
  context.out.append(
    `export declare const ${documentName}: TypedDocumentNode<${typeName}, ${typeName}Variables>\n`,
  )
  return documentName
}

function writeSchemaTypes(
  out: VirtualText,
  schema: GraphQLSchema,
  scalars: Readonly<Record<string, string>> | undefined,
): void {
  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith('__')) continue
    if (isScalarType(type)) {
      if (!builtinScalars[type.name]) {
        out.append(
          `export type ${type.name} = ${scalarType(type.name, scalars)}\n`,
        )
      }
    } else if (isEnumType(type)) {
      const values = type
        .getValues()
        .map((value) => JSON.stringify(value.name))
        .join(' | ')
      out.append(`export type ${type.name} = ${values || 'never'}\n`)
    } else if (isInputObjectType(type)) {
      out.append(`export interface ${type.name} {\n`)
      for (const field of Object.values(type.getFields())) {
        const required =
          isNonNullType(field.type) && field.defaultValue === undefined
        out.append(
          `  ${field.name}${required ? '' : '?'}: ${inputType(field.type, scalars)}\n`,
        )
      }
      out.append('}\n')
    } else if (isObjectType(type) || isInterfaceType(type)) {
      out.append(
        `export interface ${type.name} {\n  __typename: ${JSON.stringify(type.name)}\n`,
      )
      for (const field of Object.values(type.getFields())) {
        const named = getNamedType(field.type)
        const value =
          isObjectType(named) || isInterfaceType(named) || isUnionType(named)
            ? outputType(field.type, scalars)
            : outputType(field.type, scalars)
        out.append(`  ${field.name}: ${value}\n`)
      }
      out.append('}\n')
    } else if (isUnionType(type)) {
      out.append(
        `export type ${type.name} = ${type
          .getTypes()
          .map((member) => member.name)
          .join(' | ')}\n`,
      )
    }
  }
}

const header = `import type { DocumentNode } from 'graphql'
export interface TypedDocumentNode<Result, Variables> extends DocumentNode {
  readonly __resultType?: Result
  readonly __variablesType?: Variables
}
`

/**
 * GraphQL ドキュメントを仮想 TypeScript へ変換する。
 * 実行時値は生成しないため、import 先の実体は実行時ローダが用意する必要がある。
 */
export function transformGraphQL(
  fileName: string,
  content: string,
  options: TransformOptions = {},
): TransformOutput {
  const out = new VirtualText()
  const diagnostics: MapperDiagnostic[] = []
  let document: DocumentNode
  try {
    document = parse(new Source(content, fileName))
  } catch (error) {
    const graphQLError =
      error instanceof Error && 'locations' in error ? error : undefined
    const locations =
      graphQLError && Array.isArray(graphQLError.locations)
        ? graphQLError.locations
        : []
    const first = locations[0]
    const start =
      first && typeof first === 'object' && 'column' in first
        ? offsetOfLineColumn(content, first)
        : 0
    diagnostics.push({
      messageText: error instanceof Error ? error.message : String(error),
      start,
      length: 1,
      code: diagnosticCode.parse,
    })
    out.append(header)
    out.append('export declare const document: DocumentNode\n')
    out.append('export default document\n')
    return {
      text: out.text,
      extension: '.ts',
      mappings: out.mappings,
      diagnostics,
    }
  }

  const operations = document.definitions.filter(
    (definition): definition is OperationDefinitionNode =>
      definition.kind === Kind.OPERATION_DEFINITION,
  )
  const fragments = new Map(
    document.definitions
      .filter(
        (definition): definition is FragmentDefinitionNode =>
          definition.kind === Kind.FRAGMENT_DEFINITION,
      )
      .map((definition) => [definition.name.value, definition] as const),
  )
  const hasSchemaDefinitions = document.definitions.some(
    (definition) =>
      definition.kind !== Kind.OPERATION_DEFINITION &&
      definition.kind !== Kind.FRAGMENT_DEFINITION,
  )

  out.append(header)

  // SDL ファイルは自身を schema として型を生成する。operation 側は options.schema が要る。
  let schema = options.schema
  if (hasSchemaDefinitions) {
    try {
      schema = buildASTSchema(document)
    } catch (error) {
      diagnostics.push({
        messageText: error instanceof Error ? error.message : String(error),
        start: 0,
        length: 1,
        code: diagnosticCode.unsupported,
      })
    }
  }

  if (schema && hasSchemaDefinitions) {
    writeSchemaTypes(out, schema, options.scalars)
  }

  if (operations.length > 0 && !schema) {
    diagnostics.push({
      messageText:
        'operation の型生成には schema が必要です。contentMappers の options.schema に SDL ファイルを指定してください。',
      start: 0,
      length: 1,
      code: diagnosticCode.schemaMissing,
    })
    for (const operation of operations) {
      const typeName = operationTypeName(operation)
      out.append(`export type ${typeName} = Record<string, unknown>\n`)
      out.append(`export type ${typeName}Variables = Record<string, unknown>\n`)
      out.append(
        `export declare const ${operation.name?.value ?? 'Anonymous'}Document: TypedDocumentNode<${typeName}, ${typeName}Variables>\n`,
      )
    }
  } else if (schema) {
    if (operations.length > 0) {
      for (const error of validate(schema, document)) {
        const node = error.nodes?.[0]
        diagnostics.push({
          messageText: error.message,
          ...(node ? locationOf(node) : { start: 0, length: 1 }),
          code: diagnosticCode.validation,
        })
      }
    }
    const context: SelectionContext = {
      schema,
      fragments,
      scalars: options.scalars,
      out,
      diagnostics,
    }
    const documentNames = operations.map((operation) =>
      writeOperation(context, operation),
    )
    if (documentNames.length > 0) {
      out.append(`export default ${documentNames[0]}\n`)
      return {
        text: out.text,
        extension: '.ts',
        mappings: out.mappings,
        diagnostics,
      }
    }
  }

  out.append('export declare const document: DocumentNode\n')
  out.append('export default document\n')
  return {
    text: out.text,
    extension: '.ts',
    mappings: out.mappings,
    diagnostics,
  }
}

function offsetOfLineColumn(
  content: string,
  location: { readonly line?: unknown; readonly column?: unknown },
): number {
  const line = typeof location.line === 'number' ? location.line : 1
  const column = typeof location.column === 'number' ? location.column : 1
  let offset = 0
  for (let current = 1; current < line; current += 1) {
    const newline = content.indexOf('\n', offset)
    if (newline < 0) return content.length
    offset = newline + 1
  }
  return Math.min(offset + column - 1, content.length)
}

/** 複数の SDL テキストから schema を構築する。 */
export function buildSchemaFromSources(
  sources: readonly { readonly fileName: string; readonly content: string }[],
): GraphQLSchema {
  const documents = sources.map((source) =>
    parse(new Source(source.content, source.fileName)),
  )
  return buildASTSchema(concatAST(documents))
}
