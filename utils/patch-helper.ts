/**
 * Patch helper for issue description and repository file updates.
 * Supports two patch formats:
 * - search_replace: exact text search/replace blocks
 * - unified_diff: standard unified diff via the `diff` library
 */

import { applyPatch, createTwoFilesPatch, parsePatch } from "diff";

export interface PatchResult {
  /** The patched description (or original for dry-run) */
  description: string;
  /** Number of replacements/patches applied */
  changes: number;
  /** Human-readable summary of what changed */
  summary: string;
  /** Unified diff preview of the change */
  preview: string;
}

export interface SearchReplaceBlock {
  search: string;
  replace: string;
}

/**
 * Parse a search/replace patch string into blocks.
 * Format:
 *   <<<<<<< SEARCH
 *   text to find
 *   =======
 *   text to replace with
 *   >>>>>>> REPLACE
 *
 * Supports multiple blocks.
 */
export function parseSearchReplaceBlocks(patch: string): SearchReplaceBlock[] {
  const blocks: SearchReplaceBlock[] = [];
  // Where each parsed block starts and ends in the patch, to check the text between them.
  const spans: Array<{ start: number; end: number }> = [];
  // Match SEARCH...REPLACE blocks. Each marker must be a whole line (`m` flag + `^`):
  // otherwise a text line that merely ends in "=======" (a setext heading, a
  // "# ==========" banner) would be taken as the divider and split mid-line.
  const regex =
    /^<<<<<<< SEARCH[^\S\n]*\n([\s\S]*?)^=======[^\S\n]*\n([\s\S]*?)^>>>>>>> REPLACE[^\S\n]*$/gm;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(patch)) !== null) {
    let search = match[1];
    let replace = match[2];
    // Trim the line break before ======= and before >>>>>>> REPLACE. A "\r" goes with it
    // only when the marker lines themselves end in CRLF; otherwise a "\r" at the end of
    // SEARCH is part of the text to match.
    const lineEnd = /^[^\n]*\r\n/.test(match[0]) ? /\r?\n$/ : /\n$/;
    search = search.replace(lineEnd, "");
    replace = replace.replace(lineEnd, "");
    // The divider is the first line that is exactly "=======". Another such line means
    // the SEARCH or REPLACE text contains one, and the split point cannot be known.
    if (/^=======[^\S\n]*$/m.test(replace)) {
      throw new Error(
        'A SEARCH or REPLACE text contains a line that is exactly "=======", so the block ' +
          'cannot be split unambiguously. Use patch_type "unified_diff" for this change.'
      );
    }
    blocks.push({ search, replace });
    spans.push({ start: match.index, end: regex.lastIndex });
  }

  // Text between the parsed blocks may be prose, but a marker-shaped line there is a
  // block the grammar did not accept: a typo, or text after a marker such as
  // "<<<<<<< SEARCH file.txt". Applying only the blocks that parsed would drop that edit
  // silently, so refuse the whole patch. Marker-like text inside a parsed block is content.
  let outside = "";
  let last = 0;
  for (const span of spans) {
    outside += patch.slice(last, span.start) + "\n";
    last = span.end;
  }
  outside += patch.slice(last);
  const stray = outside.match(
    /^(?:<{7}[^\S\n]*SEARCH\b.*|={7}(?:[^\S\n].*)?|>{7}[^\S\n]*REPLACE\b.*)$/m
  );
  if (stray) {
    throw new Error(
      `Found a marker line outside a valid block: "${truncate(stray[0], 80)}". ` +
        `Parsed ${blocks.length} valid block(s); the others are malformed ` +
        "(e.g. text after a marker, or a missing ======= or >>>>>>> REPLACE). " +
        "Each marker must be alone on its line: <<<<<<< SEARCH\ntext\n=======\nnew text\n>>>>>>> REPLACE"
    );
  }

  return blocks;
}

/**
 * Apply search/replace blocks to source text.
 *
 * @param source - Current text
 * @param blocks - Search/replace blocks
 * @param allowMultiple - If true, replace all occurrences; if false, fail on duplicate match
 * @param target - What the text is, for error messages (e.g. "issue description", "file")
 * @returns PatchResult or throws on error
 */
