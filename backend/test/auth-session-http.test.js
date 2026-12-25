"use strict";
// Local protocol fixture; verifies Express and Supabase JS integration, NOT hosted GoTrue.
const test=require("node:test");
const assert=require("node:assert/strict");
const express=require("express");
const user={id:"11111111-1111-4111-8111-111111111111",email:"admin@fixture.invalid",aud:"authenticated",role:"authenticated"};
async function listen(app,t){const server=app.listen(0,"127.0.0.1");await new Promise(resolve=>server.once("listening",resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));return "http://127.0.0.1:"+server.address().port;}
test("login returns only necessary session data; logout calls Supabase with caller JWT and local scope",async t=>{
 const stub=express();stub.use(express.json());
 let loggedOut=false,denyRevoke=false,denyAudit=false,disabled=false,seen=[],events=[];
 const token="fixture-access-token",refresh="fixture-refresh-token";
 stub.post("/auth/v1/token",(req,res)=>{
  assert.equal(req.query.grant_type,"password");
  if(req.body.email!==user.email||req.body.password!=="fixture-strong-password")return res.status(400).json({code:"invalid_credentials",msg:"Invalid credentials"});
  loggedOut=false;res.json({access_token:token,refresh_token:refresh,token_type:"bearer",expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,user});
 });
 stub.get("/auth/v1/user",(req,res)=>req.get("Authorization")==="Bearer "+token&&!loggedOut?res.json(user):res.status(401).json({message:"Invalid fixture token"}));
 stub.get("/rest/v1/profiles",(req,res)=>req.get("Authorization")==="Bearer "+token&&!loggedOut?res.json([{id:user.id,full_name:"Fixture Admin",role:"admin",department_id:null,access_enabled:!disabled}]):res.json([]));
 stub.post("/rest/v1/rpc/record_bizinsight_access_event",(req,res)=>{
  assert.equal(req.get("apikey"),"fixture-secret-key");
  if(denyAudit)return res.status(503).json({message:"Audit store unavailable"});
  assert.equal(req.body.p_user_id,user.id);events.push(req.body.p_event);res.json("fixture-event");
 });
 stub.post("/auth/v1/logout",(req,res)=>{
  seen.push({scope:req.query.scope,authorization:req.get("Authorization")});
  if(denyRevoke)return res.status(503).json({message:"Fixture auth outage"});
  loggedOut=true;res.status(204).end();
 });
 process.env.SUPABASE_URL=await listen(stub,t);
 process.env.SUPABASE_PUBLISHABLE_KEY="fixture-publishable-key";
 process.env.SUPABASE_SECRET_KEY="fixture-secret-key";
 const app=require("../server");const base=await listen(app,t);
 const post=(route,body,auth)=>fetch(base+"/api/auth/"+route,{method:"POST",headers:{"Content-Type":"application/json",...(auth?{Authorization:"Bearer "+auth}:{})},body:JSON.stringify(body)});
 const invalid=await post("login",{email:user.email,password:"wrong"});assert.equal(invalid.status,401);assert.equal(invalid.headers.get("cache-control"),"no-store");
 const login=()=>post("login",{email:user.email,password:"fixture-strong-password"});
 const answer=await login();assert.equal(answer.status,200,await answer.clone().text());assert.equal(answer.headers.get("cache-control"),"no-store");
 const payload=await answer.json();assert.equal(payload.token,token);assert.ok(!("refreshToken" in payload));assert.ok(!JSON.stringify(payload).includes(refresh));
 const me=()=>fetch(base+"/api/auth/me",{headers:{Authorization:"Bearer "+token}});
 assert.equal((await me()).status,200);
 assert.equal((await post("logout",{},null)).status,401);
 assert.equal((await post("logout",{},"invalid")).status,401);
 assert.deepEqual(events,["login"]);
 assert.equal(seen.length,0);
 const out=await post("logout",{},token);assert.equal(out.status,204);assert.equal(out.headers.get("cache-control"),"no-store");
 assert.deepEqual(seen,[{scope:"local",authorization:"Bearer "+token}]);
 // Fixture rejects the token after logout; hosted JWT validity until expiration
 // is a separate provider behavior and not claimed by this simulation.
 assert.equal((await me()).status,401);
 assert.equal((await login()).status,200);
 denyRevoke=true;
 const failed=await post("logout",{},token);assert.equal(failed.status,502);
 assert.match((await failed.json()).message,/could not be confirmed/);
 denyRevoke=false;disabled=true;const blocked=await login();assert.equal(blocked.status,403);assert.equal(loggedOut,true);disabled=false;denyAudit=true;const rejected=await login();assert.equal(rejected.status,503);assert.ok(!("token" in await rejected.json()));assert.equal(loggedOut,true);
});
