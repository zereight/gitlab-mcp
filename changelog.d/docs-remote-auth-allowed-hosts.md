### Fixed

- The Remote Authorization docker example in the READMEs now sets `MCP_ALLOWED_HOSTS`, so clients reaching the server through a LAN IP or hostname are no longer rejected with `403 Host header is not allowed`.
