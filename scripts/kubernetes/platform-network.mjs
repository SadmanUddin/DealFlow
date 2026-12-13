import {execFileSync as exec} from 'node:child_process';
const config=process.argv[2];
const get=(...args)=>JSON.parse(exec('kubectl',['--kubeconfig',config,'--context','kind-dealflow-test',...args,'-o','json'],{encoding:'utf8'}));
const slices=get('-n','default','get','endpointslices','-l','kubernetes.io/service-name=kubernetes');
const api=get('-n','default','get','service','kubernetes');
const addresses=[api.spec.clusterIP,...slices.items.flatMap(s=>s.endpoints.flatMap(e=>e.addresses))];
if(!addresses.every(a=>/^\d+\.\d+\.\d+\.\d+$/.test(a)))throw Error('Local IPv4 API endpoints required');
const apiPeers=[...new Set(addresses)].map(ip=>({ipBlock:{cidr:`${ip}/32`}}));
const dns={to:[{namespaceSelector:{matchLabels:{'kubernetes.io/metadata.name':'kube-system'}},podSelector:{matchLabels:{'k8s-app':'kube-dns'}}}],ports:[{protocol:'UDP',port:53},{protocol:'TCP',port:53}]};
const items=['kyverno','external-secrets'].map(namespace=>({apiVersion:'networking.k8s.io/v1',kind:'NetworkPolicy',metadata:{name:'dealflow-controller-isolation',namespace},spec:{
 podSelector:{},policyTypes:['Ingress','Egress'],
 ingress:[{from:apiPeers,ports:[{protocol:'TCP',port:namespace==='kyverno'?9443:10250}]}],
 egress:[dns,{to:apiPeers,ports:[{protocol:'TCP',port:443},{protocol:'TCP',port:6443}]},
 ...(namespace==='kyverno'?[{to:[{ipBlock:{cidr:'0.0.0.0/0',except:['10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','169.254.0.0/16','127.0.0.0/8','100.64.0.0/10']}}],ports:[{protocol:'TCP',port:443}]}]:[])]
}}));
console.log(JSON.stringify({apiVersion:'v1',kind:'List',items}));
