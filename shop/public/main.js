const $=s=>document.querySelector(s);
const published=document.documentElement.hasAttribute('data-pages');
const dialog=$('dialog'), content=$('#content');
let state,filter='all',busy=false,timer;
const time=t=>new Date(t).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const node=(tag,text,cls='')=>Object.assign(document.createElement(tag),{textContent:text,className:cls});
function button(label,action,cls='outline') {
  const b=node('button',label,cls);
  b.onclick=action;
  return b;
}
function link(label,url,cls='dark button') {
  return Object.assign(node('a',label,cls),{href:url,target:'_blank',rel:'noopener noreferrer'});
}
function show(title,...parts) {
  $("#mark").hidden=true;
  dialog.scrollTop=0;
  $('#heading').textContent=title;
  content.replaceChildren(...parts);
  if(!dialog.open)dialog.showModal();
}
$('#close').onclick=()=>dialog.close();
dialog.onclick=e=>{if(e.target===dialog)dialog.close()};
const LIVE_CATALOG_URL='https://vsemkod-deals.vsemkod-bot.workers.dev/api/catalog';
const LIVE_BOT_URL='https://t.me/vsemkod_bot';
const FALLBACK_LIVE_STORE={
  freeWeeklyTokens:1_000_000,
  groups:{
    sub:[
      {sku:'gpt-plus-cdk',group:'sub',title:'ChatGPT Plus · CDK на свой аккаунт (30д)',shortTitle:'ChatGPT Plus CDK · 30д',priceRub:1790,warranty:'гарантия 30д',note:'Официальная активация Plus на ваш личный аккаунт, гарантия подписки 30 дней.',available:false,stock:0},
      {sku:'gpt-plus-30d',group:'sub',title:'ChatGPT Plus · Готовый аккаунт 30 дней',shortTitle:'ChatGPT Plus 30д · гар.',priceRub:1490,warranty:'гарантия 30д',note:'Готовый личный аккаунт с гарантией на 30 дней и 2FA-кодом в 1 клик.',available:false,stock:0},
      {sku:'gemini-pro-3m',group:'sub',title:'Google AI Pro (Gemini) · 1 мес (гарантия 25д)',shortTitle:'Google AI Pro · 1м (25д)',priceRub:1490,warranty:'гарантия 25д',note:'Готовый активированный аккаунт Google AI Pro (Gemini + 2 ТБ), гарантия 25 дней.',available:false,stock:0},
      {sku:'claude-pro-cdk',group:'sub',title:'Claude Pro · 1 мес (с KYC, Казахстан)',shortTitle:'Claude Pro · 1м (KYC)',priceRub:3690,warranty:'с KYC · гарантия входа',note:'Готовый аккаунт Claude Pro с пройденным KYC и почтой в комплекте.',available:false,stock:0},
      {sku:'gemini-pro-promo',group:'sub',title:'Google AI Pro · от 3 мес (эконом, гар. 7д)',shortTitle:'Google AI Pro · от 3м (7д)',priceRub:1090,warranty:'гарантия 7д',note:'Дешёвый готовый промо-аккаунт Google AI Pro от 3 мес с 2FA, гарантия 7 дней.',available:false,stock:0},
      {sku:'gpt-plus-nw',group:'sub',title:'ChatGPT Plus (NW · эконом без гарантии)',shortTitle:'ChatGPT Plus NW',priceRub:129,warranty:'без гарантии · 1ч вход',note:'Дешёвый аккаунт с 2FA (проверка входа 1 час).',available:false,stock:0}
    ],
    api:[
      {sku:'claude-sonnet-10m',group:'api',apiFamily:'claude',model:'claude-sonnet-5.5',title:'Claude Sonnet 5.5 (API) · ~10 млн токенов',shortTitle:'Claude Sonnet 5.5 · 10M',priceRub:190,note:'API-доступ к Claude Sonnet 5.5 без VPN и банов (Cursor / Cline / OpenCode / код).',available:true,unlimited:true},
      {sku:'claude-sonnet-30m',group:'api',apiFamily:'claude',model:'claude-sonnet-5.5',title:'Claude Sonnet 5.5 (API) · ~30 млн токенов',shortTitle:'Claude Sonnet 5.5 · 30M',priceRub:490,note:'Большой API-пакет Claude Sonnet 5.5 без VPN.',available:true,unlimited:true},
      {sku:'deepseek-100m',group:'api',apiFamily:'deepseek',model:'deepseek-v4.1-flash-1214',title:'DeepSeek V4.1 (1214) · 100 млн токенов',shortTitle:'DeepSeek 1214 · 100M',priceRub:169,note:'Быстрый DeepSeek 1214 для кода. Не сгорают, работают без VPN.',available:true,unlimited:true},
      {sku:'deepseek-300m',group:'api',apiFamily:'deepseek',model:'deepseek-v4.1-flash-1214',title:'DeepSeek V4.1 (1214) · 300 млн токенов',shortTitle:'DeepSeek 1214 · 300M',priceRub:469,note:'Выгодный пакет DeepSeek 1214 для плотного вайб-кодинга без VPN.',available:true,unlimited:true},
      {sku:'deepseek-1214-unc-10m',group:'api',apiFamily:'deepseek',model:'deepseek-v4.1-flash-1214-uncensored',title:'DeepSeek 1214 Бесцензурный · ~10 млн токенов',shortTitle:'DeepSeek 1214 Unc · 10M',priceRub:449,note:'Свежий DeepSeek 1214 Uncensored по API без VPN.',available:true,unlimited:true},
      {sku:'qwen4-unc-10m',group:'api',apiFamily:'qwen',model:'qwen4-35b-uncensored',title:'Qwen 4 35B Бесцензурный · ~10 млн токенов',shortTitle:'Qwen 4 35B Unc · 10M',priceRub:190,note:'Быстрый бесцензурный Qwen 4 35B по API без VPN.',available:true,unlimited:true},
      {sku:'qwen4-unc-30m',group:'api',apiFamily:'qwen',model:'qwen4-35b-uncensored',title:'Qwen 4 35B Бесцензурный · ~30 млн токенов',shortTitle:'Qwen 4 35B Unc · 30M',priceRub:529,note:'Большой API-пакет Qwen 4 35B Бесцензурный без VPN.',available:true,unlimited:true},
      {sku:'deepseek-1017-100m',group:'api',apiFamily:'deepseek',model:'deepseek-v4.1-flash-1017-abliterated',title:'DeepSeek 1017 Бесцензурный · 100 млн токенов',shortTitle:'DeepSeek 1017 Unc · 100M',priceRub:169,note:'Самый дешёвый бесцензурный DeepSeek (abliterated). Без VPN.',available:true,unlimited:true}
    ],
    proxy:[
      {sku:'proxy-isp-eu',group:'proxy',title:'Личный ISP-прокси (Европа NL/DE) · 30 дней',shortTitle:'ISP-прокси Европа · 30д',priceRub:490,warranty:'30д · 1 IP = 1 юзер',note:'Чистый статический ISP-прокси с безлимитным трафиком для vsemkod-cage без VPN и банов.',available:true,unlimited:true},
      {sku:'proxy-isp-us',group:'proxy',title:'Личный ISP-прокси (США) · 30 дней',shortTitle:'ISP-прокси США · 30д',priceRub:540,warranty:'30д · 1 IP = 1 юзер',note:'Чистый статический ISP-прокси США с безлимитным трафиком для vsemkod-cage без VPN и банов.',available:true,unlimited:true}
    ],
    sms:[
      {sku:'sms-openai',group:'sms',title:'SMS для ChatGPT / Codex',shortTitle:'SMS ChatGPT / Codex',priceRub:129,note:'Одноразовый зарубежный номер на 15 мин. Бесплатная замена до 3 раз.',available:true,unlimited:true},
      {sku:'sms-claude',group:'sms',title:'SMS для Claude / Anthropic',shortTitle:'SMS Claude',priceRub:149,note:'Одноразовый зарубежный номер на 15 мин. Бесплатная замена до 3 раз.',available:true,unlimited:true}
    ]
  }
};
function logoForSku(sku,apiFamily){
  if(/claude/i.test(sku)||apiFamily==='claude')return 'claude';
  if(/gemini|google/i.test(sku))return 'gemini';
  if(/deepseek/i.test(sku)||apiFamily==='deepseek')return 'deepseek';
  if(/qwen/i.test(sku)||apiFamily==='qwen')return 'qwen';
  if(/gpt|openai/i.test(sku))return 'openai';
  return 'model';
}
function mapLiveStoreToShowcase(live){
  const data=live?.groups?live:FALLBACK_LIVE_STORE;
  const items=[];
  items.push({
    slug:'deepseek-free-1m',sku:'deepseek-free-1m',group:'api',logo:'deepseek',
    title:'1 млн DeepSeek 1214 бесплатно',plan:'каждую неделю',price:0,freeBonus:true,
    liveStore:true,available:true,unlimited:true,
    description:'Сразу за подписку на @leonovlabs · чат в Telegram + API',
    guide:'Подпишись на @leonovlabs и открой @vsemkod_bot — сразу получишь 1 000 000 токенов DeepSeek 1214 каждую неделю без скачивания программ. Можно общаться прямо в Telegram или забрать API-ключ для Cursor / Cline / OpenCode / Claude Code.',
    botUrl:LIVE_BOT_URL+'?start=bonus'
  });
  for(const grp of ['sub','api','proxy','sms']){
    for(const item of (data.groups?.[grp]||[])){
      const badge=item.unlimited?'автовыдача':(item.stock>0?item.stock+' шт.':'предзаказ');
      items.push({
        slug:item.sku,sku:item.sku,group:grp,logo:logoForSku(item.sku,item.apiFamily),
        title:item.shortTitle||item.title,fullTitle:item.title,
        plan:item.warranty||(grp==='api'?'API без VPN':'15 мин · авто'),
        price:Number(item.priceRub)||0,liveStore:true,
        available:Boolean(item.available),stock:item.stock,unlimited:Boolean(item.unlimited),
        stockLabel:badge,warranty:item.warranty||null,model:item.model||null,
        description:[item.warranty||null,badge,item.note].filter(Boolean).join(' · '),
        guide:item.note,
        botUrl:LIVE_BOT_URL+'?start=shop'
      });
    }
  }
  return items;
}
async function api(path,data) {
  if(published){
    if(data||!['state','deals','deals?refresh=1'].includes(path))throw Error('Недоступно в публичной версии.');
    const [response,liveStore]=await Promise.all([
      fetch('/public-state.json',{cache:'no-store',credentials:'omit'}),
      path==='state'
        ? fetch(LIVE_CATALOG_URL,{credentials:'omit',signal:AbortSignal.timeout(3000)}).then(r=>r.ok?r.json():null).catch(()=>null)
        : Promise.resolve(null)
    ]);
    if(!response.ok)throw Error('Не удалось загрузить каталог.');
    const snapshot=await response.json();
    const now=Date.now(),day=new Date(now+10800000).toISOString().slice(0,10);
    const catalog=snapshot.catalog;
    if(now-Date.parse(catalog.checkedAt)>=15*60000){
      try{
        const backup=await fetch('https://vsemkod-deals.vsemkod-bot.workers.dev/deals.json',
          {credentials:'omit',signal:AbortSignal.timeout(2500),redirect:'error'});
        const live=backup.ok?await backup.json():null;
        if(live?.deals?.items?.length&&Date.parse(live.checkedAt)>Date.parse(catalog.checkedAt)){
          catalog.checkedAt=live.checkedAt;
          catalog.deals=live.deals;
        }
      }catch{} // Keep the Pages snapshot if the backup is unreachable.
    }
    const older=now-Date.parse(catalog.checkedAt)>3600000;
    const active=d=>(!d.until||day<=d.until)&&(!d.from||day>=d.from)&&(!d.expiresAt||Date.parse(d.expiresAt)>now);
    if(now-Date.parse(catalog.generatedAt)>86400000)catalog.stale=true;
    catalog.deals.items=catalog.deals.items.filter(active);
    catalog.offers=catalog.offers.filter(o=>(o.paths=o.paths.filter(active)).length);
    if(older){
      catalog.stale=true;
      for(const d of catalog.deals.items)d.stale=true;
    }
    if(path==='state'){
      return {...snapshot,showcase:mapLiveStoreToShowcase(liveStore),orders:[]};
    }
    return catalog;
  }
  const r=await fetch('/api/'+path,data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)} : {});
  const result=await r.json();
  if(!r.ok)throw new Error(result.error);
  return result;
}
function warn(message) {
  $('#alert').hidden=!message;
  $('#alert').textContent=message;
}
async function action(task) {
  if (busy) return;
  busy=true;
  warn('');
  const b=document.activeElement;
  if (b?.tagName==='BUTTON') b.disabled=true;
  try{await task()}catch(e){
    dialog.close();
    warn(e.message==='Failed to fetch'?'Нет связи с локальным сервером. Запусти его и обнови страницу.':e.message);
    window.scrollTo(0,0);
  }finally{busy=false;if(b?.tagName==='BUTTON')b.disabled=false}
}
const money=price=>price.toLocaleString('ru-RU')+' ₽';
const nodeIcon=name=>{
  const s=document.createElementNS('http://www.w3.org/2000/svg','svg');
  s.classList.add('ic');s.setAttribute('aria-hidden','true');
  const ref=document.createElementNS(s.namespaceURI,'use');
  ref.setAttribute('href','/assets/ui.svg#'+name);
  s.append(ref);return s;
};
function logo(key) {
  const box=node('span','','logo '+key);
  if(key==='model'){box.append(nodeIcon('box'));return box}
  box.append(Object.assign(new Image(),{src:'/assets/'+key+'.svg',alt:''}));
  return box;
}
function mark(key) {
  $('#mark').replaceChildren(logo(key));$('#mark').hidden=false;
}
function details(item){
  const direct=item.paths.find(p=>p.anonymous);
  const help=direct
    ? 'Бесплатная модель доступна через '+direct.name+' без ключа API. Подключи OpenAI-совместимый провайдер в Cursor, Cline, OpenCode или забери 1M DeepSeek в @vsemkod_bot.'
    : 'Получи бесплатный ключ у одного из сервисов ниже и вставь в Cursor, Cline, OpenCode, Claude Code или свой скрипт.';
  const start=link('Открыть @vsemkod_bot (1M DeepSeek + раздачи) ↗',LIVE_BOT_URL+'?start=deals','bare');
  show(item.title,node('p',help),start,node('p','Перед отправкой кода проверь лимиты и условия обработки данных у провайдера.','note'));
  mark(item.logo);
  for(const p of item.paths) {
    const source=node('section','','source');
    const title=node('h3',p.name);
    const who=node('span',p.anonymous?'Без входа':'Нужен ключ','hint');
    title.append(who);
    const address=node('code',p.model);
    const copy=button('',async()=>{
      try{
        await navigator.clipboard.writeText(p.model);
        copy.replaceChildren(nodeIcon('check'));copy.title='Скопировано';
        setTimeout(()=>{copy.replaceChildren(nodeIcon('copy'));copy.title='Скопировать имя'},1800);
      } catch{
        const r=document.createRange();r.selectNodeContents(address.firstChild);
        const selection=window.getSelection();selection.removeAllRanges();selection.addRange(r);
      }
    },'copy');
    copy.title='Скопировать имя';copy.setAttribute('aria-label','Скопировать имя модели');
    copy.append(nodeIcon('copy'));address.append(copy);
    const go=link('Открыть '+p.name,p.url,'bare');go.append(nodeIcon('arrow-up-right'));
    source.append(title,node('p',p.limit+(p.stale?' Уточни доступность раздачи.':'')),address,go);content.append(source);
  }
}
let anonymous=false, favoritesOnly=false;
const stored='vsemkod-favorites';
let favorites=new Set();
try {favorites=new Set(JSON.parse(localStorage.getItem(stored)||'[]'))}catch{}
function makeCard(item) {
  const free=!!item.paths;
  const id=item.id||item.sku;
  const card=node('article','','card '+item.logo);
  const head=node('div','','card-head');
  const heart=button('',()=>{
    if(favorites.has(id))favorites.delete(id);else favorites.add(id);
    try{localStorage.setItem(stored,JSON.stringify([...favorites]))}catch{}
    heart.setAttribute('aria-pressed',String(favorites.has(id)));
    if(favoritesOnly)renderCatalog(true);
  },'heart');
  heart.append(nodeIcon('heart'));
  heart.setAttribute('aria-pressed',String(favorites.has(id)));
  heart.setAttribute('aria-label','В избранное · '+item.title);
  head.append(logo(item.logo),heart);
  const name=free||!published?item.title:item.title+' ('+item.plan+')';
  const info=node('p',free?(item.paths[0].anonymous?'Без входа':'Нужен ключ')+' · '+item.paths[0].name:
     published?item.description:({sub:'Подписка',api:'Пакет API',sms:'SMS-активация'})[item.group]+' · '+item.plan);
  const isFreeCard=free||Boolean(item.freeBonus);
  const priceText=isFreeCard?'Бесплатно':(item.price>0?money(item.price):'Нет в продаже');
  const price=node('strong',priceText,isFreeCard?'zero':(item.price>0?'':'provider-label'));
  const bottom=node('div','','card-bottom');
  const label=free?'Открыть':item.freeBonus?'Забрать':published?(item.available?'Купить':'Предзаказ'):'Купить';
  const buy=button(label,()=>free?details(item):checkout(item),'choose');
  buy.setAttribute('aria-label',label+' · '+name);
  buy.append(nodeIcon('arrow-up-right'));
  if(!free&&published&&item.stockLabel)head.insertBefore(node('span',item.stockLabel,'tag'),heart);
  else if(!free&&!published)head.insertBefore(node('span','Демо','tag'),heart);
  bottom.append(price,buy);
  const title=node('h3',item.title);
  if(!free&&published&&item.plan&&!item.title.includes(item.plan))title.append(' ',node('span','('+item.plan+')','term'));
  card.append(head,title,info,bottom);
  return card;
}
const SUB_ORDER=['gpt-plus-cdk','gpt-plus-30d','gemini-pro-3m','claude-pro-cdk','gemini-pro-promo','gpt-plus-nw'];
const API_ORDER=['deepseek-free-1m','claude-sonnet-10m','claude-sonnet-30m','deepseek-100m','deepseek-300m','deepseek-1214-unc-10m','qwen4-unc-10m','qwen4-unc-30m','deepseek-1017-100m'];
const PROXY_ORDER=['proxy-isp-eu','proxy-isp-us'];
const SMS_ORDER=['sms-openai','sms-claude'];

