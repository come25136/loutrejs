import type { Class } from './token.js'
import {
  validateSchema,
  type SchemaOutput,
  type StandardSchemaV1,
} from './schema.js'
import type { RuntimeInputKey } from './runtime-input.js'

export type EnvSchema = StandardSchemaV1<unknown, object>

export type EnvKey<TValue = unknown> = RuntimeInputKey<TValue> & {
  readonly source: 'environment'
  readonly contract: EnvClass
}

export interface EnvClass<TSchema extends EnvSchema = EnvSchema> extends Class<
  SchemaOutput<TSchema>
> {
  readonly '~loutre.descriptor': 'env'
  readonly kind: 'environment'
  readonly schema: TSchema
  key<TKey extends keyof SchemaOutput<TSchema> & string>(
    key: TKey,
  ): EnvKey<SchemaOutput<TSchema>[TKey]>
}

/**
 * Declares the schema for environment variables. Register a class extending
 * the return value in a Module's `environment` and the values, validated at
 * startup, become injectable as a provider.
 *
 * @example
 * ```ts
 * export class AppEnv extends env(
 *   z.object({ PORT: z.coerce.number().int().positive().default(3000) }),
 * ) {}
 *
 * const AppModule = module({ environment: [AppEnv], executions: [GreetingHttp] })
 * // Consumer side: constructor(readonly env = inject(AppEnv)) {}
 * ```
 */
export function env<TSchema extends EnvSchema>(
  schema: TSchema,
): EnvClass<TSchema> {
  class DefinedEnv {
    declare static readonly '~loutre.descriptor': 'env'
    static readonly kind = 'environment' as const
    static readonly schema = schema

    static key<TKey extends keyof SchemaOutput<TSchema> & string>(
      this: EnvClass<TSchema>,
      key: TKey,
    ): EnvKey<SchemaOutput<TSchema>[TKey]> {
      const descriptor: Omit<
        EnvKey<SchemaOutput<TSchema>[TKey]>,
        '~loutre.descriptor'
      > = {
        kind: 'runtime-input-key',
        source: 'environment',
        contract: this,
        key,
      }
      return descriptor as EnvKey<SchemaOutput<TSchema>[TKey]>
    }

    constructor(values: SchemaOutput<TSchema>) {
      Object.assign(this, values)
    }
  }

  return DefinedEnv as EnvClass<TSchema>
}

export function isEnvClass(value: unknown): value is EnvClass {
  return (
    typeof value === 'function' &&
    (value as Partial<EnvClass>).kind === 'environment' &&
    'schema' in value &&
    typeof (value as Partial<EnvClass>).key === 'function'
  )
}

export async function loadEnv<TSchema extends EnvSchema>(
  Env: EnvClass<TSchema>,
  source: unknown,
): Promise<InstanceType<EnvClass<TSchema>>> {
  const values = await validateSchema(Env.schema, source)
  return new Env(values) as InstanceType<EnvClass<TSchema>>
}
