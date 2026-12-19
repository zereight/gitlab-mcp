### Fixed

- HTTP transports load `rateLimit` through express-rate-limit's named export, so
  express-rate-limit 8.7.6 and later no longer print a
  `WRN_ERL_DEPRECATED_DEFAULT_EXPORT` deprecation warning at startup.
