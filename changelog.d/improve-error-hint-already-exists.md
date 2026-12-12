### Changed

- A GitLab error for a create that names something already taken (HTTP 400, 409 or 422 with
  a body such as "Label already exists" or "has already been taken") now ends with a `Next:`
  line. It says the resource already exists and points at the matching list or get tool, so
  the caller can reuse it instead of retrying the create.
