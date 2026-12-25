### Fixed

- Shared OAuth callback server now cleans up all pending request tracking maps across timeout, error, missing-code, and shutdown paths, enforces a fail-closed pending request cap (HTTP 429) and duplicate `requestId` rejection (HTTP 409), and includes `requestId` and elapsed time in timeout errors.

### Changed

- `GitLabClientPool` / `ProtocolDispatcher` pre-parses `NO_PROXY` rules once at initialization instead of splitting and normalizing on every request.
