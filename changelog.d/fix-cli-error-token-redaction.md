### Security

- CLI error output (`formatCliError`, `setup`, `doctor`, `doctor --probe`, and `auth`) now
  redacts dotted routable GitLab PATs and all GitLab token prefixes (`glpat-`, `gldt-`,
  `glrt-`, `glpt-`, `glft-`, `gloas-`, `glsoat-`, `glcbt-`, `glagent-`) via the shared
  `redactGitLabTokens` helper, without stripping trailing sentence punctuation.
