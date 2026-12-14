### Fixed

- `list_project_variables` and `list_group_variables` now return only the
  variables whose `environment_scope` matches `filter.environment_scope`.
  GitLab's list endpoints ignore `filter[environment_scope]`, so before, the
  filter had no effect and variables of every environment scope were returned.
  The filter applies to the page GitLab returned.
