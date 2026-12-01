### Changed

- A warning is now logged for each `GITLAB_AUTH_COOKIE_PATH` file entry that uses
  an IP address as its domain; it shows the cookie name and domain, not the cookie
  value. Those cookies are still not used, same as before: an IPv4 domain (or an
  IPv6 domain without brackets) still makes the whole cookie file fail to load, so
  none of its cookies are used.
