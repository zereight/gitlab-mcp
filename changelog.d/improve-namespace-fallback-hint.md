### Fixed

- A namespace tool such as `get_work_item`, given a `project_id` that is not found (a `group:<path>` lookup, or a missing `group/project` path), now says to check `project_id` and that the token can read the project. It no longer asks for "the resource iid", which does not apply when there is no project to check.