function modelQualityScore(item){
  if(item.freeBonus)return 110;
  const t=(String(item.fullTitle||item.title||'')+' '+String(item.model||'')).toLowerCase();
  let score=50;
  if(/\bclaude\b.*opus/.test(t))score=102;
  else if(/\bclaude\b.*(sonnet\s*[456]|pro)/.test(t))score=98;
  else if(/\bgpt[- ]?[65]|chatgpt\s*plus/.test(t))score=96;
  else if(/\bdeepseek[- ]?(v4|r[12]|1214)/.test(t))score=94;
  else if(/\bgemini[- ]?[34]|google ai pro/.test(t))score=91;
  else if(/\bqwen[- ]?(4|3\.5|3[- ]?coder|3[- ]?235)/.test(t))score=88;
  else if(/\bglm[- ]?(5|4\.[6789])/.test(t))score=85;
  else if(/\bkimi[- ]?(k3|k2)/.test(t))score=83;
  else if(/\bminimax/.test(t))score=80;
  else if(/\bgrok[- ]?[34]/.test(t))score=78;
  else if(/\b(devstral|codestral|mistral[- ]?large)/.test(t))score=76;
  else if(/\bnemotron[- ]?ultra/.test(t))score=74;
  else if(/\bdeepseek/.test(t))score=72;
  else if(/\bqwen/.test(t))score=68;

  if(/\b(max|ultra|pro|thinking|reasoning|coder|astra|sol)\b/.test(t))score+=4;
  if(/\b(small|nano|lite|mini|gemma|inkling|ernie|phi[- ]?\d)\b/.test(t))score-=35;
  if(item.paths?.some(p=>p.anonymous))score+=3;
  if(item.paths?.every(p=>p.stale))score-=25;
  if(item.group==='sub'&&/nw|эконом|без гарантии/.test(t))score-=20;
  return score;
}

