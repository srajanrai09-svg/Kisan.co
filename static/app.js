"use strict";
// Opened as a file, the page talks to localhost:8000. Served by the backend, it uses the same address.
const API_BASE = location.protocol === "file:" ? "http://localhost:8000" : (window.HARIT_API_BASE || "").replace(/\/$/, "");
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const money = n => "₹" + (Math.round(n * 100) / 100).toLocaleString("en-IN", {maximumFractionDigits: 2});
const when = iso => iso ? new Date(iso).toLocaleString("en-IN", {dateStyle: "medium", timeStyle: "short"}) : "";
const EMOJI = {Vegetables:"🥦",Fruits:"🍎",Dairy:"🥛",Grains:"🌾",Pulses:"🫘",Spices:"🧂","Eggs & Meat":"🥚","Honey & Oils":"🍯",Flowers:"🌼",Other:"🧺"};
const STATUS = {placed:"Placed", accepted:"Accepted", out_for_delivery:"Out for delivery", delivered:"Delivered", cancelled:"Cancelled"};

function lsGet(k){ try { return localStorage.getItem(k); } catch(e){ return null; } }
function lsSet(k, v){ try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch(e){} }
function debounce(fn, ms){ let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

let token = lsGet("fm_token"), me = null, meta = {categories: [], units: []};
let gps = null, lastOrigin = null, roadInfo = {}, products = [], cart = {}, myProducts = [], orders = [];
let gpsDenied = false, es = null, lastV = null;
let selectedProduct = null, salesSummary = {units: 0, orders: 0};
let profilePhotoData = "", activeSlides = [], heroSlideIndex = 0, heroTimer = null;
const editDraft = {}, otpDraft = {};

function toast(msg){
  const t = document.createElement("div"); t.className = "toast"; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 3500);
}

// ---------------------------------------------------------------- API
function errText(d, status){
  if (d && typeof d.detail === "string") return d.detail;
  if (d && Array.isArray(d.detail) && d.detail.length){
    const e = d.detail[0], f = (e.loc || []).slice(-1)[0];
    return (f ? f + ": " : "") + String(e.msg).replace(/^Value error, /, "");
  }
  return "Something went wrong (" + status + ").";
}
async function api(path, opt = {}){
  const headers = {};
  if (opt.body) headers["Content-Type"] = "application/json";
  if (token && opt.auth !== false) headers["Authorization"] = "Bearer " + token;
  let res;
  try { res = await fetch(API_BASE + path, {method: opt.method || "GET", headers, body: opt.body ? JSON.stringify(opt.body) : undefined}); }
  catch(e){ throw new Error("Can't reach the server. Make sure it is running."); }
  let data = null; try { data = await res.json(); } catch(e){}
  if (!res.ok){
    if (res.status === 401 && token && opt.auth !== false) logout(true);
    throw new Error(errText(data, res.status));
  }
  return data;
}

// ---------------------------------------------------------------- session
function setSession(t, user){
  token = t; me = user; lsSet("fm_token", t);
  cart = {}; try { cart = JSON.parse(lsGet("fm_cart_" + user.id) || "{}"); } catch(e){}
  enterApp();
}
function logout(expired){
  if (token && !expired) api("/auth/logout", {method: "POST"}).catch(() => {});
  token = null; me = null; lsSet("fm_token", null);
  if (es){ es.close(); es = null; } lastV = null;
  products = []; orders = []; myProducts = []; roadInfo = {}; lastOrigin = null; cart = {};
  showGuest();
  if (expired) toast("Please log in again.");
}
// Guests (not logged in) see the shop first. Log in / Register sit at the side.
function showGuest(){
  $("farmer").classList.add("hidden"); $("customer").classList.remove("hidden");
  $("userChip").classList.add("hidden"); $("guestChip").classList.remove("hidden");
  $("chatBtn").classList.add("hidden"); $("chatBox").classList.remove("open");
  $("guestNote").classList.remove("hidden");
  $("nav").innerHTML = ""; setTab("shop");
  closeAuth(); resetAuthForms();
  startLive(); renderProducts(); loadProducts(); loadAbout();
}
function resetAuthForms(){
  $("tabLogin").click(); $("loginForm").reset(); $("regForm").reset(); farmGps = null; setRole("customer");
  setPasswordVisibility("lPass", false); setPasswordVisibility("rPass", false); farmGpsSource = "";
  $("lErr").textContent = ""; $("rErr").textContent = "";
  $("rLocStatus").textContent = "Needed so nearby customers can find you. Only the distance is shown to them, never your exact spot.";
}
function openAuth(tab){
  $("auth").classList.add("open"); $("auth").setAttribute("aria-hidden", "false"); $("authOverlay").classList.remove("hidden");
  setPasswordVisibility("lPass", false); setPasswordVisibility("rPass", false);
  (tab === "register" ? $("tabReg") : $("tabLogin")).click();
  setTimeout(() => { const f = tab === "register" ? $("rName") : $("lPhone"); if (f) f.focus(); }, 250);
}
function closeAuth(){
  $("auth").classList.remove("open"); $("auth").setAttribute("aria-hidden", "true"); $("authOverlay").classList.add("hidden");
}
$("guestLogin").onclick = () => openAuth("login"); $("guestReg").onclick = () => openAuth("register");
$("authClose").onclick = closeAuth; $("authOverlay").onclick = closeAuth;
$("guestNoteLogin").onclick = e => { e.preventDefault(); openAuth("login"); };
document.addEventListener("keydown", e => { if (e.key === "Escape") closeAuth(); });

async function boot(){
  try { meta = await api("/meta", {auth: false}); } catch(e){ meta = {categories: ["Vegetables","Fruits","Dairy","Grains","Pulses","Spices","Eggs & Meat","Honey & Oils","Flowers","Other"], units: ["kg","dozen","litre","piece","bunch"]}; }
  Object.assign(EMOJI, meta.emojis || {});   // categories can bring their own emoji
  setupSignupCaptcha();
  setupRevealMotion();
  fillSelect($("pCat"), meta.categories);
  $("cat").innerHTML = '<option value="">All categories</option>' + meta.categories.map(c => `<option>${esc(c)}</option>`).join("");
  renderCategoryTiles();
  $("unitList").innerHTML = meta.units.map(u => `<option value="${esc(u)}">`).join("");
  if (token){
    try { const r = await api("/me"); me = r.user; try { cart = JSON.parse(lsGet("fm_cart_" + me.id) || "{}"); } catch(e){} enterApp(); return; }
    catch(e){ token = null; lsSet("fm_token", null); }
  }
  showGuest();
}
function setupRevealMotion(){
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;
  document.documentElement.classList.add("reveal-ready");
  const observer = new IntersectionObserver(entries=>entries.forEach(entry=>{
    if (entry.isIntersecting){entry.target.classList.add("in-view");observer.unobserve(entry.target);}
  }),{threshold:.12,rootMargin:"0px 0px -24px 0px"});
  const selectors = ".home-about,.panel,.card,.order,.metric,.category-tile,.story-strip,.value-card,.section-heading";
  const mark = root => root.querySelectorAll(selectors).forEach(node=>{
    if (!node.classList.contains("reveal")){node.classList.add("reveal");observer.observe(node);}
  });
  mark(document);
  new MutationObserver(records=>records.forEach(record=>record.addedNodes.forEach(node=>{
    if (node.nodeType===1){if(node.matches?.(selectors)){node.classList.add("reveal");observer.observe(node);}mark(node);}
  }))).observe(document.querySelector("main"),{childList:true,subtree:true});
}
let captchaToken = "", captchaWidgetReady = false;
function setupSignupCaptcha(){
  if (!meta.turnstile_site_key) return;
  $("signupCaptcha").classList.remove("hidden");
  const render = () => {
    if (captchaWidgetReady || !window.turnstile) return false;
    window.turnstile.render("#turnstileWidget", {sitekey:meta.turnstile_site_key, callback:t=>{captchaToken=t;}, "expired-callback":()=>{captchaToken="";}, "error-callback":()=>{captchaToken="";}});
    captchaWidgetReady = true; return true;
  };
  if (!render()) { let attempts=0; const timer=setInterval(()=>{if(render()||++attempts>30)clearInterval(timer);},200); }
}
function fillSelect(sel, list){ sel.innerHTML = list.map(c => `<option>${esc(c)}</option>`).join(""); }
function renderCategoryTiles(){
  $("categoryGrid").innerHTML = meta.categories.map(name => `<button type="button" class="category-tile" data-category="${esc(name)}" aria-label="Browse ${esc(name)}"><span class="cat-icon" aria-hidden="true">${esc(EMOJI[name] || "🌾")}</span><strong>${esc(name)}</strong></button>`).join("");
}
$("categoryGrid").addEventListener("click", e => {
  const tile = e.target.closest("[data-category]"); if (!tile) return;
  $("cat").value = tile.dataset.category; loadProducts(); $("products").scrollIntoView({behavior:"smooth",block:"start"});
});
function scrollToHarvest(){ $("products").scrollIntoView({behavior:"smooth",block:"start"}); }
$("exploreHarvest").onclick = scrollToHarvest;
$("showAllProducts").onclick = () => { $("q").value = ""; $("cat").value = ""; $("pinBox").value = ""; loadProducts(500); scrollToHarvest(); };
$("storyAbout").onclick = () => { if (me && me.role === "customer") setTab("about"); else { $("homeAboutTitle").scrollIntoView({behavior:"smooth",block:"center"}); } };

