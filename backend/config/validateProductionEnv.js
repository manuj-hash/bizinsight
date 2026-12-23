"use strict";
function isHttpsOrigin(value){
 try{
  const url=new URL(value);
  return url.protocol==="https:"&&url.origin===value.replace(/\/$/,"")&&!url.username&&!url.password&&
   !["localhost","127.0.0.1","[::1]"].includes(url.hostname)&&!url.hostname.endsWith(".example");
 }catch{return false;}
}
// A format/role sanity check only, not JWT authentication. Supabase verifies
// signatures, project binding and revocation when the keys are actually used.
function keyType(value){
 if(typeof value!=="string"||value.trim()!==value||value.length<20)return null;
 if(/^sb_publishable_[A-Za-z0-9_-]+$/.test(value))return "anon";
 if(/^sb_secret_[A-Za-z0-9_-]+$/.test(value))return "service_role";
 try{
  const parts=value.split(".");
  if(parts.length!==3||parts.some(part=>!part||!/^[A-Za-z0-9_-]+$/.test(part)))return null;
  const header=JSON.parse(Buffer.from(parts[0],"base64url").toString("utf8"));
  const claims=JSON.parse(Buffer.from(parts[1],"base64url").toString("utf8"));
  if(header.alg!=="HS256")return null;
  return ["anon","service_role"].includes(claims.role)?claims.role:null;
 }catch{return null;}
}
function validateProductionEnv(env){
 if(env.NODE_ENV!=="production")return;
 const errors=[];
 if(!isHttpsOrigin(env.SUPABASE_URL||"")||/YOUR_PROJECT_REF/i.test(env.SUPABASE_URL||""))errors.push("SUPABASE_URL");
 if(!isHttpsOrigin(env.BIZINSIGHT_PUBLIC_URL||""))errors.push("BIZINSIGHT_PUBLIC_URL");
 const publishable=env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY;
 const secret=env.SUPABASE_SECRET_KEY||env.SUPABASE_SERVICE_ROLE_KEY;
 if(keyType(publishable)!=="anon")errors.push("SUPABASE_PUBLISHABLE_KEY");
 if(keyType(secret)!=="service_role"||secret===publishable)errors.push("SUPABASE_SECRET_KEY");
 // The SQL accounting period is fixed to Indian business dates. Do not let
 // analytics silently use a different time zone.
 if(env.BUSINESS_TIME_ZONE&&!["Asia/Kolkata","Asia/Calcutta"].includes(env.BUSINESS_TIME_ZONE))errors.push("BUSINESS_TIME_ZONE");
 if(typeof env.CUSTOMER_IDENTITY_SECRET!=="string"||env.CUSTOMER_IDENTITY_SECRET.length<32||/^replace-|^your_/i.test(env.CUSTOMER_IDENTITY_SECRET))errors.push("CUSTOMER_IDENTITY_SECRET");
 if(env.PORT!==undefined&&(!/^\d+$/.test(env.PORT)||Number(env.PORT)<1||Number(env.PORT)>65535))errors.push("PORT");
 if((env.CORS_ORIGINS||"").split(",").map(v=>v.trim()).filter(Boolean).some(v=>!isHttpsOrigin(v)))errors.push("CORS_ORIGINS");
 if(errors.length)throw new Error("Invalid production configuration: "+errors.join(", ")+". Check server configuration; values are not logged.");
}
module.exports={validateProductionEnv};
