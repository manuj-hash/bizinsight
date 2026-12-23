"use strict";
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const text=(v,max,required=false)=>typeof v==="string"&&v.trim().length<=max&&(!required||!!v.trim());
const invalid=(res,message)=>res.status(400).json({message});
async function rpc(req,res,name,args,status=200){
 res.set("Cache-Control","no-store");
 try{
  const {data,error}=await req.adminDb.rpc(name,{p_actor:req.user.id,...args});
  if(!error)return res.status(status).json(data);
  const code={"42501":403,"22023":400,"23505":409,"P0002":404,"PGRST202":503}[error.code]||500;
  return res.status(code).json({message:code===400?error.message:({403:"Return permission required.",409:"Return request conflicts with earlier submission.",404:"Order not found.",503:"Return migration is not installed.",500:"Unable to complete sales return."}[code])});
 }catch{return res.status(500).json({message:"Unable to complete sales return."});}
}
const list=(req,res)=>{
 const {offset="0",search=""}=req.query;if(typeof offset!=="string"||!/^\d{1,9}$/.test(offset)||!text(search,100))return invalid(res,"Invalid filter.");
 return rpc(req,res,"list_returnable_orders",{p_offset:Number(offset),p_search:search.trim()||null});
};
const detail=(req,res)=>uuid(req.params.id)?rpc(req,res,"get_sales_returns",{p_order:req.params.id}):invalid(res,"Invalid order.");
const record=(req,res)=>{
 const {items,reason}=req.body||{},key=req.get("Idempotency-Key");
 if(!uuid(req.params.id)||!uuid(key)||!text(reason,250,true)||!Array.isArray(items)||!items.length||items.length>100||
   !items.every(i=>uuid(i?.product_id)&&Number.isInteger(i.quantity)&&i.quantity>0&&i.quantity<=2147483647&&typeof i.restock==="boolean")||
   new Set(items.map(i=>i.product_id.toLowerCase())).size!==items.length)return invalid(res,"Valid return products, quantities, restock decisions, reason and request key are required.");
 return rpc(req,res,"record_order_return",{p_order:req.params.id,p_key:key,p_items:items.map(i=>({product_id:i.product_id.toLowerCase(),quantity:i.quantity,restock:i.restock})),p_reason:reason.trim()},201);
};
module.exports={list,detail,record};