function enterApp(){
  closeAuth(); $("guestChip").classList.add("hidden"); $("guestNote").classList.add("hidden");
  $("userChip").classList.remove("hidden"); $("chatBtn").classList.remove("hidden");
  $("whoami").textContent = (me.role === "farmer" ? "🧑‍🌾 " : "🛒 ") + me.name;
  const isF = me.role === "farmer";
  $("farmer").classList.toggle("hidden", !isF); $("customer").classList.toggle("hidden", isF);
  buildNav(); startLive();
  const requested = location.hash.replace(/^#\//, "");
  if (isF){ const route=location.pathname==="/profile"?"profile":requested; setTab(["fprod","forders","ffeedback","profile"].includes(route) ? route : "fprod"); loadMyProducts(); loadOrders(); schedulePriceRef(); }
  else {
    $("oAddr").value = me.address || ""; $("oPin").value = me.pincode || "";
    const route=location.pathname==="/profile"?"profile":requested;
    setTab(["shop","cart","corders","about","profile"].includes(route) ? route : "shop"); loadProducts(); loadOrders(); renderCart(); loadAbout();
  }
}
function buildNav(){
  const items = me.role === "farmer" ? [["fprod","My products"],["forders","Orders"],["ffeedback","Feedback & help"],["profile","My details"]] : [["shop","Shop"],["cart","Cart"],["corders","My orders"],["about","About"],["profile","My details"]];
  $("nav").innerHTML = items.map(([k, t]) => `<button data-tab="${k}" id="nav-${k}">${t}<span class="badge hidden" id="bd-${k}"></span></button>`).join("");
}
$("nav").addEventListener("click", e => { const b = e.target.closest("button[data-tab]"); if (b) setTab(b.dataset.tab); });
function setTab(name, updateUrl = true){
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("hidden", t.id !== "tab-" + name));
  document.querySelectorAll("#nav button").forEach(b => b.classList.toggle("active", b.dataset.tab === name));
  if (name === "cart") renderCart();
  if (name === "about") loadAbout();
  if (name === "ffeedback") loadFarmerFeedback();
  if (name === "profile") loadProfile();
  if (updateUrl && name === "profile") history.pushState({page:name}, "", "/profile");
  else if (updateUrl && location.hash !== "#/" + name) history.pushState({page:name}, "", "/#/" + name);
}
window.addEventListener("popstate", () => { let name = location.pathname === "/profile" ? "profile" : location.hash.replace(/^#\//, "") || (me?.role === "farmer" ? "fprod" : "shop"); if (name === "detail" && !selectedProduct) name = "shop"; if ($("tab-" + name)) setTab(name, false); });
$("aboutLink").onclick = e => { e.preventDefault(); setTab("about"); window.scrollTo(0,0); };
$("homeAboutMore").onclick = () => { setTab("about"); window.scrollTo(0,0); };
function setBadge(tab, n){ const b = $("bd-" + tab); if (!b) return; b.textContent = n; b.classList.toggle("hidden", !n); }
$("logoutBtn").onclick = () => logout(false);

// ---------------------------------------------------------------- login / register
let regRole = "customer", farmGps = null, farmGpsSource = "";
function setPasswordVisibility(inputId, visible){
  const input=$(inputId), button=$(inputId+"Toggle"); if(!input||!button)return;
  input.type=visible?"text":"password"; button.textContent=visible?"Hide":"Show";
  button.setAttribute("aria-label",visible?"Hide password":"Show password"); button.setAttribute("aria-pressed",String(visible));
}
$("lPassToggle").onclick=()=>setPasswordVisibility("lPass",$("lPass").type==="password");
$("rPassToggle").onclick=()=>setPasswordVisibility("rPass",$("rPass").type==="password");
$("tabLogin").onclick = () => { $("tabLogin").classList.add("on"); $("tabReg").classList.remove("on"); $("loginForm").classList.remove("hidden"); $("regForm").classList.add("hidden"); };
$("tabReg").onclick = () => { $("tabReg").classList.add("on"); $("tabLogin").classList.remove("on"); $("regForm").classList.remove("hidden"); $("loginForm").classList.add("hidden"); };
function setRole(r){
  regRole = r;
  $("roleCustomer").classList.toggle("on", r === "customer"); $("roleFarmer").classList.toggle("on", r === "farmer");
  $("farmBlock").classList.toggle("hidden", r !== "farmer");
  $("farmBlock").style.display = r === "farmer" ? "grid" : "none";
  $("rAddrLbl").textContent = r === "farmer" ? "Farm address (optional)" : "Delivery address (you can change it at checkout)";
}
$("roleCustomer").onclick = () => setRole("customer"); $("roleFarmer").onclick = () => setRole("farmer"); setRole("customer");

$("loginForm").onsubmit = async e => {
  e.preventDefault(); $("lErr").textContent = "";
  try { const r = await api("/auth/login", {method: "POST", auth: false, body: {phone: $("lPhone").value, password: $("lPass").value}}); $("lPass").value = ""; setPasswordVisibility("lPass",false); setSession(r.token, r.user); }
  catch(err){ $("lErr").textContent = err.message; }
};
function usePincodeForFarmLocation(reason){
  const pin=$("rPin").value.trim();
  if(!/^[1-9][0-9]{5}$/.test(pin)){
    farmGps=null; farmGpsSource="";
    $("rLocStatus").textContent=reason+" Enter your 6-digit pincode to use an approximate location, or allow device location.";
    return;
  }
  $("rLocStatus").textContent=reason+" Looking up the approximate location for pincode "+pin+"…";
  api("/pincode-location?pincode="+encodeURIComponent(pin),{auth:false}).then(point=>{
    farmGps={lat:point.lat,lng:point.lng}; farmGpsSource="pincode";
    $("rLocStatus").textContent="Using the approximate center of pincode "+pin+". You can still create your account.";
  }).catch(err=>{
    farmGps=null; farmGpsSource="";
    $("rLocStatus").textContent="We couldn't find that pincode's location. Check it or allow device location. "+err.message;
  });
}
$("rPin").addEventListener("input",()=>{
  if(farmGpsSource==="pincode"){
    farmGps=null; farmGpsSource="";
    $("rLocStatus").textContent="Pincode changed. Use the location button again to look it up.";
  }
});
$("rLocBtn").onclick = () => {
  if (!navigator.geolocation){ usePincodeForFarmLocation("This browser cannot access device location."); return; }
  if (!window.isSecureContext){ $("rLocStatus").textContent="Location requires HTTPS or localhost. Enter your village and pincode manually."; return; }
  $("rLocStatus").textContent = "Locating...";
  navigator.geolocation.getCurrentPosition(
    async p => { farmGps = {lat: p.coords.latitude, lng: p.coords.longitude}; farmGpsSource="device"; $("rLocStatus").textContent = "Location captured. Finding your village…"; try { const a=await api(`/reverse-location?lat=${farmGps.lat}&lng=${farmGps.lng}`,{auth:false}); if(a.address){if(!$("rArea").value.trim())$("rArea").value=a.address.split(",")[0];if(!$("rAddr").value.trim())$("rAddr").value=a.address;} } catch(_) {} $("rLocStatus").textContent = "✓ Farm location captured."; },
    err => { const msg=err.code===1?"Device location permission was denied.":err.code===2?"Device location is unavailable.":"Device location timed out."; usePincodeForFarmLocation(msg); },
    {enableHighAccuracy:true, timeout:10000, maximumAge:0});
};
$("regForm").onsubmit = async e => {
  e.preventDefault(); $("rErr").textContent = "";
  const body = {role: regRole, name: $("rName").value.trim(), phone: $("rPhone").value, password: $("rPass").value,
                pincode: $("rPin").value.trim(), address: $("rAddr").value.trim()};
  if (captchaToken) body.captcha_token = captchaToken;
  if (regRole === "farmer"){
    body.farm_name = $("rFarm").value.trim(); body.area = $("rArea").value.trim();
    body.story = $("rStory").value.trim(); body.years_farming = Number($("rYears").value)||0;
    if (farmGps){ body.lat = farmGps.lat; body.lng = farmGps.lng; }
  }
  try { const r = await api("/auth/register", {method: "POST", auth: false, body}); $("rPass").value = ""; setPasswordVisibility("rPass",false); setSession(r.token, r.user); }
  catch(err){ $("rErr").textContent = err.message; if (captchaWidgetReady && window.turnstile) window.turnstile.reset(); captchaToken=""; }
};

// ---------------------------------------------------------------- location (customer)
function getGps(quiet){
  return new Promise(resolve => {
    if (!navigator.geolocation){ if(!quiet)toast("This browser cannot access device location. Enter your pincode instead."); resolve(false); return; }
    if (!window.isSecureContext){ if (!quiet) toast("Location requires HTTPS or localhost. Enter your pincode instead."); resolve(false); return; }
    if (!quiet){ $("gpsBtn").disabled=true; $("gpsBtn").textContent="Locating…"; }
    navigator.geolocation.getCurrentPosition(
      p => { gps = {lat: p.coords.latitude, lng: p.coords.longitude}; gpsDenied = false; $("gpsBtn").disabled=false; $("gpsBtn").textContent="📍 Use my location"; loadProducts(); resolve(true); },
      err => { gpsDenied = true; $("gpsBtn").disabled=false; $("gpsBtn").textContent="📍 Use my location"; if (!quiet) toast(err.code===1?"Location permission was denied. Enter your pincode instead.":err.code===2?"Your location is unavailable. Enter your pincode instead.":"Location timed out. Enter your pincode instead."); loadProducts(); resolve(false); },
      {enableHighAccuracy:true, timeout:10000, maximumAge:0});
  });
}
$("gpsBtn").onclick = () => { $("pinBox").value = ""; getGps(false); };

// ---------------------------------------------------------------- shop
const reloadProducts = debounce(() => loadProducts(), 300);
$("q").oninput = reloadProducts; $("cat").onchange = () => loadProducts();
$("pinBox").oninput = () => { $("pinBox").value = $("pinBox").value.replace(/\D/g, ""); if ($("pinBox").value.length === 6 || $("pinBox").value.length === 0) loadProducts(); };

async function loadProducts(limit = 200){
  if (me && me.role !== "customer") return;   // guests and customers see the shop
  const p = new URLSearchParams({limit: String(limit)});
  if ($("q").value.trim()) p.set("q", $("q").value.trim());
  if ($("cat").value) p.set("category", $("cat").value);
  const pin = $("pinBox").value.trim();
  if (pin.length === 6) p.set("pincode", pin); else if (gps){ p.set("lat", gps.lat); p.set("lng", gps.lng); }
  try {
    const r = await api("/products?" + p.toString());
    products = r.products; lastOrigin = r.origin;
    renderShopStatus(r); loadRoads(r.origin); renderProducts();
  } catch(e){ $("shopStatus").className = "status warn"; $("shopStatus").textContent = e.message; }
}
async function loadRoads(origin){
  if (!origin) { roadInfo = {}; return; }
  try {
    const r = await api(`/nearby?lat=${origin.lat}&lng=${origin.lng}&radius_km=0&limit=50`);
    roadInfo = {}; r.farms.forEach(f => { roadInfo[f.id] = f; }); renderProducts();
  } catch(e){ /* road times are optional */ }
}
function renderShopStatus(r){
  const el = $("shopStatus"); let msg, warn = false;
  const o = r.origin;
  if (o && o.source === "gps") msg = "Nearest first, measured from your location.";
  else if (o && o.source === "pincode") msg = `Nearest first, measured from pincode ${esc($("pinBox").value)}.`;
  else if (o && o.source === "profile" && me){ msg = `Nearest first, measured from your pincode ${esc(me.pincode)}. Allow location for a more exact result.`; }
  else if (r.pincode_unresolved){ msg = `Pincode ${esc(r.pincode_unresolved)} is not on our map yet, so farms with the most similar pincode come first.`; warn = true; }
  else { msg = "Allow location access or type your pincode to see the nearest products first."; warn = true; }
  el.className = "status" + (warn ? " warn" : "");
  el.innerHTML = `${msg} <strong>${r.count}</strong> product${r.count === 1 ? "" : "s"}.`;
}
function stars(value){const n=Number(value)||0;let out="";for(let i=1;i<=5;i++)out+=n>=i?"★":n>=i-.5?'<span class="half-star">★</span>':"☆";return out;}
async function toggleLike(p,button){
  if(!me||me.role!=="customer"){openAuth("login");toast("Log in as a customer to save products.");return;}
  const was=!!p.liked;p.liked=!was;p.like_count=Math.max(0,(p.like_count||0)+(was?-1:1));button.setAttribute("aria-pressed",String(p.liked));button.innerHTML=`${p.liked?"♥":"♡"} <span>${p.like_count}</span>`;
  try{const r=await api(`/products/${p.id}/like`,{method:"POST"});p.liked=r.liked;p.like_count=r.count;button.setAttribute("aria-pressed",String(p.liked));button.innerHTML=`${p.liked?"♥":"♡"} <span>${p.like_count}</span>`;}catch(e){p.liked=was;p.like_count=Math.max(0,p.like_count+(was?1:-1));button.setAttribute("aria-pressed",String(was));button.innerHTML=`${was?"♥":"♡"} <span>${p.like_count}</span>`;toast(e.message);}
}
function renderProducts(){
  const box = $("products");
  if (!products.length){
    const filtered = $("q").value.trim() || $("cat").value || $("pinBox").value.trim();
    box.innerHTML = `<div class="panel muted" style="grid-column:1/-1;text-align:center">${filtered ? "No products match your search." : "No products yet. They appear here the moment a farmer lists them."}</div>`;
    return;
  }
  box.innerHTML = products.map(p => {
    const inCart = cart[p.id] ? cart[p.id].qty : 0, road = roadInfo[p.farm_id];
    const dist = p.distance_km != null
      ? `📍 ${p.distance_km < 1 ? "under 1" : p.distance_km} km away${road ? ` · ~${road.eta_min >= 60 ? Math.floor(road.eta_min / 60) + " h " + (road.eta_min % 60) + " min" : road.eta_min + " min"} by road${road.routing === "osrm" ? "" : " (est.)"}` : ""}`
      : (p.pincode_match >= 6 ? "📍 Same pincode" : p.pincode_match >= 3 ? "📍 Nearby pincode" : "");
    return `<div class="card" data-product="${p.id}" tabindex="0" role="link" aria-label="View ${esc(p.name)}">
      ${p.image ? `<img class="photo" loading="lazy" src="${esc(API_BASE + "/" + p.image)}" alt="${esc(p.name)}">` : `<div class="noimg">${esc(EMOJI[p.category] || "🧺")}</div>`}
      <div class="product-card-top"><button class="like-btn" data-act="like" data-id="${p.id}" aria-pressed="${!!p.liked}" aria-label="Like ${esc(p.name)}">${p.liked?"♥":"♡"} <span>${p.like_count||0}</span></button></div>
      <h3>${esc(p.name)}</h3>
      <div class="farm">🧑‍🌾 ${esc(p.farm)}${p.area ? " · " + esc(p.area) : ""}</div>
      ${dist ? `<div class="farm">${dist}</div>` : ""}
      <div>${p.organic ? '<span class="tag">Organic</span>' : ""}<span class="tag">${esc(p.category)}</span></div>
      ${p.description ? `<div class="farm">${esc(p.description)}</div>` : ""}
      <div class="farm"><span class="product-stars">${stars(p.rating)}</span> ${p.rating_count ? `${esc(p.rating)} · ${p.rating_count} review${p.rating_count===1?"":"s"}` : "No reviews yet"}</div>
      <div class="price">${money(p.price)} / ${esc(p.unit)} <span class="muted" style="font-weight:400">· ${p.qty} left</span></div>
      <div class="qty"><button data-act="dec" data-id="${p.id}" aria-label="Remove one">−</button><strong>${inCart}</strong><button data-act="inc" data-id="${p.id}" aria-label="Add one">+</button></div>
    </div>`;
  }).join("");
}
$("products").addEventListener("click", e => {
  const b = e.target.closest("button[data-act]"); if (!b) return;
  const p = products.find(x => x.id === +b.dataset.id); if (!p) return;
  if(b.dataset.act==="like"){toggleLike(p,b);return;}
  if (!me){ toast("Please log in or register as a customer to order."); openAuth("login"); return; }
  if (me.role !== "customer") return;
  const cur = cart[p.id] ? cart[p.id].qty : 0, next = b.dataset.act === "inc" ? cur + 1 : cur - 1;
  if (next > p.qty){ toast(`Only ${p.qty} ${p.unit} available.`); return; }
  if (next <= 0) delete cart[p.id];
  else cart[p.id] = {id: p.id, qty: next, name: p.name, price: p.price, unit: p.unit, farm: p.farm, image: p.image, max: p.qty};
  saveCart(); renderProducts(); renderCart();
  if (b.dataset.act === "inc") { const added = $("products").querySelector(`[data-product="${p.id}"]`); if (added) { added.classList.remove("added"); void added.offsetWidth; added.classList.add("added"); } }
});
$("products").addEventListener("click", e => { if (e.target.closest("button")) return; const card=e.target.closest("[data-product]"); if(card) openProduct(+card.dataset.product); });
$("products").addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-product]")){ e.preventDefault(); openProduct(+e.target.dataset.product); } });
$("relatedProducts").addEventListener("click", e => { const card=e.target.closest("[data-product]"); if(card) openProduct(+card.dataset.product); });
$("detailBack").onclick = () => setTab("shop");
function openProduct(id){
  selectedProduct = products.find(p => p.id === id); if (!selectedProduct) return;
  const p=selectedProduct;
  $("productDetail").innerHTML = `<div class="cols"><div>${p.image ? `<img class="photo" style="height:340px" src="${esc(API_BASE+"/"+p.image)}" alt="${esc(p.name)}">` : `<div class="noimg" style="height:340px">${EMOJI[p.category]||"🧺"}</div>`}</div><div><p class="muted">${esc(p.category)} · ${esc(p.farm)}${p.area?" · "+esc(p.area):""}</p><h1>${esc(p.name)}</h1><p>${esc(p.description||"Fresh produce listed by its farmer.")}</p><div class="farm farmer-story-line">${p.farmer_photo?`<img class="farmer-avatar" src="${esc(API_BASE+"/"+p.farmer_photo)}" alt="">`:""}<span><strong>Grown by ${esc(p.farm)}</strong>${p.farmer_story?`<br>${esc(p.farmer_story)}`:""}${p.years_farming?`<br>${p.years_farming} years farming`:""}</span></div><p class="farm"><span class="product-stars">${stars(p.rating)}</span> ${p.rating_count?`${esc(p.rating)} · ${p.rating_count} review${p.rating_count===1?"":"s"}`:"No reviews yet"}</p><p class="price">${money(p.price)} / ${esc(p.unit)} · ${p.qty} available</p><div class="rating-submit" aria-label="Rate this product">${[1,2,3,4,5].map(n=>`<button type="button" data-rate="${n}" aria-label="Rate ${n} stars">${n<=(p.my_rating||0)?"★":"☆"}</button>`).join("")}</div><button class="btn" data-act="inc" data-id="${p.id}">Add to cart</button></div></div>`;
  $("relatedProducts").innerHTML=products.filter(x=>x.id!==p.id).slice(0,4).map(x=>`<article class="card" data-product="${x.id}"><h3>${esc(x.name)}</h3><p>${esc(x.farm)}</p><strong>${money(x.price)} / ${esc(x.unit)}</strong><p class="muted">${esc(x.description||"")}</p></article>`).join("")||'<p class="muted">No other products are listed yet.</p>';
  setTab("detail"); window.scrollTo(0,0);
}
$("productDetail").addEventListener("click",async e=>{const rate=e.target.closest("button[data-rate]");if(rate){if(!me||me.role!=="customer"){openAuth("login");toast("Log in as a customer to rate products.");return;}try{const r=await api(`/products/${selectedProduct.id}/rating`,{method:"PUT",body:{rating:Number(rate.dataset.rate)}});selectedProduct.rating=r.rating;selectedProduct.rating_count=r.count;selectedProduct.my_rating=r.my_rating;openProduct(selectedProduct.id);toast("Thanks for rating this product.");}catch(err){toast(err.message);}return;}const b=e.target.closest("button[data-act=inc]"); if(!b)return; const p=selectedProduct;if(!me){openAuth("login");return;}if(me.role!=="customer")return;const old=cart[p.id]?.qty||0;if(old+1>p.qty){toast(`Only ${p.qty} ${p.unit} available.`);return;}cart[p.id]={id:p.id,qty:old+1,name:p.name,price:p.price,unit:p.unit,farm:p.farm,image:p.image,max:p.qty};saveCart();renderCart();toast("Added to your cart.");});

// ---------------------------------------------------------------- cart and checkout
function saveCart(){ if (me) lsSet("fm_cart_" + me.id, JSON.stringify(cart)); }
function cartTotal(){ return Object.values(cart).reduce((s, i) => s + i.price * i.qty, 0); }
function renderCart(){
  const items = Object.values(cart), n = items.reduce((s, i) => s + i.qty, 0);
  setBadge("cart", n);
  $("cartItems").innerHTML = items.length ? items.map(i => `
    <div class="row"><span>${esc(i.name)} <span class="muted">· ${esc(i.farm)}</span><br><span class="muted">${money(i.price)} / ${esc(i.unit)}</span></span>
    <span class="qty" style="margin:0;padding:0"><button data-act="dec" data-id="${i.id}">−</button><strong>${i.qty}</strong><button data-act="inc" data-id="${i.id}">+</button>
    <strong style="min-width:70px;text-align:right">${money(i.price * i.qty)}</strong><button data-act="rm" data-id="${i.id}" aria-label="Remove" style="border:0;color:var(--warn)">✕</button></span></div>`).join("")
    : '<div class="muted" style="padding:14px 0">Your cart is empty.</div>';
  $("cartTotal").textContent = money(cartTotal()); $("placeBtn").disabled = !items.length;
}
$("cartItems").addEventListener("click", e => {
  const b = e.target.closest("button[data-act]"); if (!b) return;
  const i = cart[+b.dataset.id]; if (!i) return;
  if (b.dataset.act === "rm") delete cart[i.id];
  else if (b.dataset.act === "inc"){ if (i.qty + 1 > i.max){ toast(`Only ${i.max} ${i.unit} available.`); return; } i.qty += 1; }
  else { i.qty -= 1; if (i.qty <= 0) delete cart[i.id]; }
  saveCart(); renderCart(); renderProducts();
});
$("oPin").oninput = () => { $("oPin").value = $("oPin").value.replace(/\D/g, ""); };
$("orderForm").onsubmit = async e => {
  e.preventDefault(); $("oErr").textContent = ""; $("placeBtn").disabled = true;
  try {
    const r = await api("/orders", {method: "POST", body: {
      items: Object.values(cart).map(i => ({product_id: i.id, qty: i.qty})),
      address: $("oAddr").value.trim(), pincode: $("oPin").value.trim(), note: $("oNote").value.trim()}});
    cart = {}; saveCart(); renderCart(); $("oNote").value = "";
    await loadOrders(); loadProducts(); setTab("corders"); showBills(r.orders, true);
  } catch(err){ $("oErr").textContent = err.message; renderCart(); }
};

// ---------------------------------------------------------------- orders (both roles)
const reloadOrders = debounce(() => loadOrders(), 300);
async function loadOrders(){
  if (!me) return;
  try { orders = (await api("/orders")).orders; } catch(e){ return; }
  if (me.role === "customer"){
    try { purchaseFeedback = (await api("/feedback/mine")).feedback; } catch(e) { purchaseFeedback = []; }
    renderCustomerOrders();
    setBadge("corders", orders.filter(o => ["placed","accepted","out_for_delivery"].includes(o.status)).length);
  } else {
    renderFarmerOrders();
    setBadge("forders", orders.filter(o => o.status === "placed").length);
  }
}
let purchaseFeedback = [];
function itemsLine(o){ return o.items.map(i => `${esc(i.name)} × ${i.qty} ${esc(i.unit)}`).join(", "); }
function orderHead(o, who){
  return `<div class="top"><div><strong>${esc(o.bill_no)}</strong> <span class="muted">· ${when(o.created_at)}</span><br>${who}</div>
    <span class="st ${o.status}">${STATUS[o.status]}</span></div>
    <div style="margin-top:6px">${itemsLine(o)}</div>
    <div style="margin-top:4px"><strong>${money(o.total)}</strong> <span class="muted">· pay on delivery</span></div>`;
}
function renderCustomerOrders(){
  $("cOrders").innerHTML = orders.length ? orders.map(o => {
    let extra = "";
    if (o.status === "out_for_delivery" && o.otp) extra = `<div class="otpbox">Give this OTP to the farmer <strong>only when you have received your order</strong>
      <div class="otpnum">${esc(o.otp)}</div><button class="btn ghost small" data-act="newotp" data-id="${o.id}">Get a new OTP</button></div>`;
    if (o.status === "delivered") { const f=purchaseFeedback.find(x=>x.order_id===o.id); extra = `<div class="muted" style="margin-top:6px">✓ Delivered ${when(o.delivered_at)} and closed with your OTP.</div>` + (f ? `<div class="panel"><strong>Your rating: ${f.rating}/5</strong><p>${esc(f.comment)}</p>${f.admin_reply?`<div class="status">Market team: ${esc(f.admin_reply)}</div>`:""}</div>` : `<form class="panel feedback-form" data-order="${o.id}"><label>Rate this purchase</label><select name="rating" required><option value="">Choose 1–5</option><option value="5">5 · Excellent</option><option value="4">4 · Good</option><option value="3">3 · Okay</option><option value="2">2 · Poor</option><option value="1">1 · Very poor</option></select><label for="fb-${o.id}">What should we know?</label><textarea id="fb-${o.id}" name="comment" maxlength="1000" rows="2" placeholder="Your purchase feedback (optional)"></textarea><button class="btn small" type="submit">Send purchase feedback</button></form>`); }
    const can = ["placed","accepted"].includes(o.status);
    return `<div class="order">${orderHead(o, `🧑‍🌾 ${esc(o.farmer.name)}${o.farmer.area ? " · " + esc(o.farmer.area) : ""} · ☎ ${esc(o.farmer.phone)}`)}${extra}
      <div class="actions"><button class="btn ghost small" data-act="bill" data-id="${o.id}">View bill</button>${can ? `<button class="btn danger small" data-act="cancel" data-id="${o.id}">Cancel order</button>` : ""}</div></div>`;
  }).join("") : '<div class="panel muted">You have not placed any orders yet.</div>';
}
$("cOrders").addEventListener("submit", async e=>{const form=e.target.closest(".feedback-form");if(!form)return;e.preventDefault();const fd=new FormData(form);try{await api(`/orders/${form.dataset.order}/feedback`,{method:"POST",body:{rating:Number(fd.get("rating")),comment:fd.get("comment")||""}});toast("Thanks. Your purchase feedback was sent.");await loadOrders();}catch(err){toast(err.message);}});
async function loadAbout(){try{const r=await api("/about",{auth:false});salesSummary=r.sold;const count=Number(r.sold.orders).toLocaleString("en-IN");$("soldCount").textContent=count;$("homeSoldCount").textContent=count;$("aboutOrders").textContent=r.statement;$("homeSalesNote").textContent=r.statement;
  const s=r.stats||{};const vals=[[s.farmers,"Farmers growing with Harit"],[s.villages,"Villages and local communities"],[s.varieties,"Produce varieties listed"],[s.deliveries,"Completed deliveries"]];
  $("aboutStats").innerHTML=vals.map(([n,label])=>`<div class="stat-card"><strong data-count="${Number(n)||0}">0+</strong><span>${esc(label)}</span></div>`).join("");animateCounters();
  $("farmerCards").innerHTML=(r.farmers||[]).map(f=>`<article class="farmer-card"><img src="${f.photo?esc(API_BASE+"/"+f.photo):"/harit.svg"}" alt="${esc(f.name)}" loading="lazy"><h3>${esc(f.name)}</h3><p>${esc(f.village||"Local village")}</p><p>${esc(f.crops||"Local produce")}${f.years_farming?` · ${f.years_farming} years farming`:""}</p><button class="btn ghost small" data-farm-search="${esc(f.farmer_name||f.name)}">View products</button></article>`).join("")||'<p class="muted">Farmer profiles will appear here as local growers join Harit.</p>';
  activeSlides=r.slides||[];renderHeroSlide();if(heroTimer)clearInterval(heroTimer);if(activeSlides.length>1)heroTimer=setInterval(()=>changeHero(1),4000);
 }catch(e){$("soldCount").textContent="—";$("homeSoldCount").textContent="—";}}
function animateCounters(){const nodes=[...document.querySelectorAll("[data-count]")];if(!nodes.length)return;const run=node=>{if(node.dataset.done)return;node.dataset.done="1";const end=Number(node.dataset.count)||0,start=performance.now();const frame=now=>{const t=Math.min(1,(now-start)/2000),v=Math.round(end*(1-Math.pow(1-t,3)));node.textContent=v.toLocaleString("en-IN")+"+";if(t<1)requestAnimationFrame(frame);};requestAnimationFrame(frame);};if(!("IntersectionObserver"in window)){nodes.forEach(run);return;}const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){run(e.target);io.unobserve(e.target);}}),{threshold:.2});nodes.forEach(n=>io.observe(n));}
function renderHeroSlide(){const hero=$("homeHero");if(!hero||!activeSlides.length){$("heroDots").innerHTML="";return;}heroSlideIndex=(heroSlideIndex+activeSlides.length)%activeSlides.length;const url=API_BASE+"/"+activeSlides[heroSlideIndex].image;hero.style.backgroundImage=`linear-gradient(90deg,rgba(10,29,24,.66),rgba(10,29,24,.16) 85%),url("${url}")`;$("heroDots").innerHTML=activeSlides.map((_,i)=>`<button class="hero-dot ${i===heroSlideIndex?"active":""}" data-slide="${i}" aria-label="Show banner ${i+1}"></button>`).join("");}
function changeHero(step){if(!activeSlides.length)return;heroSlideIndex=(heroSlideIndex+step+activeSlides.length)%activeSlides.length;renderHeroSlide();}
$("heroPrev").onclick=()=>changeHero(-1);$("heroNext").onclick=()=>changeHero(1);$("heroDots").addEventListener("click",e=>{const b=e.target.closest("[data-slide]");if(b){heroSlideIndex=Number(b.dataset.slide);renderHeroSlide();}});
$("farmerCards").addEventListener("click",e=>{const b=e.target.closest("[data-farm-search]");if(!b)return;setTab("shop");$("q").value=b.dataset.farmSearch;loadProducts();scrollToHarvest();});
$("aboutShopNow").onclick=()=>{setTab("shop");window.scrollTo({top:0,behavior:"smooth"});};
$("profilePhotoFile").addEventListener("change",e=>{const f=e.target.files[0];profilePhotoData="";if(!f)return;if(!["image/jpeg","image/png","image/webp"].includes(f.type)||f.size>2*1024*1024){e.target.value="";toast("Choose a JPG, PNG or WebP image up to 2 MB.");return;}const rd=new FileReader();rd.onload=()=>{profilePhotoData=rd.result;$("profilePhotoPreview").src=rd.result;$("profilePhotoPreview").classList.remove("hidden");};rd.readAsDataURL(f);});
async function loadFarmerFeedback(){try{const r=await api("/farmer/feedback");$("farmerFeedback").innerHTML=r.feedback.length?r.feedback.map(f=>`<article class="panel"><strong>★ ${f.rating}/5 · ${esc(f.customer_name)} · ${when(f.created_at)}</strong><p>${esc(f.comment||"No written comment.")}</p>${f.admin_reply?`<div class="status">Market team response: ${esc(f.admin_reply)} · ${when(f.replied_at)}</div>`:'<p class="muted">The market team has not replied yet.</p>'}</article>`).join(""):'<p class="panel muted">No verified purchase feedback yet.</p>';$("farmerComplaints").innerHTML=r.complaints.length?r.complaints.map(c=>`<article class="panel"><strong>${esc(c.subject)} · ${when(c.created_at)}</strong><p>${esc(c.message)}</p>${c.admin_reply?`<div class="status">Market team response: ${esc(c.admin_reply)} · ${when(c.replied_at)}</div>`:'<p class="muted">Awaiting response.</p>'}</article>`).join(""):'<p class="panel muted">No complaints submitted.</p>';}catch(e){$("farmerFeedback").textContent=e.message;}}
$("complaintForm").onsubmit=async e=>{e.preventDefault();$("complaintErr").textContent="";try{await api("/farmer/complaints",{method:"POST",body:{subject:$("complaintSubject").value.trim(),message:$("complaintMessage").value.trim()}});$("complaintForm").reset();toast("Complaint sent to the market team.");loadFarmerFeedback();}catch(err){$("complaintErr").textContent=err.message;}};
function loadProfile(){if(!me)return;$("profileName").value=me.name||"";$("profileFarm").value=me.farm_name||"";$("profileArea").value=me.area||"";$("profileYears").value=me.years_farming||0;$("profileStory").value=me.story||"";$("profileAddress").value=me.address||"";$("profilePin").value=me.pincode||"";$("profileContact").textContent=`${me.phone||""}${me.email?" · "+me.email:""}`;$("profilePhoto").src=me.photo?API_BASE+"/"+me.photo:"/harit.svg";$("profilePhotoPreview").classList.add("hidden");profilePhotoData="";$("profileFarmBlock").classList.toggle("hidden",me.role!=="farmer");$("profileFarmBlock").style.display=me.role==="farmer"?"block":"none";}
$("profileForm").onsubmit=async e=>{e.preventDefault();$("profileErr").textContent="";const body={name:$("profileName").value.trim(),address:$("profileAddress").value.trim(),pincode:$("profilePin").value.trim()};if(profilePhotoData)body.photo_data=profilePhotoData;if(me?.role==="farmer"){body.farm_name=$("profileFarm").value.trim();body.area=$("profileArea").value.trim();body.story=$("profileStory").value.trim();body.years_farming=Number($("profileYears").value)||0;}try{const r=await api("/me",{method:"PATCH",body});me=r.user;profilePhotoData="";$("profilePhotoPreview").classList.add("hidden");$("profilePhoto").src=me.photo?API_BASE+"/"+me.photo:"/harit.svg";$("whoami").textContent=(me.role==="farmer"?"🧑‍🌾 ":"🛒 ")+me.name;toast("Your details are saved.");}catch(err){$("profileErr").textContent=err.message;}};
function renderFarmerOrders(){
  const active = document.activeElement, focusId = active && active.id && active.id.startsWith("otp-") ? active.id : null;
  $("fOrders").innerHTML = orders.length ? orders.map(o => {
    let act = "";
    if (o.status === "placed") act = `<button class="btn small" data-act="accept" data-id="${o.id}">Accept order</button>`;
    if (o.status === "accepted") act = `<button class="btn small" data-act="dispatch" data-id="${o.id}">Out for delivery</button>`;
    let extra = "";
    if (o.status === "out_for_delivery"){
      const left = o.otp_attempts_left;
      extra = `<div class="otpbox"><div>Ask the customer for the OTP when you hand over the order.</div>
        <div class="actions" style="justify-content:center"><input class="otpin" id="otp-${o.id}" inputmode="numeric" maxlength="6" placeholder="------" autocomplete="off" value="${esc(otpDraft[o.id] || "")}">
        <button class="btn small" data-act="complete" data-id="${o.id}" ${left === 0 ? "disabled" : ""}>Complete delivery</button></div>
        <div class="muted">${left === 0 ? "No tries left. The customer must request a new OTP." : left + " tries left"}</div></div>`;
    }
    if (o.status === "delivered") extra = `<div class="muted" style="margin-top:6px">✓ Deal closed ${when(o.delivered_at)}.</div>`;
    const can = ["placed","accepted","out_for_delivery"].includes(o.status);
    return `<div class="order">${orderHead(o, `🛒 ${esc(o.customer.name)} · ☎ ${esc(o.customer.phone)}<br>📍 ${esc(o.address)}, ${esc(o.pincode)}${o.note ? `<br>📝 ${esc(o.note)}` : ""}`)}${extra}
      <div class="actions">${act}<button class="btn ghost small" data-act="bill" data-id="${o.id}">View bill</button>${can ? `<button class="btn danger small" data-act="cancel" data-id="${o.id}">Cancel</button>` : ""}</div></div>`;
  }).join("") : '<div class="panel muted">No orders yet. They appear here as soon as a customer orders.</div>';
  if (focusId && $(focusId)) { const el = $(focusId); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
}
$("fOrders").addEventListener("input", e => { if (e.target.id && e.target.id.startsWith("otp-")){ e.target.value = e.target.value.replace(/\D/g, ""); otpDraft[+e.target.id.slice(4)] = e.target.value; } });
async function orderAction(e){
  const b = e.target.closest("button[data-act]"); if (!b) return;
  const id = +b.dataset.id, act = b.dataset.act, o = orders.find(x => x.id === id);
  if (act === "bill"){ if (o) showBills([o], false); return; }
  if (act === "cancel" && !confirm("Cancel this order?")) return;
  const body = act === "complete" ? {otp: ($("otp-" + id) || {}).value || ""} : undefined;
  const path = {accept:"accept", dispatch:"dispatch", complete:"complete", cancel:"cancel", newotp:"new-otp"}[act];
  b.disabled = true;
  try {
    await api(`/orders/${id}/${path}`, {method: "POST", body});
    if (act === "complete"){ delete otpDraft[id]; toast("Deal closed. Final bill is ready."); }
    if (act === "dispatch") toast("The customer can now see the OTP.");
    await loadOrders(); if (me.role === "customer") loadProducts(); else loadMyProducts();
  } catch(err){ toast(err.message); b.disabled = false; loadOrders(); }
}
$("cOrders").addEventListener("click", orderAction); $("fOrders").addEventListener("click", orderAction);

// ---------------------------------------------------------------- bill
function billHTML(o){
  const stamp = o.status === "delivered" ? "delivered" : o.status === "cancelled" ? "cancelled" : "open";
  const stampText = o.status === "delivered" ? "DELIVERED" : o.status === "cancelled" ? "CANCELLED" : "PAY ON DELIVERY";
  return `<div class="bill"><span class="stamp ${stamp}">${stampText}</span>
    <h2>Harit</h2><div class="muted">Bill / Receipt · ${esc(o.bill_no)} · ${when(o.created_at)}</div>
    <div class="cols" style="margin-top:12px">
      <div><strong>Sold by</strong><br>${esc(o.farmer.name)}${o.farmer.area ? "<br>" + esc(o.farmer.area) : ""}<br>☎ ${esc(o.farmer.phone)}</div>
      <div><strong>Billed to</strong><br>${esc(o.customer.name)}<br>☎ ${esc(o.customer.phone)}<br>${esc(o.address)}, ${esc(o.pincode)}</div>
    </div>
    <table><thead><tr><th>Item</th><th class="n">Rate</th><th class="n">Qty</th><th class="n">Amount</th></tr></thead><tbody>
      ${o.items.map(i => `<tr><td>${esc(i.name)}</td><td class="n">${money(i.price)} / ${esc(i.unit)}</td><td class="n">${i.qty} ${esc(i.unit)}</td><td class="n">${money(i.line_total)}</td></tr>`).join("")}
      <tr class="tot"><td colspan="3">Total to pay</td><td class="n">${money(o.total)}</td></tr></tbody></table>
    <div class="muted">${o.status === "delivered" ? `Delivered on ${when(o.delivered_at)}. The deal was closed with the customer's OTP.` : o.status === "cancelled" ? "This order was cancelled." : "Pay the farmer directly when you receive your order (cash or UPI). The deal closes when the farmer enters your delivery OTP."}</div>
  </div>`;
}
function showBills(list, justPlaced){
  const grand = list.reduce((s, o) => s + o.total, 0);
  $("billModal").innerHTML = (justPlaced ? `<div class="bill noprint" style="background:#e8f5e9"><strong>✓ Order placed.</strong> Here ${list.length > 1 ? "are your bills, one per farmer" : "is your bill"}. ${list.length > 1 ? `Total across farmers: <strong>${money(grand)}</strong>.` : ""} The farmer will accept it, and you will get a delivery OTP when it is on its way.</div>` : "")
    + list.map(billHTML).join("")
    + `<div class="bill noprint" style="text-align:center"><button class="btn" id="printBill">🖨 Print</button> <button class="btn ghost" id="closeBill">Close</button></div>`;
  $("billModal").classList.remove("hidden");
  $("printBill").onclick = () => window.print(); $("closeBill").onclick = () => $("billModal").classList.add("hidden");
}
$("billModal").addEventListener("click", e => { if (e.target === $("billModal")) $("billModal").classList.add("hidden"); });
document.addEventListener("keydown", e => { if (e.key === "Escape") $("billModal").classList.add("hidden"); });

// ---------------------------------------------------------------- farmer: products
let newImg = "";
function readImage(file){
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith("image/")){ reject(new Error("Please choose an image file.")); return; }
    const rd = new FileReader();
    rd.onerror = () => reject(new Error("Could not read the file."));
    rd.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("This image format is not supported."));
      img.onload = () => {
        const s = Math.min(1, 800 / Math.max(img.width, img.height)), c = document.createElement("canvas");
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", 0.82));
      };
      img.src = rd.result;
    };
    rd.readAsDataURL(file);
  });
}
$("pImg").onchange = async e => {
  const f = e.target.files[0];
  if (!f){ newImg = ""; $("pPrev").classList.add("hidden"); return; }
  try { newImg = await readImage(f); $("pPrev").src = newImg; $("pPrev").classList.remove("hidden"); }
  catch(err){ $("pErr").textContent = err.message; e.target.value = ""; newImg = ""; }
};
$("addForm").onsubmit = async e => {
  e.preventDefault(); $("pErr").textContent = ""; $("addBtn").disabled = true;
  const body = {name: $("pName").value.trim(), category: $("pCat").value, price: parseFloat($("pPrice").value), unit: $("pUnit").value.trim(),
                qty: parseFloat($("pQty").value), organic: $("pOrg").checked, description: $("pDesc").value.trim()};
  if (isNaN(body.price)) { $("pErr").textContent = "Enter your price."; $("addBtn").disabled = false; return; }
  if (isNaN(body.qty)) { $("pErr").textContent = "Enter the quantity available."; $("addBtn").disabled = false; return; }
  if (newImg) body.image_data = newImg;
  try {
    await api("/products", {method: "POST", body});
    $("addForm").reset(); $("pUnit").value = "kg"; newImg = ""; $("pPrev").classList.add("hidden"); schedulePriceRef();
    toast("Product added. Customers can see it now."); loadMyProducts();
  } catch(err){ $("pErr").textContent = err.message; }
  $("addBtn").disabled = false;
};
async function loadMyProducts(){
  if (!me || me.role !== "farmer") return;
  try { myProducts = (await api("/my/products")).products; renderMyProducts(); } catch(e){}
}
function renderMyProducts(){
  const act = document.activeElement, focus = act && act.dataset && act.dataset.field ? {id: act.dataset.id, field: act.dataset.field} : null;
  $("myList").innerHTML = myProducts.length ? myProducts.map(p => {
    const d = editDraft[p.id] || {}, price = d.price != null ? d.price : p.price, qty = d.qty != null ? d.qty : p.qty;
    return `<div class="mp">
      ${p.image ? `<img src="${esc(API_BASE + "/" + p.image)}" alt="">` : `<div class="noimg">${EMOJI[p.category] || "🧺"}</div>`}
      <div><strong>${esc(p.name)}</strong> <span class="muted">· ${esc(p.category)} · per ${esc(p.unit)}</span>
        ${p.qty <= 0 ? '<span class="tag amber">Sold out</span>' : ""}${!p.active ? '<span class="tag amber">Hidden</span>' : ""}${p.organic ? '<span class="tag">Organic</span>' : ""}
        <div class="ctl">
          <label style="margin:0">₹ <input type="number" min="0.5" step="0.5" value="${esc(price)}" data-id="${p.id}" data-field="price"></label>
          <label style="margin:0">Qty <input type="number" min="0" step="0.5" value="${esc(qty)}" data-id="${p.id}" data-field="qty"></label>
          <button class="btn small" data-act="save" data-id="${p.id}">Save</button>
          <button class="btn ghost small" data-act="photo" data-id="${p.id}">${p.image ? "Change photo" : "Add photo"}</button>
          ${p.image ? `<button class="btn ghost small" data-act="rmphoto" data-id="${p.id}">Remove photo</button>` : ""}
          <button class="btn ghost small" data-act="toggle" data-id="${p.id}">${p.active ? "Hide" : "Show"}</button>
          <button class="btn danger small" data-act="del" data-id="${p.id}">Delete</button>
        </div></div></div>`;
  }).join("") : '<div class="muted">You have not listed anything yet. Add your first product above.</div>';
  if (focus){ const el = document.querySelector(`#myList input[data-id="${focus.id}"][data-field="${focus.field}"]`); if (el){ el.focus(); } }
}
$("myList").addEventListener("input", e => {
  const t = e.target; if (!t.dataset.field) return;
  (editDraft[t.dataset.id] = editDraft[t.dataset.id] || {})[t.dataset.field] = t.value;
});
$("myList").addEventListener("click", async e => {
  const b = e.target.closest("button[data-act]"); if (!b) return;
  const id = +b.dataset.id, p = myProducts.find(x => x.id === id); if (!p) return;
  const patch = async body => { try { await api("/products/" + id, {method: "PATCH", body}); delete editDraft[id]; await loadMyProducts(); toast("Saved."); } catch(err){ toast(err.message); } };
  if (b.dataset.act === "save"){
    const d = editDraft[id] || {};
    const price = parseFloat(d.price != null ? d.price : p.price), qty = parseFloat(d.qty != null ? d.qty : p.qty);
    if (isNaN(price) || isNaN(qty)){ toast("Enter a valid price and quantity."); return; }
    patch({price, qty});
  } else if (b.dataset.act === "toggle") patch({active: !p.active});
  else if (b.dataset.act === "rmphoto") patch({remove_image: true});
  else if (b.dataset.act === "photo"){
    const inp = document.createElement("input"); inp.type = "file"; inp.accept = "image/*";
    inp.onchange = async () => { try { patch({image_data: await readImage(inp.files[0])}); } catch(err){ toast(err.message); } };
    inp.click();
  } else if (b.dataset.act === "del"){
    if (!confirm(`Delete ${p.name}? Orders already placed keep their bill.`)) return;
    try { await api("/products/" + id, {method: "DELETE"}); delete editDraft[id]; await loadMyProducts(); } catch(err){ toast(err.message); }
  }
});

// ---------------------------------------------------------------- farmer: price reference (RAG)
const schedulePriceRef = debounce(() => priceRef(false), 400);
const scheduleAiRef = debounce(() => priceRef(true), 1500);
["pName","pUnit","pPrice"].forEach(id => $(id).addEventListener("input", () => { schedulePriceRef(); scheduleAiRef(); }));
let refSeq = 0;
async function priceRef(ai){
  if (!me || me.role !== "farmer") return;
  const name = $("pName").value.trim(), unit = $("pUnit").value.trim() || "kg", price = parseFloat($("pPrice").value);
  const box = $("priceRef");
  if (name.length < 2){ box.innerHTML = '<span class="muted">Type a product name to see the lowest and highest price for similar products.</span>'; return; }
  const seq = ++refSeq;
  const q = new URLSearchParams({name, unit}); if (!isNaN(price) && price > 0) q.set("price", price); if (ai) q.set("ai", "true");
  try {
    const r = await api("/price-reference?" + q.toString());
    if (seq !== refSeq) return;   // a newer request has been made since
    box.innerHTML = renderRef(r, price);
  } catch(e){ if (!ai) box.innerHTML = `<span class="muted">${esc(e.message)}</span>`; }
}
function renderRef(r, price){
  const h = r.headline, u = esc(r.unit);
  let top;
  if (h.basis === "none") top = '<strong>No similar products found yet.</strong>';
  else {
    const basis = h.basis === "market" ? `from ${r.market.count} similar listing${r.market.count === 1 ? "" : "s"} by other farmers` : "indicative reference range";
    top = `<div class="rng"><span>Lowest ${money(h.min)}</span><span>Highest ${money(h.max)}</span></div>
      ${(!isNaN(price) && h.max > h.min) ? `<div class="bar ${r.position === "within" ? "" : "out"}"><i style="left:calc(${Math.max(0, Math.min(100, (price - h.min) / (h.max - h.min) * 100))}% - 2px)"></i></div>` : '<div style="height:10px"></div>'}
      <div class="muted">per ${u} · ${basis}${r.market.count ? ` · middle price ${money(r.market.median)}` : ""}</div>`;
  }
  const pos = r.position ? `<div style="margin-top:6px"><span class="tag ${r.position === "within" ? "" : "amber"}">Your price is ${r.position === "within" ? "within the range" : r.position + " the range"}</span></div>` : "";
  const ref = (r.reference && h.basis === "market") ? `<div class="muted">Indicative reference: ${money(r.reference.min)} – ${money(r.reference.max)} per ${u} (rough guide, not live market data)</div>` : (h.basis === "reference" ? '<div class="muted">No other farmer has listed this yet, so this is a rough guide, not live market data.</div>' : "");
  const sim = r.similar.length ? `<details style="margin-top:6px"><summary class="muted">Similar listings</summary>${r.similar.map(s => `<div class="muted">${esc(s.name)} · ${esc(s.area || "")} · ${money(s.price)} per ${u}</div>`).join("")}</details>` : "";
  return `${top}${pos}${ref}<div style="margin-top:6px">${esc(r.advice)}${r.mode === "llm" ? ' <span class="muted">(AI explanation)</span>' : ""}</div>${sim}`;
}

// ---------------------------------------------------------------- live updates
function dot(on){ $("liveDot").classList.toggle("on", on); }
function startLive(){
  if (es) es.close();
  es = new EventSource(API_BASE + "/events");
  es.onopen = () => dot(true); es.onerror = () => dot(false);
  es.onmessage = ev => {
    let v; try { v = JSON.parse(ev.data); } catch(e){ return; }
    const prev = lastV; lastV = v;
    if (!prev) return;
    if (v.products !== prev.products){
      if (!me || me.role === "customer") loadProducts(); else { loadMyProducts(); schedulePriceRef(); }
    }
    if (v.orders !== prev.orders){ reloadOrders(); loadAbout(); }
  };
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (!me) loadProducts();
  else { me.role === "customer" ? loadProducts() : loadMyProducts(); loadOrders(); }
});

