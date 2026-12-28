### Fixed

- `get_project` now declares `license`, `statistics`, and `with_custom_attributes` in
  `GetProjectSchema` and validates them through Zod instead of reading raw arguments,
  fixing MCP schema discovery, CLI flags on `project view` / `tool get_project`, and
  string `"false"` values being treated as `true`.
