/** The configured GitLab API URLs, read from --api-url or GITLAB_API_URL once at module load. */
import { cliArgs, getConfig } from "./config.js";
import {
  configuredApiUrlErrors,
  parseConfiguredGitLabApiUrls,
  type ApiUrlSource,
} from "./utils/url.js";

// Userinfo is dropped here, before the client pool or any request URL is built.
export const CONFIGURED_GITLAB_API_URLS = parseConfiguredGitLabApiUrls(
  getConfig("api-url", "GITLAB_API_URL") || "https://gitlab.com"
);
export const API_URL_SOURCE: ApiUrlSource = cliArgs["api-url"] ? "--api-url" : "GITLAB_API_URL";
export const GITLAB_API_URLS = CONFIGURED_GITLAB_API_URLS.urls;
export const GITLAB_API_URL = GITLAB_API_URLS[0];

// Checked before the first request: a fetch error would print an entry that
// does not parse, and that entry can be the start of a password. A value with
// a comma that may be inside a password is refused as a whole (#876). The
// server, the human CLI (`run`, `doctor`), and `auth` all apply this check.
export function configuredGitLabApiUrlErrors(): string[] {
  const configured = getConfig("api-url", "GITLAB_API_URL");
  return configured === undefined ? [] : configuredApiUrlErrors(API_URL_SOURCE, configured);
}
