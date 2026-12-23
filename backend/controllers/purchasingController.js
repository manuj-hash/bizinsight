"use strict";
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const txt=(v,n,required=false)=>typeof v==="string"&&v.trim().length<=n&&(!required||!!v.trim());
const cost=v=>typeof v==="string"&&/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(v);
const invalid=(res,message)=>res.status(400).json({message});
async function rpc(req,res,name,args,status=200){
 res.set("Cache-Control","no-store");
 try{
  const {data,error}=await req.adminDb.rpc(name,{p_actor:req.user.id,...args});
  if(!error)return res.status(status).json(data);
  const code={"42501":403,"22023":400,"23505":409,"P0002":404,"PGRST202":503}[error.code]||500;
  return res.status(code).json({message:code===400?error.message:({403:"Purchasing permission required.",409:"Duplicate or conflicting request.",404:"Record not found.",503:"Purchasing migration is not installed.",500:"Unable to complete purchasing request."}[code])});
 }catch{return res.status(500).json({message:"Unable to complete purchasing request."});}
}
const workspace=(req,res)=>{
 const offset=req.query.offset??"0";
 if(typeof offset!=="string"||!/^\d{1,9}$/.test(offset))return invalid(res,"Invalid page.");
 return rpc(req,res,"get_purchasing_workspace",{p_offset:Number(offset)});
};
const supplier=(req,res)=>{
 const {code="",name,email="",phone="",address="",active=true}=req.body||{},id=req.params.id||null;
 if((id&&!uuid(id))||(!id&&!txt(code,60,true))||!txt(name,150,true)||!txt(email,254)||!txt(phone,40)||!txt(address,500)||typeof active!=="boolean"||(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())))return invalid(res,"Invalid supplier details.");
 return rpc(req,res,"save_bizinsight_supplier",{p_id:id,p_code:code.trim()||null,p_name:name.trim(),p_email:email.trim()||null,p_phone:phone.trim()||null,p_address:address.trim()||null,p_active:active},id?200:201);
};
function validItems(items,withCost){
 return Array.isArray(items)&&items.length>=1&&items.length<=100&&items.every(i=>uuid(i?.product_id)&&Number.isInteger(i.quantity)&&i.quantity>0&&i.quantity<=2147483647&&(!withCost||cost(i.unit_cost)))&&new Set(items.map(i=>i.product_id.toLowerCase())).size===items.length;
}
const create=(req,res)=>{
 const {supplier_id,items,notes=""}=req.body||{},key=req.get("Idempotency-Key");
 if(!uuid(key)||!uuid(supplier_id)||!validItems(items,true)||!txt(notes,500))return invalid(res,"Valid supplier, quantities, unit costs and request key are required.");
 return rpc(req,res,"create_purchase_order",{p_key:key,p_supplier:supplier_id,p_items:items.map(i=>({product_id:i.product_id.toLowerCase(),quantity:i.quantity,unit_cost:i.unit_cost})),p_notes:notes.trim()||null},201);
};
const receive=(req,res)=>{
 const {items,reference=""}=req.body||{},key=req.get("Idempotency-Key");
 if(!uuid(key)||!uuid(req.params.id)||!validItems(items,false)||!txt(reference,120))return invalid(res,"Valid receipt quantities and request key are required.");
 return rpc(req,res,"receive_purchase_order",{p_key:key,p_order:req.params.id,p_items:items.map(i=>({product_id:i.product_id.toLowerCase(),quantity:i.quantity})),p_reference:reference.trim()||null},201);
};
const cancel=(req,res)=>!uuid(req.params.id)||!txt(req.body?.reason,250,true)?invalid(res,"Valid purchase order and cancellation reason required."):
 rpc(req,res,"cancel_purchase_order",{p_order:req.params.id,p_reason:req.body.reason.trim()});
module.exports={workspace,supplier,create,receive,cancel};
