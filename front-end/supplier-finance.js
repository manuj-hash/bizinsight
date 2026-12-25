"use strict";
const $=id=>document.getElementById(id);
let access,offset=0,total=0,busy=false;
const can=p=>access&&(access.role==="admin"||access.permissions.has("supplier_finance."+p));
const fmt=v=>Number(v).toLocaleString("en-IN",{style:"currency",currency:"INR"});
const today=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
function el(tag,text,parent){const n=document.createElement(tag);if(text!==null)n.textContent=text;if(parent)parent.append(n);return n;}
function msg(text,error=false){$("status").textContent=text;$("status").style.color=error?"#b42318":"#087c55";}
async function api(path="",opts={}){const r=await fetch("/api/supplier-finance"+path,{...opts,headers:{Authorization:"Bearer "+sessionStorage.getItem("bizinsight_token"),"Content-Type":"application/json",...opts.headers},cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d.message||"Request failed");return d;}
function field(parent,label,type,value="",max){const wrap=el("label",label,parent),input=el("input",null,wrap);input.type=type;input.value=value;input.required=true;if(max)input.maxLength=max;return input;}
function select(parent,label,options){const s=el("select",null,el("label",label,parent));for(const [v,l] of options)s.add(new Option(l,v));return s;}
function action(parent,label,build,path,keyed=true){const b=el("button",label,parent);b.type="submit";parent.addEventListener("submit",async e=>{e.preventDefault();if(busy)return;busy=true;b.disabled=true;
 try{const body=JSON.stringify(build());let key,storage;
 if(keyed){const actor=JSON.parse(sessionStorage.getItem("bizinsight_user")||"{}").id||"session";storage="bizinsight_supplier_pending_"+actor+path;const pending=JSON.parse(sessionStorage.getItem(storage)||"null");
 if(pending&&pending.body!==body&&!confirm("Previous request not confirmed. Check transaction history before starting another. Continue?"))return;
 key=pending?.body===body?pending.key:crypto.randomUUID();sessionStorage.setItem(storage,JSON.stringify({body,key}));}
 await api(path,{method:"POST",body,headers:key?{"Idempotency-Key":key}:{}});if(storage)sessionStorage.removeItem(storage);msg("Transaction recorded. History retained.");await load();
 }catch(e){msg(e.message,true);}finally{busy=false;b.disabled=false;}});}
function form(parent,title){const d=el("details",null,parent);el("summary",title,d);const f=el("form",null,d);f.className="fields";return f;}
function cashForm(parent,r,kind){const b=r.balance,limit=kind==="payment"?b.outstanding:b.refund_due;if(Number(limit)<=0)return;
 const f=form(parent,kind==="payment"?"Record supplier payment":"Record supplier cash refund");
 const amount=field(f,"Amount (max "+fmt(limit)+")","number");amount.min=".01";amount.step=".01";amount.max=limit;
 const method=select(f,"Method",["cash","upi","bank_transfer","card","other"].map(v=>[v,v.replaceAll("_"," ")]));
 const ref=field(f,"Transaction reference (required except cash)","text","",120);ref.required=false;
 const date=field(f,"Cash date","date",today());date.max=today();
 const originals=r.cash.filter(c=>c.kind==="payment"&&!c.voided_at);
 const original=kind==="refund"?select(f,"Original payment",originals.map(c=>[c.id,c.number+" · "+fmt(c.amount)])):null;
 action(f,kind==="payment"?"Record payment":"Record received refund",()=>({amount:amount.value,method:method.value,reference:ref.value.trim(),entry_date:date.value,original_id:original?.value||null}),"/invoices/"+r.invoice_id+"/"+(kind==="payment"?"payments":"refunds"));
}
function chargeFields(f,credit=false){const prefix=credit?"Credited ":"Invoice ";return ["tax","freight","other charges"].map(label=>{const n=field(f,prefix+label,"number","0");n.min=0;n.step=".01";return n;});}
function costingForm(card,r){
 const d=el("details",null,card);el("summary","Invoice landed cost classification",d);
 const description=el("p","Expand to view the classification status.",d);
 let loaded=false;
 d.addEventListener("toggle",async()=>{
  if(!d.open||loaded)return;loaded=true;
  try{
   const state=await api("/invoices/"+r.invoice_id+"/costing");
   if(state.classification){
    const c=state.classification;description.textContent="Confirmed inventory-attributable charges: tax "+fmt(c.capitalized_tax)+", freight "+fmt(c.capitalized_freight)+", other "+fmt(c.capitalized_other)+". Evidence: "+c.evidence_ref;
    for(const credit of state.credits||[]){
     const title="Credit "+credit.credit_ref;
     if(credit.classification){el("p",title+" · Removed inventory value "+fmt(credit.classification.removed_landed_value)+" · Cost variance "+fmt(credit.classification.variance)+" · Evidence "+credit.classification.evidence_ref,d);continue;}
     el("p",title+" · Cost classification pending.",d);
     if(can("cost")){
      const f=form(d,"Classify "+title),fields=[["Capitalized tax credit",credit.tax_amount],["Capitalized freight credit",credit.freight_amount],["Capitalized other credit",credit.other_charges]].map(([label,max])=>{const n=field(f,label,"number","0");n.min=0;n.max=max;n.step=".01";return n;});
      const ref=field(f,"Credit classification evidence reference","text","",120);
      action(f,"Confirm credit cost variance",()=>({capitalized_tax:fields[0].value,capitalized_freight:fields[1].value,capitalized_other:fields[2].value,evidence_ref:ref.value.trim()}),"/credits/"+credit.id+"/costing");
     }
    }
    return;
   }
   if(!can("cost")){description.textContent="No classification recorded.";return;}
   description.textContent="Enter only charges attributable to inventory. Unallocated charges are not automatically recognized as expenses or recoverable tax. Confirm using a supporting document.";
   const f=el("form",null,d);f.className="fields";
   const fields=[["Capitalized tax",r.tax_amount],["Capitalized freight",r.freight_amount],["Capitalized other charges",r.other_charges]].map(([label,max])=>{const n=field(f,label,"number","0");n.min="0";n.max=max;n.step=".01";return n;});
   const ref=field(f,"Cost classification evidence reference","text","",120);
   action(f,"Confirm landed cost",()=>({capitalized_tax:fields[0].value,capitalized_freight:fields[1].value,capitalized_other:fields[2].value,evidence_ref:ref.value.trim()}),"/invoices/"+r.invoice_id+"/costing");
  }catch(e){description.textContent=e.message;loaded=false;}
 });
}
function render(data){total=data.total;const shownInvoices=new Set();$("receipts").replaceChildren();for(const r of data.receipts){
 const card=el("article",null,$("receipts"));card.className="order";el("h3",r.supplier_name+" · "+r.order_number,card);el("p",r.number+" · "+r.order_status+" · Net received value "+fmt(r.expected_amount),card);el("p",r.order_outstanding===null?"This order shares a consolidated invoice. View the invoice-wide settlement below.":"Purchase order outstanding "+fmt(r.order_outstanding)+" · Order refunds due "+fmt(r.order_refund_due),card);
 for(const u of r.unbilled_returns||[]){el("p",u.number+" · Goods returned before invoicing · "+u.return_ref+" · Agreed value "+fmt(u.agreed_value)+" · "+u.reason,card);el("p",u.items.map(i=>(r.items.find(p=>p.product_id===i.product_id)?.name||i.product_id)+": "+i.quantity).join(", "),card);}
 if(!r.invoice_id&&can("return")&&r.items.some(i=>i.quantity>i.returned)){
  const f=form(card,"Return goods before invoicing");
  const fields=r.items.filter(i=>i.quantity>i.returned).map(i=>{const n=field(f,i.name+" (remaining "+(i.quantity-i.returned)+")","number",0);n.min=0;n.max=i.quantity-i.returned;n.step=1;return [i,n];});
  const ref=field(f,"Supplier return note reference","text","",120),reason=field(f,"Return reason","text","",250);
  action(f,"Return unbilled goods",()=>({reference:ref.value.trim(),reason:reason.value.trim(),items:fields.filter(([,n])=>Number(n.value)>0).map(([i,n])=>({product_id:i.product_id,quantity:Number(n.value)}))}),"/receipts/"+r.id+"/returns");
 }
 if(!r.invoice_id){
  el("p","Unbilled — no supplier payable recorded yet.",card);
  if(can("invoice")){
   const f=form(card,"Record supplier invoice"),ref=field(f,"Supplier invoice number","text","",120),date=field(f,"Invoice date","date",today());date.max=today();
   const other=data.receipts.filter(x=>!x.invoice_id&&x.supplier_id===r.supplier_id&&x.id!==r.id).map(x=>{const n=el("input",null,el("label",x.number+" · "+x.order_number+" · "+fmt(x.expected_amount),f));n.type="checkbox";return [x,n];});
   if(other.length)el("p","Optional: select additional unbilled receipts shown on this page from the same supplier.",f);
   const [tax,freight,charges]=chargeFields(f),amount=field(f,"Actual invoice total","number",r.expected_amount);amount.min=0;amount.step=".01";
   const expected=el("p","",f);
   const receiptIds=()=>[r.id,...other.filter(([,n])=>n.checked).map(([x])=>x.id)].sort();
   const refresh=()=>{const v=[r.expected_amount,...other.filter(([,n])=>n.checked).map(([x])=>x.expected_amount),tax.value,freight.value,charges.value].reduce((sum,k)=>sum+Math.round(Number(k)*100),0)/100;expected.textContent="Matched goods and declared charges: "+fmt(v);};
   for(const n of [tax,freight,charges,...other.map(([,n])=>n)])n.addEventListener("input",refresh);refresh();
   action(f,"Match invoice",()=>({receipt_ids:receiptIds(),reference:ref.value.trim(),invoice_date:date.value,amount:amount.value,tax_amount:tax.value,freight_amount:freight.value,other_charges:charges.value}),"/invoices");
  }
  continue;
 }
 const b=r.balance,first=!shownInvoices.has(r.invoice_id);shownInvoices.add(r.invoice_id);
 el("p","Invoice "+r.invoice_ref+" · "+r.invoice_date+" · "+r.invoice_receipt_count+" receipt(s) · Gross "+fmt(b.gross)+" · Credit "+fmt(b.credit)+" · Net cash paid "+fmt(b.net_paid),card);
 el("p","Goods "+fmt(r.goods_amount)+" · Tax "+fmt(r.tax_amount)+" · Freight "+fmt(r.freight_amount)+" · Other charges "+fmt(r.other_charges),card);
 el("h3","Outstanding "+fmt(b.outstanding)+" | Refund due "+fmt(b.refund_due),card);
 if(first){if(can("pay"))cashForm(card,r,"payment");if(can("refund"))cashForm(card,r,"refund");if(Number(r.tax_amount)+Number(r.freight_amount)+Number(r.other_charges)>0)costingForm(card,r);}else el("p","Invoice-wide cash settlement is displayed on another receipt above.",card);
 if(can("return")&&r.items.some(i=>i.quantity>i.returned)){const f=form(card,"Return goods with confirmed supplier credit");const fields=r.items.filter(i=>i.quantity>i.returned).map(i=>{const n=field(f,i.name+" (remaining "+(i.quantity-i.returned)+", "+fmt(i.unit_cost)+"/unit)","number",0);n.min=0;n.max=i.quantity-i.returned;n.step=1;return [i,n];});const ref=field(f,"Supplier credit note reference","text","",120),reason=field(f,"Return reason","text","",250),creditAmount=field(f,"Actual supplier credit amount","number");creditAmount.min=0;creditAmount.step=".01";const [tax,freight,charges]=chargeFields(f,true);
 action(f,"Record return and credit",()=>({receipt_id:r.id,reference:ref.value.trim(),reason:reason.value.trim(),amount:creditAmount.value,tax_amount:tax.value,freight_amount:freight.value,other_charges:charges.value,items:fields.filter(([,n])=>Number(n.value)>0).map(([i,n])=>({product_id:i.product_id,quantity:Number(n.value)}))}),"/invoices/"+r.invoice_id+"/returns");}
 for(const c of r.credits){el("p",c.number+" · Supplier credit "+c.credit_ref+" · "+fmt(c.amount)+" · Goods "+fmt(c.goods_amount)+" · Tax "+fmt(c.tax_amount)+" · Freight "+fmt(c.freight_amount)+" · Other "+fmt(c.other_charges)+" · "+c.reason+" · "+new Date(c.created_at).toLocaleString("en-IN"),card);el("p",c.items.map(i=>(r.items.find(p=>p.product_id===i.product_id)?.name||i.product_id)+": "+i.quantity).join(", "),card);}
 for(const c of first?r.cash:[]){const d=el("div",null,card);el("p",c.number+" · "+c.kind+" · "+fmt(c.amount)+" · "+c.method+" · "+(c.reference||"Cash")+" · "+c.date+(c.voided_at?" · VOID: "+c.void_reason+" by "+c.voided_by:""),d);
 const print=el("button","Print voucher",d);print.type="button";print.className="secondary";print.addEventListener("click",()=>{const w=window.open("","_blank");if(!w){msg("Allow popups to print voucher.",true);return;}const doc=w.document;const h=doc.createElement("h1");h.textContent="BizInsight supplier "+c.kind+" voucher";doc.body.append(h);for(const v of [c.number,r.supplier_name,r.order_number,"Invoice "+r.invoice_ref,fmt(c.amount),c.method,c.reference||"Cash",c.date,c.voided_at?"VOID — "+c.void_reason:"Recorded"]){const p=doc.createElement("p");p.textContent=v;doc.body.append(p);}w.print();});
 if(can("void")&&!c.voided_at){const f=form(d,"Void voucher");const reason=field(f,"Correction reason","text","",250);action(f,"Void (keep audit history)",()=>({reason:reason.value.trim()}),"/vouchers/"+c.id+"/void",false);}
 }
 }
 if(!total){const empty=el("div",null,$("receipts"));empty.className="empty-state";empty.style.cssText="padding:28px 18px;text-align:center;border:1px dashed #cbd5e1;border-radius:12px;background:#f8fafc;color:#64748b";el("strong","No received purchases yet",empty);el("p","Supplier payables will appear here after a purchase order is received and matched to an invoice.",empty);}$("page").textContent=total?(offset+1)+"–"+Math.min(total,offset+50)+" of "+total:"0 receipts";$("prev").disabled=offset===0;$("next").disabled=offset+50>=total;
}
async function load(){try{render(await api("?offset="+offset));}catch(e){msg(e.message,true);}}
$("prev").onclick=()=>{if(!busy){offset=Math.max(0,offset-50);load();}};$("next").onclick=()=>{if(!busy&&offset+50<total){offset+=50;load();}};
document.addEventListener("bizinsight:access-ready",e=>{access=e.detail;if(can("view")){$("workspace").hidden=false;load();}});
