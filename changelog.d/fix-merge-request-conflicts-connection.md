### Fixed

- `get_merge_request_conflicts` works on gitlab.com again. GitLab now returns
  `conflictFiles` in pages, which made every call fail. GitLab 19.4 to 19.7, where
  it is still a list, and older versions keep working.
