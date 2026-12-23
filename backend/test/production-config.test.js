"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {validateProductionEnv}=require("../config/validateProductionEnv");
const config={NODE_ENV:"production",SUPABASE_URL:"https://sample.supabase.co",BIZINSIGHT_PUBLIC_URL:"https://biz.example.org",
 SUPABASE_PUBLISHABLE_KEY:"sb_publishable_fixture_1234567890123456",SUPABASE_SECRET_KEY:"sb_secret_fixture_12345678901234567890",CUSTOMER_IDENTITY_SECRET:"fixture-identity-key-123456789012345",PORT:"3000",CORS_ORIGINS:""};
test("production configuration rejects missing keys, unsafe origins and bad port without publishing values",()=>{
 assert.doesNotThrow(()=>validateProductionEnv(config));
 for(const [key,value] of [["SUPABASE_URL","http://sample.supabase.co"],["BIZINSIGHT_PUBLIC_URL","https://biz.example.org/signup.html"],["SUPABASE_SECRET_KEY",config.SUPABASE_PUBLISHABLE_KEY],["CUSTOMER_IDENTITY_SECRET","replace-with-a-long-random-secret"],["PORT","3000garbage"],["CORS_ORIGINS","*"],["BUSINESS_TIME_ZONE","UTC"],["SUPABASE_PUBLISHABLE_KEY",config.SUPABASE_SECRET_KEY]]){
  assert.throws(()=>validateProductionEnv({...config,[key]:value}),error=>error.message.includes(key)&&!error.message.includes(config.SUPABASE_SECRET_KEY)&&!error.message.includes(config.CUSTOMER_IDENTITY_SECRET));
 }
 assert.throws(()=>validateProductionEnv({NODE_ENV:"production"}),/SUPABASE_URL.*BIZINSIGHT_PUBLIC_URL.*SUPABASE_PUBLISHABLE_KEY/);
 assert.doesNotThrow(()=>validateProductionEnv({NODE_ENV:"test"}));
});

test("production supports legacy anon/service-role key formats and rejects other JWT roles",()=>{
 const fakeJwt=role=>[Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url"),Buffer.from(JSON.stringify({role})).toString("base64url"),"fixture_signature"].join(".");
 const legacy={...config,SUPABASE_PUBLISHABLE_KEY:fakeJwt("anon"),SUPABASE_SECRET_KEY:fakeJwt("service_role"),BUSINESS_TIME_ZONE:"Asia/Kolkata"};
 assert.doesNotThrow(()=>validateProductionEnv(legacy));
 assert.throws(()=>validateProductionEnv({...legacy,SUPABASE_PUBLISHABLE_KEY:fakeJwt("service_role")}),/SUPABASE_PUBLISHABLE_KEY/);
 assert.throws(()=>validateProductionEnv({...legacy,SUPABASE_SECRET_KEY:fakeJwt("authenticated")}),/SUPABASE_SECRET_KEY/);
});
