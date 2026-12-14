// Bounded, synthetic health traffic; run inside one isolated API container.
const end = Date.now()+180_000;
let requests=0, failed=0;
await Promise.all(Array.from({length:16},async()=>{
 while(Date.now()<end) {
  try {const response=await fetch('http://127.0.0.1:3000/health');await response.arrayBuffer();requests++;if(!response.ok)failed++;}
  catch {failed++;}
  await new Promise(r=>setTimeout(r,5));
 }
}));
console.log(JSON.stringify({requests,failed}));
if(failed || requests<1000) process.exit(1);
