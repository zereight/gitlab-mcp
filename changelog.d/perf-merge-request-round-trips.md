### Changed

- `get_merge_request_file_diff` reads merge request diffs 100 files at a time instead of 20, so finding a file in a large merge request takes up to five times fewer requests.
- `get_merge_request` with `include_summaries` sends its deployment, commit, and approval lookups at the same time instead of one after another. It sends the same requests and returns the same result.
