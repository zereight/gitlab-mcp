### Fixed

- A stdio server no longer stays running after its client has gone. When the
  client closed the server's stderr and then its stdin, the last log line was
  retried forever on exit, so the process never ended and had to be killed. The
  server now exits.
