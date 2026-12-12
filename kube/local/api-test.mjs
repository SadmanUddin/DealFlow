import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';

const kubeconfig = process.argv[2];
const args = ['--kubeconfig', kubeconfig, '--context', 'kind-dealflow-test', '-n', 'dealflow-test'];
const origin = 'http://dealflow.test:8080';
const host = 'dealflow.test:8080';
const kubectl = (...command) => execFileSync('kubectl', [...args, ...command], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000,
}).trim();
const postgres = sql => execFileSync('kubectl', [...args, 'exec', '-i', 'deployment/dealflow-postgres', '--',
  'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'dealflow_fixture', '-d', 'dealflow_kube_test'], {
  input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 15_000,
}).trim();

const request = async (path, status, { session, method = 'GET', json, form, csrf = true, requestOrigin = origin } = {}) => {
  const headers = { host, origin: requestOrigin, 'user-agent': 'DealFlowIsolatedTest/1.0' };
  if (session) {
    headers.cookie = session.cookie;
    if (csrf) headers['x-csrf-token'] = session.csrf;
  }
  let body;
  if (json) {
    headers['content-type'] = 'application/json';
    body = Buffer.from(JSON.stringify(json));
  }
  if (form) {
    const encoded = new Response(form);
    headers['content-type'] = encoded.headers.get('content-type');
    body = Buffer.from(await encoded.arrayBuffer());
  }
  if (body) headers['content-length'] = String(body.length);
  const response = await new Promise((resolve, reject) => {
    const client = httpRequest({ hostname: '127.0.0.1', port: 8080, path, method, headers,
      signal: AbortSignal.timeout(20_000) }, async incoming => {
      try {
        const chunks = [];
        for await (const chunk of incoming) chunks.push(chunk);
        resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode, headers: incoming.headers }));
      } catch (error) {
        reject(error);
      }
    });
    client.on('error', reject);
    client.end(body);
  });
  if (response.status !== status) {
    const code = response.headers.get('content-type')?.includes('application/json')
      ? (await response.json()).code : undefined;
    throw new Error(`${method} ${path} returned ${response.status}, expected ${status}${code ? ' (' + code + ')' : ''}`);
  }
  return response;
};
const eventually = async (name, check) => {
  for (let attempt = 0; attempt < 45; attempt++) {
    if (await check()) return;
    await wait(2000);
  }
  throw new Error(`Timed out waiting for ${name}`);
};

assert.match(await (await request('/marketplace', 200)).text(), /<html/i);
await request('/api/auth/me', 401);
await request('/api/listings', 403, { requestOrigin: 'https://other.invalid' });
console.log('SPA, anonymous auth denial and cross-origin rejection passed');

const random = randomUUID();
const password = `Synthetic-${random}-Test!`;
const signIn = async (role) => {
  const email = `kube-${random}-${role}@example.test`;
  await request('/api/auth/sign-up', 202, { method: 'POST', json: { name: `Fixture ${role}`, email, password, role } });
  // Synthetic verification is scoped to the disposable PostgreSQL fixture.
  postgres(`UPDATE public.users SET email_verified=true WHERE email='${email}';`);
  const response = await request('/api/auth/sign-in', 200, { method: 'POST', json: { email, password } });
  const result = await response.json();
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  assert(cookie?.startsWith('token='));
  assert(result.csrfToken);
  assert(Number.isSafeInteger(result.user.id));
  return { cookie, csrf: result.csrfToken, id: result.user.id };
};
const seller = await signIn('seller');
const buyer = await signIn('buyer');
const listingPayload = { title: `Kubernetes fixture ${random}`, description: 'Synthetic business listing for marketplace validation.', currency: 'EUR' };
await request('/api/listings', 403, { session: seller, method: 'POST', json: listingPayload, csrf: false });
const { listing } = await (await request('/api/listings', 201, { session: seller, method: 'POST', json: listingPayload })).json();
assert(Number.isSafeInteger(listing.id));
postgres(`UPDATE public.business_listings SET status='published', published_at=now() WHERE id=${listing.id};`);
await request('/api/listings', 200);
await request(`/api/listings/${listing.id}`, 200);
await request('/api/auth/me', 200, { session: buyer });
const { conversation } = await (await request('/api/conversations', 201, {
  session: buyer, method: 'POST', json: { listingId: listing.id },
})).json();
assert(Number.isSafeInteger(conversation.id));
const apiPods = JSON.parse(kubectl('get', 'pods', '-l', 'app.kubernetes.io/component=backend', '-o', 'json'))
  .items.filter(pod => !pod.metadata.deletionTimestamp && pod.status.conditions?.some(condition =>
    condition.type === 'Ready' && condition.status === 'True'));
