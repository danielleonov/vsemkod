import { readFileSync } from 'node:fs';

import { familyIcon,cleanName,promotionFeed } from './deals.mjs';

const bundled=JSON.parse(readFileSync(new URL('../catalog-bot/data/catalog-v2.json', import.meta.url),'utf8'));
// External catalog data can describe offers but never supplies the outgoing links.
const sources = {
  kilo: ['Kilo Gateway', 'https://kilo.ai/gateway', true],
  beatapi: ['BeatAPI', 'https://beatapi.io/dashboard/apikeys', false],
  numes: ['Numes', 'https://numes.ai/dashboard/keys', false],
  tokenrouter: ['TokenRouter', 'https://www.tokenrouter.com/console/token', false],
  openrouter: ['OpenRouter', 'https://openrouter.ai/keys', false],
  blockrun: ['BlockRun', 'https://blockrun.ai/free', true],
  aihubmix: ['AiHubMix','https://aihubmix.com/token',false],
  crowllm: ['CrowLLM','https://crowllm.com/keys',false],
  cheapllm: ['CheapLLM','https://cheapllm.shop/signup',false],
};
// Test fixtures only. Each SKU is immutable so historical orders keep their quoted amount.
function demo(sku,title,price,logo,group,plan,description) {
  return Object.freeze({sku,title,price,logo,group,plan,description,demo:true,
    amount:Object.freeze({value:price.toFixed(2),currency:'RUB'})});
}
export const product=demo('demo-code','Пакет для кода',100,'openai','api','Пробный пакет','Проверка выдачи');
export const showcase=Object.freeze([
  demo('chatgpt-plus-demo-1','ChatGPT Plus',1490,'openai','sub','1 месяц','Подписка OpenAI'),
  demo('claude-pro-demo-1','Claude Pro',1590,'claude','sub','1 месяц','Подписка Anthropic'),
  demo('google-ai-pro-demo-1','Google AI Pro',1490,'gemini','sub','1 месяц','Подписка Google One для Gemini'),
  demo('google-ai-pro-cdk-demo-1','Google AI Pro · CDK',990,'gemini','cdk','Google One','Код активации Gemini'),
  demo('gemini-api-demo-1','Gemini API',100,'gemini','api','1 млн токенов','Доступ через Google AI Studio'),
  demo('deepseek-api-demo-1','DeepSeek API',49,'deepseek','api','1 млн токенов','Доступ по API'),
  demo('gpt-api-demo-1','GPT API',100,'openai','api','1 млн токенов','Доступ по API'),
]);
export const lookup=sku=>[product,...showcase].find(p=>p.sku===sku);
export function selectCatalog(raw, now = Date.now()) {
  const stamp = Date.parse(raw.generatedAt);
  if (!Number.isFinite(stamp) || stamp > now + 3600000 || !Array.isArray(raw.offers)) throw new Error('catalog');
  const offers = [];
  const models=raw.models??bundled.models;
  if(!Array.isArray(models))throw new Error('catalog models');
  const seen=new Set();
  for(const m of [...models].sort((a,b)=>a.rank-b.rank)) {
    if(m.tier!=='top'||typeof m.id!=='string'||!/^[a-z0-9._-]{1,100}$/i.test(m.id)||
       typeof m.name!=='string'||!m.name.trim()||seen.has(m.id))continue;
    seen.add(m.id);
    const paths=[];
    for(const [key,[name,url,anonymous]] of Object.entries(sources)){
      const o=raw.offers.find(v=>v.modelId===m.id&&v.providerId===key&&v.status==='active'&&v.free===true&&
        v.supportsTools===true&&(!v.expiresAt||Date.parse(v.expiresAt)>now)&&
        (v.confidence!=='news'||v.lastVerified)&&typeof v.providerModelId==='string'&&/^[\w.:/-]{1,120}$/.test(v.providerModelId));
      if(!o)continue;
      const limit = key==='kilo'&&Number.isSafeInteger(o.limits?.rph)?o.limits.rph+' запросов в час на IP'
        :key==='openrouter'?'Общая квота бесплатных моделей. Проверь лимит в кабинете.'
        :String(o.limits?.note||'Проверь лимит у провайдера.').replace(/\s+/g,' ').slice(0,190);
      paths.push({key,name,url,anonymous,limit,model:o.providerModelId,expiresAt:o.expiresAt||null,lastSeen:o.lastVerified||o.lastSeen,
        stale:Boolean(o.lastSeen&&now-Date.parse(o.lastSeen)>86400000)});
    }
    paths.sort((a,b)=>Number(a.stale)-Number(b.stale)||Number(b.anonymous)-Number(a.anonymous));
    if(paths.length)offers.push({id:m.id,title:cleanName(m.name).slice(0,80),logo:familyIcon(m.id),paths});
  }
  return {generatedAt:new Date(stamp).toISOString(), stale:now-stamp>86400000, offers};
}

export function catalog(offline=false,db) {
  let data=bundled,checkedAt=null,failed=false,inFlight;
  const external=promotionFeed(offline,db);
  const refresh=async()=>{
    if(offline)return;
    try{
      const response=await fetch('https://vsemkod.ru/catalog-v2.json',{signal:AbortSignal.timeout(10000),redirect:'error'});
      if(!response.ok)throw new Error('catalog response');
      const fresh=await response.json();
      if(!Array.isArray(fresh.models)||selectCatalog(fresh).generatedAt<data.generatedAt)throw new Error('older catalog');
      data=fresh;
      checkedAt=new Date().toISOString();
      failed=false;
    }catch{failed=true;}
  };
  function snapshot(){
    const now=Date.now();
    const result=selectCatalog(data,now);
    result.stale ||= failed;
    return {...result,checkedAt,deals:external.list(result,now)};
  }
  let lastCheck=0;
  snapshot.refresh=()=>{
    if(inFlight)return inFlight;
    if(Date.now()-lastCheck<60000)return Promise.resolve();
    lastCheck=Date.now();
    return inFlight=Promise.all([refresh(),external.refresh()]).finally(()=>{inFlight=null});
  };
  snapshot.ready=offline?Promise.resolve():snapshot.refresh();
  if(!offline){
    setInterval(snapshot.refresh,15*60*1000).unref();
  }
  return snapshot;
}
