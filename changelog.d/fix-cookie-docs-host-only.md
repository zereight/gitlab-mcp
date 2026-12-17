### Changed

- The warning for a `GITLAB_AUTH_COOKIE_PATH` entry that uses an IP address as a
  domain cookie now says how to fix it: set the second column to `FALSE` and
  remove the leading dot to load it as a host-only cookie, or use a hostname. The
  `GITLAB_AUTH_COOKIE_PATH` docs explain host-only and domain entries.
