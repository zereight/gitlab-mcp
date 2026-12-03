### Fixed

- `execute_graphql` and `gitlab_api_request` now advertise `readOnlyHint` when `GITLAB_PERMISSION_MODE=readonly`, so clients that auto-approve read-only tools stop prompting on every call. In `modify` and `full` mode the hint stays hidden, since the tools can write there.
