/// <reference lib="esnext.disposable" preserve="true" />

import type {
  ArgsClass,
  ApplicationModel,
  ExecutionExtension,
  HostApiOfExtension,
  ModuleExtensions,
  ModuleInstance,
  SchemaInput,
} from '../core/index.js'
import { buildApplicationModel } from '../core/index.js'

export interface ApplicationDefinitionOptions<
  TModules extends readonly ModuleInstance[],
  TArguments extends ArgsClass | undefined,
> {
  readonly modules: TModules
  readonly arguments?: TArguments
}

export interface ApplicationDefinition<
  TModules extends readonly ModuleInstance[] = readonly ModuleInstance[],
  TArguments extends ArgsClass | undefined = ArgsClass | undefined,
> {
  readonly kind: 'application-definition'
  readonly model: ApplicationModel
  readonly modules: TModules
  readonly arguments: TArguments
}

/**
 * Declares an Application. Builds the canonical Application Model from the
 * list of Modules, so the CLI, DevTools, and each runtime adapter share the
 * same Model. Starting the application is the runtime's job (Node, Bun,
 * Workers, Lambda) or `bootstrapApplication()`.
 *
 * @example
 * ```ts
 * export default application({
 *   modules: [AppModule],
 * })
 * ```
 */
export function application<
  const TModules extends readonly ModuleInstance[],
  const TArguments extends ArgsClass | undefined = undefined,
>(
  options: ApplicationDefinitionOptions<TModules, TArguments>,
): ApplicationDefinition<TModules, TArguments> {
  if ('logger' in options) {
    throw new TypeError(
      'LUTRE_LOGGER_CONFIGURATION: Register provide(LoggerToken).useClass(LoggerService) in Module.providers.',
    )
  }
  return Object.freeze({
    kind: 'application-definition',
    model: buildApplicationModel({
      modules: options.modules,
      ...(options.arguments === undefined
        ? {}
        : { arguments: options.arguments }),
    }),
    modules: options.modules,
    arguments: options.arguments as TArguments,
  })
}

export type ApplicationArgumentsInput<
  TDefinition extends ApplicationDefinition,
> =
  TDefinition['arguments'] extends ArgsClass<infer TSchema>
    ? SchemaInput<TSchema>
    : never

export type BootstrapArguments<TDefinition extends ApplicationDefinition> =
  TDefinition['arguments'] extends ArgsClass<infer TSchema>
    ? {} extends SchemaInput<TSchema>
      ? { readonly arguments?: SchemaInput<TSchema> }
      : { readonly arguments: SchemaInput<TSchema> }
    : { readonly arguments?: never }

type UnionToIntersection<TUnion> = (
  TUnion extends unknown ? (value: TUnion) => void : never
) extends (value: infer TIntersection) => void
  ? TIntersection
  : never

export type ApplicationExtensions<TDefinition extends ApplicationDefinition> =
  ModuleExtensions<TDefinition['modules'][number]>

export type ApplicationExtensionHostApis<
  TDefinition extends ApplicationDefinition,
> = UnionToIntersection<HostApiOfExtension<ApplicationExtensions<TDefinition>>>

type IsAny<TValue> = 0 extends 1 & TValue ? true : false

export type RequireApplicationHost<
  TDefinition extends ApplicationDefinition,
  TNamespace extends PropertyKey,
> =
  IsAny<TDefinition> extends true
    ? TDefinition
    : TNamespace extends keyof ApplicationExtensionHostApis<TDefinition>
      ? TDefinition
      : never

export type RequireApplicationExtension<
  TDefinition extends ApplicationDefinition,
  TExtension extends ExecutionExtension,
> =
  IsAny<TDefinition> extends true
    ? TDefinition
    : [Extract<ApplicationExtensions<TDefinition>, TExtension>] extends [never]
      ? never
      : TDefinition
