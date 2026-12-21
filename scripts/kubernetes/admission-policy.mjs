import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const release = JSON.parse(fs.readFileSync(`${root}/kube/approved-v1.1.3.json`));
const support = 'cgr.dev/chainguard/postgres@sha256:63f21e97e7cbb5d79c78b851152d2e68b30c54ee8503e92bbd63abbe699453b9';
const fixtureImages = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2])) : [];
if (!fixtureImages.every(i => /^(docker\.io\/)?dealflow-local\/kube-(fixture|postgres|traefik):[a-f0-9]{64}$/.test(i))) throw Error('Invalid isolated fixture inventory');
const ingressImages = fixtureImages.filter(i => i.includes('/kube-traefik:'));
const containers = 'object.spec.containers + (has(object.spec.initContainers) ? object.spec.initContainers : []) + (has(object.spec.ephemeralContainers) ? object.spec.ephemeralContainers : [])';
const check = (expression, message) => ({expression, message});
// System namespaces are infrastructure-admin boundaries, never selectable by workload labels.
const system = ['kube-system','local-path-storage','kyverno','external-secrets'];
const policy = {
 apiVersion:'admissionregistration.k8s.io/v1', kind:'ValidatingAdmissionPolicy', metadata:{name:'dealflow-workload-security'},
 spec:{failurePolicy:'Fail', matchConstraints:{resourceRules:[{apiGroups:[''],apiVersions:['v1'],operations:['CREATE','UPDATE'],resources:['pods','pods/ephemeralcontainers']}]},
 matchConditions:[{name:'infrastructure-boundary',expression:`!(request.namespace in ${JSON.stringify(system)})`}],
 variables:[{name:'containers',expression:containers}], validations:[
 check(`variables.containers.all(c, c.image in ${JSON.stringify([...Object.values(release.images),support])} || (request.namespace in ['dealflow-test','dealflow-ingress'] && c.image in ${JSON.stringify(fixtureImages)}))`, 'Only approved immutable image inventory is allowed'),
 check('has(object.spec.securityContext) && has(object.spec.securityContext.runAsNonRoot) && object.spec.securityContext.runAsNonRoot && (!has(object.spec.securityContext.runAsUser) || object.spec.securityContext.runAsUser > 0)', 'Pod must run as non-root'),
 check('has(object.spec.securityContext.seccompProfile) && object.spec.securityContext.seccompProfile.type == "RuntimeDefault"', 'RuntimeDefault seccomp is required'),
 check('(!has(object.spec.hostNetwork) || !object.spec.hostNetwork) && (!has(object.spec.hostPID) || !object.spec.hostPID) && (!has(object.spec.hostIPC) || !object.spec.hostIPC)', 'Host namespaces are forbidden'),
 check('!has(object.spec.volumes) || object.spec.volumes.all(v, !has(v.hostPath))', 'Host filesystem mounts are forbidden'),
 check(`has(object.spec.automountServiceAccountToken) && (!object.spec.automountServiceAccountToken || (request.namespace == 'dealflow-ingress' && object.spec.serviceAccountName == 'dealflow-ingress-traefik' && variables.containers.all(c, c.image in ${JSON.stringify(ingressImages)})))`, 'API tokens are limited to the exact approved ingress controller identity'),
 check('variables.containers.all(c, has(c.securityContext) && (!has(c.securityContext.privileged) || !c.securityContext.privileged) && has(c.securityContext.allowPrivilegeEscalation) && !c.securityContext.allowPrivilegeEscalation && has(c.securityContext.readOnlyRootFilesystem) && c.securityContext.readOnlyRootFilesystem && has(c.securityContext.capabilities) && has(c.securityContext.capabilities.drop) && "ALL" in c.securityContext.capabilities.drop && (!has(c.securityContext.capabilities.add) || size(c.securityContext.capabilities.add) == 0) && (!has(c.securityContext.runAsUser) || c.securityContext.runAsUser > 0) && (!has(c.securityContext.runAsNonRoot) || c.securityContext.runAsNonRoot) && (!has(c.securityContext.seccompProfile) || c.securityContext.seccompProfile.type == "RuntimeDefault"))', 'Containers require restricted read-only security contexts'),
 check('variables.containers.all(c, has(c.resources) && has(c.resources.requests) && has(c.resources.limits) && ["cpu","memory"].all(r, r in c.resources.requests && r in c.resources.limits && quantity(c.resources.requests[r]).isGreaterThan(quantity("0")) && quantity(c.resources.limits[r]).compareTo(quantity(c.resources.requests[r])) >= 0))', 'Positive CPU and memory requests and limits are required')
 ]}};
const binding = {apiVersion:policy.apiVersion,kind:'ValidatingAdmissionPolicyBinding',metadata:{name:policy.metadata.name},spec:{policyName:policy.metadata.name,validationActions:['Deny']}};
const signature = {apiVersion:'policies.kyverno.io/v1',kind:'ImageValidatingPolicy',metadata:{name:'dealflow-image-signatures'},spec:{
 failurePolicy:'Fail', validationActions:['Deny'],
 matchConstraints:{resourceRules:[{apiGroups:[''],apiVersions:['v1'],operations:['CREATE','UPDATE'],resources:['pods','pods/ephemeralcontainers']}]},
 matchImageReferences:[{glob:'ghcr.io/sadmanuddin/dealflow-*'}],
 credentials:{secrets:['dealflow-ghcr']},
 validationConfigurations:{mutateDigest:false,verifyDigest:true,required:true},
 attestors:[{name:'release',cosign:{key:{data:fs.readFileSync(`${root}/security/cosign.pub`,'utf8')},ctlog:{insecureIgnoreTlog:true,insecureIgnoreSCT:true}}}],
 validations:[check('images.containers.map(image, verifyImageSignatures(image, [attestors.release])).all(result, result > 0)', 'DealFlow image must have a valid approved-key signature')]
}};
console.log(JSON.stringify({apiVersion:'v1',kind:'List',items:[policy,binding,signature]},null,2));
