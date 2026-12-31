### Security

- Local state persistence (`state/store.ts`) and approval gate previews, targets, denial
  reasons, and failure messages (`tools/approval-gate.ts`) now also redact URL userinfo
  and sensitive query parameters (`redactUrlSecretsInText`), and scrub GitLab tokens,
  Bearer credentials, and PEM private keys from elicitation and webhook failure details.
- Sensitive query redaction in `utils/redact-url.ts` now preserves JSON escape sequences
  and matching closing prose delimiters (`"`, `'`, `` ` ``, `>`) while still redacting
  complete values containing leading or embedded backticks and apostrophes.
