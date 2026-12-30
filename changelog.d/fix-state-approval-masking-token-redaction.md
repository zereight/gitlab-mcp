### Security

- Local state store (`state/store.ts`) and approval-gate preview scrubbing (`tools/approval-gate.ts`) now delegate GitLab token redaction to the shared `redactGitLabTokens` helper, covering `glptt-`, `glimt-`, `glcbt-`, `glagent-`, underscore-prefixed tokens, and dotted routable tokens without stripping trailing sentence punctuation.
- Built-in `gitlab-token` response masking (`masking/engine.ts`) now masks dotted routable GitLab tokens in full instead of leaving `.01.<suffix>` segments unmasked.
