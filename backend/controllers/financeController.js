"use strict";
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const date = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
const text = (value,max,required=false) => typeof value === "string" && value.trim().length <= max && (!required || !!value.trim());
const money = value => typeof value === "string" && /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(value) && Number(value)>0;
const invalid = (res,message) => res.status(400).json({message});
function dbError(res,error) {
    const status = { "42501":403,"22023":400,"23505":409,"P0002":404,"PGRST202":503,"PGRST205":503 }[error?.code] || 500;
    const message = {403:"Finance permission required.",400:"Invalid finance entry or report.",409:"This operation conflicts with an earlier entry.",404:"Cash entry not found.",503:"The finance migration is not installed.",500:"Unable to complete finance request."}[status];
    return res.status(status).json({message});
}
const report = async (req,res) => {
    const { start,end,offset="0" }=req.query;
    if (!date(start)||!date(end)||end<start||Date.parse(end)-Date.parse(start)>366*86400000||
        typeof offset!=="string"||!/^\d{1,9}$/.test(offset)) return invalid(res,"Select a valid date range of up to 367 days.");
    try {
        const {data,error}=await req.adminDb.rpc("finance_cash_report",{p_actor:req.user.id,p_start:start,p_end:end,p_offset:Number(offset)});
        return error ? dbError(res,error) : res.json(data);
    } catch { return dbError(res); }
};
const record = async (req,res) => {
    const {entry_date,kind,category,amount,payment_method,reference="",description=""}=req.body||{};
    const key=req.get("Idempotency-Key");
    if(!uuid(key)||!date(entry_date)||!["income","expense"].includes(kind)||!text(category,80,true)||!money(amount)||
        !["cash","upi","bank_transfer","card","other"].includes(payment_method)||!text(reference,120)||!text(description,500))
        return invalid(res,"Valid date, category, positive INR amount (up to two decimals), payment method and request key are required.");
    try {
        const {data,error}=await req.adminDb.rpc("record_finance_entry",{
            p_actor:req.user.id,p_request_key:key,p_entry_date:entry_date,p_kind:kind,p_category:category.trim(),
            p_amount:amount,p_payment_method:payment_method,p_reference:reference.trim()||null,p_description:description.trim()||null
        });
        return error ? dbError(res,error) : res.status(201).json({entry:data,message:"Cash entry recorded."});
    } catch { return dbError(res); }
};
const voidEntry = async (req,res) => {
    if(!uuid(req.params.id)||!text(req.body?.reason,250,true)) return invalid(res,"A valid entry and void reason are required.");
    try {
        const {data,error}=await req.adminDb.rpc("void_finance_entry",{p_actor:req.user.id,p_id:req.params.id,p_reason:req.body.reason.trim()});
        return error ? dbError(res,error) : res.json({entry:data,message:"Cash entry voided. Audit history retained."});
    } catch { return dbError(res); }
};
const reconcile = async (req,res) => {
    const {start,end}=req.query;
    if(!date(start)||!date(end)||end<start||Date.parse(end)-Date.parse(start)>366*86400000)
        return invalid(res,"Select a valid report date range.");
    res.set("Cache-Control","no-store");
    try{
        const {data,error}=await req.adminDb.rpc("finance_reconciliation",{p_actor:req.user.id,p_start:start,p_end:end});
        return error?dbError(res,error):res.json(data);
    }catch{return dbError(res);}
};
const lots = async (req,res) => {
    const {start,end}=req.query;
    if(!date(start)||!date(end)||end<start||Date.parse(end)-Date.parse(start)>366*86400000)
        return invalid(res,"Select a valid report date range.");
    res.set("Cache-Control","no-store");
    try{
        const {data,error}=await req.adminDb.rpc("inventory_lot_accounting",{p_actor:req.user.id,p_start:start,p_end:end});
        return error?dbError(res,error):res.json(data);
    }catch{return dbError(res);}
};
const accountingReport=async(req,res)=>{
    const {start,end,offset="0"}=req.query;
    if(!date(start)||!date(end)||end<start||Date.parse(end)-Date.parse(start)>366*86400000||typeof offset!=="string"||!/^\d{1,9}$/.test(offset))return invalid(res,"Select a valid report date range.");
    res.set("Cache-Control","no-store");
    try{const {data,error}=await req.adminDb.rpc("period_accounting_report",{p_actor:req.user.id,p_start:start,p_end:end,p_offset:Number(offset)});return error?dbError(res,error):res.json(data);}catch{return dbError(res);}
};
const accountingRecord=async(req,res)=>{
    const {recognized_on,kind,category,amount,document_ref,notes="",cash_entry_id=null}=req.body||{},key=req.get("Idempotency-Key");
    if(!uuid(key)||!date(recognized_on)||!["operating_expense","other_income","other_expense","income_tax"].includes(kind)||!text(category,80,true)||!money(amount)||!text(document_ref,120,true)||!text(notes,500)||(cash_entry_id!==null&&!uuid(cash_entry_id)))return invalid(res,"Valid accounting posting details and document reference required.");
    try{const {data,error}=await req.adminDb.rpc("record_accounting_posting",{p_actor:req.user.id,p_key:key,p_date:recognized_on,p_kind:kind,p_category:category.trim(),p_amount:amount,p_ref:document_ref.trim(),p_notes:notes.trim()||null,p_cash:cash_entry_id});return error?dbError(res,error):res.status(201).json({id:data,message:"Accounting posting recorded without changing cash."});}catch{return dbError(res);}
};
const accountingVoid=async(req,res)=>{
    if(!uuid(req.params.id)||!text(req.body?.reason,250,true))return invalid(res,"Valid posting and correction reason required.");
    try{const {data,error}=await req.adminDb.rpc("void_accounting_posting",{p_actor:req.user.id,p_id:req.params.id,p_reason:req.body.reason.trim()});return error?dbError(res,error):res.json({id:data,message:"Posting voided. Audit history retained."});}catch{return dbError(res);}
};
module.exports={report,record,voidEntry,reconcile,lots,accountingReport,accountingRecord,accountingVoid};
