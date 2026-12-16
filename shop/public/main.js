const $=s=>document.querySelector(s);
const published=document.documentElement.hasAttribute('data-pages');
const dialog=$('dialog'), content=$('#content');
let state,filter='all',busy=false,timer;
let checkOnReturn=location.hash==='#orders';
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
async function api(path,data) {
  if(published){
    if(data||!['state','deals','deals?refresh=1'].includes(path))throw Error('Недоступно в публичной версии.');
    const response=await fetch('/public-state.json',{cache:'no-store',credentials:'omit'});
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
    return path==='state'?{...snapshot,orders:[]}:catalog;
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
    ? 'В чате vsemkod открой меню моделей → «Бесплатные» и выбери '+item.title+'. Через '+direct.name+' можно начать без ключа.'
    : 'Получи бесплатный ключ у одного из сервисов ниже. В vsemkod открой «Настройки» → «Модели и подключения» и подключи сервис.';
  const start=button('Скачать vsemkod',()=>downloads('',item),'bare');
  start.prepend(nodeIcon('download'));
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
  const activation=item.group==='cdk';
  const info=node('p',free?(item.paths[0].anonymous?'Без входа':'Нужен ключ')+' · '+item.paths[0].name:
     published?item.description:({sub:'Подписка',cdk:'Код активации',api:'Пакет API'})[item.group]+' · '+item.plan);
  const price=node('strong',free?'Бесплатно':published?(activation?'Нет в продаже':'У провайдера'):money(item.price),free?'zero':published?'provider-label':'');
  const bottom=node('div','','card-bottom');
  const label=free?'Открыть':published?(activation?'Активация':'Как купить'):'Купить';
  const buy=button(label,()=>free?details(item):checkout(item),'choose');
  buy.setAttribute('aria-label',label+' · '+item.title);
  buy.append(nodeIcon('arrow-up-right'));
  if(!free&&!published)head.insertBefore(node('span','Демо','tag'),heart);
  bottom.append(price,buy);
  card.append(head,node('h3',item.title),info,bottom);
  return card;
}
// Keep one of each offer type in reach, independent of the order in the feed.
function featured(offers,products,slots=4) {
  const first=offers.find(o=>o.paths.some(p=>p.anonymous))||offers[0];
  const code=products.find(p=>p.group==='cdk');
  const subs=products.filter(p=>p.group==='sub').slice(0,slots-2);
  return [...new Set([first,...subs,code,...products,...offers].filter(Boolean))];
}
const categoryHelp={
  all:published?'Бесплатные модели доступны сразу. Оплата подписок и API — на сайте сервиса.':'Покупки в демо не требуют денег.',
  free:'Выбери модель и проверь лимит запросов у провайдера.',
  sub:'Доступ к чату на срок подписки. Токены для API оплачиваются отдельно.',
  cdk:'CDK — код для активации подписки на своём аккаунте.',
  api:'Ключи для редактора, приложения или бота. Сервис списывает деньги за запросы.'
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
  const free=state.catalog.offers.map(o=>({...o,group:'free',paths:o.paths.filter(p=>filter!=='free'||!anonymous||p.anonymous)})).filter(o=>o.paths.length);
  const all=featured(free,state.showcase,rowSize());
  const q=$('#query').value.trim().toLowerCase();
  const visible=all.filter(o=>(filter==='all'||filter===o.group)&&(!favoritesOnly||favorites.has(o.id||o.sku))&&
    [o.title,o.description,o.plan,o.group==='api'?'токены':null,o.group==='sub'?'подписка':null,...(o.paths||[]).map(p=>p.name)].join(' ').toLowerCase().includes(q));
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
  creating:'Запрос отправлен. Проверь статус перед повторной попыткой.',
  pending:'Ожидает тестовой оплаты',issued:'Демонстрационный код выдан',
  paid:'Оплата подтверждена, идёт выдача',canceled:'Платёж отменён',
  refunding:'Возврат в обработке',refunded:'Возврат подтверждён, доступ закрыт',
  review:'Проверь возврат в кабинете тестового магазина'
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
    if(['pending','creating','paid','refunding'].includes(o.status))tools.append(button('Проверить статус',()=>change('refresh',o.id)));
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
    'Выбери подписку или API и открой карточку.',
    'Перейди на сайт провайдера. Проверь доступность в своей стране и итоговую цену.',
    'Оплати у провайдера. Подписка появится в твоём аккаунте, API-ключ можно создать в его кабинете.'
  ]):node('p','Выбери товар и нажми «Купить». В демо ты получишь только тестовый код.'),
  choice('Выбрать подписку','sub'),choice('Выбрать API','api'),choice('Как активировать CDK','cdk'));
  if(published)content.append(node('p','Продажи внутри vsemkod пока закрыты.','note'));
};
function checkout(item) {
  if(published){
    const cdk=item.group==='cdk';
    const instructions=cdk?[
      'Получи ссылку с кодом активации у партнёра Google One.',
      'Открой ссылку и войди в нужный аккаунт на сайте Google.',
      'Проверь срок, стоимость продления и подтверди активацию.'
    ]:item.group==='api'?[
      'Открой кабинет '+item.provider+' и проверь тарифы для своей страны.',
      'Настрой оплату и лимит расходов у провайдера.',
      'Создай API-ключ и добавь его в настройки редактора.'
    ]:[
      'Войди в свой аккаунт на сайте '+item.provider+'.',
      'Проверь регион, цену и дату следующего списания.',
      'Выбери тариф и оплати его на сайте сервиса.'
    ];
    const action=link(cdk?'Инструкция Google ↗':'Перейти в '+item.provider+' ↗',item.url);
    show(item.title,node('p',item.guide),steps(instructions),action,node('p',cdk?
      'В vsemkod кодов пока нет. Не передавай пароль и данные сессии.':'Стоимость и доступность определяет провайдер. vsemkod не принимает оплату.','note'));
    mark(item.logo);
    return;
  }
  const summary=node('div','','orderline');
  summary.append(node('span',item.description+' · '+item.plan),node('strong',money(item.price)));
  show(item.title,summary,node('p','Демонстрация покупки. Цена условная, деньги не списываются. Вместо подписки или API мы выдадим тестовый код.'),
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
    show('vsemkod в Telegram',node('p','Раздачи, модели и магазин в одном меню. Нажми на колокольчик, чтобы включить или отключить уведомления.'),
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
  const release='https://github.com/danielleonov/vsemkod/releases/latest';
  show(platform?'vsemkod для '+platform:'Скачать vsemkod',node('p','Выбери сборку для своего компьютера. Приложение бесплатное, исходный код открыт.'));
  for(const [icon,label,path] of [
   ['brand-windows','Windows · x64','windows-x64.exe'],['brand-apple','macOS · Apple Silicon','macos-arm64.dmg'],
   ['brand-apple','macOS · Intel','macos-x64.dmg'],['terminal-2','Linux · AppImage','linux-x86_64.AppImage']]){
    if(platform&&!label.startsWith(platform))continue;
    const a=link(label,release+'/download/vsemkod-'+path,'download-row');
    a.prepend(nodeIcon(icon));a.append(nodeIcon('download'));content.append(a);
  }
  if(platform){
    const all=button('Все системы',()=>downloads(),'bare');
    all.prepend(nodeIcon('arrow-left'));content.append(all);
    return;
  }
  const android=link('Android · от сообщества','https://github.com/Azamatcool/vsemkod-mobile/releases/latest','download-row');
  android.prepend(nodeIcon('external-link'));content.append(android);
  content.append(link('Все релизы на GitHub ↗',release,'bare'));
  if(backTo) {
    const back=button('К модели '+backTo.title,()=>details(backTo),'bare');
    back.prepend(nodeIcon('arrow-left'));content.append(back);
  }
}
for(const id of ['#download','#install','#all-downloads'])$(id).onclick=()=>downloads();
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
    actions.append(button('Скачать vsemkod',()=>downloads(),'bare'));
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
  place.append(node('span',d.service),node('small',d.kind==='app'?'В vsemkod':'В другом сервисе'));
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
async function load(){
  state=await api('state');
  $('#bot').disabled=!state.bot.handle;
  $('#alerts-link').hidden=!state.bot.handle;
  if(state.bot.handle)$('#alerts-link').href='https://t.me/'+state.bot.handle+'?start=alerts';
  renderCatalog(!$('#models').dataset.ready);$('#models').dataset.ready='true';if(!published)renderOrders();renderDeals();
  clearTimeout(timer);
  if(location.hash==='#orders'&&state.orders.some(o=>['pending','refunding'].includes(o.status))){
    const delay=checkOnReturn?350:12000;
    checkOnReturn=false;
    timer=setTimeout(async()=>{
      if(document.hidden||location.hash!=='#orders')return;
      if(busy||dialog.open){timer=setTimeout(()=>action(load),3000);return}
      const order=state.orders.find(o=>['pending','refunding'].includes(o.status));
      if(order)await change('refresh',order.id);
    },delay);
  }
}
window.addEventListener('hashchange',()=>{route();if(!busy)action(load)});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!busy&&!dialog.open)action(load)});
route();action(async()=>{await load();if(['#app','#guide','#faq'].includes(location.hash)||/^#(model|product)\//.test(location.hash))route()});
