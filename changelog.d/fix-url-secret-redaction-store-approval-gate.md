### Security

- Local state persistence (`state/store.ts`) and approval gate previews, targets, denial
  reasons, and failure messages (`tools/approval-gate.ts`) now also redact URL userinfo
  and sensitive query parameters (`redactUrlSecretsInText`), and scrub GitLab tokens,
  Bearer credentials, and PEM private keys from elicitation and webhook failure details.
- Sensitive query redaction in `utils/redact-url.ts` now stops before quote and angle/backtick
  delimiters so query tokens inside quoted prose or serialized JSON strings do not consume
  closing quotes or subsequent JSON fields.
