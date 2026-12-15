const el=id=>document.getElementById(id);
let statusRequest=null;
async function updateStatus(){
  if(statusRequest)return;
  statusRequest=new AbortController();
  const timeout=setTimeout(()=>statusRequest?.abort(),8000);
  try{
    const response=await fetch("/api/status",{cache:"no-store",signal:statusRequest.signal,headers:{accept:"application/json"}});
    if(!response.ok)throw new Error("Status request failed");
    const data=await response.json();
    if(!data||typeof data!=="object"||typeof data.ok!=="boolean")throw new Error("Invalid status payload");
    const providers=data.providers||{},health=data.providerHealth||{},anime=health.tenrai||{},ids=health.identifierEnrichment||{},globalSearch=health.youtubeGlobalSearch||{},cache=data.performance?.cache||{};
    const online=data.ok===true;
    el("navState").textContent=online?"Online":"Degraded";
    el("service").textContent=online?"Operational":"Degraded";
    el("led").className="dot"+(online?" on":"");
    el("cache").textContent=Number.isFinite(cache.entries)?String(cache.entries):"—";
    el("hits").textContent=Number.isFinite(cache.hits)?String(cache.hits):"—";
    el("mappings").textContent=Number.isFinite(ids.kitsuMappingMatches)?String(ids.kitsuMappingMatches):"0";
    el("selected").textContent=Number.isFinite(anime.selected)?String(anime.selected):"0";
    const detail=[
      "IMDb "+(providers.imdb?"enabled":"unavailable"),
      "TMDB "+(providers.tmdb?"configured":"not configured"),
      "Tenrai "+(providers.tenraiAnimeTrailers?"enabled":"unavailable"),
      "YouTube inspection "+(providers.youtubeResolutionInspection?"active":"unavailable"),
      "YouTube Global "+(providers.youtubeGlobalSearch?"enabled":"not configured"),
      "Global searches today: "+String(globalSearch.searchesToday??0)+"/"+String(globalSearch.dailySearchLimit??0),
      "Last anime outcome: "+String(anime.lastOutcome||"not reported").replaceAll("_"," ")
    ];
    el("providersDetail").textContent=detail.join(" · ");
    el("updated").textContent="Updated "+new Date().toLocaleTimeString();
  }catch{
    el("navState").textContent="Unavailable";
    el("service").textContent="Status unavailable";
    el("led").className="dot";
    el("providersDetail").textContent="The status endpoint could not be reached.";
    el("updated").textContent="Live data unavailable";
  }finally{
    clearTimeout(timeout);
    statusRequest=null;
  }
}
el("copy").addEventListener("click",async()=>{const v=el("manifest");try{await navigator.clipboard.writeText(v.value);el("copy").textContent="Copied";el("toast").classList.add("show");setTimeout(()=>{el("toast").classList.remove("show");el("copy").textContent="Copy URL"},1500)}catch{v.focus();v.select();el("copy").textContent="Select URL"}});updateStatus();const statusPoll=setInterval(()=>{if(document.visibilityState==="visible")updateStatus()},30000);document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")updateStatus()});window.addEventListener("pagehide",()=>clearInterval(statusPoll),{once:true});


// Scroll motion: progressive reveals and a lightweight reading-progress line.
(function initScrollMotion(){
  const reduceMotion=window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const progress=el("scrollProgress");
  if(progress){
    const updateProgress=()=>{
      const scrollable=document.documentElement.scrollHeight-window.innerHeight;
      const amount=scrollable>0?Math.min(1,Math.max(0,window.scrollY/scrollable)):0;
      progress.style.transform="scaleX("+amount+")";
    };
    updateProgress();
    window.addEventListener("scroll",updateProgress,{passive:true});
    window.addEventListener("resize",updateProgress,{passive:true});
  }
  if(reduceMotion)return;
  const targets=document.querySelectorAll(
    ".hero > div, .hero-panel, .section-head, .provider, .setup, .status, footer .foot"
  );
  if(!("IntersectionObserver" in window)){
    targets.forEach(node=>node.classList.add("is-visible"));
    return;
  }
  const observer=new IntersectionObserver((entries,instance)=>{
    entries.forEach(entry=>{
      if(!entry.isIntersecting)return;
      entry.target.classList.add("is-visible");
      instance.unobserve(entry.target);
    });
  },{threshold:0.12,rootMargin:"0px 0px -36px 0px"});
  let providerIndex=0;
  targets.forEach(node=>{
    node.classList.add("scroll-reveal");
    if(node.classList.contains("provider")){
      providerIndex+=1;
      node.classList.add("reveal-step-"+Math.min(providerIndex,3));
    }
    observer.observe(node);
  });
})();
