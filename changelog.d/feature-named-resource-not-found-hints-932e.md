### Fixed

- A 404 for a missing label, wiki page, or CI/CD variable now gets a hint that names that
  lookup and the tool that lists the names that exist (`list_labels`, `list_wiki_pages`,
  `list_project_variables`, `list_group_variables`). Before, it asked for a `project_id` and a
  resource `iid`, which do not apply to a label name, wiki slug, or variable key.
