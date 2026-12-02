# OAuth2 Authentication Setup Guide

This guide explains how to set up OAuth2 authentication for the GitLab MCP server.

## Why Use OAuth2?

OAuth2 provides several advantages over personal access tokens:

- **Better Security**: Tokens are obtained through a secure browser-based flow
- **Automatic Token Refresh**: Tokens are automatically refreshed when they expire
- **Scoped Access**: You can limit what the application can access
- **Easy Revocation**: You can revoke access from your GitLab settings at any time

## Prerequisites

- A GitLab account (GitLab.com or self-hosted GitLab instance)
- Node.js installed on your machine
- The GitLab MCP server installed:

  ```bash
  brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp
  brew install zereight/gitlab-mcp/zereight-mcp-gitlab
  ```

  Or with npm:

  ```bash
  npm install -g @zereight/mcp-gitlab
  ```

> ⚠️ **Important**: OAuth is designed for **local/desktop environments** (e.g., Claude Desktop, VS Code). For **Docker deployments**, use [Personal Access Token](https://github.com/zereight/gitlab-mcp/blob/main/README.md#using-personal-access-token-traditional) instead, as OAuth requires browser-based authentication and a local callback server which does not work properly in containerized environments.

## Step 1: Create a GitLab OAuth Application

1. **Log in to your GitLab instance** (e.g., https://gitlab.com)

2. **Navigate to Applications**:

   - Click on your profile picture in the top right
   - Select **Settings** (or **Preferences**)
   - In the left sidebar, click **Applications**

   ![alt text](<../img/step 2.png>)

3. **Create a new application**:

   - Click **Add new application** (or **New application**)
   - Fill in the details:
     - **Name**: `GitLab MCP Server` (or any name you prefer)
     - **Redirect URI**: `http://127.0.0.1:8888/callback`
       - Note: If you want to use a different port, update this URI accordingly
     - **Confidential**:
       - **Unchecked (recommended for desktop/CLI apps)**: Uses PKCE for security, no client secret needed
       - **Checked (for server environments)**: Requires client secret, provides additional security for server-side apps
     - **Scopes**: Select the following scope:
       - `api` - Grants complete read/write access to the API (includes all necessary permissions)

   ![alt text](<../img/step 3.png>)

4. **Save the application**:

   - Click **Save application**
   - **Important**: Copy the **Application ID** - you'll need this as your `GITLAB_OAUTH_CLIENT_ID`
   - **For Confidential apps**: Also copy the **Secret** - you'll need this as `GITLAB_OAUTH_CLIENT_SECRET`

   ![alt text](<../img/step 4.png>)
   ![alt text](<../img/step 5.png>)

## Step 2: Configure the MCP Server

### For Claude Desktop App

Edit your Claude configuration file:

**macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`

**Windows**: `%APPDATA%\Claude\claude_desktop_config.json`

**Linux**: `~/.config/Claude/claude_desktop_config.json`

Add or update the GitLab MCP server configuration:

```json
{
  "mcpServers": {
    "gitlab": {
      "command": "zereight-mcp-gitlab",
      "env": {
        "GITLAB_USE_OAUTH": "true",
        "GITLAB_OAUTH_CLIENT_ID": "your_application_id_here",
        "GITLAB_OAUTH_CLIENT_SECRET": "your_client_secret_here",
        "GITLAB_OAUTH_REDIRECT_URI": "http://127.0.0.1:8888/callback",
        "GITLAB_API_URL": "https://gitlab.com/api/v4"
      }
    }
  }
}
```

> **Note**: `GITLAB_OAUTH_CLIENT_SECRET` is only required if you checked "Confidential" when creating your GitLab OAuth application. For non-confidential (public) apps, you can omit this variable.

### For Self-Hosted GitLab

If you're using a self-hosted GitLab instance, update the `GITLAB_API_URL`:

```json
{
  "mcpServers": {
    "gitlab": {
      "command": "zereight-mcp-gitlab",
      "env": {
        "GITLAB_USE_OAUTH": "true",
        "GITLAB_OAUTH_CLIENT_ID": "your_application_id_here",
        "GITLAB_OAUTH_CLIENT_SECRET": "your_client_secret_here",
        "GITLAB_OAUTH_REDIRECT_URI": "http://127.0.0.1:8888/callback",
        "GITLAB_API_URL": "https://your-gitlab-instance.com/api/v4"
      }
    }
  }
}
```

## Step 3: First-Time Authentication

1. **Start the MCP server** (or restart Claude if using Claude Desktop)

2. **On the first tool call**, the server will:

   - Detect that no OAuth token exists
   - Start a local HTTP server on port 8888
   - Automatically open your default browser to the GitLab authorization page

3. **In your browser**:

   - You'll see the GitLab authorization page
   - Review the requested permissions
   - Click **Authorize** to grant access

4. **After authorization**:

   - You'll be redirected to a success page
   - You can close the browser window
   - The token is securely saved to `~/.gitlab-mcp-token.json`

5. **The MCP server is now authenticated** and ready to use!

## Standalone device-flow auth command

The localhost callback flow above is unchanged. For SSO browser profiles, remote shells, or background MCP clients, obtain a token first with a standalone command (GitLab **17.9+** Device Authorization Grant; 17.2–17.8 require the `oauth2_device_grant_flow` feature flag):

```bash
zereight-mcp-gitlab auth --client-id YOUR_APPLICATION_ID
```

Self-managed GitLab:

```bash
zereight-mcp-gitlab auth \
  --client-id YOUR_APPLICATION_ID \
  --api-url https://gitlab.example.com/api/v4
```

What it does:

1. Prints a GitLab URL and user code (no default browser is opened)
2. You authorize in any already-authenticated browser
3. The command polls until authorization completes
4. The token is stored at the same path as the callback flow (`~/.gitlab-mcp-token.json` or `GITLAB_OAUTH_TOKEN_PATH`)

Then start the MCP server with `GITLAB_USE_OAUTH=true` and the same `GITLAB_OAUTH_CLIENT_ID`. If you used `--token-path`, set `GITLAB_OAUTH_TOKEN_PATH` to that path as well. The server reuses and refreshes that token. It does **not** switch the server's default OAuth path to device flow.

A public (non-confidential) OAuth application is recommended. `GITLAB_OAUTH_REDIRECT_URI` is still required when creating the GitLab application, but device flow does not use the localhost callback.

Older GitLab instances without `/oauth/authorize_device` should keep using a Personal Access Token.

```bash
zereight-mcp-gitlab auth --help
```

## Token Storage

The OAuth token is stored in a JSON file with restricted permissions (readable only by you):

- **Default location**: `~/.gitlab-mcp-token.json`
- **Custom location**: Set `GITLAB_OAUTH_TOKEN_PATH` environment variable

The token file contains:

- Access token
- Refresh token (if provided)
- Expiry time
- Token type

## Token Refresh

The MCP server automatically handles token refresh:

- Checks token expiry before each API request
- Automatically refreshes the token if it's expired (or will expire within 5 minutes)
- If refresh fails, it will restart the OAuth flow

## External Token Script

If another tool already manages OAuth credentials, let gitlab-mcp ask that tool
for a token:

```bash
GITLAB_USE_OAUTH=true \
GITLAB_OAUTH_TOKEN_SCRIPT="coder external-auth access-token gitlab"
```

The script must print an access token to stdout. JSON output with an
`access_token` or `token` field is also accepted. When this is set, gitlab-mcp
skips the browser flow and token file refresh.

## Using a Different Port

If port 8888 is already in use, you can use a different port:

1. Update the **Redirect URI** in your GitLab OAuth application:

   ```
   http://127.0.0.1:9999/callback
   ```

2. Update the `GITLAB_OAUTH_REDIRECT_URI` environment variable:
   ```json
   {
     "env": {
       "GITLAB_OAUTH_REDIRECT_URI": "http://127.0.0.1:9999/callback"
     }
   }
   ```

## Troubleshooting

### Browser doesn't open automatically

If the browser doesn't open automatically:

1. Look for the authorization URL in the server logs
2. Manually copy and paste the URL into your browser

### Port already in use (Multiple Claude Sessions)

**New in v2.0.8+**: The MCP server now supports multiple Claude sessions running simultaneously!

When you start a new Claude session while an OAuth server is already running:

1. The new instance automatically detects that the port is in use
2. It connects to the existing OAuth server as a client
3. The existing server opens a new browser window for authentication
4. Each session gets its own token independently

**What this means for you**:

- You can run multiple Claude sessions without port conflicts
- Each session will trigger its own OAuth flow
- The first session that starts becomes the OAuth server
- Subsequent sessions connect to it as clients
- All sessions can authenticate independently
- Sessions must run as the same OS user with the same home directory: the first session writes a per-process key to `~/.gitlab-mcp-oauth-<port>.key` (readable only by that user), and other sessions send it with each request
- A session that cannot read the key fails with "cannot connect to existing OAuth server"; give it a different port. Releases that predate the key cannot share a callback server with newer ones either
- The callback server only answers requests addressed to `127.0.0.1`, `localhost`, `[::1]`, or the host in `GITLAB_OAUTH_REDIRECT_URI`

**If you still want to use a different port**:

1. Change the port as described in "Using a Different Port" above
2. Or stop the process using port 8888

### Invalid redirect URI

If you see a "redirect URI mismatch" error:

1. Verify that the redirect URI in your GitLab OAuth application exactly matches the one in your configuration
2. Make sure to include the `/callback` path

### "GitLab redirected the request to ..."

Requests to GitLab's OAuth endpoints carry the client secret, codes or refresh tokens, so
the server does not follow a redirect from them. If the token exchange or refresh fails
with this message:

1. Set `GITLAB_API_URL` to the address that serves `/oauth` directly, for example
   `https://gitlab.example.com` instead of an `http://` URL that redirects to it
2. Check that no proxy in front of GitLab redirects `/oauth/token`

### Token file permissions

If you see permissions errors:

1. The token file is automatically created with restricted permissions (0600)
2. Make sure your user has write access to the directory where the token file is stored

### Clearing tokens

To force re-authentication, delete the token file:

```bash
rm ~/.gitlab-mcp-token.json
```

Then restart the MCP server and invoke any GitLab tool to go through the OAuth flow again.

## Revoking Access

To revoke the MCP server's access to your GitLab account:

1. Go to your GitLab **User Settings** → **Applications**
2. Find the **Authorized applications** section
3. Find "GitLab MCP Server" (or whatever name you used)
4. Click **Revoke**
5. Delete the local token file: `rm ~/.gitlab-mcp-token.json`

## Security Best Practices

1. **Keep your Client ID confidential**: While it's not a secret, don't share it unnecessarily
2. **Don't share your token file**: The `~/.gitlab-mcp-token.json` file contains your access token
3. **Use scoped access**: Only grant the scopes your application needs
4. **Regularly review authorized applications**: Periodically check your authorized applications in GitLab
5. **Revoke access when done**: If you stop using the MCP server, revoke its access

## Confidential vs Non-Confidential Applications

When creating your GitLab OAuth application, you can choose between two types:

| Feature         | Confidential                            | Non-Confidential (Public) |
| --------------- | --------------------------------------- | ------------------------- |
| Client Secret   | Required (`GITLAB_OAUTH_CLIENT_SECRET`) | Not needed                |
| Security Method | Client secret + PKCE                    | PKCE only                 |
| Use Case        | Server-side applications                | Desktop/CLI applications  |
| Secret Storage  | Must store secret securely              | No secret to protect      |
| Recommendation  | When you control the server             | **Recommended for MCP**   |

### When to Use Each Type

**Non-Confidential (Recommended for MCP):**

- Desktop applications like Claude Desktop
- CLI tools and local development
- Any environment where you cannot securely store a client secret
- Uses PKCE (Proof Key for Code Exchange) for security

> **Why Recommended?** Per [RFC 8252 (OAuth 2.0 for Native Apps)](https://datatracker.ietf.org/doc/html/rfc8252), native applications (desktop/CLI apps) cannot securely store client secrets, so public clients with PKCE are recommended.

**Confidential:**

- Server-side applications where you can securely store secrets
- Enterprise deployments with strict security requirements
- When your organization requires client secret authentication

## Comparison with Personal Access Tokens

| Feature          | OAuth2                      | Personal Access Token   |
| ---------------- | --------------------------- | ----------------------- |
| Setup complexity | Medium (requires OAuth app) | Low (just create token) |
| Security         | Better (browser-based flow) | Good (manual token)     |
| Token rotation   | Automatic                   | Manual                  |
| Revocation       | Easy (from GitLab UI)       | Manual (delete token)   |
| Expiration       | Configurable                | Configurable            |
| Scoping          | Application-level           | User-level              |

## Additional Configuration Options

### Custom Token Storage Path

```json
{
  "env": {
    "GITLAB_OAUTH_TOKEN_PATH": "/path/to/custom/token.json"
  }
}
```

### Read-Only Mode

You can combine OAuth with read-only mode:

```json
{
  "env": {
    "GITLAB_USE_OAUTH": "true",
    "GITLAB_OAUTH_CLIENT_ID": "your_client_id",
    "GITLAB_PERMISSION_MODE": "readonly"
  }
}
```

### Project Restrictions

You can restrict access to specific projects:

```json
{
  "env": {
    "GITLAB_USE_OAUTH": "true",
    "GITLAB_OAUTH_CLIENT_ID": "your_client_id",
    "GITLAB_ALLOWED_PROJECT_IDS": "123,456,789"
  }
}
```
