### Fixed

- A 404 for a missing branch, commit, file, or tag now gets a hint that names that
  lookup and the tool that lists the names that exist (`list_branches`,
  `list_commits`, `get_repository_tree`, `list_tags`). Before, it asked for a
  `project_id` and a resource `iid`, which do not apply to a name.
