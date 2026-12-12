### Fixed

- `search_code`, `search_project_code` and `search_group_code` now send `filename`,
  `path` and `extension` as filters in the search string (`needle filename:*.ts`),
  as GitLab's search API expects. Before, they were sent as separate query
  parameters, which GitLab ignores, so results were not filtered.
