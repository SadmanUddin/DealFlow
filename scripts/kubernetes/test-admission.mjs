import {execFileSync as exec} from 'node:child_process';
import {assertLocalFixture} from './local-fixture.mjs';
const config = process.argv[2];
assertLocalFixture(config);
const run = (args, input) => exec('kubectl',['--kubeconfig',config,'--context','kind-dealflow-test',...args],{input,encoding:'utf8',stdio:['pipe','pipe','pipe']});
const source = JSON.parse(run(['-n','dealflow-test','get','deploy','dealflow-backend','-o','json'])).spec.template;
const pod = {apiVersion:'v1',kind:'Pod',metadata:{name:'admission-probe',namespace:'dealflow-test'},spec:source.spec};
const clone = () => structuredClone(pod);
const isDenial = e => /denied (?:the )?request|is forbidden/i.test(e.stderr ?? '') &&
 !/failed calling webhook|context deadline exceeded|connection refused/i.test(e.stderr ?? '');
function attempt(name, p, accepted, reason) {
 try {run(['create','--dry-run=server','-f','-'],JSON.stringify(p)); if (!accepted) throw Error(`${name}: unexpected admission`);}
 catch(e) {if (accepted || !isDenial(e) || !e.stderr.includes(reason)) throw e;}
 console.log(`${name}: PASS`);
}
attempt('approved signed image',pod,true);
for(const namespace of ['dealflow-test','dealflow-ingress']) {
 const workloads=JSON.parse(run(['-n',namespace,'get','pods','-o','json'])).items;
 for(const workload of workloads) {
  const probe={apiVersion:'v1',kind:'Pod',metadata:{name:'admission-existing-workload',namespace},spec:workload.spec};
  attempt(`existing workload ${namespace}/${workload.spec.containers[0].name}`,probe,true);
 }
}

for (const [name, mutate, reason] of [
 ['mutable tag',p=>p.spec.containers[0].image='ghcr.io/sadmanuddin/dealflow-backend:latest','approved immutable'],
 ['unapproved registry',p=>p.spec.containers[0].image='docker.io/library/alpine@sha256:'+'1'.repeat(64),'approved immutable'],
 ['unsigned image',p=>p.spec.containers[0].image='ghcr.io/sadmanuddin/dealflow-backend@sha256:'+'1'.repeat(64),'approved immutable'],
 ['root UID',p=>p.spec.containers[0].securityContext.runAsUser=0,'forbidden'],
 ['privileged',p=>{p.spec.containers[0].securityContext.privileged=true;p.spec.containers[0].securityContext.allowPrivilegeEscalation=true;},'forbidden'],
 ['host mount',p=>p.spec.volumes.push({name:'host',hostPath:{path:'/etc'}}),'forbidden'],
 ['no resources',p=>delete p.spec.containers[0].resources,'requests and limits'],
 ['writable root',p=>p.spec.containers[0].securityContext.readOnlyRootFilesystem=false,'restricted read-only'],
 ['host network',p=>p.spec.hostNetwork=true,'forbidden'],
 ['API token',p=>p.spec.automountServiceAccountToken=true,'API tokens'],
 ['init container bypass',p=>{const c=structuredClone(p.spec.containers[0]);for(const k of ['startupProbe','readinessProbe','livenessProbe','lifecycle'])delete c[k];p.spec.initContainers=[{...c,name:'bad-init',image:'busybox:latest'}];},'approved immutable'],
 ['unrelated namespace',p=>{p.metadata.namespace='default';p.spec.serviceAccountName='default';p.spec.containers[0].image='busybox:latest';},'approved immutable'],
]) {const p=clone();mutate(p);attempt(name,p,false,reason);}
for (const [name,mutate,reason] of [
 ['cluster-wide root restriction',p=>p.spec.containers[0].securityContext.runAsUser=0,'restricted read-only'],
 ['cluster-wide host mount restriction',p=>p.spec.volumes.push({name:'host',hostPath:{path:'/etc'}}),'Host filesystem'],
 ['cluster-wide resource requirement',p=>delete p.spec.containers[0].resources,'requests and limits'],
]) {const p=clone();p.metadata.namespace='default';p.spec.serviceAccountName='default';mutate(p);attempt(name,p,false,reason);}

