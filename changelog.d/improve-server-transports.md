### Security

- With `REMOTE_AUTHORIZATION` and `ENABLE_DYNAMIC_PROJECT_SCOPE`, two requests
  that authenticate the same Streamable HTTP session at the same time no longer
  drop the `X-GitLab-Allowed-Project-Ids` scope that one of them bound. A request
  without the header keeps that scope, and a request naming another scope gets
  the project scope mismatch error.
