import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { verifyDigest, verifyIndex, verifyStatement } from './verify-release-evidence.mjs';

const child = `sha256:${'1'.repeat(64)}`;
const release = { commit: 'a'.repeat(40), version: '1.1.3' };
const args = {
  'label:org.opencontainers.image.source': 'https://github.com/SadmanUddin/DealFlow',
  'label:org.opencontainers.image.revision': release.commit,
  'label:org.opencontainers.image.version': release.version,
  'vcs:source': 'https://github.com/SadmanUddin/DealFlow',
  'vcs:revision': release.commit,
};
const provenance = () => ({
  _type: 'https://in-toto.io/Statement/v0.1',
  predicateType: 'https://slsa.dev/provenance/v1',
  subject: [{ digest: { sha256: child.slice(7) } }],
  predicate: { buildDefinition: {
    buildType: 'https://github.com/moby/buildkit/blob/master/docs/attestations/slsa-definitions.md',
    externalParameters: { request: { args: { ...args }, root: { request: { args: { ...args } } } } },
  } },
});

test('requires byte-for-byte OCI content identity', () => {
  const bytes = Buffer.from('qualified content');
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  verifyDigest(bytes, digest);
  assert.throws(() => verifyDigest(Buffer.from('tampered content'), digest));
});
test('accepts provenance bound to the exact platform and reviewed source', () => {
  verifyStatement(provenance(), child, provenance().predicateType, release);
});
test('rejects transplanted attestations and additional subjects', () => {
  const statement = provenance();
  assert.throws(() => verifyStatement(statement, `sha256:${'2'.repeat(64)}`, statement.predicateType, release));
  statement.subject.push(statement.subject[0]);
  assert.throws(() => verifyStatement(statement, child, statement.predicateType, release));
});
test('rejects dirty source and mismatched version claims', () => {
  const statement = provenance();
  statement.predicate.buildDefinition.externalParameters.request.root.request.args['vcs:revision'] += '-dirty';
  assert.throws(() => verifyStatement(statement, child, statement.predicateType, release));
  assert.throws(() => verifyStatement(provenance(), child, statement.predicateType, { ...release, version: '1.1.4' }));
});
test('rejects empty or ambiguous SPDX inventories', () => {
  const statement = { ...provenance(), predicateType: 'https://spdx.dev/Document', predicate: {
    spdxVersion: 'SPDX-2.3', SPDXID: 'SPDXRef-DOCUMENT', packages: [],
  } };
  assert.throws(() => verifyStatement(statement, child, statement.predicateType, release));
  statement.predicate.packages = [{ SPDXID: 'SPDXRef-package' }];
  verifyStatement(statement, child, statement.predicateType, release);
  statement.predicate.packages.push(statement.predicate.packages[0]);
  assert.throws(() => verifyStatement(statement, child, statement.predicateType, release));
});
test('requires the complete supported platform inventory and one attestation per child', () => {
  const index = { mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [
    { digest: child, platform: { os: 'linux', architecture: 'amd64' } },
    { digest: `sha256:${'2'.repeat(64)}`, platform: { os: 'unknown', architecture: 'unknown' }, annotations: {
      'vnd.docker.reference.type': 'attestation-manifest', 'vnd.docker.reference.digest': child,
    } },
  ] };
  verifyIndex(index, ['amd64']);
  assert.throws(() => verifyIndex(index, ['amd64', 'arm64']));
  index.manifests.pop();
  assert.throws(() => verifyIndex(index, ['amd64']));
});
