# Loutre lint rules

A plugin that checks Loutre conventions with either oxlint or ESLint. The rules are implemented with the ESLint v9 compatible API.

## oxlint

Point `jsPlugins` in `.oxlintrc.json` at this package.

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

Use the `recommended` flat config.

```js
import loutre from '@loutrejs/oxlint-plugin'

export default [loutre.configs.recommended]
```

## Rules

- `loutre/no-unknown-assertion`: disallows type assertions through `as unknown`.
- `loutre/contract-naming`: variables that bind a whole contract must be named `contract` or like `OrdersContract`.
- `loutre/no-public-api-alias`: disallows aliased imports of public APIs such as `@loutrejs/loutre`.
- `loutre/no-process-env`: disallows direct `process.env` access and encourages environment variables declared with `env()`. Legitimate references, such as in config files, can be allowed with the rule option `allowPatterns` (an array of regular expressions matched against file paths).

```json
{
  "rules": {
    "loutre/no-process-env": ["error", { "allowPatterns": ["\\.config\\.ts$"] }]
  }
}
```
