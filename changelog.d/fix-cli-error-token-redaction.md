### Security

- CLI error output (`formatCliError`, `setup`, `doctor`, `doctor --probe`, `auth`, and
  unmasked tool failures) and logger output now redact dotted routable GitLab PATs and
  all documented GitLab token prefixes (`glpat-`, `gldt-`, `glrt-`, `glptt-`, `glft-`,
  `glimt-`, `gloas-`, `glsoat-`, `glcbt-`, `glagent-`) via the shared `redactGitLabTokens`
  helper, without stripping trailing sentence punctuation.
