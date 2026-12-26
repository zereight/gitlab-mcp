### Security

- CLI tool commands now select the response masking policy the same way as MCP
  tool calls, and mask returned error messages. With
  `GITLAB_MASKING_POLICY_FILE` set, a command that the policy does not cover is
  refused before it calls GitLab.
