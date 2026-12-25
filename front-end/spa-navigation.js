(() => {
  "use strict";
  const modules = [
    ["dashboard.html","Dashboard","⌂"],["inventory.html","Inventory","▦"],
    ["orders.html","Sales & Orders","↗"],["customers.html","Customers","◉"],
    ["analytics.html","Analytics","▥"],["reports.html","Reports","▤"],
    ["staff.html","User Management","♟"],["purchasing.html","Purchasing","＋"],
    ["payments.html","Order Payments","₹"],["returns.html","Sales Returns","↩"],
    ["finance.html","Finance","◈"],["supplier-finance.html","Supplier Payables","▣"],
    ["communication.html","Communication","☏"],["access-control.html","Access Control","⚙"],
    ["profile.html","My Profile","◉"],
    
  ];
  const frame=document.getElementById("moduleFrame");
  const sidebar=document.querySelector(".sidebar");
  const title=document.getElementById("workspaceTitle");
  const headings={"dashboard.html":"Dashboard","analytics.html":"Business Analytics","customers.html":"Valuable Customer Registry","staff.html":"User Management","purchasing.html":"Suppliers & Purchasing","finance.html":"Finance · Cash Ledger"};
  const known=new Set(modules.map(([file])=>file));
  function currentFile(){
    const file=location.hash.replace(/^#\/?/,"").split(/[?&]/)[0];
    return file==="dashboard-module.html"?"dashboard.html":known.has(file)?file:"dashboard.html";
  }
  function setActive(file){
    const item=modules.find(([name])=>name===file);
    if(title)title.textContent=headings[file]||item?.[1]||"Dashboard";
    const profile=document.getElementById("accountProfileLink");
    if(profile){if(file==="profile.html")profile.setAttribute("aria-current","page");else profile.removeAttribute("aria-current");}
    sidebar.querySelectorAll("a[href]").forEach(link=>{
      const target=(link.getAttribute("href")||"").split("/").pop().split("?")[0];
      const active=target===file;
      link.classList.toggle("active",active);
      if(active)link.setAttribute("aria-current","page");
      else link.removeAttribute("aria-current");
    });
  }
  function navigate(file,push=true){
    if(!known.has(file))return;
    if(push&&currentFile()!==file)history.pushState({module:file},"","#/"+file);
    setActive(file);
    const moduleFile=file==="dashboard.html"?"dashboard-module.html":file;
    const url=new URL(moduleFile,location.href);
    if(frame.dataset.src!==url.href){frame.dataset.src=url.href;frame.src=url.href;}
  }
  modules.filter(([file])=>file!=="profile.html").forEach(([file,label,icon])=>{
    const link=document.createElement("a");
    link.href=file;link.dataset.module=file;
    const glyph=document.createElement("span");glyph.className="nav-icon";glyph.setAttribute("aria-hidden","true");
    if(file==="communication.html"){
      const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
      svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("fill","none");svg.setAttribute("stroke","currentColor");svg.setAttribute("stroke-width","1.8");svg.setAttribute("stroke-linejoin","round");
      const path=document.createElementNS("http://www.w3.org/2000/svg","path");path.setAttribute("d","M4 4h16v12H10l-6 4V4z M8 8h8 M8 12h5");svg.append(path);glyph.append(svg);
    }else glyph.textContent=icon;
    const text=document.createElement("span");text.className="nav-label";text.textContent=label;
    link.append(glyph,text);sidebar.appendChild(link);
  });
  const logout=sidebar.querySelector("#logoutButton");
  if(logout){logout.classList.add("lout");sidebar.appendChild(logout);}
  sidebar.addEventListener("click",event=>{
    const link=event.target.closest("a[href]");
    if(!link||event.defaultPrevented)return;
    const file=(link.getAttribute("href")||"").split("/").pop().split("?")[0];
    if(!known.has(file))return;
    event.preventDefault();navigate(file);
  });
  function prepareFrame(){
    try{
      const doc=frame.contentDocument;
      if(!doc||!doc.head)return;
      if(!doc.getElementById("bizinsight-single-sidebar-frame-style")){
        const style=doc.createElement("style");style.id="bizinsight-single-sidebar-frame-style";
        style.textContent=`
          html,body{min-height:0!important;height:auto!important;overflow:hidden!important;background:#f5f7fb!important}
          body{overflow:hidden!important;margin:0!important;padding:0!important}
          body>.sidebar{display:none!important}
          body>.main-content{margin:0!important;width:100%!important;max-width:none!important;min-height:0!important;height:auto!important;padding:0 0 20px!important;box-sizing:border-box;overflow:visible!important}
          .main-content .container{width:100%!important;max-width:none!important;margin:0 auto!important;min-height:0!important;align-items:stretch!important;justify-content:flex-start!important}.heading-meta{display:none!important}
          #bizinsight-access-notifications{display:none!important}
          *{scrollbar-width:none!important;-ms-overflow-style:none!important}
          *::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}
          body .main-content .page-heading{display:block!important;margin:0 0 14px!important;padding:0 0 10px!important;min-height:0!important}
          body .main-content .page-heading h1,body .main-content .page-heading .eyebrow{display:none!important}
          body .main-content .page-heading p{margin:0!important;max-width:100%!important;line-height:1.5!important}
          body .main-content>.comm-wrap,body .main-content>.access-wrap{padding:0!important;border:0!important;background:transparent!important;box-shadow:none!important}
          body .main-content>.container,body .main-content>.finance,body .main-content>.purchasing,body .main-content>.payments,body .main-content>.returns,body .main-content>.comm-wrap,body .main-content>.access-wrap{width:100%!important;max-width:none!important;margin:0!important;min-width:0!important}

        `;
        doc.head.appendChild(style);
      }
      if(doc.documentElement.dataset.bizSpaLinks==="ready")return;
      doc.documentElement.dataset.bizSpaLinks="ready";
      doc.addEventListener("click",event=>{
        const anchor=event.target.closest("a[href]");
        if(!anchor||event.defaultPrevented||anchor.target==="_blank")return;
        const url=new URL(anchor.href,doc.baseURI);
        if(url.origin!==location.origin)return;
        const file=url.pathname.split("/").pop();
        if(known.has(file)){event.preventDefault();navigate(file);}
      },true);
    }catch(error){console.error("Unable to prepare BizInsight module frame:",error);}
  }
  function syncFrameHeight(){
    try{
      const doc=frame.contentDocument;
      if(!doc||!doc.documentElement)return;
      const height=Math.max(doc.documentElement.scrollHeight,doc.body?doc.body.scrollHeight:0);
      frame.style.height=Math.max(560,height+2)+"px";
    }catch(error){console.error("Unable to size BizInsight module frame:",error);}
  }
  let frameResizeObserver=null;
  frame.addEventListener("load",()=>{
    prepareFrame();
    syncFrameHeight();
    try{
      const doc=frame.contentDocument;
      if(frameResizeObserver)frameResizeObserver.disconnect();
      if(doc&&doc.documentElement&&"ResizeObserver"in window){
        frameResizeObserver=new ResizeObserver(syncFrameHeight);
        frameResizeObserver.observe(doc.documentElement);
        if(doc.body)frameResizeObserver.observe(doc.body);
      }
      if(doc&&doc.body){
        const observer=new MutationObserver(syncFrameHeight);
        observer.observe(doc.body,{childList:true,subtree:true,attributes:true,characterData:true});
      }
    }catch(error){console.error("Unable to observe BizInsight module size:",error);}
    requestAnimationFrame(syncFrameHeight);
    setTimeout(syncFrameHeight,250);
    setTimeout(syncFrameHeight,1000);
  });
  window.addEventListener("resize",syncFrameHeight);
  window.addEventListener("popstate",()=>navigate(currentFile(),false));
  window.addEventListener("hashchange",()=>navigate(currentFile(),false));
  const initial=currentFile();
  if(!location.hash)history.replaceState({module:initial},"","#/"+initial);
  navigate(initial,false);
})();