function sortByOrder(items,order){
  return [...items].sort((a,b)=>{
    const ia=order.indexOf(a.sku||a.slug);
    const ib=order.indexOf(b.sku||b.slug);
    const ra=ia===-1?999:ia,rb=ib===-1?999:ib;
    if(ra!==rb)return ra-rb;
    return modelQualityScore(b)-modelQualityScore(a);
  });
}

function sortedAll(freeOffers,products){
  const rankedFree=[...freeOffers].sort((a,b)=>modelQualityScore(b)-modelQualityScore(a));
  const freeBonus=products.find(p=>p.freeBonus);
  const subs=sortByOrder(products.filter(p=>p.group==='sub'),SUB_ORDER);
  const apis=sortByOrder(products.filter(p=>p.group==='api'&&!p.freeBonus),API_ORDER);
  const proxies=sortByOrder(products.filter(p=>p.group==='proxy'),PROXY_ORDER);
  const sms=sortByOrder(products.filter(p=>p.group==='sms'),SMS_ORDER);
  // Best-first showcase: flagship freebies & top subscriptions/API right in row 1, then descending by quality across all categories.
  const topRow=[freeBonus,rankedFree[0],subs[0],apis[0]].filter(Boolean);
  const rest=[...rankedFree.slice(1),...subs.slice(1),...apis.slice(1),...proxies,...sms];
  return [...new Set([...topRow,...rest])];
}

