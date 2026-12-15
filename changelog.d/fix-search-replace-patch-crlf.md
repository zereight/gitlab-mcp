### Fixed

- `update_issue_description_patch` and `update_file_patch` with `patch_type: "search_replace"` now match a multi-line SEARCH block against text that uses CRLF line breaks (for example a file from a Windows checkout). Before, the block was reported as "Search text not found" because the patch's `\n` never matched the source's `\r\n`. A replacement is written with the source's line break, and a patch that itself uses CRLF no longer keeps a stray `\r` at the end of the SEARCH and REPLACE text.