// Admit one real unsigned index child to the image inventory temporarily, so the
// signature webhook (rather than the inventory policy) must reject it.
const index=JSON.parse(exec('docker',['buildx','imagetools','inspect','--raw',pod.spec.containers[0].image],{encoding:'utf8'}));
const child=index.manifests.find(m=>m.platform?.os==='linux' && m.platform?.architecture==='amd64').digest;
const unsigned=pod.spec.containers[0].image.split('@')[0]+'@'+child;
const inventoryOriginal=run(['get','validatingadmissionpolicy','dealflow-workload-security','-o','json']);
const inventory=JSON.parse(inventoryOriginal);
inventory.spec.validations[0].expression=inventory.spec.validations[0].expression.replace('c.image in [', `c.image in [${JSON.stringify(unsigned)},`);
delete inventory.metadata.managedFields;delete inventory.status;
try {
 run(['patch','validatingadmissionpolicy','dealflow-workload-security','--type=json','--patch-file=/dev/stdin'],JSON.stringify([{op:'replace',path:'/spec/validations/0/expression',value:inventory.spec.validations[0].expression}]));
 await new Promise(r=>setTimeout(r,2000));
 const p=clone();p.spec.containers[0].image=unsigned;
 attempt('unsigned real index child rejected by signature webhook',p,false,'dealflow-image-signatures');
} finally {
 const restore=JSON.parse(inventoryOriginal);delete restore.metadata.managedFields;delete restore.metadata.resourceVersion;delete restore.status;
 run(['patch','validatingadmissionpolicy','dealflow-workload-security','--type=json','--patch-file=/dev/stdin'],JSON.stringify([{op:'replace',path:'/spec/validations/0/expression',value:restore.spec.validations[0].expression}]));
}

// Change only the test policy's public key; no release key or signature is created.
const original = run(['get','imagevalidatingpolicy','dealflow-image-signatures','-o','json']);
const wrong = JSON.parse(original);
const {generateKeyPairSync} = await import('node:crypto');
wrong.spec.attestors[0].cosign.key.data=generateKeyPairSync('ec',{namedCurve:'prime256v1',publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}}).publicKey;
delete wrong.metadata.managedFields; delete wrong.status;
try {
 run(['patch','imagevalidatingpolicy','dealflow-image-signatures','--type=json','--patch-file=/dev/stdin'],JSON.stringify([{op:'replace',path:'/spec/attestors/0/cosign/key/data',value:wrong.spec.attestors[0].cosign.key.data}]));
 // Wait for webhook policy reconciliation; a previously cached success must not bypass a changed key.
 let rejected=false;
 for(let n=0;n<20;n++) {
  await new Promise(r=>setTimeout(r,1000));
  try {run(['create','--dry-run=server','-f','-'],JSON.stringify(pod));}
  catch(e) {if(isDenial(e) && e.stderr.includes('dealflow-image-signatures')) {rejected=true;break;} throw e;}
 }
 if(!rejected) throw Error('Wrong-key policy failed to reject signed image');
 console.log('incorrect signing key: PASS');
} finally { const restore=JSON.parse(original); delete restore.metadata.resourceVersion;delete restore.metadata.managedFields;delete restore.status;run(['patch','imagevalidatingpolicy','dealflow-image-signatures','--type=json','--patch-file=/dev/stdin'],JSON.stringify([{op:'replace',path:'/spec/attestors/0/cosign/key/data',value:restore.spec.attestors[0].cosign.key.data}])); }
let restored=false;
for(let n=0;n<30;n++) {
 try {run(['create','--dry-run=server','-f','-'],JSON.stringify(pod));restored=true;break;}
 catch(e) {if(!isDenial(e) || !e.stderr.includes('dealflow-image-signatures'))throw e;}
 await new Promise(r=>setTimeout(r,1000));
}
if(!restored)throw Error('Restored trust anchor did not reconcile');
attempt('restored trust anchor',pod,true);
