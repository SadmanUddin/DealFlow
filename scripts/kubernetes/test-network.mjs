import {execFileSync as exec} from 'node:child_process';
import {assertLocalFixture} from './local-fixture.mjs';
const config=process.argv[2];
assertLocalFixture(config);
const run=(args,input)=>exec('kubectl',['--kubeconfig',config,'--context','kind-dealflow-test',...args],{input,encoding:'utf8',stdio:['pipe','pipe','pipe']});
const get=(args)=>JSON.parse(run([...args,'-o','json']));
const spec=get(['-n','dealflow-test','get','deployment','dealflow-backend']).spec.template.spec;
const backend=get(['-n','dealflow-test','get','svc','dealflow-backend']).spec.clusterIP;
const frontend=get(['-n','dealflow-test','get','svc','dealflow-frontend']).spec.clusterIP;
const webhook=get(['-n','kyverno','get','svc','kyverno-svc']).spec.clusterIP;
const credentialName=`dealflow-network-probe-${process.pid}`;
let credentialCreated=false, podCreated=false;
const pod={apiVersion:'v1',kind:'Pod',metadata:{name:'lateral-probe',namespace:'default'},spec:{...spec,serviceAccountName:'default',imagePullSecrets:[{name:credentialName}],volumes:[],containers:[{...spec.containers[0],name:'probe',env:[],envFrom:[],volumeMounts:[],startupProbe:undefined,readinessProbe:undefined,livenessProbe:undefined,lifecycle:undefined,command:['/usr/local/bin/node','-e','require("node:http").createServer((q,s)=>s.end("probe")).listen(3000)'],args:[]}]}};
const blocked=`const net=require('node:net'); const s=net.connect({host:process.argv[1],port:Number(process.argv[2])});s.setTimeout(3000,()=>{s.destroy();process.exit(0)});s.on('connect',()=>{s.destroy();process.exit(1)});s.on('error',e=>process.exit(['ETIMEDOUT','EHOSTUNREACH'].includes(e.code)?0:2));`;
try {
 // Private image access is explicit; never rely on a node's cached pull credentials.
 const sourceSecret=get(['-n','dealflow-test','get','secret','dealflow-ghcr']);
 const credential={apiVersion:'v1',kind:'Secret',metadata:{name:credentialName,namespace:'default'},type:sourceSecret.type,data:sourceSecret.data};
 run(['-n','default','create','-f','-'],JSON.stringify(credential));
 credentialCreated=true;
 run(['create','-f','-'],JSON.stringify(pod));
 podCreated=true;
 run(['-n','default','wait','--for=condition=Ready','pod/lateral-probe','--timeout=90s']);
 run(['-n','default','exec','lateral-probe','--','/usr/local/bin/node','-e',"fetch('http://127.0.0.1:3000').then(r=>process.exit(r.ok?0:1))"]);
 const ip=get(['-n','default','get','pod','lateral-probe']).status.podIP;
 for(const [address,port] of [[backend,3000],[frontend,8080],[webhook,443]]) run(['-n','default','exec','lateral-probe','--','/usr/local/bin/node','-e',blocked,address,String(port)]);
 for(const component of ['backend','worker'])run(['-n','dealflow-test','exec',`deploy/dealflow-${component}`,'--','/usr/local/bin/node','-e',blocked,ip,'3000']);
 console.log('Unrelated namespace ingress, app lateral egress and admission webhook isolation: PASS');
} finally {
 try {if(podCreated)run(['-n','default','delete','pod','lateral-probe','--ignore-not-found','--wait=false']);}
 finally {if(credentialCreated)run(['-n','default','delete','secret',credentialName,'--ignore-not-found']);}
}