const categoryHelp={
  all:published?'Отсортировано от лучших моделей к базовым: 1M DeepSeek бесплатно, топовые раздачи, подписки с гарантией, API без VPN и личные ISP-прокси.':'Покупки в демо не требуют денег.',
  free:'От самых сильных моделей к базовым — начни с 1 000 000 DeepSeek бесплатно и топовых открытых моделей.',
  sub:'Подписки от флагманов с гарантией к эконом-вариантам. Оплата СБП и картами РФ в @vsemkod_bot.',
  api:'Сортировка по уровню моделей: 1M DeepSeek бесплатно, Claude Sonnet 5.5, DeepSeek 1214 и бесцензурный Qwen 4 35B без VPN.',
  proxy:'Выделенные статические ISP-прокси (1 IP = 1 человек, безлимит) для «ИИ без бана» (vsemkod-cage) — продление этого же IP в 1 клик.',
  sms:'Одноразовые зарубежные номера на 15 минут для ChatGPT / Codex и Claude. Бесплатная замена до 3 раз.'
};
const compactGrid=matchMedia('(min-width: 861px) and (max-width: 1030px)');
const rowSize=()=>compactGrid.matches?3:4;
let extraRows=0;
function resetCatalog() {
  extraRows=0;
  renderCatalog(true);
}
function pick(group) {
  filter=group;
  anonymous=favoritesOnly=false;
  $('#query').value='';
  resetCatalog();
}
for(const a of document.querySelectorAll('[data-pick]'))a.onclick=()=>pick(a.dataset.pick);
compactGrid.onchange=()=>renderCatalog();
$('#more').onclick=()=>{
  const prev=$('#models').childElementCount;
  extraRows+=2;
  renderCatalog();
  const first=$('#models').children[prev];
  if(first) {
    first.querySelector('.choose').focus({preventScroll:true});
    first.scrollIntoView({block:'nearest'});
  }
};
$('#less').onclick=()=>{
  resetCatalog();
  $('#catalog').scrollIntoView({block:'start'});
  $('[data-filter][aria-pressed="true"]').focus({preventScroll:true});
};
function renderCatalog(animate=false) {
  if(!state)return;
  const freeOffers=state.catalog.offers
    .map(o=>({...o,group:'free',paths:o.paths.filter(p=>filter!=='free'||!anonymous||p.anonymous)}))
    .filter(o=>o.paths.length)
    .sort((a,b)=>modelQualityScore(b)-modelQualityScore(a));
  const freeBonus=state.showcase.find(p=>p.freeBonus);
  let all;
  if(filter==='all')all=sortedAll(freeOffers,state.showcase);
  else if(filter==='free')all=freeBonus&&!anonymous?[freeBonus,...freeOffers]:freeOffers;
  else if(filter==='sub')all=sortByOrder(state.showcase.filter(p=>p.group==='sub'),SUB_ORDER);
  else if(filter==='api')all=sortByOrder(state.showcase.filter(p=>p.group==='api'),API_ORDER);
  else if(filter==='proxy')all=sortByOrder(state.showcase.filter(p=>p.group==='proxy'),PROXY_ORDER);
  else if(filter==='sms')all=sortByOrder(state.showcase.filter(p=>p.group==='sms'),SMS_ORDER);
  else all=[...freeOffers,...state.showcase];
  const q=$('#query').value.trim().toLowerCase();
  const visible=all.filter(o=>(!favoritesOnly||favorites.has(o.id||o.sku))&&
    [o.title,o.fullTitle,o.description,o.plan,o.model,o.group==='api'?'токены api':null,o.group==='sub'?'подписка':null,o.group==='proxy'?'прокси isp vpn':null,o.group==='sms'?'sms смс номер':null,...(o.paths||[]).map(p=>p.name)].join(' ').toLowerCase().includes(q));
  const list=$('#models');
  const preview=filter==='all' && !q && !favoritesOnly;
  const initial=rowSize()*(preview?1:2);
  const limit=initial+extraRows*rowSize();
  const remaining=Math.max(0,visible.length-limit);
  list.classList.toggle('appear',animate);
  list.replaceChildren(...visible.slice(0,limit).map(makeCard));
  $('.catalog-nav').hidden=visible.length<=initial;
  $('#more').hidden=!remaining;
  $('#more span').textContent='Показать ещё '+Math.min(remaining,2*rowSize());
  $('#less').hidden=!extraRows;
  $('#category-hint').textContent=categoryHelp[filter];
  $('#demo-note').hidden=!visible.some(o=>o.demo);
  if(!visible.length){
    const empty=node('div','','empty');
    empty.append(node('h3',favoritesOnly&&!favorites.size?'В избранном пока пусто':'Ничего не найдено'),
      node('p',favoritesOnly&&!favorites.size?'Нажми на сердечко в карточке, чтобы сохранить модель.':'Попробуй другое название или сбрось фильтры.'),
      button('Показать всё',()=>pick('all')));
    list.append(empty);
  }
  $('#stamp').textContent=(visible.length?'Показано '+Math.min(visible.length,limit)+' из '+visible.length+' · ':'')+(state.catalog.stale?'Снимок устарел · ':'Каталог обновлён ')+time(state.catalog.generatedAt);
  $('#free-controls').hidden=filter!=='free';
  $('#quick').setAttribute('aria-pressed',String(anonymous));
  $('#saved').setAttribute('aria-pressed',String(favoritesOnly));
  for(const b of document.querySelectorAll('[data-filter]'))b.setAttribute('aria-pressed',String(b.dataset.filter===filter));
}
for(const b of document.querySelectorAll('[data-filter]'))b.onclick=()=>{
  if(filter===b.dataset.filter)return;
  const current=$('[data-filter][aria-pressed="true"]').getBoundingClientRect();
  const next=b.getBoundingClientRect();
  filter=b.dataset.filter;resetCatalog();
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
    const offset=current.x-next.x+(current.width-next.width)/2;
    b.animate([{transform:'translateX('+offset+'px) scaleX('+current.width/next.width+')'},{transform:'none'}],
      {duration:270,easing:'cubic-bezier(.2,.75,.2,1)',pseudoElement:'::before'});
  }
};
$('#saved').onclick=()=>{favoritesOnly=!favoritesOnly;resetCatalog()};
$('#quick').onclick=()=>{anonymous=!anonymous;resetCatalog()};
$('#query').oninput=()=>{extraRows=0;renderCatalog()};
document.addEventListener('keydown',e=>{
  if(e.key==='/'&&!e.ctrlKey&&!e.metaKey&&!dialog.open&&$('#orders').hidden&&e.target.tagName!=='INPUT'){
    e.preventDefault();$($('#deals').hidden?'#query':'#feed-query').focus();
  }
  if(e.key==='Escape')closeMenu();
});
const statusText={
  creating:'Запрос отправлен. Ждём подтверждения кассы.',
  pending:'Ожидает тестовой оплаты',issued:'Демонстрационный код выдан',
  paid:'Оплата подтверждена, идёт выдача',canceled:'Платёж отменён',
  refunding:'Возврат в обработке',refunded:'Возврат подтверждён, доступ закрыт',
  review:'Касса не подтвердила операцию. Повторное списание заблокировано.'
};
function renderOrders() {
  const history=$('#history');
  history.replaceChildren();
  $('#count').textContent=state.orders.length||'';
  if(!state.orders.length){
    const empty=node('article','','order');
    empty.append(node('h3','Заказов пока нет'),node('p','Подписки и пакеты API можно оформить в тестовом режиме.'));
    const a=node('div','','actions');
    a.append(button('Перейти в каталог',()=>{location.hash='catalog'},'dark'));
    empty.append(a);history.append(empty);
  }
  for(const o of state.orders){
    const article=node('article','','order');
    const head=node('div','','orderline');
    head.append(logo(o.logo),node('h3',o.title),node('b',money(o.price)));
    article.append(head,node('p',(o.mode==='yoo'?'Тестовая ЮKassa':'Локальное демо')+' · '+time(o.created)+' · № '+o.id.slice(0,8)),node('p',statusText[o.status]));
    if(o.code)article.append(node('code',o.code+' · Только для проверки выдачи'));
    const tools=node('div','','actions');
    if(o.status==='pending' && o.url)tools.append(link('Открыть тестовую кассу ↗',o.url));
    if(inProgress(o))tools.append(node('span','Статус обновляется автоматически','note'));
    if(o.status==='issued')tools.append(button('Проверить возврат',()=>show('Вернуть тестовый платёж?',
      node('p','Код из этого заказа станет недоступен. Реальные деньги не используются.'),
      button('Подтвердить возврат',()=>change('refund',o.id),'dark'))));
    if(tools.childElementCount)article.append(tools);
    history.append(article);
  }
}
function change(path,id) {
  return action(async()=>{await api(path,{id});dialog.close();await load()});
}
async function begin(mode,item) {
  return action(async()=>{
    const k='vk_nonce_'+item.sku+'_'+mode;
    const nonce=sessionStorage.getItem(k)||crypto.randomUUID();
    sessionStorage.setItem(k,nonce);
    const order=await api('order',{mode,sku:item.sku,nonce});
    sessionStorage.removeItem(k);
    dialog.close();
    location.hash='orders';
    await load();
    if(order.url&&order.status==='pending')location.assign(order.url);
  });
}
function steps(lines){
  const list=node('ol','','buy-steps');
  for(const line of lines)list.append(node('li',line));
  return list;
}
$('#how-buy').onclick=()=>{
  const choice=(name,type)=>button(name,()=>{
    dialog.close();pick(type);$('#catalog').scrollIntoView({block:'start'});
  },'outline');
  show('Как купить',published?steps([
    'Выбери подписку, пакет API или SMS в каталоге и проверь цену и гарантию.',
    'Перейди в @vsemkod_bot — оплата проходит через ЮKassa (СБП, карты РФ).',
    'После оплаты бот автоматически выдаст доступ, API-ключ, SMS-номер или 2FA-код в 1 клик.'
  ]):node('p','Выбери товар и нажми «Купить». Тестовый код появится в заказах автоматически.'),
  link('Открыть магазин в @vsemkod_bot ↗',LIVE_BOT_URL+'?start=shop'),
  choice('Подписки','sub'),choice('API-ключи','api'),choice('SMS-активации','sms'));
};
function checkout(item) {
  if(published){
    const status=node('div','','orderline');
    const priceLabel=item.freeBonus?'Бесплатно':(item.price>0?money(item.price):'Уточняется');
    status.append(node('span',[item.plan,item.stockLabel].filter(Boolean).join(' · ')),node('strong',priceLabel));
    const parts=[status,node('p',item.guide)];
    if(item.model)parts.push(node('code','Модель API: '+item.model));
    parts.push(
      link(item.freeBonus?'Забрать 1 млн токенов в @vsemkod_bot ↗':(item.available?'Купить в @vsemkod_bot ↗':'Оформить предзаказ в @vsemkod_bot ↗'),item.botUrl||LIVE_BOT_URL+'?start=shop'),
      node('p','Оплата через ЮKassa (СБП и карты РФ). Автовыдача сразу после оплаты, 2FA-код в 1 клик.','note'),
      button('Вернуться в каталог',()=>dialog.close(),'outline')
    );
    show(item.fullTitle||item.title,...parts);
    mark(item.logo);
    return;
  }
  const summary=node('div','','orderline');
  summary.append(node('span',item.description+' · '+item.plan),node('strong',money(item.price)));
  show(item.title,summary,node('p','Деньги не списываются. Тестовый код появится в заказах автоматически. Он не даёт доступа к подписке или API.'),
    button('Проверить выдачу',()=>begin('demo',item),'dark'));
  mark(item.logo);
  if(state.yoo){
    const p=node('p','Для проверки платежа выбери в ЮKassa тестовый кошелёк ЮMoney или ','note');
    p.append(link('тестовую карту','https://yookassa.ru/developers/payment-acceptance/testing-and-going-live/testing',''),'.');
    const buy=button('Тестовая ЮKassa · '+money(item.price),()=>begin('yoo',item));
    buy.append(nodeIcon('external-link'));content.append(buy,p);
  } else content.append(node('p','Тестовая ЮKassa сейчас отключена.'));
}
$('#bot').onclick=()=>{
  if(published||state.bot.cloud){
    show('vsemkod в Telegram',node('p','Раздачи, модели и магазин в одном меню. Уведомления можно включить или выключить одним нажатием.'),
      link('Открыть бота ↗','https://t.me/'+state.bot.handle+'?start=home'));
    return;
  }
  const paired=state.bot.paired;
  show('Telegram · @'+state.bot.handle,node('p',paired?'В боте доступны раздачи и уведомления. Тестовые заказы видны только владельцу.':'Раздачи и уведомления доступны без привязки. Для тестовых заказов привяжи свой аккаунт. Личная ссылка действует пять минут. Не пересылай её.'),
    link('Уведомления о раздачах ↗','https://t.me/'+state.bot.handle+'?start=alerts','bare'),
    button(paired?'Открыть бота ↗':'Привязать мой Telegram ↗',()=>action(async()=>{
      const {link:url}=await api('bot',{});
      if(!url)throw new Error('Бот временно недоступен.');
      show('Открой бота',node('p','Нажми «Старт» в личном чате Telegram. В боте доступны бесплатные модели и демонстрационная выдача.'),link('Перейти в Telegram ↗',url));
    }),'dark'));
};

