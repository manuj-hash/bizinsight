"use strict";
const $=id=>document.getElementById(id);
let access,data,offset=0,editing=null,busy=false;
const can=code=>access&&(access.role==="admin"||access.permissions.has(code));
const fmt=v=>Number(v).toLocaleString("en-IN",{style:"currency",currency:"INR"});
function message(value,error=false){$("status").textContent=value;$("status").style.color=error?"#b42318":"#087c55";}
async function api(path="",opts={}){const res=await fetch("/api/purchasing"+path,{...opts,headers:{Authorization:"Bearer "+sessionStorage.getItem("bizinsight_token"),"Content-Type":"application/json",...opts.headers},cache:"no-store"});const result=await res.json();if(!res.ok)throw new Error(result.message||"Purchasing request failed");return result;}
function el(tag,value,parent){const node=document.createElement(tag);if(value!==null)node.textContent=value;if(parent)parent.append(node);return node;}
function button(parent,label,fn){const b=el("button",label,parent);b.type="button";b.className="secondary";b.addEventListener("click",fn);return b;}
function field(parent,label,type,value){const wrap=el("label",label,parent),input=el("input",null,wrap);input.type=type;input.value=value??"";return input;}
function resetSupplier(){editing=null;$("supplierForm").reset();$("supplierHeading").textContent="Add supplier";$("supplierCode").disabled=false;$("supplierActive").disabled=true;}
function editSupplier(s){editing=s.id;$("supplierHeading").textContent="Edit "+s.name;$("supplierCode").value=s.code;$("supplierCode").disabled=true;$("supplierActive").disabled=false;$("supplierName").value=s.name;$("supplierEmail").value=s.email||"";$("supplierPhone").value=s.phone||"";$("supplierAddress").value=s.address||"";$("supplierActive").value=String(s.active);$("supplierForm").scrollIntoView({behavior:"smooth"});}
function addRow(){
 const row=el("div",null,$("itemRows"));row.className="fields";const wrap=el("label","Product",row),product=el("select",null,wrap);product.required=true;product.className="product";
 product.add(new Option("Select product",""));for(const p of data.products)product.add(new Option(p.name+" · "+p.sku,p.id));
 const quantity=field(row,"Quantity","number",1);quantity.className="quantity";quantity.min=1;quantity.max=2147483647;quantity.step=1;quantity.required=true;
 const cost=field(row,"Unit cost (INR)","number","");cost.className="cost";cost.min=0;cost.step=".01";cost.required=true;
 button(row,"Remove",()=>row.remove());
}
async function mutate(path,payload,keyScope=null,method="POST"){
 const body=JSON.stringify(payload);let key,storeKey;
 if(keyScope){
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(path+body));
  const digest=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
  const actor=JSON.parse(sessionStorage.getItem("bizinsight_user")||"{}").id||"session";
  storeKey="bizinsight_pending_purchasing_"+actor+"_"+keyScope;
  let pending=JSON.parse(sessionStorage.getItem(storeKey)||"null");
  if(pending&&pending.digest!==digest){if(!confirm("Previous submission not confirmed. Review purchase history before submitting a different request. Continue?"))throw new Error("Submission cancelled");pending=null;}
  if(!pending)pending={digest,key:crypto.randomUUID()};sessionStorage.setItem(storeKey,JSON.stringify(pending));key=pending.key;
 }
 const result=await api(path,{method,body,headers:key?{"Idempotency-Key":key}:{}});
 if(storeKey)sessionStorage.removeItem(storeKey);return result;
}
function render(){
 const body=$("suppliers");body.replaceChildren();
 for(const s of data.suppliers){const row=body.insertRow();for(const v of [s.code,s.name,[s.email,s.phone,s.address].filter(Boolean).join(" · ")||"—",s.active?"Active":"Archived"])el("td",v,row);const actions=row.insertCell();if(can("suppliers.manage"))button(actions,"Edit",()=>editSupplier(s));}
 const supplier=$("supplier"),old=supplier.value;supplier.replaceChildren(new Option("Select supplier",""));for(const s of data.suppliers.filter(s=>s.active))supplier.add(new Option(s.name+" · "+s.code,s.id));if([...supplier.options].some(o=>o.value===old))supplier.value=old;
 if(can("purchasing.create")&&!$("itemRows").children.length)addRow();
 const orders=$("orders");orders.replaceChildren();
 for(const o of data.orders){
  const card=el("article",null,orders);card.className="order";
  el("h3",o.number+" · "+o.supplier_name,card);el("p",o.status.replaceAll("_"," ")+" · "+new Date(o.created_at).toLocaleString("en-IN")+(o.notes?" · "+o.notes:"")+(o.cancel_reason?" · Cancellation: "+o.cancel_reason:""),card);
  const table=el("table",null,el("div",null,card));table.parentNode.className="scroll";const head=table.createTHead().insertRow();for(const v of ["Product","Ordered","Received","Unit cost","Line total"])el("th",v,head);
  const lines=table.createTBody();for(const i of o.items){const row=lines.insertRow();for(const v of [i.name,i.quantity,i.received_quantity,fmt(i.unit_cost),fmt(Number(i.unit_cost)*i.quantity)])el("td",v,row);}
  if(o.status==="open"||o.status==="partially_received"){
   if(can("purchasing.receive")){
    const form=el("form",null,card);form.className="fields";const inputs=[];
    for(const i of o.items.filter(i=>i.received_quantity<i.quantity)){const input=field(form,i.name+" (remaining "+(i.quantity-i.received_quantity)+")","number",0);input.min=0;input.max=i.quantity-i.received_quantity;input.step=1;inputs.push({input,id:i.product_id});}
    const ref=field(form,"Delivery note reference","text","");ref.maxLength=120;
    const submit=el("button","Receive stock",form);submit.type="submit";
    form.addEventListener("submit",async e=>{e.preventDefault();if(busy)return;const items=inputs.filter(x=>Number(x.input.value)>0).map(x=>({product_id:x.id,quantity:Number(x.input.value)}));if(!items.length){message("Enter at least one received quantity.",true);return;}busy=true;submit.disabled=true;try{await mutate("/orders/"+o.id+"/receive",{items,reference:ref.value.trim()},"receipt_"+o.id);message("Stock received and stock ledger updated.");await load();}catch(err){message(err.message,true);}finally{busy=false;submit.disabled=false;}});
   }
   if(can("purchasing.cancel"))button(card,"Cancel unreceived quantities",async()=>{if(busy)return;const reason=prompt("Why cancel the remaining quantities? Received stock is preserved.");if(!reason?.trim())return;busy=true;try{await mutate("/orders/"+o.id+"/cancel",{reason});message("Unreceived quantities cancelled.");await load();}catch(err){message(err.message,true);}finally{busy=false;}});
  }
  if(o.receipts.length){const detail=el("details",null,card);el("summary","Goods receipt history ("+o.receipts.length+")",detail);for(const r of o.receipts)el("p",r.number+" · "+new Date(r.created_at).toLocaleString("en-IN")+" · "+(r.reference||"No reference")+" · "+r.items.map(i=>i.name+": "+i.quantity).join(", "),detail);}
 }
 if(!data.orders.length)el("p","No purchase orders yet.",orders);
 $("page").textContent=data.total?(offset+1)+"–"+Math.min(offset+50,data.total)+" of "+data.total:"0 orders";$("prev").disabled=offset===0;$("next").disabled=offset+50>=data.total;
}
async function load(){try{data=await api("?offset="+offset);render();}catch(e){message(e.message,true);}}
$("supplierForm").addEventListener("submit",async e=>{e.preventDefault();if(busy)return;busy=true;$("saveSupplier").disabled=true;try{
 await mutate("/suppliers"+(editing?"/"+editing:""),{code:$("supplierCode").value.trim(),name:$("supplierName").value.trim(),email:$("supplierEmail").value.trim(),phone:$("supplierPhone").value.trim(),address:$("supplierAddress").value.trim(),active:$("supplierActive").value==="true"},null,editing?"PUT":"POST");message("Supplier saved.");resetSupplier();await load();
 }catch(err){message(err.message,true);}finally{busy=false;$("saveSupplier").disabled=false;}});
