### Security

- Health-check and fetch transport error redaction (`utils/health-check-transport-error.ts`)
  now delegates GitLab token scrubbing to the shared `redactGitLabTokens` helper, covering
  `glptt-`, `glimt-`, `glcbt-`, `glagent-`, underscore-prefixed tokens, and dotted routable
  tokens without stripping trailing sentence punctuation.
