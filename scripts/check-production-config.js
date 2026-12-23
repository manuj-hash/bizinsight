"use strict";
// Offline check: read current host environment (or ignored backend/.env), never
// contact the production service or print any config value.
const path=require("node:path");
require("../backend/node_modules/dotenv").config({path:path.join(__dirname,"../backend/.env")});
try{
 const expected=process.argv[2];
 if(!expected||process.argv.length!==3)throw new Error("Supply only the approved Supabase HTTPS project origin as the argument.");
 require("../backend/config/validateProductionEnv").validateProductionEnv({...process.env,NODE_ENV:"production"});
 const approved=new URL(expected);
 if(approved.protocol!=="https:"||approved.origin!==expected.replace(/\/$/,""))throw new Error("Invalid approved project origin.");
 if(new URL(process.env.SUPABASE_URL).origin!==approved.origin)throw new Error("SUPABASE_URL does not match the approved project origin.");
 console.log("PASS offline production configuration shape and expected project origin. Provider credentials, email delivery and network connectivity are not verified.");
}catch(error){
 // validateProductionEnv errors include only variable names; never print URL parser details.
 console.error(error.message.startsWith("Invalid production configuration:")||error.message.startsWith("SUPABASE_URL does not")||error.message.startsWith("Supply only")?error.message:"Invalid approved project origin or production configuration.");
 process.exitCode=1;
}
