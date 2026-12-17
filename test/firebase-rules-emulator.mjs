import { randomUUID } from 'node:crypto';
const project='demo-fielddesk';const root=`http://127.0.0.1:8180/v1/projects/${project}/databases/(default)/documents`;const full=`projects/${project}/databases/(default)/documents`;const id='attack-'+randomUUID();const email='attacker@example.com';const jwt=[Buffer.from('{"alg":"none"}').toString('base64url'),Buffer.from(JSON.stringify({sub:id,user_id:id,email,email_verified:true,aud:project,iss:`https://securetoken.google.com/${project}`,iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+3600})).toString('base64url'),''].join('.');
async function commit(writes){const r=await fetch(root+':commit',{method:'POST',headers:{Authorization:`Bearer ${jwt}`,'Content-Type':'application/json'},body:JSON.stringify({writes})});return {status:r.status,body:await r.text()};}
const event=(eid)=>({update:{name:`${full}/fielddeskUsers/${id}/events/${eid}`,fields:{name:{stringValue:'event'},payload:{bytesValue:'e30='},revision:{integerValue:'1'}}},updateTransforms:[{fieldPath:'updatedAt',setToServerValue:'REQUEST_TIME'}]});
const quota=(ids,changed)=>({update:{name:`${full}/fielddeskQuotas/${id}`,fields:{eventIds:{arrayValue:{values:ids.map(x=>({stringValue:x}))}},changedId:{stringValue:changed}}},updateTransforms:[{fieldPath:'updatedAt',setToServerValue:'REQUEST_TIME'}]});
function check(name,r,status){if(r.status!==status)throw Error(`${name}: ${r.status} ${r.body}`);console.log(name,r.status);}
let ids=[];const direct=randomUUID();check('direct event without quota denied',await commit([event(direct)]),403);
check('quota without matching event denied',await commit([quota([direct],direct)]),403);
for(let i=0;i<3;i++){let eid=randomUUID();ids.push(eid);check(`atomic event ${i+1}`,await commit([event(eid),quota(ids,eid)]),200);}
const fourth=randomUUID();check('fourth competition denied',await commit([event(fourth),quota([...ids,fourth],fourth)]),403);
check('quota reset without deleting event denied',await commit([quota([],ids[0])]),403);
check('delete without updating quota denied',await commit([{delete:`${full}/fielddeskUsers/${id}/events/${ids[0]}`}]),403);
