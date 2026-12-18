const test=require('node:test');const assert=require('node:assert/strict');
const {loader}=require('./helpers/module-loader.cjs');
const access=loader()('src/lib/accessControl.ts');
test('skipped points also scale absolute zone cutoffs instead of penalizing a perfect reduced audit',()=>{
 const {auditThresholds}=loader()('src/lib/auditThresholds.ts');assert.deepEqual(auditThresholds(10,20,14,18),{red:7,yellow:9});assert.deepEqual(auditThresholds(100,100,70,90),{red:70,yellow:90});
});
test('session refresh preserves an authenticated form but never shows a private page without a session',()=>{
 let current={status:'loading',data:{user:{id:'me',mfaRequired:false}}};
 const guard=loader({react:{useState:()=>[true,()=>{}],useMemo:fn=>fn(),useEffect:()=>{}},'next/navigation':{usePathname:()=>'/profile'},'next-auth/react':{useSession:()=>current},swr:{SWRConfig:()=>{}},'@/lib/draftStorage':{},'@/lib/clientSignOut':{}})('src/components/SessionGuard.tsx').SessionGuard;
 assert.ok(guard({children:'form'}));current={status:'loading',data:null};assert.equal(guard({children:'form'}),null);current={status:'unauthenticated',data:{user:{id:'me'}}};assert.equal(guard({children:'form'}),null);
});
test('only configured optional items can be skipped, with no penalty or photo obligation',()=>{
 const items=[{id:'one',text:'Required',zone:'Z',score:10,photoRequirement:'OPTIONAL'},{id:'two',text:'Optional',zone:'Z',score:20,photoRequirement:'REQUIRED',canSkip:true}];
 const answers=[{itemId:'one',isOk:true,photos:[]},{itemId:'two',isOk:false,isSkipped:true,photos:[]}];
 const result=access.calculateAudit(items,answers);assert.equal(result.score,10);assert.equal(result.maxScore,10);assert.equal(result.answers[1].isSkipped,true);assert.equal(result.answers[1].penalty,0);
 assert.throws(()=>access.calculateAudit(items,[{...answers[0],isSkipped:true},answers[1]]),/нельзя пропустить/);
 assert.throws(()=>access.calculateAudit(items,[answers[0],{...answers[1],isSkipped:false}]),/фотографию/);
 const allSkipped=access.calculateAudit([items[1]],[answers[1]]);assert.equal(allSkipped.maxScore,0);assert.equal(allSkipped.score,0);
});
test('profile update rejects forged role and email before reading or writing user data',async()=>{
 const route=loader({prisma:{},'@/lib/requireAuth':{requireAuth:async()=>({session:{user:{id:'me'}},error:null})},'@/lib/rateLimit':{consumeRateLimit:async()=>true}})('src/app/api/profile/route.ts');
 for(const field of [{role:'ADMIN'},{email:'someone@example.com'},{id:'other'}]){
 const response=await route.PATCH(new Request('http://localhost/api/profile',{method:'PATCH',body:JSON.stringify({name:'User',phone:'',...field})}));assert.equal(response.status,400);
 }
});
test('mail preview is allowed only with an explicit switch and local application and database',()=>{
 const before={...process.env};
 try{
  process.env.MAIL_TRANSPORT='preview';process.env.AUTH_URL='http://localhost:3030';process.env.DATABASE_URL='postgresql://test:test@localhost:5432/uppetit_db';
  const mail=loader()('src/lib/mail.ts');assert.equal(mail.localMailPreview(),true);
  process.env.AUTH_URL='https://audituppetit.ru';assert.equal(mail.localMailPreview(),false);
  process.env.AUTH_URL='http://localhost:3030';process.env.DATABASE_URL='postgresql://test:test@database.example:5432/uppetit_db';assert.equal(mail.localMailPreview(),false);
 }finally{for(const key of ['MAIL_TRANSPORT','AUTH_URL','DATABASE_URL'])if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];}
});
test('email confirmation claims a valid token once and rejects expiry and account version changes',async()=>{
 let pending={id:'pending',userId:'owner',email:'owner@example.com',authVersion:4,tokenHash:'hash',expiresAt:new Date(Date.now()+60000)},version=4,writes=0;
 const tx={emailVerification:{findUnique:async()=>pending,deleteMany:async()=>{if(!pending)return {count:0};pending=null;return {count:1};}},user:{findFirst:async()=>null,updateMany:async({where})=>{if(where.authVersion!==version)return {count:0};writes++;return {count:1};}}};
 const route=loader({prisma:{$transaction:async fn=>fn(tx)},'@/lib/rateLimit':{consumeRateLimit:async()=>true,clientAddress:()=>''}})('src/app/api/profile/email/confirm/route.ts');
 const req=()=>new Request('http://localhost/api/profile/email/confirm',{method:'POST',body:JSON.stringify({token:'x'.repeat(43)})});
 const initial={...pending};pending={...initial,expiresAt:new Date(0)};assert.equal((await route.POST(req())).status,400);assert.equal(writes,0);
 pending={...initial};version=5;assert.equal((await route.POST(req())).status,400);assert.equal(writes,0);
 pending={...initial};version=4;assert.equal((await route.POST(req())).status,200);assert.equal(writes,1);assert.equal((await route.POST(req())).status,400);
});
test('failed SMTP delivery invalidates only its pending token and does not change the account email',async()=>{
 let stored,removed;
 const route=loader({prisma:{user:{findUnique:async()=>({id:'owner',isActive:true,passwordHash:'hash',authVersion:1}),findFirst:async()=>null},emailVerification:{upsert:async value=>stored=value,deleteMany:async value=>{removed=value;return {count:1};}}},
  '@/lib/requireAuth':{requireAuth:async()=>({session:{user:{id:'owner'}},error:null})},
  '@/lib/rateLimit':{consumeRateLimit:async()=>true},'@/lib/security':{hashToken:v=>'hash:'+v,verifyPassword:async()=>true},
  '@/lib/mail':{appOrigin:()=> 'http://localhost',localMailPreview:()=>false,mailReady:()=>true,sendVerification:async()=>{throw Error('SMTP failed');}}
 })('src/app/api/profile/email/route.ts');
 const r=await route.POST(new Request('http://localhost/api/profile/email',{method:'POST',body:JSON.stringify({email:'owner@example.com',password:'password'})}));
 assert.equal(r.status,502);assert.equal(removed.where.userId,'owner');assert.equal(removed.where.tokenHash,stored.create.tokenHash);assert.equal('previewUrl' in await r.json(),false);
});
