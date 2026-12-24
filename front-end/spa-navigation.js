(() => {
  "use strict";
  const modules = [
    ["dashboard.html","Dashboard","⌂"],["inventory.html","Inventory","▦"],
    ["orders.html","Sales & Orders","↗"],["customers.html","Customers","♙"],
    ["analytics.html","Analytics","▥"],["reports.html","Reports","▤"],
    ["staff.html","User Management","user-icon"],["purchasing.html","Purchasing","＋"],
    ["payments.html","Order Payments","₹"],["returns.html","Sales Returns","↩"],
    ["finance.html","Finance","◈"],["supplier-finance.html","Supplier Payables","▣"],
    ["communication.html","Communication","✉"],["access-control.html","Access Control","⚙"],
    ["profile.html","Profile","○"]
  ];
  const frame=document.getElementById("moduleFrame");
  const sidebar=document.querySelector(".sidebar");
  const title=document.getElementById("workspaceTitle");
  const known=new Set(modules.map(([file])=>file));
  function currentFile(){
    const file=location.hash.replace(/^#\/?/,"").split(/[?&]/)[0];
    return known.has(file)?file:"dashboard.html";
  }
  function setActive(file){
    const item=modules.find(([name])=>name===file);
    title.textContent=item?item[1]:"Workspace";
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
  modules.forEach(([file,label,icon])=>{
    const link=document.createElement("a");
    link.href=file;link.dataset.module=file;
    const glyph=document.createElement("span");glyph.className="nav-icon";glyph.setAttribute("aria-hidden","true");
    if(icon==="user-icon"){
      const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
      svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("width","19");svg.setAttribute("height","19");
      svg.setAttribute("fill","none");svg.setAttribute("stroke","currentColor");svg.setAttribute("stroke-width","1.8");
      svg.setAttribute("stroke-linecap","round");svg.setAttribute("stroke-linejoin","round");
      const head=document.createElementNS("http://www.w3.org/2000/svg","circle");head.setAttribute("cx","9");head.setAttribute("cy","8");head.setAttribute("r","3.5");
      const body=document.createElementNS("http://www.w3.org/2000/svg","path");body.setAttribute("d","M2.5 20a6.5 6.5 0 0 1 13 0");
      const secondHead=document.createElementNS("http://www.w3.org/2000/svg","path");secondHead.setAttribute("d","M16 4.8a3.5 3.5 0 0 1 0 6.4");
      const secondBody=document.createElementNS("http://www.w3.org/2000/svg","path");secondBody.setAttribute("d","M17 14a6 6 0 0 1 4.5 5.8");
      svg.append(head,body,secondHead,secondBody);glyph.appendChild(svg);
    }else glyph.textContent=icon;
    const text=document.createElement("span");text.textContent=label;
    link.append(glyph,text);sidebar.appendChild(link);
  });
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
          html,body{min-height:100%}
          body{overflow-x:hidden!important}
          body>.sidebar{display:none!important}
          body>.main-content{margin-left:0!important;width:100%!important;max-width:none!important;min-height:100vh;padding:28px clamp(18px,3vw,42px)!important;box-sizing:border-box}
          .main-content .container{max-width:none}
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
  frame.addEventListener("load",prepareFrame);
  window.addEventListener("popstate",()=>navigate(currentFile(),false));
  window.addEventListener("hashchange",()=>navigate(currentFile(),false));
  const initial=currentFile();
  if(!location.hash)history.replaceState({module:initial},"","#/"+initial);
  navigate(initial,false);
})();