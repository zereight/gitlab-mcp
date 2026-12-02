### Fixed

- Strip credential headers (`Private-Token`, `JOB-TOKEN`, `Authorization`, and `Cookie`) on cross-origin redirects for all GitLab REST calls, not only downloads. A redirect to another origin gets no credentials unless its host is listed in `GITLAB_ALLOWED_HOSTS`, and a redirect to a non-public address is refused.
- A redirect that keeps the request body (`307`, `308`, or a `301`/`302` after `PUT`, `PATCH` or `DELETE`) no longer sends that body to a host that gets the request without credentials; the request fails instead. List the host in `GITLAB_ALLOWED_HOSTS` if it is trusted.
- Requests to GitLab's OAuth endpoints (`/oauth/token`, `/oauth/revoke`, `/oauth/authorize_device`) no longer follow redirects, so the client secret, codes and refresh tokens are sent only to GitLab. A redirect now fails with an error naming the target host; set `GITLAB_API_URL` to the address that serves `/oauth` directly.
