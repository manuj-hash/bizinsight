"use strict";
const $=id=>document.getElementById(id);
let access,selected,offset=0,total=0,search="",busy=false,version=0;
const can=code=>access&&(access.role==="admin"||access.permissions.has(code));
const fmt=v=>Number(v??0).toLocaleString("en-IN",{style:"currency",currency:"INR"});
const el=(tag,value,parent)=>{const n=document.createElement(tag);if(value!==null)n.textContent=value;if(parent)parent.append(n);return n;};
function message(v,error=false){$("status").textContent=v;$("status").style.color=error?"#b42318":"#087c55";}
async function api(path="",options={}){const response=await fetch("/api/returns"+path,{...options,headers:{Authorization:"Bearer "+sessionStorage.getItem("bizinsight_token"),"Content-Type":"application/json",...options.headers},cache:"no-store"});const value=await response.json();if(!response.ok)throw new Error(value.message||"Unable to complete return");return value;}
async function list(){try{
 const data=await api("?"+new URLSearchParams({offset:String(offset),search}));total=data.total;$("orders").replaceChildren();
 for(const o of data.orders){const row=$("orders").insertRow();el("td",o.order_number,row);el("td",new Date(o.ordered_at).toLocaleString("en-IN"),row);const b=el("button","View returns",row.insertCell());b.type="button";b.addEventListener("click",()=>{if(!busy)detail(o.id);});}
 if(!data.orders.length){const td=$("orders").insertRow().insertCell();td.colSpan=3;td.textContent="No matching completed orders.";}
 $("page").textContent=total?(offset+1)+"–"+Math.min(offset+50,total)+" of "+total:"0 orders";$("prev").disabled=offset===0;$("next").disabled=offset+50>=total;
}catch(e){message(e.message,true);}}
async function detail(id){
 const request=++version;
 try{
  const data=await api("/"+id);if(request!==version)return;selected=data.order;$("detail").hidden=false;$("title").textContent=selected.order_number;
  $("amounts").replaceChildren();for(const [name,value] of [["Order total",selected.total],["Total credits",selected.credits],["Outstanding",selected.outstanding],["Refund due",selected.refund_due]]){const box=el("div",name,$("amounts"));el("strong",fmt(value),box);}
  $("items").replaceChildren();const eligible=selected.order_status==="completed"&&data.items.some(i=>i.quantity>i.returned);
  $("returnForm").hidden=!(eligible&&can("returns.record"));$("reason").value="";
  for(const i of data.items){const row=$("items").insertRow();row.dataset.product=i.product_id;for(const v of [i.name,i.quantity,i.returned])el("td",String(v),row);
   const qty=el("input",null,row.insertCell());qty.className="qty";qty.type="number";qty.min=0;qty.step=1;qty.max=i.quantity-i.returned;qty.value=0;qty.disabled=i.quantity<=i.returned;
   const condition=el("select",null,row.insertCell());condition.className="condition";condition.add(new Option("Not saleable / do not restock","false"));condition.add(new Option("Saleable / return to stock","true"));condition.disabled=qty.disabled;
  }
  $("history").replaceChildren();if(!data.returns.length)el("p","No returns recorded.",$("history"));
  for(const r of data.returns){const card=el("div",null,$("history"));el("strong",r.credit_number+" · "+fmt(r.credit_amount),card);el("p",new Date(r.created_at).toLocaleString("en-IN")+" · "+r.reason+" · "+r.items.map(i=>i.name+" × "+i.quantity+(i.restock?" (restocked)":" (not restocked)")).join(", "),card);}
  $("paymentLink").hidden=!can("payments.view");$("paymentLink").href="payments.html?order="+encodeURIComponent(selected.id);$("detail").scrollIntoView({behavior:"smooth"});
 }catch(e){message(e.message,true);}
}
$("returnForm").addEventListener("submit",async e=>{
 e.preventDefault();if(busy||!selected)return;const order=selected.id;
 const items=[...$("items").rows].filter(r=>Number(r.querySelector(".qty").value)>0).map(r=>({product_id:r.dataset.product,quantity:Number(r.querySelector(".qty").value),restock:r.querySelector(".condition").value==="true"}));
 if(!items.length){message("Enter a return quantity.",true);return;}
 busy=true;$("record").disabled=true;
 try{
  const body=JSON.stringify({items,reason:$("reason").value.trim()});const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(order+body))),b=>b.toString(16).padStart(2,"0")).join("");
  const actor=JSON.parse(sessionStorage.getItem("bizinsight_user")||"{}").id||"session",key="bizinsight_pending_return_"+actor;let pending=JSON.parse(sessionStorage.getItem(key)||"null");
  if(pending&&pending.digest!==digest){if(!confirm("A previous return was unconfirmed. Check the return history before submitting changed details. Continue?"))return;pending=null;}
  if(!pending)pending={digest,key:crypto.randomUUID()};sessionStorage.setItem(key,JSON.stringify(pending));
  await api("/"+order,{method:"POST",body,headers:{"Idempotency-Key":pending.key}});sessionStorage.removeItem(key);message("Return and credit recorded. Check refund due separately.");await detail(order);
 }catch(e){message(e.message,true);}finally{busy=false;$("record").disabled=false;}
});
$("searchForm").addEventListener("submit",e=>{e.preventDefault();offset=0;search=$("search").value.trim();list();});$("prev").addEventListener("click",()=>{offset=Math.max(0,offset-50);list();});$("next").addEventListener("click",()=>{if(offset+50<total){offset+=50;list();}});
$("logout").addEventListener("click",()=>{sessionStorage.clear();localStorage.removeItem("bizinsight_token");localStorage.removeItem("bizinsight_user");});
document.addEventListener("bizinsight:access-ready",e=>{access=e.detail;if(!can("returns.view"))return;list();const order=new URLSearchParams(location.search).get("order");if(order&&/^[0-9a-f-]{36}$/i.test(order))detail(order);});
