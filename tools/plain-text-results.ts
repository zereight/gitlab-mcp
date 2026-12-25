/** Tools whose result is a file or log, not JSON. `isRemote` is IS_REMOTE. */
export function isPlainTextToolResult(toolName: string, isRemote: boolean): boolean {
  return (
    toolName === "get_pipeline_job_output" ||
    toolName === "get_job_artifact_file" ||
    (toolName === "download_release_asset" && !isRemote)
  );
}
