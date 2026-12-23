"use strict";
function isHttpsOrigin(value){
 try{
  const url=new URL(value);
  return url.protocol==="https:"&&url.origin===value.replace(/\/$/,"")&&!url.username&&!url.password&&
   !["localhost","127.0.0.1","[::1]"].includes(url.hostname)&&!url.hostname.endsWith(".example");
 }catch{return false;}
}
function validateProductionEnv(env){
 if(env.NODE_ENV!=="production")return;
 const errors=[];
 if(!isHttpsOrigin(env.SUPABASE_URL||"")||/YOUR_PROJECT_REF/i.test(env.SUPABASE_URL||""))errors.push("SUPABASE_URL");
 if(!isHttpsOrigin(env.BIZINSIGHT_PUBLIC_URL||""))errors.push("BIZINSIGHT_PUBLIC_URL");
 const publishable=env.SUPABASE_PUBLISHABLE_KEY||env.SUPABASE_ANON_KEY;
 const secret=env.SUPABASE_SECRET_KEY||env.SUPABASE_SERVICE_ROLE_KEY;
 const configured=v=>typeof v==="string"&&v.trim()===v&&v.length>=20&&!/^your_|^replace-/i.test(v);
 if(!configured(publishable))errors.push("SUPABASE_PUBLISHABLE_KEY");
 if(!configured(secret)||secret===publishable)errors.push("SUPABASE_SECRET_KEY");
 if(typeof env.CUSTOMER_IDENTITY_SECRET!=="string"||env.CUSTOMER_IDENTITY_SECRET.length<32||/^replace-|^your_/i.test(env.CUSTOMER_IDENTITY_SECRET))errors.push("CUSTOMER_IDENTITY_SECRET");
 if(env.PORT!==undefined&&(!/^\d+$/.test(env.PORT)||Number(env.PORT)<1||Number(env.PORT)>65535))errors.push("PORT");
 if((env.CORS_ORIGINS||"").split(",").map(v=>v.trim()).filter(Boolean).some(v=>!isHttpsOrigin(v)))errors.push("CORS_ORIGINS");
 if(errors.length)throw new Error("Invalid production configuration: "+errors.join(", ")+". Check server configuration; values are not logged.");
}
module.exports={validateProductionEnv};
