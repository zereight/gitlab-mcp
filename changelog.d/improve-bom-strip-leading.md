### Fixed

- `gitlab_api_request` now strips every leading byte-order mark before parsing a
  JSON response, so credential fields are removed even when GitLab returns
  three or more BOMs.
