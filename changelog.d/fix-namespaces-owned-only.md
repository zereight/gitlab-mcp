### Fixed

- `list_namespaces` with `owned: true` now sends GitLab's `owned_only=true` filter.
  Before, it sent `owned=true`, which the namespaces API ignores, so every
  namespace the user could see was returned instead of only the ones they own.
