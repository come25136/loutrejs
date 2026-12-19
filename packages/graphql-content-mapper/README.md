# @loutrejs/graphql-content-mapper

TypeScript 7.1 の Content Mapper として、`.graphql` / `.gql` ファイルを仮想 TypeScript モジュールへ変換し、生成ファイルなしで型付き import を可能にする実験的パッケージです。API と生成される型の形は予告なく変わる可能性があります。

## 使い方

```jsonc
// tsconfig.json
{
  "compilerOptions": {
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
  },
  "contentMappers": [
    {
      "package": "@loutrejs/graphql-content-mapper",
      "extensions": [".graphql", ".gql"],
      "options": {
        // operation の検証と型生成に使う SDL。tsconfig からの相対パス。
        "schema": ["src/schema.graphql"],
        // カスタム scalar の TypeScript 型（任意）。
        "scalars": { "DateTime": "string" },
      },
    },
  ],
}
```

```graphql
# src/get-user.graphql
query GetUser($id: ID!) {
  user(id: $id) {
    id
    name
  }
}
```

```ts
import document, {
  type GetUserQuery,
  type GetUserQueryVariables,
} from './get-user.graphql'
```

型検査では外部コード実行の許可が必要です。

```sh
tsc --noEmit --runExternalCode
```

エディタではワークスペース信頼と Content Mapper の許可が有効な場合に、補完・hover・定義ジャンプ・診断が働きます。SDL 自体を import した場合は、object / input / enum などの型が生成されます。

## 制限

- Content Mapper は型検査専用です。仮想モジュールは JavaScript へ emit されないため、実行時に `.graphql` を読み込むローダ（esbuild plugin など）が別途必要です。現在の Loutre CLI の entry loader には GraphQL ローダが組み込まれていないため、実行時接続は未実装です。
- operation の型生成には `options.schema` が必要です。未指定の場合は診断を出し、結果型は粗い型へ倒します。
- fragment は同一ファイル内の定義だけを展開します。
- フィールド引数の型は生成しません。

## import attributes

Content Mapper を使わない場合は、`ambient.d.ts` を参照することで属性付き import に粗い型を付けられます。

```ts
import document from './get-user.graphql' with { type: 'graphql' }
```
