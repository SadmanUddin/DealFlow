import {execFileSync} from 'node:child_process';

// Mutation tests must never run against an operator's managed-cluster context.
export function assertLocalFixture(config) {
  if (!config) throw Error('A dedicated Kind kubeconfig is required');
  const kubectl=(args)=>execFileSync('kubectl',['--kubeconfig',config,...args],{encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
  if (kubectl(['config','current-context']) !== 'kind-dealflow-test') throw Error('Dedicated Kind context required');
  const server=kubectl(['--context','kind-dealflow-test','config','view','--minify','-o','jsonpath={.clusters[0].cluster.server}']);
  if (!/^https:\/\/127\.0\.0\.1:[0-9]+$/.test(server)) throw Error('Loopback Kind API server required');
  const values=JSON.parse(execFileSync('helm',['--kubeconfig',config,'--kube-context','kind-dealflow-test','-n','dealflow-test','get','values','dealflow','-o','json'],{encoding:'utf8',stdio:['pipe','pipe','pipe']}));
  if(values.environment!=='local' || values.fixture?.enabled!==true) throw Error('Isolated fixture release required');
}
