import { readFileSync, statSync } from "node:fs";
import tls from "node:tls";

const EMPTY_FILE_CODE = "EMPTY";

export interface MtlsConfigInput {
  readonly certPath: string | undefined;
  readonly keyPath: string | undefined;
  readonly passphrase: string | undefined;
}

export interface MtlsCredentials {
  readonly cert: Buffer;
  readonly key: Buffer;
  readonly passphrase?: string;
}

export class MtlsConfigError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "MtlsConfigError";
    this.code = code;
  }
}

export interface MtlsPassphraseSource {
  readonly cliPassphrase: string | undefined;
  readonly envPassphrase: string | undefined;
  readonly filePath: string | undefined;
  readonly readFile: (filePath: string) => string;
  readonly warn: (message: string) => void;
}

export function readMtlsSecretFile(filePath: string): string {
  return readFileSync(filePath, { encoding: "utf8" });
}

function errnoCode(error: unknown): string {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return "EIO";
  }
  const code = error.code;
  return typeof code === "string" && code.length > 0 ? code : "EIO";
}

function nonEmptyTrimmed(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolve GITLAB_CLIENT_KEY_PASSPHRASE once at startup.
 * Precedence: --client-key-passphrase > GITLAB_CLIENT_KEY_PASSPHRASE > GITLAB_CLIENT_KEY_PASSPHRASE_FILE.
 * Never includes the passphrase value in warnings or thrown errors.
 */
export function resolveMtlsPassphrase(source: MtlsPassphraseSource): string | undefined {
  const inline =
    source.cliPassphrase !== undefined && source.cliPassphrase.length > 0
      ? source.cliPassphrase
      : source.envPassphrase !== undefined && source.envPassphrase.length > 0
        ? source.envPassphrase
        : undefined;
  const filePath = nonEmptyTrimmed(source.filePath);

  if (inline !== undefined) {
    if (filePath !== undefined) {
      source.warn(
        `Ignoring GITLAB_CLIENT_KEY_PASSPHRASE_FILE at ${filePath} because an inline client key passphrase is set`
      );
    }
    return inline;
  }
  if (filePath === undefined) {
    return undefined;
  }

  let raw: string;
  try {
    raw = source.readFile(filePath);
  } catch (error: unknown) {
    throw new MtlsConfigError(
      `Cannot load GITLAB_CLIENT_KEY_PASSPHRASE_FILE at ${filePath} (${errnoCode(error)})`,
      errnoCode(error)
    );
  }
  const stripped = raw.replace(/\r?\n$/, "");
  if (stripped.length === 0) {
    throw new MtlsConfigError(
      `Cannot load GITLAB_CLIENT_KEY_PASSPHRASE_FILE at ${filePath} (${EMPTY_FILE_CODE})`,
      EMPTY_FILE_CODE
    );
  }
  return stripped;
}

export interface LoadMtlsCredentialsOptions {
  readonly readBuffer?: (filePath: string) => Buffer;
  readonly statMode?: (filePath: string) => number | undefined;
  readonly warn?: (message: string) => void;
  readonly validateContext?: (credentials: MtlsCredentials) => void;
  readonly platform?: NodeJS.Platform;
}

function defaultStatMode(filePath: string): number | undefined {
  try {
    return statSync(filePath).mode;
  } catch {
    return undefined;
  }
}

function defaultValidateContext(credentials: MtlsCredentials): void {
  tls.createSecureContext({
    cert: credentials.cert,
    key: credentials.key,
    passphrase: credentials.passphrase,
  });
}

function readPemBuffer(
  label: string,
  filePath: string,
  readBuffer: (path: string) => Buffer
): Buffer {
  let content: Buffer;
  try {
    content = readBuffer(filePath);
  } catch (error: unknown) {
    const code = errnoCode(error);
    throw new MtlsConfigError(`Failed to read ${label} at ${filePath} (${code})`, code);
  }
  if (content.length === 0) {
    throw new MtlsConfigError(`${label} at ${filePath} is empty`, EMPTY_FILE_CODE);
  }
  return content;
}

/**
 * Validates and loads mTLS client credentials.
 * Returns undefined when neither cert nor key is configured.
 * Throws MtlsConfigError without ever embedding private key material or passphrases.
 */
export function loadMtlsCredentials(
  input: MtlsConfigInput,
  options: LoadMtlsCredentialsOptions = {}
): MtlsCredentials | undefined {
  const certPath = nonEmptyTrimmed(input.certPath);
  const keyPath = nonEmptyTrimmed(input.keyPath);
  const hasPassphrase = input.passphrase !== undefined && input.passphrase.length > 0;

  if (certPath === undefined && keyPath === undefined) {
    if (hasPassphrase) {
      throw new MtlsConfigError(
        "GITLAB_CLIENT_KEY_PASSPHRASE requires both GITLAB_CLIENT_CERT_PATH and GITLAB_CLIENT_KEY_PATH",
        "MTLS_INCOMPLETE_PAIR"
      );
    }
    return undefined;
  }

  if (certPath === undefined || keyPath === undefined) {
    throw new MtlsConfigError(
      "GITLAB_CLIENT_CERT_PATH and GITLAB_CLIENT_KEY_PATH must both be set together for mTLS",
      "MTLS_INCOMPLETE_PAIR"
    );
  }

  const readBuffer = options.readBuffer ?? (filePath => readFileSync(filePath));
  const cert = readPemBuffer("GITLAB_CLIENT_CERT_PATH", certPath, readBuffer);
  const key = readPemBuffer("GITLAB_CLIENT_KEY_PATH", keyPath, readBuffer);

  const platform = options.platform ?? process.platform;
  if (platform !== "win32" && options.warn) {
    const mode = (options.statMode ?? defaultStatMode)(keyPath);
    if (mode !== undefined && (mode & 0o077) !== 0) {
      options.warn(
        `GITLAB_CLIENT_KEY_PATH (${keyPath}) is readable by group or others (mode ${(mode & 0o777).toString(8)}); restrict permissions with chmod 600`
      );
    }
  }

  const credentials: MtlsCredentials = hasPassphrase
    ? { cert, key, passphrase: input.passphrase }
    : { cert, key };

  try {
    (options.validateContext ?? defaultValidateContext)(credentials);
  } catch (error: unknown) {
    const code = errnoCode(error);
    throw new MtlsConfigError(
      `Invalid mTLS client certificate or key pair (${certPath}, ${keyPath}; ${code}). Check that both files are valid PEM, match each other, and that GITLAB_CLIENT_KEY_PASSPHRASE is set if the key is encrypted.`,
      code
    );
  }

  return credentials;
}
