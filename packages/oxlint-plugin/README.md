# Loutre lint ルール

Loutre の規約を oxlint と ESLint のどちらでも検査できるプラグインです。ルールは ESLint v9 互換 API で実装しています。

## oxlint

`.oxlintrc.json` の `jsPlugins` にこのパッケージを指定します。

```json
{
  "jsPlugins": ["@loutrejs/oxlint-plugin"],
  "rules": {
    "loutre/no-unknown-assertion": "error",
    "loutre/contract-naming": "error",
    "loutre/no-public-api-alias": "error",
    "loutre/no-process-env": "error"
  }
}
```

## ESLint

flat config の `recommended` を使えます。

```js
import loutre from '@loutrejs/oxlint-plugin'

export default [loutre.configs.recommended]
```

## ルール

- `loutre/no-unknown-assertion`: `as unknown` による型 assertion を禁止します。
- `loutre/contract-naming`: 契約全体を束縛する変数を `contract` または `OrdersContract` のように命名します。
- `loutre/no-public-api-alias`: `@loutrejs/loutre` などの公開 API の別名 import を禁止します。
- `loutre/no-process-env`: `process.env` の直接参照を禁止し、`env()` で宣言した環境変数の利用を促します。設定ファイルなど正当な参照は、ルールオプションの `allowPatterns`（ファイルパスへの正規表現の配列）で許可できます。

```json
{
  "rules": {
    "loutre/no-process-env": ["error", { "allowPatterns": ["\\.config\\.ts$"] }]
  }
}
```