export function applySearchReplace(
  source: string,
  blocks: SearchReplaceBlock[],
  allowMultiple: boolean = false,
  target: string = "issue description"
): PatchResult {
  let current = source;
  let totalChanges = 0;
  const changeLines: string[] = [];

  for (const block of blocks) {
    // Empty SEARCH body would produce an empty regex that corrupts the description
    if (block.search.length === 0) {
      throw new Error(
        "Empty SEARCH block is not allowed. " +
        "Each SEARCH block must contain the text to find. " +
        "Block:\n---\n" + block.replace.slice(0, 200) + "\n---"
      );
    }
    // Patches arrive with "\n" line breaks, but a CRLF source (for example a file from a
    // Windows checkout) never contains a bare "\n".
    // Spell the patch with the source's own line break; a source that mixes both lets
    // each SEARCH line break match either style (REPLACE is written as given).
    let { search, replace } = block;
    const eol = sourceLineBreak(current);
    if (eol) {
      search = search.replace(/\r?\n/g, eol);
      replace = replace.replace(/\r?\n/g, eol);
    }
    // Count occurrences
    const escapedSearch = escapeRegex(search);
    const regex = new RegExp(eol ? escapedSearch : escapedSearch.replace(/\r?\n/g, "\\r?\\n"), "g");
    const occurrences = current.match(regex);

    if (!occurrences || occurrences.length === 0) {
      throw new Error(
        `Search text not found in ${target}. Search block:\n---\n${block.search.slice(0, 200)}${block.search.length > 200 ? "..." : ""}\n---`
      );
    }

    if (occurrences.length > 1 && !allowMultiple) {
      throw new Error(
        `Search text matches ${occurrences.length} times (expected exactly 1). ` +
          "Use 'allow_multiple: true' to replace all occurrences.\n" +
          `Search block:\n---\n${block.search.slice(0, 200)}${block.search.length > 200 ? "..." : ""}\n---`
      );
    }

    // Apply replacement
    let replaced = current.replace(regex, () => replace);
    // A replacement that only changes line breaks becomes identical once it is spelled
    // with the source's line break; keep it as written in that case.
    if (replaced === current && block.replace !== block.search) {
      replaced = current.replace(regex, () => block.replace);
    }

    // Detect no-op
    if (replaced === current) {
      throw new Error(
        `Replacement did not change the ${target} (identical result). Search block:\n---\n${block.search.slice(0, 200)}${block.search.length > 200 ? "..." : ""}\n---`
      );
    }

    const count = occurrences.length;
    totalChanges += count;
    changeLines.push(`Replaced ${count} occurrence(s): "${truncate(block.search, 60)}" → "${truncate(block.replace, 60)}"`);
    current = replaced;
  }

  const summary = changeLines.join("\n");

  // Generate preview diff
  const preview = createTwoFilesPatch("current", "updated", source, current);

  return {
    description: current,
    changes: totalChanges,
    summary,
    preview,
  };
}

/**
 * Apply a unified diff patch to source text.
 * Delegates to the `diff` library's applyPatch.
 */
export function applyUnifiedDiff(
  source: string,
  patch: string,
  target: string = "issue description"
): PatchResult {
// Validate the patch can be parsed first
  const parsed = parsePatch(patch);
  if (parsed.length === 0 || parsed.every((p) => p.hunks.length === 0)) {
    throw new Error(
      "Could not parse unified diff: no valid hunks found. " +
        "Expected format: '--- old\\n+++ new\\n@@ -line,count +line,count @@\\n context\\n-old\\n+new\\n'"
    );
  }

  const result = applyPatch(source, patch);
  if (result === false) {
    throw new Error(
      `Unified diff could not be applied to the current ${target}. ` +
        "The diff context may not match. Use 'dry_run: true' to debug."
    );
  }

  // Detect no-op: patch applied but nothing changed
  if (result === source) {
    throw new Error(
      `Unified diff applied but did not change the ${target}. ` +
        "The source text already matches the patched result."
    );
  }

  const changes = parsed.reduce(
    (sum, p) => sum + p.hunks.reduce((hSum, h) => hSum + h.lines.filter((l) => l.startsWith("-") || l.startsWith("+")).length, 0),
    0
  );

  // Generate preview of what actually changed
  const preview = createTwoFilesPatch("current", "updated", source, result);

  // Build summary from hunk headers
  const summaryLines: string[] = [];
  for (const p of parsed) {
    for (const hunk of p.hunks) {
      const added = hunk.lines.filter((l: string) => l.startsWith("+")).length;
      const removed = hunk.lines.filter((l: string) => l.startsWith("-")).length;
      summaryLines.push(`Hunk at line ${hunk.oldStart}: ${removed} removed, ${added} added`);
    }
  }

  return {
    description: result,
    changes,
    summary: summaryLines.join("\n"),
    preview,
  };
}

/** "\r\n" or "\n" when the text uses only that line break, undefined when it mixes both. */
function sourceLineBreak(text: string): "\r\n" | "\n" | undefined {
  const hasCrlf = text.includes("\r\n");
  const hasBareLf = /(?:^|[^\r])\n/.test(text);
  // Without any line break there is no style to follow: leave the patch as written.
  if (!hasCrlf && !hasBareLf) return undefined;
  if (hasCrlf && hasBareLf) return undefined;
  return hasCrlf ? "\r\n" : "\n";
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen) + "...";
}