function downloads(platform,backTo) {
  const release='https://github.com/danielleonov/vsemkod/releases/download/cage-v0.4.0/vsemkod-cage-';
  show(platform?'vsemkod-cage для '+platform:'Установить vsemkod-cage (~6 МБ)',
    node('p','Мини-лаунчер для работы с Claude, Antigravity, ChatGPT и чистым Браузером того же региона без VPN и банов: жёсткий Fail-Closed Kill-Switch, очистка следов Keychain/~/.claude и 4 ярлыка на рабочий стол.'));
  if(!platform||platform==='Windows'){
    const win=link('Windows x64 (.exe · 5.7 МБ)',release+'windows-amd64.exe','download-row');
    win.prepend(nodeIcon('brand-windows'));win.append(nodeIcon('download'));content.append(win);
    content.append(node('p','Если Windows SmartScreen покажет предупреждение — нажми «Подробнее» → «Выполнить в любом случае».','note'));
  }
  if(!platform||platform==='macOS'){
    content.append(node('p','Установка на Mac в 1 команду (обходит Gatekeeper, сама ставит ярлыки на рабочий стол):'));
    const macCmd='curl -fsSL https://vsemkod.ru/cage.sh | bash';
    const cmdBox=node('code',macCmd);
    const copy=button('',async()=>{
      try{
        await navigator.clipboard.writeText(macCmd);
        copy.replaceChildren(nodeIcon('check'));copy.title='Скопировано';
        setTimeout(()=>{copy.replaceChildren(nodeIcon('copy'));copy.title='Скопировать команду'},1800);
      }catch{}
    },'copy');
    copy.title='Скопировать команду';copy.setAttribute('aria-label','Скопировать команду для Mac');
    copy.append(nodeIcon('copy'));cmdBox.append(copy);
    content.append(cmdBox);
    for(const [label,path] of [['macOS · Apple Silicon (M1–M4)','macos-arm64'],['macOS · Intel','macos-amd64']]){
      const a=link(label,release+path,'download-row');
      a.prepend(nodeIcon('brand-apple'));a.append(nodeIcon('download'));content.append(a);
    }
  }
  content.append(link('Взять личный ISP-прокси и 1-клик код в @vsemkod_bot ↗',LIVE_BOT_URL+'?start=shop'));
  if(platform){
    const all=button('Все системы (Windows и macOS)',()=>downloads(),'bare');
    all.prepend(nodeIcon('arrow-left'));content.append(all);
    return;
  }
  content.append(link('Исходный код и релиз на GitHub ↗','https://github.com/danielleonov/vsemkod/releases/tag/cage-v0.4.0','bare'));
  if(backTo) {
    const back=button('К модели '+backTo.title,()=>details(backTo),'bare');
    back.prepend(nodeIcon('arrow-left'));content.append(back);
  }
}
for(const id of ['#download','#install','#all-downloads']){const el=$(id);if(el)el.onclick=()=>downloads();}
for(const b of document.querySelectorAll('[data-system]'))b.onclick=()=>downloads(b.dataset.system);

