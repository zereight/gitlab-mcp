### Fixed

- `get_pipeline_job_output` without `pattern` streams the job log and keeps only the lines that `limit` and `offset` select, so a large log no longer sits whole in memory. A 48.6 MB trace read with `limit: 400, offset: 400` peaked at about 21 MiB over baseline instead of about 350 MiB, which had OOMKilled a server running with a 256Mi memory limit. Like `pattern` search, it keeps at most the last 10,000,000 characters; a requested range that starts before them says which lines are not available.
