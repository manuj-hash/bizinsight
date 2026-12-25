(function(){
"use strict";
const token=()=>sessionStorage.getItem("bizinsight_token");
const NOTICE_KEY="bizinsight_access_notice";
const pageMap={
 "dashboard.html":[], "dashboard-module.html":["dashboard.view"],
 "inventory.html":["inventory.view"],
 "orders.html":["orders.view"],
 "customers.html":["customers.view"],
 "analytics.html":["analytics.view","inventory.view"],
 "reports.html":["reports.view"],
 "finance.html":["finance.view","finance.create","finance.reconcile"],
 "payments.html":["payments.view"],
 "purchasing.html":["purchasing.view"],
 "supplier-finance.html":["supplier_finance.view"],
 "returns.html":["returns.view"],
 "staff.html":["staff.view","staff.manage"],
 "access-control.html":["staff.view"],
 "communication.html":["communication.access"],
 "profile.html":[]
};
const hrefPermission={
 "dashboard.html":["dashboard.view"],"inventory.html":["inventory.view"],
 "orders.html":["orders.view"],"customers.html":["customers.view"],
 "analytics.html":["analytics.view","inventory.view"],"reports.html":["reports.view"],
 "finance.html":["finance.view","finance.create","finance.reconcile"],
 "payments.html":["payments.view"],
 "purchasing.html":["purchasing.view"],
 "supplier-finance.html":["supplier_finance.view"],
 "returns.html":["returns.view"],
 "staff.html":["staff.view","staff.manage"],"access-control.html":["staff.view"],
 "communication.html":["communication.access"]
};
function showAccessNotice(message){
 let notice=document.getElementById("bizinsight-access-notice");
 if(!notice){
  notice=document.createElement("div");
  notice.id="bizinsight-access-notice";
  notice.setAttribute("role","alert");
  notice.setAttribute("aria-live","assertive");
  notice.style.cssText="position:fixed;top:16px;right:16px;z-index:99999;max-width:min(440px,calc(100vw - 32px));padding:14px 18px;border:1px solid #f2b8b5;border-left:5px solid #b42318;border-radius:10px;background:#fff;color:#7a271a;box-shadow:0 8px 28px rgba(16,24,40,.16);font:500 14px/1.5 Arial,sans-serif";
  document.body.appendChild(notice);
 }
 notice.textContent=message;
}
function takeAccessNotice(){
 const message=sessionStorage.getItem(NOTICE_KEY);
 if(!message)return;
 sessionStorage.removeItem(NOTICE_KEY);
 showAccessNotice(message);
}
function denyAccess(message,granted){
 sessionStorage.setItem(NOTICE_KEY,message);
 const current=location.pathname.split("/").pop();
 const fallback=["dashboard.html","inventory.html","orders.html","customers.html","analytics.html","reports.html","finance.html","payments.html","purchasing.html","supplier-finance.html","returns.html","communication.html","profile.html"]
  .find(file=>file==="profile.html"||hasAny(hrefPermission[file]||[],granted||new Set()));
 if(window.parent!==window){window.parent.location.hash="#/"+(fallback||"profile.html");return;}
 location.replace(fallback||"profile.html");
}
function hasAny(list,granted){return list.some(code=>granted.has(code));}

function setupAccessNotifications(){
 const hostWindow=window.parent!==window?window.parent:window;
 let hostDoc;
 try{hostDoc=hostWindow.document;}catch(error){console.error("Access alerts host unavailable:",error);return;}
 if(window.parent!==window&&hostDoc.querySelector(".workspace-topbar"))return;
 if(hostDoc.getElementById("bizinsight-access-notifications"))return;
 const wrap=hostDoc.createElement("div");wrap.id="bizinsight-access-notifications";
 wrap.style.cssText="position:relative;z-index:50;font:13px Arial,sans-serif;color:#1f2937;flex:0 0 auto";
 const button=hostDoc.createElement("button");button.type="button";button.textContent="Access alerts";
 button.setAttribute("aria-expanded","false");button.style.cssText="display:inline-flex;align-items:center;gap:7px;padding:9px 12px;border:1px solid #d7e1ef;border-radius:9px;background:#fff;color:#1d4ed8;font-weight:700;box-shadow:0 2px 8px #0f172a10;cursor:pointer;white-space:nowrap";
 const count=hostDoc.createElement("span");count.style.cssText="margin-left:8px;padding:2px 7px;border-radius:12px;background:#fee2e2;color:#991b1b";count.hidden=true;button.appendChild(count);
 const panel=hostDoc.createElement("section");panel.hidden=true;panel.setAttribute("aria-label","Access notifications");panel.style.cssText="position:absolute;right:0;top:calc(100% + 10px);width:min(380px,calc(100vw - 32px));max-height:min(65vh,560px);overflow:auto;padding:14px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;box-shadow:0 12px 36px #0f172a24";
 const heading=hostDoc.createElement("h2");heading.textContent="Access notifications";heading.style.cssText="font-size:16px;margin:0 0 10px";
 const list=hostDoc.createElement("div");list.setAttribute("aria-live","polite");
 const pagination=hostDoc.createElement("div");pagination.style.cssText="display:flex;gap:8px;justify-content:space-between;margin-top:10px";
 const newer=hostDoc.createElement("button"),older=hostDoc.createElement("button");
 newer.type=older.type="button";newer.textContent="Newer";older.textContent="Older";newer.disabled=older.disabled=true;
 pagination.append(newer,older);panel.append(heading,list,pagination);wrap.append(button,panel);
 let page=0;
 newer.addEventListener("click",()=>{if(page>0){page--;refresh();}});
 older.addEventListener("click",()=>{page++;refresh();});
 const topbar=hostDoc.querySelector(".workspace-topbar");
 const actions=topbar?.querySelector(".workspace-topbar-actions")||topbar;
 (actions||hostDoc.body).appendChild(wrap);
 button.addEventListener("click",()=>{panel.hidden=!panel.hidden;button.setAttribute("aria-expanded",String(!panel.hidden));if(!panel.hidden){page=0;refresh();}});
 async function refresh(){
  try{
   const response=await fetch("/api/permissions/notifications?page="+page,{headers:{Authorization:"Bearer "+token()}});
   if(!response.ok)throw new Error("Unable to load access alerts. Try again.");
   const items=await response.json();const header=response.headers.get("X-Unread-Count");const unread=header!==null?Number(header):items.filter(item=>!item.read_at).length;
   count.textContent=String(unread);count.hidden=unread===0;newer.disabled=page===0;older.disabled=items.length<50;
   list.replaceChildren();
   if(!items.length){const empty=hostDoc.createElement("p");empty.textContent="You have no access notifications.";list.appendChild(empty);return;}
   items.forEach(item=>{
    const card=hostDoc.createElement("article");card.style.cssText="padding:10px 0;border-top:1px solid #e5e7eb";
    const title=hostDoc.createElement("strong");title.textContent=item.title;
    const message=hostDoc.createElement("p");message.textContent=item.message;message.style.cssText="margin:5px 0;color:#475569;line-height:1.45";
    const meta=hostDoc.createElement("small");meta.textContent=new Date(item.created_at).toLocaleString("en-IN");meta.style.color="#64748b";
    card.append(title,message,meta);
    if(!item.read_at){
     const mark=hostDoc.createElement("button");mark.type="button";mark.textContent="Mark as read";mark.style.cssText="display:block;margin-top:7px;padding:5px 9px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;cursor:pointer";
     mark.addEventListener("click",async()=>{
      try{const result=await fetch("/api/permissions/notifications/"+encodeURIComponent(item.id)+"/read",{method:"PATCH",headers:{Authorization:"Bearer "+token()}});
       if(!result.ok)throw new Error("Unable to update notification.");
       await refresh();
      }catch(error){showAccessNotice(error.message);}
     });
     card.appendChild(mark);
    }
    list.appendChild(card);
   });
  }catch(error){list.replaceChildren();older.disabled=true;const failure=hostDoc.createElement("p");failure.textContent="Access alerts unavailable. Reopen to retry.";failure.setAttribute("role","status");list.appendChild(failure);console.error("Access notifications:",error);}
 }
 refresh();hostWindow.setInterval(refresh,30000);
}
function applyActionVisibility(granted,admin){
 const can=code=>admin||granted.has(code);
 const hide=(node,condition)=>{if(node&&node.hidden!==condition)node.hidden=condition;};
 hide(document.getElementById("productForm"),!can("inventory.create")&&!can("inventory.update"));
 hide(document.getElementById("submitBtn"),!can("inventory.create")&&!can("inventory.update"));
 hide(document.getElementById("createOrderButton"),!can("orders.create"));
 hide(document.getElementById("inviteForm"),!can("staff.manage"));
 hide(document.getElementById("inviteButton"),!can("staff.manage"));
 hide(document.getElementById("departmentForm"),!can("staff.departments.manage"));
 hide(document.getElementById("createDepartmentButton"),!can("staff.departments.manage"));
 hide(document.getElementById("preferencesForm"),!can("staff.departments.manage"));
 document.querySelectorAll("button").forEach(button=>{
  const label=(button.textContent||"").trim().toLowerCase();
  if(label.includes("download report"))hide(button,!can("reports.export"));
  if(label.includes("stock movement")||label.includes("adjust stock"))hide(button,!can("inventory.stock_movement"));
  if(label==="add product")hide(button,!can("inventory.create"));
  if(label.includes("create order"))hide(button,!can("orders.create"));
  if(label.includes("update status")||label.includes("cancel order"))hide(button,!can("orders.update"));
  if(label==="edit"&&button.dataset.bizAction==="staff.manage")hide(button,!can("staff.manage"));
  else if(label==="edit")hide(button,!can("inventory.update")&&!can("orders.update"));
  if(label.includes("archive")||label.includes("delete"))hide(button,!admin);
 });
}
let signingOut=false;
async function signOut(){
 if(signingOut)return;signingOut=true;
 const currentToken=token();
 let confirmed=!currentToken;
 // Prevent new authenticated requests while provider revocation is in flight.
 for(const key of Object.keys(sessionStorage))if(key.startsWith("bizinsight_"))sessionStorage.removeItem(key);
 localStorage.removeItem("bizinsight_token");localStorage.removeItem("bizinsight_user");
 try{
  if(currentToken){
   const res=await fetch("/api/auth/logout",{method:"POST",headers:{Authorization:"Bearer "+currentToken},cache:"no-store",signal:AbortSignal.timeout(5000)});
   confirmed=res.ok;
  }
 }catch{}
 if(!confirmed)sessionStorage.setItem("bizinsight_logout_notice","Signed out on this tab. Server session revocation could not be confirmed.");
 if(window.parent!==window){window.parent.location.replace("index.html");return;}
 location.replace("index.html");
}
document.addEventListener("click",event=>{
 if(!event.target.closest("#logout,#logoutLink,#logoutButton,[data-biz-logout]"))return;
 event.preventDefault();event.stopImmediatePropagation();signOut();
},true);
async function init(){
 takeAccessNotice();
 if(!token()){if(window.parent!==window){window.parent.location.replace("index.html");return;}location.replace("index.html");return;}
 try{
  const response=await fetch("/api/permissions/me",{headers:{Authorization:"Bearer "+token()}});
  const data=await response.json();
  if(!response.ok)throw new Error(data.message||"Unable to verify your access. Please sign in again or contact your administrator.");
  const granted=new Set(data.permissions||[]);
  const admin=data.role==="admin";
  document.querySelectorAll(".sidebar a[href]").forEach(link=>{
   if(link.getAttribute("href")==="staff.html"){const label=link.querySelector(".nav-label");if(label)label.textContent="User Management";else link.setAttribute("aria-label","User Management");}
   const href=(link.getAttribute("href")||"").split("/").pop().split("?")[0];
   const required=hrefPermission[href];
   if((href==="staff.html"||href==="access-control.html")&&data.role==="staff")link.hidden=true;
   else if(required&&!admin&&!hasAny(required,granted))link.hidden=true;
  });
  const sidebar=document.querySelector(".sidebar");
  if(sidebar&&!sidebar.querySelector('a[href="returns.html"]')&&(admin||granted.has("returns.view"))){
   const link=document.createElement("a");link.href="returns.html";link.textContent="Sales Returns";
   sidebar.insertBefore(link,sidebar.querySelector('a[href="profile.html"]')||null);
  }
  if(sidebar&&!sidebar.querySelector('a[href="supplier-finance.html"]')&&(admin||granted.has("supplier_finance.view"))){
   const link=document.createElement("a");link.href="supplier-finance.html";link.textContent="Supplier Payables";sidebar.append(link);
  }
  if(sidebar&&!sidebar.querySelector('a[href="purchasing.html"]')&&(admin||granted.has("purchasing.view"))){
   const link=document.createElement("a");link.href="purchasing.html";link.textContent="Purchasing";
   sidebar.insertBefore(link,sidebar.querySelector('a[href="profile.html"]')||null);
  }
  if(sidebar&&!sidebar.querySelector('a[href="payments.html"]')&&(admin||granted.has("payments.view"))){
   const link=document.createElement("a");link.href="payments.html";link.textContent="Order Payments";
   sidebar.insertBefore(link,sidebar.querySelector('a[href="profile.html"]')||null);
  }
  if(sidebar&&!sidebar.querySelector('a[href="finance.html"]')&&(admin||hasAny(["finance.view","finance.create","finance.reconcile"],granted))){
   const link=document.createElement("a");link.href="finance.html";link.textContent="Finance";
   sidebar.insertBefore(link,sidebar.querySelector('a[href="profile.html"]')||null);
  }
  if(sidebar&&!sidebar.querySelector('a[href="communication.html"]')&&(admin||granted.has("communication.access"))){
   const link=document.createElement("a");
   link.href="communication.html";link.textContent="Communication";link.dataset.bizCommunication="true";
   sidebar.insertBefore(link,sidebar.querySelector('a[href="profile.html"]')||null);
  }
  if(sidebar&&!sidebar.querySelector('a[href="access-control.html"]')&&(admin||granted.has("staff.view"))){
   const link=document.createElement("a");
   link.href="access-control.html";link.textContent="Access Control";link.dataset.bizAccess="true";
   const staffLink=sidebar.querySelector('a[href="staff.html"]');
   if(staffLink)staffLink.after(link);else sidebar.appendChild(link);
  }
  const current=location.pathname.split("/").pop();
  // The workspace shell is available to every authenticated role. If Dashboard
  // itself is not permitted, start at the first module the user can open.
  if(current==="dashboard.html"&&!admin&&!granted.has("dashboard.view")&&(!location.hash||["#/dashboard.html","#/dashboard-module.html"].includes(location.hash))){
   const first=["inventory.html","orders.html","customers.html","analytics.html","reports.html","purchasing.html","payments.html","returns.html","finance.html","supplier-finance.html","communication.html","profile.html"]
    .find(file=>file==="profile.html"||hasAny(hrefPermission[file]||[],granted));
   if(first){location.hash="#/"+first;}
  }
  const required=pageMap[current];
  if((current==="staff.html"||current==="access-control.html")&&data.role==="staff"){
   denyAccess("Access denied. This page is restricted to authorized Admin and Manager accounts. Contact your administrator if you need access.",granted);
   return;
  }
  if(required&&required.length&&!admin&&!hasAny(required,granted)){
   denyAccess("Access denied. You do not have permission to open this page. Contact your administrator if you need access.",granted);
   return;
  }
  if(admin||granted.has("communication.access")){
   const refreshUnread=async()=>{
    try{
     const nr=await fetch("/api/communication/notifications",{headers:{Authorization:"Bearer "+token()}});
     if(!nr.ok)return;
     const notes=await nr.json();const count=notes.filter(n=>!n.read_at).length;
     const link=document.querySelector('.sidebar a[href="communication.html"]');
     if(link){const label=link.querySelector(".nav-label");(label||link).textContent=count?"Communication ("+count+")":"Communication";}
    }catch(_){}
   };
   refreshUnread();setInterval(refreshUnread,30000);
  }
  window.bizInsightAccess={role:data.role,permissions:granted,delegations:data.delegations||[]};
  setupAccessNotifications();
  applyActionVisibility(granted,admin);
  if(!window.__bizInsightPermissionObserver){window.__bizInsightPermissionObserver=new MutationObserver(()=>applyActionVisibility(granted,admin));window.__bizInsightPermissionObserver.observe(document.body,{childList:true,subtree:true});}
  document.dispatchEvent(new CustomEvent("bizinsight:access-ready",{detail:window.bizInsightAccess}));
 }catch(error){
  console.error("BizInsight access check:",error);
  showAccessNotice("Your access could not be verified. Please sign in again or contact your administrator.");
  const main=document.createElement("main");
  main.style.cssText="padding:32px;font-family:Arial";
  const heading=document.createElement("h2");heading.textContent="Access could not be verified";
  const message=document.createElement("p");message.textContent="Please sign in again or contact your administrator.";
  const link=document.createElement("a");link.href="index.html";link.textContent="Return to login";
  main.append(heading,message,link);document.body.replaceChildren(main);
 }
}
document.addEventListener("DOMContentLoaded",init);
})();
