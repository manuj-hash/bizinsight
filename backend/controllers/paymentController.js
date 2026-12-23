"use strict";
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const money=v=>typeof v==="string"&&/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(v)&&Number(v)>0;
const date=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const text=(v,max,required=false)=>typeof v==="string"&&v.trim().length<=max&&(!required||!!v.trim());
const invalid=(res,message)=>res.status(400).json({message});
function failure(res,error){
    const status={"42501":403,"22023":400,"23505":409,"P0002":404,"PGRST202":503,"PGRST205":503}[error?.code]||500;
    const message={403:"Payment permission required.",400:"Invalid payment or refund.",409:"Duplicate transaction reference or conflicting request key.",404:"Order or payment not found.",503:"The payment lifecycle migration is not installed.",500:"Unable to complete payment request."}[status];
    // Only database-defined business validation messages, never provider internals.
    return res.status(status).json({message:status===400 ? error.message||message : message});
}
async function rpc(req,res,name,args,status=200){
    res.set("Cache-Control","no-store");
    try{
        const {data,error}=await req.adminDb.rpc(name,{p_actor:req.user.id,...args});
        return error?failure(res,error):res.status(status).json(data);
    }catch{return failure(res);}
}
const list=(req,res)=>{
    const {offset="0",search=""}=req.query;
    if(typeof offset!=="string"||!/^\d{1,9}$/.test(offset)||!text(search,100))return invalid(res,"Invalid search or page offset.");
    return rpc(req,res,"list_order_payment_balances",{p_offset:Number(offset),p_search:search.trim()||null});
};
const history=(req,res)=>uuid(req.params.orderId)?rpc(req,res,"get_order_payment_history",{p_order:req.params.orderId}):invalid(res,"Invalid order ID.");
function entry(refund){
    return (req,res)=>{
        const {amount,method,payment_date,reference="",reason=""}=req.body||{};
        const key=req.get("Idempotency-Key");
        const original=refund?req.params.paymentId:null;
        if(!uuid(req.params.orderId)||!uuid(key)||(refund&&!uuid(original))||!money(amount)||!date(payment_date)||
            !["cash","upi","card","bank_transfer","other"].includes(method)||!text(reference,120,method!=="cash")||!text(reason,250,refund))
            return invalid(res,"A valid amount, date, method, transaction reference (for noncash) and request key are required. Refunds also require a reason.");
        return rpc(req,res,"record_order_payment",{p_order:req.params.orderId,p_key:key,p_amount:amount,p_method:method,
            p_date:payment_date,p_reference:reference.trim()||null,p_original:original,p_reason:reason.trim()||null},201);
    };
}
const voidPayment=(req,res)=>{
    if(!uuid(req.params.orderId)||!uuid(req.params.paymentId)||!text(req.body?.reason,250,true))return invalid(res,"Valid order, payment and correction reason are required.");
    return rpc(req,res,"void_order_payment",{p_order:req.params.orderId,p_id:req.params.paymentId,p_reason:req.body.reason.trim()});
};
module.exports={list,history,record:entry(false),refund:entry(true),voidPayment};
