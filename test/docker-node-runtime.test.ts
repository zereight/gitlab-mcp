import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Oldest Node 22 release with the October 2026 security fixes, including the
// Brotli decoder fix. The published Docker image runs this runtime.
const MIN_NODE_22 = [22, 23, 4];

function parse(version: string): number[] {
  return version.split(".").map(Number);
}

function atLeast(version: number[], min: number[]): boolean {
  for (let i = 0; i < min.length; i++) {
    if (version[i] !== min[i]) return version[i] > min[i];
  }
  return true;
}

describe("Docker image Node runtime", () => {
  const dockerfile = readFileSync("Dockerfile", "utf8");
  const nodeTags = [...dockerfile.matchAll(/^FROM node:(\d+\.\d+\.\d+)-/gm)].map(m => m[1]);

  it("pins every node base image to an exact version", () => {
    const fromNode = dockerfile.match(/^FROM node:/gm) ?? [];
    assert.ok(nodeTags.length >= 2, "expected builder and release stages");
    assert.equal(nodeTags.length, fromNode.length);
  });

  it("uses a Node release with current security fixes", () => {
    for (const tag of nodeTags) {
      const v = parse(tag);
      if (v[0] === 22)
        assert.ok(atLeast(v, MIN_NODE_22), `node:${tag} is older than ${MIN_NODE_22.join(".")}`);
      else assert.ok(v[0] > 22, `node:${tag} is older than the supported 22.x line`);
    }
  });

  it("matches .nvmrc", () => {
    const nvmrc = readFileSync(".nvmrc", "utf8").trim();
    for (const tag of nodeTags) assert.equal(tag, nvmrc);
  });

  // The arm64 image is built under QEMU, where Node on Alpine can crash with
  // SIGILL and hang the build, so the release stage only copies files.
  it("runs no command in the release stage", () => {
    const releaseStage = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));
    assert.doesNotMatch(releaseStage, /^RUN /m);
    assert.match(releaseStage, /^COPY --from=builder \/app\/node_modules /m);
    // The last install in the builder decides which node_modules is copied.
    const builderStage = dockerfile.slice(0, dockerfile.lastIndexOf("\nFROM "));
    const runLines = builderStage.replace(/\\\n/g, " ").match(/^RUN .*$/gm) ?? [];
    const installs = runLines
      .flatMap(line => line.replace(/^RUN\s+(?:--\S+\s+)*/, "").split(/&&|\|\||;/))
      .map(command => command.trim())
      .filter(command => /^npm\s+(?:ci|install|i)\b/.test(command));
    assert.equal(installs.at(-1), "npm ci --ignore-scripts --omit=dev");
  });

  // node_modules is installed on glibc and copied to musl. That is only safe
  // while no production dependency ships or builds a native binary.
  it("has no platform-specific production dependency", () => {
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as {
      packages: Record<
        string,
        {
          dev?: boolean;
          hasInstallScript?: boolean;
          os?: string[];
          cpu?: string[];
          libc?: string[];
        }
      >;
    };
    const native = Object.entries(lock.packages)
      .filter(([path, pkg]) => path !== "" && !pkg.dev)
      .filter(([, pkg]) => pkg.hasInstallScript || pkg.os || pkg.cpu || pkg.libc)
      .map(([path]) => path);
    assert.deepEqual(native, []);
  });
});
