import {discoverySources,curatedPromotions} from './discovery.mjs';

const day = 86_400_000;
const zenSource = 'https://opencode.ai/zen/v1/models';
const family = [
  [/^deepseek/,'deepseek'], [/^glm/,'zai'], [/^muse/,'muse'], [/^step[-\d]/,'stepfun'],
  [/^gpt-/,'openai'], [/^claude/,'claude'], [/^minimax/,'minimax'], [/^mimo/,'xiaomimimo'],
  [/^ernie/,'baidu'], [/^kimi/,'kimi'], [/^qwen/,'qwen'], [/^gemini/,'gemini'],
  [/^(?:codestral|mistral|devstral)/,'mistral'], [/^grok/,'grok'], [/^gemma/,'gemini'],
];
export const familyIcon = id => family.find(([pattern])=>pattern.test(id))?.[1] || 'model';
export const cleanName = name => name.replace(/\s*\(free\)|\s+free$/ig,'').trim();
const moscowDate = ms=>new Date(ms+3*3600_000).toISOString().slice(0,10);
export function activePromotions(records,now) {
  const date=moscowDate(now);
  return records.filter(r=>(!r.from||r.from<=date)&&(!r.until||date<=r.until))
    .map(r=>({...r,stale:!!r.stale||(!r.standing&&now-Date.parse(r.checked)>7*day)}));
}

