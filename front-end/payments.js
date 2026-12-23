"use strict";
const $=id=>document.getElementById(id);
const token=()=>sessionStorage.getItem("bizinsight_token");
const fmt=v=>Number(v).toLocaleString("en-IN",{style:"currency",currency:"INR"});
const label=v=>({unpaid:"Unpaid",partially_paid:"Partially paid",paid:"Paid",refunded:"Refunded"})[v]||v;
let access,selected=null,refundTarget=null,offset=0,total=0,search="",listVersion=0,detailVersion=0,submitting=false;
const can=code=>access&&(access.role==="admin"||access.permissions.has(code));
function notice(message,error=false){$("paymentStatus").textContent=message;$("paymentStatus").style.color=error?"#b42318":"#087c55";}
async function call(path="",opts={}){
 const res=await fetch("/api/payments"+path,{...opts,headers:{Authorization:"Bearer "+token(),"Content-Type":"application/json",...opts.headers},cache:"no-store"});
 const data=await res.json();if(!res.ok)throw new Error(data.message||"Payment request failed");return data;
}
function today(){const p=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());return ["year","month","day"].map(k=>p.find(x=>x.type===k).value).join("-");}
const td=(row,value)=>{const c=row.insertCell();c.textContent=value??"—";return c;};
const button=(parent,title,fn)=>{const b=document.createElement("button");b.type="button";b.className="secondary";b.textContent=title;b.addEventListener("click",fn);parent.append(b);return b;};
async function loadList(){
 const version=++listVersion;
 try{
  const data=await call("?"+new URLSearchParams({offset:String(offset),search}));
  if(version!==listVersion)return;
  total=data.total;const body=$("orderBalances");body.replaceChildren();
  for(const order of data.orders){
   const row=body.insertRow();td(row,order.order_number);td(row,order.order_status);td(row,fmt(order.total));td(row,fmt(order.net_paid));td(row,fmt(order.outstanding));td(row,label(order.payment_status));
   button(row.insertCell(),"View payments",()=>{if(!submitting)loadDetail(order.id,true);});
  }
  if(!data.orders.length){const c=body.insertRow().insertCell();c.colSpan=7;c.textContent="No matching orders.";}
  $("pageInfo").textContent=total?(offset+1)+"–"+Math.min(offset+50,total)+" of "+total:"0 orders";
  $("prev").disabled=offset===0;$("next").disabled=offset+50>=total;
 }catch(e){notice(e.message,true);}
}
function setForm(target=null){
 refundTarget=target;$("paymentForm").reset();$("paymentDate").value=today();$("paymentDate").max=today();
 $("paymentForm").hidden=!selected||selected.order_status==="cancelled"||!(target?can("payments.refund"):can("payments.record")&&Number(selected.outstanding)>0);
 $("formHeading").textContent=target?"Record refund for "+target.receipt_number:"Record received payment";
 $("savePayment").textContent=target?"Record refund":"Record payment";
 $("cancelRefund").hidden=!target;$("reason").required=Boolean(target);
 $("amount").max=target?target.refundable:selected?.outstanding||"0";
 $("amount").value=target?target.refundable:selected?.outstanding||"";
 if(target)$("method").value=target.method;
 $("reference").required=$("method").value!=="cash";
}
async function loadDetail(id,scroll=false){
 const version=++detailVersion;
 try{
  const data=await call("/"+encodeURIComponent(id));if(version!==detailVersion)return;
  selected=data.order;$("paymentDetail").hidden=false;$("orderTitle").textContent=selected.order_number+" · "+label(selected.payment_status);
  const summary=$("summary");summary.replaceChildren();
  for(const [name,value] of [["Order total",fmt(selected.total)],["Received",fmt(selected.received)],["Refunded",fmt(selected.refunded)],["Return credits",fmt(selected.credits||0)],["Outstanding",fmt(selected.outstanding)],["Refund due",fmt(selected.refund_due||0)]]){
   const card=document.createElement("div"),caption=document.createElement("span"),strong=document.createElement("strong");caption.textContent=name;strong.textContent=value;card.append(caption,strong);summary.append(card);
  }
  $("refundNote").hidden=!(can("payments.refund")||can("payments.void"));
  setForm();const history=$("paymentHistory");history.replaceChildren();
  for(const item of data.history){
   const row=history.insertRow();td(row,item.receipt_number+" · "+item.date);td(row,item.kind==="refund"?"Refund":"Payment");td(row,fmt(item.amount));
   td(row,item.method+" · "+(item.reference||"No reference"));
   td(row,"Recorded "+new Date(item.created_at).toLocaleString("en-IN")+" by "+item.recorded_by+(item.reason?" · "+item.reason:"")+(item.voided_at?" · VOIDED "+new Date(item.voided_at).toLocaleString("en-IN")+" by "+item.voided_by+": "+item.void_reason:""));
   const actions=row.insertCell();button(actions,"Print receipt",()=>printReceipt(item));
   if(!item.voided_at&&item.kind==="payment"&&Number(item.refundable)>0&&selected.order_status!=="cancelled"&&can("payments.refund"))button(actions,"Refund",()=>{if(!submitting)setForm(item);});
   if(!item.voided_at&&can("payments.void"))button(actions,"Void",()=>voidEntry(item));
  }
  if(!data.history.length){const c=history.insertRow().insertCell();c.colSpan=6;c.textContent="No payments recorded.";}
  if(scroll)$("paymentDetail").scrollIntoView({behavior:"smooth"});
 }catch(e){notice(e.message,true);}
}
function printReceipt(item){
 const page=$("receiptPrint");page.replaceChildren();
 const h=document.createElement("h1");h.textContent="BizInsight · "+(item.kind==="refund"?"Refund acknowledgement":"Payment receipt")+(item.voided_at?" — VOIDED":"");page.append(h);
 const dl=document.createElement("dl");
 for(const [k,v] of [["Receipt number",item.receipt_number],["Order",item.order_number],["Payment date",item.date],["Amount",fmt(item.amount)],["Method",item.method],["Transfer reference",item.reference||"—"],["Recorded by",item.recorded_by],["Recorded at",new Date(item.created_at).toLocaleString("en-IN")],["Note",item.reason||"—"],["Void reason",item.void_reason||"—"],["Status",item.voided_at?"VOIDED":"Recorded"]]){
  const dt=document.createElement("dt"),dd=document.createElement("dd");dt.textContent=k;dd.textContent=v;dl.append(dt,dd);
 }
 page.append(dl);const note=document.createElement("p");note.textContent="Acknowledgement of a recorded transaction; not a tax invoice or payment-gateway confirmation.";page.append(note);window.print();
}
async function voidEntry(item){
 if(submitting)return;
 const reason=prompt("Void only an erroneous record, not a real transfer. Explain the correction:");if(!reason?.trim())return;
 if(reason.trim().length>250){notice("Correction reason must be at most 250 characters.",true);return;}
 submitting=true;
 try{await call("/"+item.order_id+"/"+item.id+"/void",{method:"POST",body:JSON.stringify({reason})});notice("Record voided; audit history retained.");await loadDetail(item.order_id);await loadList();}
 catch(e){notice(e.message,true);}finally{submitting=false;}
}
$("paymentForm").addEventListener("submit",async event=>{
 event.preventDefault();if(submitting||!selected)return;
 const target=refundTarget,orderId=selected.id;
 if(!can(target?"payments.refund":"payments.record"))return;
 const payload={amount:$("amount").value,method:$("method").value,payment_date:$("paymentDate").value,reference:$("reference").value.trim(),reason:$("reason").value.trim()};
 const path="/"+orderId+(target?"/"+target.id+"/refund":"");submitting=true;$("savePayment").disabled=true;
 try{
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(path+JSON.stringify(payload)));
  const digest=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
  const actor=JSON.parse(sessionStorage.getItem("bizinsight_user")||"{}").id||"session";
  const storageKey="bizinsight_pending_payment_"+actor;
  let pending=JSON.parse(sessionStorage.getItem(storageKey)||"null");
  if(pending&&pending.digest!==digest){if(!confirm("A previous submission was not confirmed. Check payment history before creating a new transaction. Continue?"))return;pending=null;}
  if(!pending)pending={digest,key:crypto.randomUUID()};
  sessionStorage.setItem(storageKey,JSON.stringify(pending));
  const item=await call(path,{method:"POST",headers:{"Idempotency-Key":pending.key},body:JSON.stringify(payload)});
  sessionStorage.removeItem(storageKey);notice((target?"Refund":"Payment")+" recorded · "+item.receipt_number);
  await loadDetail(orderId);await loadList();
 }catch(e){notice(e.message,true);}finally{submitting=false;$("savePayment").disabled=false;}
});
$("method").addEventListener("change",()=>{$("reference").required=$("method").value!=="cash";});
$("cancelRefund").addEventListener("click",()=>{if(!submitting)setForm();});
$("searchForm").addEventListener("submit",e=>{e.preventDefault();search=$("search").value.trim();offset=0;loadList();});
$("prev").addEventListener("click",()=>{offset=Math.max(0,offset-50);loadList();});$("next").addEventListener("click",()=>{if(offset+50<total){offset+=50;loadList();}});
$("logout").addEventListener("click",()=>{sessionStorage.clear();localStorage.removeItem("bizinsight_token");localStorage.removeItem("bizinsight_user");});
document.addEventListener("bizinsight:access-ready",e=>{access=e.detail;if(!can("payments.view"))return;loadList();const order=new URLSearchParams(location.search).get("order");if(order&&/^[0-9a-f-]{36}$/i.test(order))loadDetail(order,true);});
