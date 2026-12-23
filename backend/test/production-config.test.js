"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {validateProductionEnv}=require("../config/validateProductionEnv");
const config={NODE_ENV:"production",SUPABASE_URL:"https://sample.supabase.co",BIZINSIGHT_PUBLIC_URL:"https://biz.example.org",
 SUPABASE_PUBLISHABLE_KEY:"test-publishable-1234567890123456",SUPABASE_SECRET_KEY:"test-secret-12345678901234567890",CUSTOMER_IDENTITY_SECRET:"fixture-identity-key-123456789012345",PORT:"3000",CORS_ORIGINS:""};
test("production configuration rejects missing keys, unsafe origins and bad port without publishing values",()=>{
 assert.doesNotThrow(()=>validateProductionEnv(config));
 for(const [key,value] of [["SUPABASE_URL","http://sample.supabase.co"],["BIZINSIGHT_PUBLIC_URL","https://biz.example.org/signup.html"],["SUPABASE_SECRET_KEY",config.SUPABASE_PUBLISHABLE_KEY],["CUSTOMER_IDENTITY_SECRET","replace-with-a-long-random-secret"],["PORT","3000garbage"],["CORS_ORIGINS","*"]]){
  assert.throws(()=>validateProductionEnv({...config,[key]:value}),error=>error.message.includes(key)&&!error.message.includes(config.SUPABASE_SECRET_KEY)&&!error.message.includes(config.CUSTOMER_IDENTITY_SECRET));
 }
 assert.throws(()=>validateProductionEnv({NODE_ENV:"production"}),/SUPABASE_URL.*BIZINSIGHT_PUBLIC_URL.*SUPABASE_PUBLISHABLE_KEY/);
 assert.doesNotThrow(()=>validateProductionEnv({NODE_ENV:"test"}));
});