// Only structured, zero-price tool models. Zen access is tied to OpenCode itself.
export function parseZen(raw) {
  if(!Array.isArray(raw?.data))throw new Error('Unexpected Zen response');
  const seen=new Set();
  return raw.data.flatMap(m=>{
    const cost=m?.cost?.text;
    if(!isFree(cost?.input?.price)||!isFree(cost?.output?.price)||m.capabilities?.tools?.supported!==true||
        typeof m.id!=='string'||!/^[a-z0-9._-]{1,100}$/i.test(m.id)||seen.has(m.id))return [];
    seen.add(m.id);
    const name=typeof m.name==='string'?m.name:m.id;
    return [{id:m.id,title:cleanName(name).slice(0,80)||m.id}];
  });
}
const googlePricing='https://aistudio.google.com/docs/pricing';
// Only the Standard table counts. Batch discounts and free input alone are insufficient.
export function googleOffers(markdown,checked) {
  const results=new Map();
  let tables=0;
  for(const section of markdown.split(/^## /m)){
    const heading=section.match(/^(Gemini (?:[3-9]|\d{2})(?:\.\d+)? [a-z0-9 .-]{1,48}) \{#(gemini-[a-z0-9.-]{1,70})\}/i);
    if(!heading||/live|tts|audio|image|translat|transcribe|lite|vision|robotic|speech|embedding|omni/i.test(heading[2]))continue;
    const [,title,id]=heading;
    if(!section.includes('(/docs/models/'+id+')')||/\b(?:legacy|deprecated|discontinued|retired)\b/i.test(section.split('\nStandard')[0]))continue;
    const table=section.match(/\nStandard\s*<table>([\s\S]*?)<\/table>/i)?.[1];
    if(!table)continue;
    const rows=[...table.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)].map(row=>
      [...row[1].matchAll(/<t[dh]>([\s\S]*?)<\/t[dh]>/gi)].map(c=>c[1].trim()));
    const free=rows[0]?.indexOf('Free Tier')??-1;
    if(free<1)continue;
    tables++;
    if(!['Input price','Output price'].every(label=>rows.find(r=>r[0]?.startsWith(label))?.[free]==='Free of charge'))continue;
    results.set(id,{id:'google/'+id,model:id,title,logo:'gemini',service:'Google AI Studio',kind:'external',
      access:'Нужен вход',checked,summary:'В рамках Free Tier входные и выходные токены бесплатны. Действуют лимиты проекта.',
      instructions:'Открой Google AI Studio с аккаунтом Google и проверь, что у проекта тариф Free Tier. Выбери модель в чате. Доступность зависит от региона.',
      url:'https://aistudio.google.com/prompts/new_chat?model='+id,source:googlePricing+'#'+id});
  }
  if(!tables)throw new Error('Unrecognized pricing tables');
  return [...results.values()];
}

export function buildDeals(catalog,zen,records,now=Date.now()) {
  const external=activePromotions(records,now);
  const lists=catalog.offers.flatMap(model=>model.paths.map(p=>({
    id:'vk/'+model.id+'/'+p.key,title:model.title,logo:model.logo,service:p.name,kind:'app',
    summary:p.limit,access:p.anonymous?'Без входа':'Нужен ключ',modelId:model.id,model:p.model,
    url:p.url,source:p.url,checked:p.lastSeen||catalog.generatedAt,stale:catalog.stale||p.stale,expiresAt:p.expiresAt,
    instructions:p.anonymous?'В чате vsemkod открой «Бесплатные» и выбери модель. Этот провайдер работает без ключа.':
      'Получи ключ у провайдера. В vsemkod открой «Настройки» → «Модели и подключения» и подключи сервис.'
  })));
  const inCatalog=new Set(catalog.offers.map(o=>o.id));
  const other=zen.items.filter(m=>inCatalog.has(m.id.replace(/-free$/,''))||familyIcon(m.id)!=='model').map(m=>({
    id:'zen/'+m.id,title:m.title,logo:familyIcon(m.id),service:'OpenCode',kind:'external',
    summary:'Бесплатная модель в OpenCode. Доступ зависит от текущей квоты.',access:'В OpenCode',
    url:'https://opencode.ai/',source:'https://opencode.ai/docs/console/models',model:m.id,
    checked:zen.at,stale:zen.failed||now-Date.parse(zen.at)>3600_000,
    instructions:'Запусти OpenCode, введи /models и выбери бесплатную версию модели. Этот тариф доступен внутри OpenCode.'
  }));
  lists.sort((a,b)=>Number(a.stale)-Number(b.stale));
  const end=d=>d.expiresAt||d.until||'9999';
  const items=[...external.filter(r=>r.until),...lists.filter(r=>r.expiresAt)].sort((a,b)=>end(a).localeCompare(end(b)));
  items.push(...other,...external.filter(r=>!r.until),...lists.filter(r=>!r.expiresAt));
  return {items,zenAt:zen.at,zenUnavailable:zen.failed};
}


const isFree=price=>price===0||typeof price==='string'&&/^0(?:\.0+)?$/.test(price);
export function routerOffers(data,checked){
  if(!Array.isArray(data?.data))throw Error('Invalid OpenRouter data');
  const items=[];
  for(const model of data.data){
    if(!/^[a-z0-9.-]+\/[a-z0-9._-]+:free$/i.test(model?.id)||model.id.length>120||
       !isFree(model.pricing?.prompt)||!isFree(model.pricing?.completion)||
       !isFree(model.pricing?.request??0)||!Array.isArray(model.supported_parameters)||
       !model.supported_parameters.includes('tools'))continue;
    const slug=model.id.split('/')[1].slice(0,-5);
    const logo=familyIcon(slug);
    if(logo==='model'||/(?:nano|lightning|audio|tts|image|vision|embed|guard|lite|mini-|small)/i.test(slug))continue;
    const title=cleanName(String(model.name||slug).replace(/^[^:]+:\s*/,'' )).slice(0,80);
    items.push({id:'router/'+model.id,title,model:model.id,logo,checked,kind:'external',service:'OpenRouter',
      access:'Нужен ключ',url:'https://openrouter.ai/keys',source:'https://openrouter.ai/'+model.id,
      summary:'Бесплатная версия модели с поддержкой инструментов. Действуют лимиты OpenRouter.',
      instructions:'Создай ключ OpenRouter и укажи в редакторе идентификатор с окончанием :free. Проверь нулевую цену перед запуском.'});
  }
  return items;
}

export const feeds=[
  {name:'OpenCode',url:zenSource,accept:'application/json',parse:s=>parseZen(JSON.parse(s))},
  {name:'Google AI Studio',url:googlePricing,accept:'text/markdown',parse:googleOffers},
  {name:'OpenRouter',url:'https://openrouter.ai/api/v1/models',accept:'application/json',parse:(s,checked)=>routerOffers(JSON.parse(s),checked)},
  ...discoverySources
];

async function readSource(feed){
  const response=await fetch(feed.url,{signal:AbortSignal.timeout(10000),redirect:'manual',headers:{accept:feed.accept||'text/html'}});
  if(!response.ok)throw Error('Source unavailable');
  const decoder=new TextDecoder();
  let size=0,text='';
  for await(const chunk of response.body){
    size+=chunk.byteLength;
    if(size>5_000_000)throw Error('Response too large');
    text+=decoder.decode(chunk,{stream:true});
  }
  return text+decoder.decode();
}

// RSS rolls over between checks. Keep dated announcements until their deadline,
// never extend their last confirmation just because the feed itself is healthy.
function mergeRolling(previous,current,now){
  const kept=new Map(activePromotions(previous,now).map(d=>[d.id,d]));
  for(const d of current)kept.set(d.id,d);
  return Array.from(kept.values()).slice(-500);
}

export function promotionFeed(offline=false,db,load=readSource,sources=feeds) {
  db?.exec('CREATE TABLE IF NOT EXISTS deal_sources(name TEXT PRIMARY KEY, stamp TEXT NOT NULL, payload TEXT NOT NULL)');
  const read=db?.prepare('SELECT stamp,payload FROM deal_sources WHERE name=?');
  const save=db?.prepare('INSERT OR REPLACE INTO deal_sources(name,stamp,payload) VALUES(?,?,?)');
  let state=sources.map(feed=>{
    const row=read?.get(feed.name);
    return {feed,items:row?JSON.parse(row.payload):[],at:row?.stamp||null,failed:true};
  });
  async function refresh(){
    if(offline)return;
    state=await Promise.all(state.map(async old=>{
      const {feed}=old;
      try{
        const raw=await load(feed);
        const now=Date.now(),at=new Date(now).toISOString();
        let items=feed.parse(raw,at);
        if(feed.rolling)items=mergeRolling(old.items,items,now);
        save?.run(feed.name,at,JSON.stringify(items));
        return {feed,items,at,failed:false};
      }catch{return {...old,failed:true}}
    }));
  }
  function list(catalog,now){
    const merged=new Map();
    const appRoutes=new Set(catalog.offers.flatMap(o=>o.paths.filter(p=>p.key==='openrouter'&&!p.stale).map(p=>p.model)));
    const sources=state.map(({feed,items,at,failed})=>({name:feed.name,at,failed,count:activePromotions(items,now).length}));
    for(const {feed,items,failed} of state){
      if(feed.name==='OpenCode')continue;
      for(const item of activePromotions(items,now)){
        if(item.service==='OpenRouter'&&appRoutes.has(item.model))continue;
        const d={...item,logo:item.logo||familyIcon(item.title.toLowerCase()),stale:failed||item.stale};
        const previous=merged.get(d.id);
        if(!previous||Number(previous.stale)>Number(d.stale)||previous.stale===d.stale&&
          (previous.checked<d.checked&&previous.checked?.slice(0,10)!==d.checked?.slice(0,10)||previous.until<d.until))
          merged.set(d.id,d);
      }
    }
    const allCurated=sources===feeds?activePromotions(curatedPromotions,now):[];
    for(const item of allCurated){
      if(!merged.has(item.id))merged.set(item.id,item);
    }
    const zen=state.find(s=>s.feed.name==='OpenCode')||{items:[],at:null,failed:true};
    return {...buildDeals(catalog,zen,[...merged.values()],now),sources,
      googleUnavailable:sources.some(s=>s.name==='Google AI Studio'&&s.failed)};
  }
  return {refresh,list};
}
