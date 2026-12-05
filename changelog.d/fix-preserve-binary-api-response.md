### Added

- `gitlab_api_request` accepts `response_encoding: "base64"` for lossless
  binary downloads on GET requests when response masking is disabled. Text
  remains the default.