$("resetSupplier").addEventListener("click",resetSupplier);$("addItem").addEventListener("click",addRow);
$("orderForm").addEventListener("submit",async e=>{e.preventDefault();if(busy)return;busy=true;$("create").disabled=true;
 try{const items=[...$("itemRows").children].map(row=>({product_id:row.querySelector(".product").value,quantity:Number(row.querySelector(".quantity").value),unit_cost:row.querySelector(".cost").value}));await mutate("/orders",{supplier_id:$("supplier").value,items,notes:$("notes").value.trim()},"order");message("Purchase order created.");$("orderForm").reset();$("itemRows").replaceChildren();offset=0;await load();}
 catch(err){message(err.message,true);}finally{busy=false;$("create").disabled=false;}});
$("prev").addEventListener("click",()=>{if(!busy){offset=Math.max(0,offset-50);load();}});$("next").addEventListener("click",()=>{if(!busy&&offset+50<data.total){offset+=50;load();}});
$("logout").addEventListener("click",()=>{sessionStorage.clear();localStorage.removeItem("bizinsight_token");localStorage.removeItem("bizinsight_user");});
document.addEventListener("bizinsight:access-ready",e=>{access=e.detail;if(!can("purchasing.view"))return;$("supplierPanel").hidden=false;$("supplierForm").hidden=!can("suppliers.manage");$("createPanel").hidden=!can("purchasing.create");$("ordersPanel").hidden=false;resetSupplier();load();});
