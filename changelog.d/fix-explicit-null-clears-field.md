### Fixed

- `update_group_iteration` with `description: null` now clears the description, as
  the tool's schema says. Before, the server dropped the `null` before the call:
  alone it failed with "Provide at least one iteration field to update", and with
  other fields it left the description unchanged.
- `update_environment` with `external_url: null` now sends the `null` to GitLab to
  clear the URL. Before, the server dropped it and the request changed nothing.
