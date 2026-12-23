"use strict";
// No remote connection or configurable database URL: this test creates a fresh,
// socket-only PostgreSQL server, and skips if native binaries are unavailable.
const test=require("node:test");
const assert=require("node:assert/strict");
const {execFile,spawnSync}=require("node:child_process");
const {promisify}=require("node:util");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {randomUUID}=require("node:crypto");
const {setup,admin,order,order2}=require("../test-support/paymentFixture");
const run=promisify(execFile);
const pgConfig=spawnSync("pg_config",["--bindir"],{encoding:"utf8"});
const bin=pgConfig.status===0?pgConfig.stdout.trim():"";
const native=bin&&["initdb","pg_ctl","psql"].every(x=>fs.existsSync(path.join(bin,x)))&&process.getuid?.()!==0;
test("native PostgreSQL independent sessions contend on payment request and order locks",{skip:native?false:"Native PostgreSQL binaries or non-root execution unavailable"},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"bizinsight-payment-"));
 const data=path.join(root,"db"),socket=path.join(root,"socket");fs.mkdirSync(socket);
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith("PG")));
 const pg=(name,args)=>run(path.join(bin,name),args,{env,timeout:30000,maxBuffer:1024*1024});
 let started=false;
 t.after(async()=>{if(started)await pg("pg_ctl",["-D",data,"-m","immediate","-w","stop"]);fs.rmSync(root,{recursive:true,force:true});});
 await pg("initdb",["-D",data,"-A","trust","-U","fixture_admin"]);
 await pg("pg_ctl",["-D",data,"-l",path.join(root,"postgres.log"),"-o","-h '' -k "+socket+" -p 5432","-w","start"]);started=true;
 const sql=statement=>pg("psql",["-X","-qAt","-v","ON_ERROR_STOP=1","-h",socket,"-p","5432","-U","fixture_admin","-d","postgres","-c",statement]);
 // psql -c wraps a whole string in one transaction; the fixture migrations use
 // BEGIN/COMMIT, so use stdin file instead.
 const fixtureFile=path.join(root,"fixture.sql");fs.writeFileSync(fixtureFile,setup);
 await pg("psql",["-X","-qAt","-v","ON_ERROR_STOP=1","-h",socket,"-p","5432","-U","fixture_admin","-d","postgres","-f",fixtureFile]);
 const payment=(id,key,amount)=>`SELECT public.record_order_payment('${admin}','${id}','${key}',${amount},'cash','2020-01-15',NULL,NULL,NULL)->>'id';`;
 const key=randomUUID();
 const [a,b]=await Promise.all([sql("SET ROLE service_role; BEGIN;"+payment(order,key,40)+"SELECT pg_sleep(1);COMMIT;"),sql("SET ROLE service_role;"+payment(order,key,40))]);
 assert.equal(a.stdout.trim(),b.stdout.trim());
 assert.equal((await sql("SELECT count(*) FROM order_payments WHERE order_id='"+order+"'")).stdout.trim(),"1");
 const results=await Promise.allSettled([sql("SET ROLE service_role;BEGIN;"+payment(order2,randomUUID(),40)+"SELECT pg_sleep(1);COMMIT;"),sql("SET ROLE service_role;"+payment(order2,randomUUID(),40))]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.match(results.find(x=>x.status==="rejected").reason.stderr,/exceeds outstanding/);
 assert.equal((await sql("SELECT count(*) FROM order_payments WHERE order_id='"+order2+"'")).stdout.trim(),"1");
 const ledger=(await sql("SELECT count(*) FROM finance_entries WHERE source_type='order_payment'")).stdout.trim();assert.equal(ledger,"2");
});
