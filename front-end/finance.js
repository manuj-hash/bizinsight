"use strict";
const $=id=>document.getElementById(id);
const token=()=>sessionStorage.getItem("bizinsight_token");
const formatMoney=value=>Number(value).toLocaleString("en-IN",{style:"currency",currency:"INR"});
let access,offset=0,total=0,activeRange,reportVersion=0,accountingOffset=0,accountingTotal=0;
const allowed=code=>access?.role==="admin"||access?.permissions.has(code);
function status(message,error=false){$("financeStatus").textContent=message;$("financeStatus").style.color=error?"#b42318":"#087c55";}
async function api(path="",options={}){
    const res=await fetch("/api/finance"+path,{...options,headers:{Authorization:"Bearer "+token(),"Content-Type":"application/json",...options.headers},cache:"no-store"});
    const data=await res.json();
    if(!res.ok)throw new Error(data.message||"Finance request failed");
    return data;
}
function today(){
    const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
    const part=key=>parts.find(p=>p.type===key).value;
    return part("year")+"-"+part("month")+"-"+part("day");
}
function setDates(){const now=today();$("start").value=now.slice(0,8)+"01";$("end").value=now;$("entryDate").value=now;$("entryDate").max=now;$("reconcileStart").value=now.slice(0,8)+"01";$("reconcileEnd").value=now;}
function draw(report){
    $("income").textContent=formatMoney(report.income);$("expenses").textContent=formatMoney(report.expenses);
    $("netCash").textContent=formatMoney(report.net_cash);
    const body=$("entries");body.replaceChildren();
    total=Number(report.total);
    const cashSelect=$("accountingCash"),chosen=cashSelect.value;cashSelect.replaceChildren(new Option("No linked cash entry",""));
    for(const item of report.entries.filter(x=>(!x.source_type||x.source_type==="manual")&&!x.voided_at))cashSelect.add(new Option(item.entry_date+" · "+item.kind+" · "+item.category+" · "+formatMoney(item.amount),item.id));
    if(Array.from(cashSelect.options).some(o=>o.value===chosen))cashSelect.value=chosen;

    if(!report.entries.length){const td=body.insertRow().insertCell();td.colSpan=8;td.textContent="No transactions in this period.";}
    for(const item of report.entries){
        const row=body.insertRow();if(item.voided_at)row.classList.add("voided");
        const cell=value=>{const el=row.insertCell();el.textContent=value??"—";return el;};
        cell(item.entry_date);cell(item.kind==="income"?"Income":"Expense");cell(item.category);
        cell(formatMoney(item.amount));cell(item.payment_method.replaceAll("_"," "));
        cell([item.reference,item.description].filter(Boolean).join(" · ")||"—");
        cell(item.voided_at?"Voided: "+item.void_reason:"Recorded");
        const action=row.insertCell();
        if(!item.voided_at&&(!item.source_type||item.source_type==="manual")&&allowed("finance.void")){
            const button=document.createElement("button");button.className="secondary";button.textContent="Void";button.type="button";
            button.addEventListener("click",async()=>{
                const reason=prompt("Enter a reason to void this entry (history will be retained).");
                if(!reason?.trim())return;
                if(reason.length>250){status("Void reason must be at most 250 characters.",true);return;}
                button.disabled=true;
                try{const result=await api("/"+encodeURIComponent(item.id)+"/void",{method:"POST",body:JSON.stringify({reason})});status(result.message);await load();}
                catch(error){status(error.message,true);button.disabled=false;}
            });action.append(button);
        }else if(item.source_type==="order_payment"||item.source_type==="order_refund"){
            action.textContent="Order payments";
        }else if(item.source_type==="supplier_payment"||item.source_type==="supplier_refund"){action.textContent="Supplier payables";}else action.textContent="—";
    }
    $("pageInfo").textContent=total?(offset+1)+"–"+Math.min(total,offset+50)+" of "+total:"0 entries";
    $("previous").disabled=offset===0;$("next").disabled=offset+50>=total;
}
async function load(){
    if(!allowed("finance.view"))return;
    const version=++reportVersion;
    try{const params=new URLSearchParams({...activeRange,offset:String(offset)});const report=await api("?"+params);if(version===reportVersion)draw(report);}
    catch(error){if(version===reportVersion)status(error.message,true);}
}
$("filter").addEventListener("submit",event=>{event.preventDefault();activeRange={start:$("start").value,end:$("end").value};offset=0;load();});
$("previous").addEventListener("click",()=>{offset=Math.max(0,offset-50);load();});
$("next").addEventListener("click",()=>{if(offset+50<total){offset+=50;load();}});
$("cashForm").addEventListener("submit",async event=>{
    event.preventDefault();if(!allowed("finance.create"))return;$("save").disabled=true;
    try{
        const payload={entry_date:$("entryDate").value,kind:$("kind").value,category:$("category").value.trim(),amount:$("amount").value,payment_method:$("method").value,reference:$("reference").value.trim(),description:$("description").value.trim()};
        const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(payload))))).map(b=>b.toString(16).padStart(2,"0")).join("");
        const storageKey="bizinsight_finance_pending";
        let pending=JSON.parse(sessionStorage.getItem(storageKey)||"null");
        if(pending&&pending.digest!==digest){
            if(!confirm("A previous transaction was not confirmed. Check the ledger before submitting different details. Continue with a new transaction?"))return;
            pending=null;
        }
        if(!pending)pending={digest,key:crypto.randomUUID()};
        sessionStorage.setItem(storageKey,JSON.stringify(pending));
        const result=await api("",{method:"POST",headers:{"Idempotency-Key":pending.key},body:JSON.stringify(payload)});
        sessionStorage.removeItem(storageKey);$("cashForm").reset();$("entryDate").value=today();
        status(result.message);offset=0;await load();
    }catch(error){status(error.message,true);}finally{$("save").disabled=false;}
});
async function accounting(){
 if(!allowed("finance.reconcile"))return;
 try{
  const params=new URLSearchParams({start:$("reconcileStart").value,end:$("reconcileEnd").value,offset:String(accountingOffset)}),data=await api("/accounting?"+params);
  const metrics=$("accountingMetrics");metrics.replaceChildren();
  for(const [label,value] of [["Recognized net sales excluding tax",data.net_recognized_sales],["Verified period COGS",data.verified_period_cogs],["Recorded gross profit",data.recorded_gross_profit],["Recorded operating expenses",data.recorded_operating_expenses],["Supplier return cost variance",data.supplier_return_cost_variance],["Recorded operating profit",data.recorded_operating_profit],["Other recognized income",data.recorded_other_income],["Other recognized expenses",data.recorded_other_expenses],["Recognized income tax",data.recorded_income_tax],["Recorded net profit",data.recorded_net_profit]]){
   const card=document.createElement("div");card.className="metric";const caption=document.createElement("span");caption.textContent=label;const strong=document.createElement("strong");strong.textContent=value===null?"Unavailable":formatMoney(value);card.append(caption,strong);metrics.append(card);
  }
  $("accountingCoverage").textContent=data.unverified_cost_lines+" cost lines lack verified landed cost. "+data.historical_orders_without_recognition_date+" historical completed orders lack confirmed completion dates and are not recognized as new sales. "+data.unreconciled_supplier_credits+" supplier credits need charge-cost reconciliation. Recorded results include only entered accounting postings.";
  const body=$("accountingHistory");body.replaceChildren();accountingTotal=data.total;
  for(const item of data.postings){const r=body.insertRow();if(item.voided_at)r.classList.add("voided");for(const value of [item.recognized_on,item.kind.replaceAll("_"," "),item.category,formatMoney(item.amount),[item.document_ref,item.notes].filter(Boolean).join(" · "),item.cash_status.replaceAll("_"," "),item.voided_at?"Voided: "+item.void_reason:"Recorded"]){r.insertCell().textContent=value;}const action=r.insertCell();
   if(allowed("finance.accounting.void")&&!item.voided_at){const button=document.createElement("button");button.textContent="Void";button.className="secondary";button.type="button";button.onclick=async()=>{const reason=prompt("Correction reason");if(!reason?.trim())return;button.disabled=true;try{const result=await api("/accounting/"+item.id+"/void",{method:"POST",body:JSON.stringify({reason})});status(result.message);await accounting();}catch(e){status(e.message,true);}finally{button.disabled=false;}};action.append(button);}else action.textContent="—";
  }
  $("accountingPrev").disabled=accountingOffset===0;$("accountingNext").disabled=accountingOffset+50>=accountingTotal;$("accountingPage").textContent=accountingTotal?(accountingOffset+1)+"–"+Math.min(accountingTotal,accountingOffset+50)+" of "+accountingTotal:"0 postings";
 }catch(e){status(e.message,true);}
}
$("accountingPrev").onclick=()=>{accountingOffset=Math.max(0,accountingOffset-50);accounting();};
$("accountingNext").onclick=()=>{if(accountingOffset+50<accountingTotal){accountingOffset+=50;accounting();}};
$("accountingForm").addEventListener("submit",async event=>{
 event.preventDefault();if(!allowed("finance.accounting.record"))return;$("accountingSave").disabled=true;
 try{
  const payload={recognized_on:$("accountingDate").value,kind:$("accountingKind").value,category:$("accountingCategory").value.trim(),amount:$("accountingAmount").value,document_ref:$("accountingReference").value.trim(),notes:$("accountingNotes").value.trim(),cash_entry_id:$("accountingCash").value||null};
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(payload))))).map(b=>b.toString(16).padStart(2,"0")).join("");
  const storageKey="bizinsight_accounting_pending_"+(JSON.parse(sessionStorage.getItem("bizinsight_user")||"{}").id||"session");let pending=JSON.parse(sessionStorage.getItem(storageKey)||"null");
  if(pending&&pending.digest!==digest){if(!confirm("Previous posting not confirmed. Check history before submitting different details. Continue?"))return;pending=null;}
  if(!pending)pending={digest,key:crypto.randomUUID()};sessionStorage.setItem(storageKey,JSON.stringify(pending));
  const result=await api("/accounting",{method:"POST",headers:{"Idempotency-Key":pending.key},body:JSON.stringify(payload)});sessionStorage.removeItem(storageKey);$("accountingForm").reset();$("accountingDate").value=today();status(result.message);accountingOffset=0;await accounting();
 }catch(e){status(e.message,true);}finally{$("accountingSave").disabled=false;}
});
async function reconcile(){
 if(!allowed("finance.reconcile"))return;
 try{
  const data=await api("/reconciliation?"+new URLSearchParams({start:$("reconcileStart").value,end:$("reconcileEnd").value}));
  const metrics=$("reconciliationMetrics");metrics.replaceChildren();$("supplierMetrics").replaceChildren();$("supplierCoverage").textContent="";
  for(const [label,value] of [["Completed order value",data.gross_order_value],["Return credits",data.return_credits],["Net order value",data.net_order_value],["Net sales excluding tax",data.net_sales_ex_tax],["Estimated COGS (sale-time catalog snapshots)",data.estimated_cogs],["Estimated gross margin",data.estimated_gross_margin],["Order receipts",data.order_receipts],["Order cash refunds",data.order_refunds],["Manual recorded cash expenses",data.manual_expense],["Net recorded cash",data.net_cash]]){
   const card=document.createElement("div");card.className="metric";const caption=document.createElement("span");caption.textContent=label;const strong=document.createElement("strong");strong.textContent=value===null?"Unavailable":formatMoney(value);card.append(caption,strong);metrics.append(card);
  }
  $("costCoverage").textContent=data.unknown_cost_lines+" of "+data.line_count+" sales lines lack reliable cost snapshots. "+data.orders_without_lines+" completed orders have no line records. Gross margin is withheld when costs are incomplete.";
  const lots=await api("/lots?"+new URLSearchParams({start:$("reconcileStart").value,end:$("reconcileEnd").value}));
  for(const [label,value] of [["Invoice-confirmed goods value on hand (partial)",lots.invoice_confirmed_inventory_goods_value],["Verified inventory valuation",lots.verified_inventory_value],["Invoice-confirmed FIFO goods COGS",lots.invoice_confirmed_goods_cogs],["Verified landed COGS",lots.verified_cogs],["Verified gross profit",lots.verified_gross_profit]]){
   const card=document.createElement("div");card.className="metric";const caption=document.createElement("span");caption.textContent=label;const strong=document.createElement("strong");strong.textContent=value===null?"Unavailable":formatMoney(value);card.append(caption,strong);metrics.append(card);
  }
  $("costCoverage").textContent+=" FIFO tracks each new receipt and restored sale layer. "+lots.unverified_goods_units+" on-hand units lack confirmed invoice goods cost; "+lots.unverified_landed_units+" lack verified full landed cost. Historical stock remains unknown. Charges pending explicit classification or supplier-credit reconciliation are not treated as verified landed cost.";
  const params=new URLSearchParams({start:$("reconcileStart").value,end:$("reconcileEnd").value});
  const response=await fetch("/api/supplier-finance/report?"+params,{headers:{Authorization:"Bearer "+sessionStorage.getItem("bizinsight_token")},cache:"no-store"});
  if(!response.ok)throw new Error("Supplier accounting report unavailable.");
  const supplier=await response.json(), panel=$("supplierMetrics");panel.replaceChildren();
  for(const [label,value] of [["Recorded supplier invoices",supplier.invoice_total],["Invoice goods",supplier.invoice_goods],["Invoice taxes (not classified for tax recovery)",supplier.invoice_tax],["Invoice freight",supplier.invoice_freight],["Other purchase charges",supplier.invoice_other_charges],["Confirmed supplier credits",supplier.credit_total],["Net supplier cash paid",supplier.net_paid],["Outstanding payables",supplier.outstanding],["Supplier refunds due",supplier.refund_due],["Unbilled goods receipt value",supplier.unbilled_receipt_value],["Period supplier cash payments",supplier.period_supplier_payments],["Period supplier cash refunds",supplier.period_supplier_refunds],["Estimated on-hand inventory (known catalog cost only)",supplier.estimated_inventory_known_value]]){
   const card=document.createElement("div");card.className="metric";const caption=document.createElement("span");caption.textContent=label;const strong=document.createElement("strong");strong.textContent=formatMoney(value);card.append(caption,strong);panel.append(card);
  }
  $("supplierCoverage").textContent=supplier.unknown_inventory_units+" units have no usable catalog cost. Inventory valuation uses current catalog costs, not verified lot costing. Supplier balances are all-time; cash movements follow the selected dates. Gross margin excludes supplier cash movements and is not accounting net profit.";

 }catch(error){status(error.message,true);}
}
$("reconciliationFilter").addEventListener("submit",event=>{event.preventDefault();accountingOffset=0;reconcile();accounting();});
document.addEventListener("bizinsight:access-ready",event=>{
    access=event.detail;setDates();activeRange={start:$("start").value,end:$("end").value};
    $("reportPanel").hidden=!allowed("finance.view");$("historyPanel").hidden=!allowed("finance.view");$("recordPanel").hidden=!allowed("finance.create");$("reconciliationPanel").hidden=!allowed("finance.reconcile");
    $("accountingPanel").hidden=!allowed("finance.reconcile");$("accountingRecordPanel").hidden=!allowed("finance.accounting.record");$("accountingDate").value=today();$("accountingDate").max=today();
    load();reconcile();accounting();
});
