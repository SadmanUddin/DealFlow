import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = 'https://github.com/SadmanUddin/DealFlow';
const spdx = 'https://spdx.dev/Document';
const slsa = 'https://slsa.dev/provenance/v1';
const digestPattern = /^sha256:[a-f0-9]{64}$/;

export function verifyDigest(bytes, expected) {
  assert.match(expected, digestPattern);
  assert.equal(`sha256:${createHash('sha256').update(bytes).digest('hex')}`, expected, 'OCI content digest mismatch');
}

export function verifyStatement(statement, child, predicateType, release) {
  assert.ok(['https://in-toto.io/Statement/v0.1', 'https://in-toto.io/Statement/v1'].includes(statement._type));
  assert.equal(statement.predicateType, predicateType);
  assert.equal(statement.subject?.length, 1, 'Expected one platform subject');
  assert.deepEqual(statement.subject[0].digest, { sha256: child.slice(7) }, 'Attestation subject differs from platform digest');
  if (predicateType === spdx) {
    assert.equal(statement.predicate?.spdxVersion, 'SPDX-2.3');
    assert.equal(statement.predicate.SPDXID, 'SPDXRef-DOCUMENT');
    assert.ok(statement.predicate.packages?.length > 0, 'Empty SBOM');
    const ids = statement.predicate.packages.map(p => p.SPDXID);
    assert.ok(ids.every(id => typeof id === 'string' && id.startsWith('SPDXRef-')));
    assert.equal(new Set(ids).size, ids.length, 'Duplicate SBOM package identifiers');
    return;
  }
  assert.equal(predicateType, slsa, 'Unsupported provenance format');
  const definition = statement.predicate?.buildDefinition;
  assert.equal(definition?.buildType, 'https://github.com/moby/buildkit/blob/master/docs/attestations/slsa-definitions.md');
  const request = definition.externalParameters?.request;
  for (const args of [request?.args, request?.root?.request?.args]) {
    assert.equal(args?.['label:org.opencontainers.image.source'], source);
    assert.equal(args?.['label:org.opencontainers.image.revision'], release.commit);
    assert.equal(args?.['label:org.opencontainers.image.version'], release.version);
  }
  const vcs = request.root.request.args;
  assert.equal(vcs['vcs:source'], source);
  assert.equal(vcs['vcs:revision'], release.commit, 'Provenance source revision differs or working tree was dirty');
}

export function verifyIndex(index, platforms) {
  assert.equal(index.mediaType, 'application/vnd.oci.image.index.v1+json');
  const runnable = index.manifests.filter(m => m.platform?.os === 'linux');
  assert.deepEqual(runnable.map(m => m.platform.architecture).sort(), [...platforms].sort());
  for (const manifest of index.manifests) {
    assert.match(manifest.digest, digestPattern);
    if (manifest.platform.os !== 'linux') {
      assert.equal(manifest.platform.os, 'unknown');
      assert.equal(manifest.platform.architecture, 'unknown');
      assert.equal(manifest.annotations?.['vnd.docker.reference.type'], 'attestation-manifest');
      assert.ok(runnable.some(m => m.digest === manifest.annotations['vnd.docker.reference.digest']));
    }
  }
  for (const child of runnable) {
    assert.equal(index.manifests.filter(m => m.annotations?.['vnd.docker.reference.digest'] === child.digest).length, 1);
  }
  return runnable;
}

function main(record, destination) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  execFileSync('jq', ['-e', '-f', `${root}/scripts/release-record.jq`, record], { stdio: 'pipe' });
  const release = JSON.parse(readFileSync(record, 'utf8'));
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  const oras = process.env.DEALFLOW_ORAS_BIN || 'oras';
  const save = (name, bytes) => {
    writeFileSync(path.join(destination, name), bytes, { mode: 0o600 });
    return JSON.parse(bytes);
  };
  for (const role of ['backend', 'frontend', 'clamav']) {
    const image = release.images[role];
    const [repo, digest] = image.split('@');
    const manifest = (hash, name) => {
      const bytes = execFileSync('docker', ['buildx', 'imagetools', 'inspect', '--raw', `${repo}@${hash}`], { maxBuffer: 32 * 1024 * 1024 });
      verifyDigest(bytes, hash);
      return save(name, bytes);
    };
    const blob = (hash, name) => {
      assert.match(hash, digestPattern);
      const target = path.join(destination, name);
      execFileSync(oras, ['blob', 'fetch', '--output', target, `${repo}@${hash}`], { stdio: 'pipe' });
      const bytes = readFileSync(target);
      verifyDigest(bytes, hash);
      return save(name, bytes);
    };
    const index = manifest(digest, `${role}-index.json`);
    const children = verifyIndex(index, role === 'clamav' ? ['amd64'] : ['amd64', 'arm64']);
    for (const child of children) {
      const arch = child.platform.architecture;
      const runtime = manifest(child.digest, `${role}-${arch}-manifest.json`);
      const config = blob(runtime.config.digest, `${role}-${arch}-config.json`);
      assert.equal(config.os, 'linux');
      assert.equal(config.architecture, arch);
      assert.match(config.config.User, /^[1-9][0-9]*:[1-9][0-9]*$/);
      const labels = config.config.Labels;
      assert.equal(labels['org.opencontainers.image.source'], source);
      assert.equal(labels['org.opencontainers.image.revision'], release.commit);
      assert.equal(labels['org.opencontainers.image.version'], release.version);
      const ref = index.manifests.find(m => m.annotations?.['vnd.docker.reference.digest'] === child.digest);
      const attestations = manifest(ref.digest, `${role}-${arch}-attestations.json`);
      for (const [type, name] of [[spdx, 'sbom'], [slsa, 'provenance']]) {
        const layers = attestations.layers.filter(l => l.annotations?.['in-toto.io/predicate-type'] === type);
        assert.equal(layers.length, 1, `Expected one ${name} for ${role}/${arch}`);
        const statement = blob(layers[0].digest, `${role}-${arch}-${name}.json`);
        verifyStatement(statement, child.digest, type, release);
      }
      console.log(`${role} linux/${arch}: OCI digests, SBOM, provenance and source identity verified`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 4, 'Usage: verify-release-evidence.mjs RELEASE.json EVIDENCE_DIRECTORY');
  main(process.argv[2], process.argv[3]);
}