function setupWalkthrough() {
  const app=$('#app'), demo=$('#demo'), playback=$('#playback'), typed=$('#typed');
  const buttons=[...document.querySelectorAll('.steps button')];
  const frames=[...demo.querySelectorAll('.frame')];
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const task=typed.textContent;
  const duration=[4800,5200,6100,7200];
  let step=0,typing,visible=false,autoplay=!reduced.matches;

  // The progress bar is the clock. Pausing it also freezes the pointer and typing.
  function sync() {
    const playing=visible && !document.hidden && !dialog.open && autoplay &&
      !demo.querySelector('[data-system]:focus-visible');
    app.classList.toggle('playing',playing);
    clearInterval(typing);
    if(playing && step===2 && typed.textContent!==task) {
      typing=setInterval(()=>{
        typed.textContent=task.slice(0,typed.textContent.length+1);
        if(typed.textContent===task)clearInterval(typing);
      },48);
    }
    playback.setAttribute('aria-label',autoplay?'Остановить показ':'Начать показ');
    playback.title=playback.getAttribute('aria-label');
    playback.classList.toggle('paused',!autoplay);
  }
  function select(index) {
    step=index;
    demo.dataset.step=String(index);
    frames.forEach((frame,i)=>frame.hidden=i!==step);
    buttons.forEach((b,i)=>{
      b.setAttribute('aria-pressed',String(i===step));
      b.classList.toggle('done',i<step);
    });
    app.classList.toggle('still',!autoplay);
    typed.textContent=autoplay?'':task;
    app.style.setProperty('--duration',duration[step]+'ms');
    sync();
  }
  buttons.forEach((b,i)=>{
    b.onclick=()=>{
      autoplay=false;select(i);
      const top=demo.getBoundingClientRect().top;
      if(top<$('header').offsetHeight)demo.scrollIntoView({block:'start'});
    };
    b.addEventListener('keydown',e=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
      e.preventDefault();
      const next=e.key==='Home'?0:e.key==='End'?buttons.length-1:
        (i+(e.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;
      buttons[next].focus();
      buttons[next].click();
    });
    b.addEventListener('animationend',e=>{
      if(e.animationName==='timeline' && i===step && autoplay)select((step+1)%buttons.length);
    });
  });
  playback.onclick=()=>{
    autoplay=!autoplay;
    if(app.classList.contains('still'))select(step);
    else sync();
  };
  reduced.onchange=()=>{autoplay=!reduced.matches;select(step)};
  new IntersectionObserver(([entry])=>{
    visible=entry.isIntersecting;sync();
  },{threshold:.35}).observe(demo);
  demo.addEventListener('focusin',sync);
  demo.addEventListener('focusout',()=>requestAnimationFrame(sync));
  new MutationObserver(sync).observe(dialog,{attributes:true,attributeFilter:['open']});
  document.addEventListener('visibilitychange',sync);
  select(reduced.matches?3:0);
}
setupWalkthrough();
let feedFilter='all';
const feedDate=(date,options={day:'numeric',month:'long'})=>
  new Date(date).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',...options});
const endLabel=d=>d.expiresAt?'До '+feedDate(d.expiresAt,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+' МСК':
  d.until?'По '+feedDate(d.until):'';
function presentDeal(d){
  const heading=node('div','','deal-byline');
  heading.append(node('span',d.service),node('span',d.access));
  if(endLabel(d))heading.append(node('span',endLabel(d),'date-end'));
  const go=link(d.indirect?'Открыть анонс':'Открыть '+d.service,d.url);
  go.append(nodeIcon('arrow-up-right'));
  show(d.title,heading,node('p',d.summary),node('p',d.instructions));
  mark(d.logo);
  if(d.model)content.append(node('code',d.model));
  if(d.stale)content.append(node('p','Давно не было подтверждения. Проверь, что у провайдера всё ещё указан бесплатный тариф.','feed-warning'));
  content.append(go);
  const actions=node('div','','deal-links');
  if(d.kind==='app'){
    const model=state.catalog.offers.find(o=>o.id===d.modelId);
    if(model)actions.append(button('Все провайдеры модели',()=>details(model),'bare'));
    actions.append(link('Открыть в @vsemkod_bot ↗',LIVE_BOT_URL+'?start=deals','bare'));
  }else{
    if(d.source!==d.url)actions.append(link(d.kind==='promo'?'Источник акции':'Условия у сервиса',d.source,'bare'));
    if(d.evidence)actions.append(link('Копия анонса',d.evidence,'bare'));
  }
  content.append(actions,node('p','Данные от '+feedDate(d.checked,{day:'numeric',month:'long',year:'numeric'}),'note'));
}
function makeDeal(d){
  const row=button('',()=>presentDeal(d),'deal-row');
  const name=node('span','','deal-name');
  name.append(logo(d.logo),node('strong',d.title));
  const place=node('span','','deal-service');
  place.append(node('span',d.service),node('small',d.kind==='app'?'Бесплатный API':'Акция / сервис'));
  const terms=node('span','','deal-terms');
  terms.append(node('span',d.access),node('small',d.stale?'Уточни доступность':endLabel(d)||
    (d.trial?'Пробный доступ':d.kind==='plan'?'Бесплатный тариф':'Бесплатная квота'),d.stale?'feed-warning':endLabel(d)?'date-end':''));
  const details=node('span','Подробнее','deal-open');
  details.append(nodeIcon('chevron-right'));
  row.append(name,place,terms,details);
  return row;
}
function renderDeals(){
  if(!state||$('#deals').hidden)return;
  const {deals,stale,generatedAt,checkedAt}=state.catalog;
  const query=$('#feed-query').value.trim().toLowerCase();
  const filtered=deals.items.filter(d=>(feedFilter==='all'||(feedFilter==='app'&&d.kind==='app')||
    (feedFilter==='outside'&&d.kind!=='app')||(feedFilter==='quick'&&d.access==='Без входа'))&&
    [d.title,d.service,d.model].join(' ').toLowerCase().includes(query));
  const list=$('#deal-list');
  const focus=list.contains(document.activeElement)?document.activeElement.dataset.offer:null;
  const rows=filtered.map(d=>{
    const row=makeDeal(d);row.dataset.offer=d.id;return row;
  });
  list.replaceChildren(...rows);
  if(focus)rows.find(r=>r.dataset.offer===focus)?.focus({preventScroll:true});
  if(!filtered.length){
    const empty=node('div','','empty');
    empty.append(node('h3','Ничего не найдено'),node('p','Попробуй другое название или покажи все раздачи.'),
      button('Все раздачи',()=>{feedFilter='all';$('#feed-query').value='';renderDeals()}));
    list.append(empty);
  }
  for(const b of document.querySelectorAll('[data-feed]'))b.setAttribute('aria-pressed',String(b.dataset.feed===feedFilter));
  $('#feed-count').textContent='Показано '+filtered.length+' из '+deals.items.length;
  $('#feed-time').textContent=(checkedAt?'Ленту проверили ': 'Данные от ')+feedDate(checkedAt||generatedAt,
    {day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+' МСК';
  const missing=deals.sources?.filter(s=>s.failed).map(s=>s.name)??[];
  const warnings=[stale?'Каталог vsemkod мог устареть.':'',missing.length?'Не удалось проверить '+missing.join(', ')+'.':''].filter(Boolean);
  $('#feed-issue').hidden=!warnings.length;
  $('#feed-issue').textContent=warnings.join(' ');
}
for(const b of document.querySelectorAll('[data-feed]'))b.onclick=()=>{feedFilter=b.dataset.feed;renderDeals()};
$('#feed-query').oninput=renderDeals;
let checkingDeals=false;
async function checkDeals(manual=false){
  if(checkingDeals||!state||document.hidden||dialog.open)return;
  checkingDeals=true;
  const refresh=$('#reload-deals');
  refresh.disabled=true;
  try{
    const next=await api(manual?'deals?refresh=1':'deals');
    state.catalog=next;
    renderDeals();
    if(!$('#home').hidden)renderCatalog();
    if(manual)$('#feed-count').textContent+=' · Обновлено';
  }catch{
    $('#feed-issue').hidden=false;
    $('#feed-issue').textContent='Не удалось проверить раздачи. Показаны предыдущие данные.';
  }finally{checkingDeals=false;refresh.disabled=false}
}
$('#reload-deals').onclick=()=>checkDeals(true);
setInterval(()=>{if(!$('#deals').hidden)void checkDeals()},60_000);

function closeMenu() {
  $('#toggle').setAttribute('aria-expanded','false');
  $('#nav').classList.remove('opened');
}
$('#toggle').onclick=()=>{
  const open=$('#nav').classList.toggle('opened');
  $('#toggle').setAttribute('aria-expanded',String(open));
};
document.addEventListener('click',e=>{
  if(!e.target.closest('#toggle'))closeMenu();
});
function route() {
  if(dialog.open)dialog.close();
  const orders=!published&&location.hash==='#orders';
  const deals=location.hash==='#deals';
  $('#home').hidden=orders||deals;$('#orders').hidden=!orders;$('#deals').hidden=!deals;
  if(deals)renderDeals();
  const deep=/^#(product|model)\/([a-z0-9._-]+)$/i.exec(location.hash);
  const target=deep?$('#catalog'):['#catalog','#app','#guide','#faq'].includes(location.hash)?$(location.hash):null;
  if(state&&deep){
    const model=deep[1]==='model';
    const item=model?state.catalog.offers.find(o=>o.id===deep[2]):state.showcase.find(o=>o.slug===deep[2]);
    if(item){
      pick(model?'free':item.group);
      if(model)details(item);else checkout(item);
    }else show('Предложение недоступно',node('p','Открой магазин и выбери другой вариант.'));
    dialog.addEventListener('close',()=>{
      if(location.hash===deep[0])history.replaceState(null,'','#catalog');
    },{once:true});
  }
  for(const a of document.querySelectorAll('nav a')){
    if(a.hash===location.hash&&a.hash)a.setAttribute('aria-current','location');else a.removeAttribute('aria-current');
  }
  if(target)requestAnimationFrame(()=>target.scrollIntoView({block:'start'}));
  else window.scrollTo(0,0);
}
const inProgress=o=>['creating','pending','paid','refunding'].includes(o.status);
function watchOrders(){
  clearTimeout(timer);
  if(published||location.hash!=='#orders'||!state.orders.some(inProgress))return;
  const current=state;
  timer=setTimeout(async()=>{
    if(document.hidden||location.hash!=='#orders')return;
    try {
      if(busy||dialog.open)return;
      const orders=await api('orders');
      if(state===current && !busy && !dialog.open && location.hash==='#orders' &&
          JSON.stringify(orders)!==JSON.stringify(state.orders)){
        state.orders=orders;
        renderOrders();
      }
    }catch{
      // Only the server advances orders. A disconnected tab retries reads.
    }finally{
      if(state===current)watchOrders();
    }
  },3000);
}
async function load(){
  state=await api('state');
  $('#bot').disabled=!state.bot.handle;
  $('#alerts-link').hidden=!state.bot.handle;
  if(state.bot.handle)$('#alerts-link').href='https://t.me/'+state.bot.handle+'?start=alerts';
  renderCatalog(!$('#models').dataset.ready);$('#models').dataset.ready='true';if(!published)renderOrders();renderDeals();
  watchOrders();
}
window.addEventListener('hashchange',()=>{route();if(!busy)action(load)});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!busy&&!dialog.open)action(load)});
route();action(async()=>{await load();if(['#app','#guide','#faq'].includes(location.hash)||/^#(model|product)\//.test(location.hash))route()});
