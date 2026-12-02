### Fixed

- Preserve `source_project_id` and `target_project_id` in merge request responses, including JMESPath projections, so clients can distinguish same-project and fork merge requests. Missing and null IDs remain missing and null.