// ---------------------------------------------------------------- chat assistant
const chatLog = $("chatLog");
function addMsg(text, cls){ const d = document.createElement("div"); d.className = "msg " + cls; d.textContent = text; chatLog.appendChild(d); chatLog.scrollTop = chatLog.scrollHeight; return d; }
$("chatBtn").onclick = () => { $("chatBox").classList.toggle("open"); if (!chatLog.children.length) addMsg("Hi! Ask me about products, prices, nearby farms, orders or delivery.", "bot"); $("chatInput").focus(); };
$("chatClose").onclick = () => $("chatBox").classList.remove("open");
$("chatForm").onsubmit = async e => {
  e.preventDefault();
  const text = $("chatInput").value.trim(); if (!text) return;
  addMsg(text, "user"); $("chatInput").value = ""; $("chatSend").disabled = true;
  const wait = addMsg("Thinking...", "bot");
  const loc = gps || lastOrigin;
  try {
    const r = await api("/chat", {method: "POST", body: {question: text, lat: loc ? loc.lat : null, lng: loc ? loc.lng : null}});
    wait.textContent = r.answer;   // textContent: replies can never inject HTML
  } catch(err){ wait.className = "msg bad"; wait.textContent = err.message; }
  $("chatSend").disabled = false;
};

boot().finally(()=>{const loader=$("appLoader");if(loader){loader.classList.add("done");setTimeout(()=>loader.remove(),350);}});

document.addEventListener("click",e=>{const a=e.target.closest("a[href]");if(!a)return;try{const u=new URL(a.href,location.href);if(u.origin!==location.origin){a.target="_blank";a.rel="noopener noreferrer";}}catch(_){}});
