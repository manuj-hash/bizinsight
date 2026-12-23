"use strict";
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const str=(v,n,required=true)=>typeof v==="string"&&v.trim().length<=n&&(!required||!!v.trim());
const date=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const money=v=>typeof v==="string"&&/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(v);
const bad=res=>res.status(400).json({message:"Invalid supplier settlement details."});
async function rpc(req,res,name,args,status=200){
 res.set("Cache-Control","no-store");
 try{const {data,error}=await req.adminDb.rpc(name,{p_actor:req.user.id,...args});
 if(!error)return res.status(status).json(data);
 const code={"42501":403,"22023":400,"23505":409,"P0002":404,"PGRST202":503}[error.code]||500;
 return res.status(code).json({message:code===400?error.message:({403:"Supplier finance permission required.",409:"Duplicate or conflicting transaction.",404:"Record not found.",503:"Supplier finance migration is not installed.",500:"Unable to complete supplier finance request."}[code])});
 }catch{return res.status(500).json({message:"Unable to complete supplier finance request."});}
}
const workspace=(req,res)=>{const offset=req.query.offset??"0";return typeof offset==="string"&&/^\d{1,9}$/.test(offset)?rpc(req,res,"supplier_finance_workspace",{p_offset:Number(offset)}):bad(res);};
const invoice=(req,res)=>{const {receipt_id,receipt_ids,reference,invoice_date,amount,tax_amount="0",freight_amount="0",other_charges="0"}=req.body||{},key=req.get("Idempotency-Key"),receipts=receipt_ids??[receipt_id];
 if(!uuid(key)||!Array.isArray(receipts)||receipts.length<1||receipts.length>50||receipts.some(id=>!uuid(id))||new Set(receipts.map(id=>id.toLowerCase())).size!==receipts.length||(receipt_id!==undefined&&receipt_ids!==undefined)||!str(reference,120)||!date(invoice_date)||![amount,tax_amount,freight_amount,other_charges].every(money))return bad(res);
 return rpc(req,res,"record_supplier_invoice_group",{p_key:key,p_receipts:receipts.map(id=>id.toLowerCase()),p_ref:reference.trim(),p_date:invoice_date,p_amount:amount,p_tax:tax_amount,p_freight:freight_amount,p_charges:other_charges},201);};
const credit=(req,res)=>{const {receipt_id,reference,reason,amount,items,tax_amount="0",freight_amount="0",other_charges="0"}=req.body||{},key=req.get("Idempotency-Key");
 if(!uuid(key)||!uuid(req.params.id)||!str(reference,120)||!str(reason,250)||![amount,tax_amount,freight_amount,other_charges].every(money)||!Array.isArray(items)||!items.length||items.length>100||items.some(i=>!i||!uuid(i.product_id)||!Number.isInteger(i.quantity)||i.quantity<1||i.quantity>2147483647)||new Set(items.map(i=>i.product_id.toLowerCase())).size!==items.length||(receipt_id!==undefined&&!uuid(receipt_id)))return bad(res);
 const params={p_key:key,p_invoice:req.params.id,p_ref:reference.trim(),p_reason:reason.trim(),p_amount:amount,p_items:items.map(({product_id,quantity})=>({product_id,quantity}))};
 if(receipt_id)return rpc(req,res,"record_supplier_receipt_return",{...params,p_receipt:receipt_id,p_tax:tax_amount,p_freight:freight_amount,p_charges:other_charges},201);
 if([tax_amount,freight_amount,other_charges].some(v=>Number(v)!==0))return bad(res);
 return rpc(req,res,"record_supplier_return",params,201);};
const unbilledReturn=(req,res)=>{const {reference,reason,items}=req.body||{},key=req.get("Idempotency-Key");
 if(!uuid(key)||!uuid(req.params.id)||!str(reference,120)||!str(reason,250)||!Array.isArray(items)||!items.length||items.length>100||items.some(i=>!i||!uuid(i.product_id)||!Number.isInteger(i.quantity)||i.quantity<1||i.quantity>2147483647)||new Set(items.map(i=>i.product_id.toLowerCase())).size!==items.length)return bad(res);
 return rpc(req,res,"record_supplier_unbilled_return",{p_key:key,p_receipt:req.params.id,p_ref:reference.trim(),p_reason:reason.trim(),p_items:items.map(({product_id,quantity})=>({product_id,quantity}))},201);};
function cash(kind){return (req,res)=>{const {amount,method,reference="",entry_date,original_id=null}=req.body||{},key=req.get("Idempotency-Key");
 if(!uuid(key)||!uuid(req.params.id)||!money(amount)||Number(amount)<=0||!date(entry_date)||!["cash","upi","bank_transfer","card","other"].includes(method)||!str(reference,120,method!=="cash")||(kind==="payment"?original_id!==null:!uuid(original_id)))return bad(res);
 return rpc(req,res,"record_supplier_cash",{p_key:key,p_invoice:req.params.id,p_kind:kind,p_amount:amount,p_method:method,p_ref:reference.trim()||null,p_date:entry_date,p_original:original_id},201);};}
const voidCash=(req,res)=>uuid(req.params.id)&&str(req.body?.reason,250)?rpc(req,res,"void_supplier_cash",{p_id:req.params.id,p_reason:req.body.reason.trim()}):bad(res);
const report=(req,res)=>{const {start,end}=req.query;return date(start)&&date(end)&&start<=end&&Date.parse(end)-Date.parse(start)<=366*86400000?rpc(req,res,"supplier_accounting_report",{p_start:start,p_end:end}):bad(res);};
const costingStatus=(req,res)=>uuid(req.params.id)?rpc(req,res,"supplier_invoice_costing_status",{p_invoice:req.params.id}):bad(res);
const costing=(req,res)=>{const {capitalized_tax,capitalized_freight,capitalized_other,evidence_ref}=req.body||{},key=req.get("Idempotency-Key");
 if(!uuid(key)||!uuid(req.params.id)||!str(evidence_ref,120)||![capitalized_tax,capitalized_freight,capitalized_other].every(money))return bad(res);
 return rpc(req,res,"record_supplier_landed_cost",{p_key:key,p_invoice:req.params.id,p_tax:capitalized_tax,p_freight:capitalized_freight,p_other:capitalized_other,p_ref:evidence_ref.trim()},201);};
const creditCosting=(req,res)=>{const {capitalized_tax,capitalized_freight,capitalized_other,evidence_ref}=req.body||{},key=req.get("Idempotency-Key");
 if(!uuid(key)||!uuid(req.params.id)||!str(evidence_ref,120)||![capitalized_tax,capitalized_freight,capitalized_other].every(money))return bad(res);
 return rpc(req,res,"record_supplier_credit_costing",{p_key:key,p_return:req.params.id,p_tax:capitalized_tax,p_freight:capitalized_freight,p_other:capitalized_other,p_ref:evidence_ref.trim()},201);};
module.exports={workspace,invoice,credit,unbilledReturn,payment:cash("payment"),refund:cash("refund"),voidCash,report,costingStatus,costing,creditCosting};
