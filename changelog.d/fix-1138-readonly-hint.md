### Fixed

- `execute_graphql` now advertises `readOnlyHint` when `GITLAB_PERMISSION_MODE=readonly`, so clients that auto-approve read-only tools stop prompting on every call. In `modify` and `full` mode the hint stays hidden, since the tool can write there. `gitlab_api_request` is unchanged: it stays listed in readonly mode for GET requests but never advertises `readOnlyHint`, since it can DELETE and is annotated as a destructive tool.