assert(apiPods.length > 0);
for (const pod of apiPods) {
  const script = `const cookie = (await process.stdin.toArray()).join('').trim();
    const response = await fetch('http://127.0.0.1:3000/api/auth/me', {headers:{cookie}});
    if (!response.ok) process.exit(1);
    console.log((await response.json()).user.id);`;
  const id = execFileSync('kubectl', [...args, 'exec', '-i', pod.metadata.name, '--',
    '/usr/local/bin/node', '--input-type=module', '-e', script], {
    input: buyer.cookie, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 15_000,
  }).trim();
  assert.equal(Number(id), buyer.id);
}
console.log(`The same authenticated session worked on ${apiPods.length} API replicas`);
console.log('Sign-up, sign-in, session, CSRF, marketplace listing and conversation passed');

const documents = `/api/conversations/${conversation.id}/documents`;
const upload = async (contents, filename, contentType) => {
  const form = new FormData();
  form.set('file', new Blob([contents], { type: contentType }), filename);
  const { document } = await (await request(documents, 201, { session: seller, method: 'POST', form })).json();
  assert(Number.isSafeInteger(document.id));
  assert.equal(document.status, 'pending');
  return document.id;
};
const docState = id => postgres(`SELECT status FROM public.conversation_documents WHERE id=${id};`);
const clean = '%PDF-1.7\nSynthetic document for integration\n%%EOF\n';
const cleanId = await upload(clean, 'fixture.pdf', 'application/pdf');
await eventually('clean scan', () => docState(cleanId) === 'available');
assert.equal(await (await request(`${documents}/${cleanId}/download`, 200, { session: buyer })).text(), clean);
await request(`${documents}/${cleanId}/download`, 401);

// EICAR is a harmless and standardized antivirus test pattern.
const eicar = 'X5O!P%@AP[4' + String.fromCharCode(92) + 'PZX54(P^)7CC)7}$' +
  'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
const eicarId = await upload(eicar, 'antivirus-test.csv', 'text/csv');
await eventually('EICAR rejection', () => docState(eicarId) === 'rejected');
await request(`${documents}/${eicarId}/download`, 404, { session: buyer });
console.log('Document upload, clean scan, byte-for-byte download and EICAR rejection passed');

const pvc = 'signatures-dealflow-clamav-0';
const volumeId = kubectl('get', 'pvc', pvc, '-o', 'jsonpath={.metadata.uid}');
const signatureHash = () => kubectl('exec', 'dealflow-clamav-0', '-c', 'clamd', '--',
  'sha256sum', '/var/lib/clamav/main.cvd');
const before = signatureHash();
let retryId;
try {
  kubectl('scale', 'statefulset/dealflow-clamav', '--replicas=0');
  if (kubectl('get', 'pod', 'dealflow-clamav-0', '--ignore-not-found', '-o', 'name')) {
    kubectl('wait', '--for=delete', 'pod/dealflow-clamav-0', '--timeout=80s');
  }
  retryId = await upload(clean, 'retry.pdf', 'application/pdf');
  await eventually('scanner retry recorded', () => Number(postgres(
    `SELECT attempts FROM public.outbox_events WHERE type='document.scan' AND payload->>'documentId'='${retryId}' AND status='pending';`,
  )) > 0);
  assert.equal(docState(retryId), 'pending');
  await request(`${documents}/${retryId}/download`, 404, { session: buyer });
} finally {
  kubectl('scale', 'statefulset/dealflow-clamav', '--replicas=1');
  kubectl('rollout', 'status', 'statefulset/dealflow-clamav', '--timeout=150s');
}
await eventually('scan after scanner recovery', () => docState(retryId) === 'available');
assert.equal(await (await request(`${documents}/${retryId}/download`, 200, { session: buyer })).text(), clean);
assert.equal(kubectl('get', 'pvc', pvc, '-o', 'jsonpath={.metadata.uid}'), volumeId);
assert.equal(signatureHash(), before);
console.log('Scanner outage, fail-closed download, queued retry, recovery and PVC persistence passed');
