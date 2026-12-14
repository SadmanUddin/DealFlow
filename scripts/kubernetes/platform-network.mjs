import {execFileSync as exec} from 'node:child_process';
const config=process.argv[2];
const get=(...args)=>JSON.parse(exec('kubectl',['--kubeconfig',config,'--context','kind-dealflow-test',...args,'-o','json'],{encoding:'utf8'}));
const slices=get('-n','default','get','endpointslices','-l','kubernetes.io/service-name=kubernetes');
const api=get('-n','default','get','service','kubernetes');
const addresses=[api.spec.clusterIP,...slices.items.flatMap(s=>s.endpoints.flatMap(e=>e.addresses))];
if(!addresses.every(a=>/^\d+\.\d+\.\d+\.\d+$/.test(a)))throw Error('Local IPv4 API endpoints required');
const apiPeers=[...new Set(addresses)].map(ip=>({ipBlock:{cidr:`${ip}/32`}}));
// Host-originated API calls can use a Calico tunnel address after routing/NAT.
// Trust only discovered control-plane interfaces, never an entire Pod CIDR.
const nodes=get('get','nodes');
const controlPlanes=nodes.items.filter(n=>Object.hasOwn(n.metadata.labels??{},'node-role.kubernetes.io/control-plane') || n.status.addresses.some(a=>addresses.includes(a.address)));
if(!controlPlanes.length)throw Error('Control-plane interface discovery failed');
const controlPlaneAddresses=controlPlanes.flatMap(n=>[
 ...n.status.addresses.filter(a=>a.type==='InternalIP').map(a=>a.address),
 ...['projectcalico.org/IPv4IPIPTunnelAddr','projectcalico.org/IPv4VXLANTunnelAddr'].map(key=>n.metadata.annotations?.[key]).filter(Boolean)
]).map(ip=>ip.split('/')[0]).filter(ip=>/^\d+\.\d+\.\d+\.\d+$/.test(ip));
const webhookPeers=[...new Set([...addresses,...controlPlaneAddresses])].map(ip=>({ipBlock:{cidr:`${ip}/32`}}));
const dns={to:[{namespaceSelector:{matchLabels:{'kubernetes.io/metadata.name':'kube-system'}},podSelector:{matchLabels:{'k8s-app':'kube-dns'}}}],ports:[{protocol:'UDP',port:53},{protocol:'TCP',port:53}]};
const items=['kyverno','external-secrets'].map(namespace=>({apiVersion:'networking.k8s.io/v1',kind:'NetworkPolicy',metadata:{name:'dealflow-controller-isolation',namespace},spec:{
 podSelector:{},policyTypes:['Ingress','Egress'],
 ingress:[{from:webhookPeers,ports:[{protocol:'TCP',port:namespace==='kyverno'?9443:10250}]}],
 egress:[dns,{to:apiPeers,ports:[{protocol:'TCP',port:443},{protocol:'TCP',port:6443}]},
 ...(namespace==='kyverno'?[{to:[{ipBlock:{cidr:'0.0.0.0/0',except:['10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','169.254.0.0/16','127.0.0.0/8','100.64.0.0/10']}}],ports:[{protocol:'TCP',port:443}]}]:[])]
}}));
console.log(JSON.stringify({apiVersion:'v1',kind:'List',items}));
