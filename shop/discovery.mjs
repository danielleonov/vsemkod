// Parse public announcements as data. Only known service URLs and checked
// publication paths may become links. Never follow links supplied by a feed.
const plain=html=>html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ')
  .replace(/<[^>]*>/g,' ').replace(/&(?:nbsp|#160);/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
const services=[
  ['WorkBuddy','https://www.workbuddy.ai/','WorkBuddy_AI'],
  ['Kiro','https://kiro.dev/','kirodotdev'],
  ['OpenRouter','https://openrouter.ai/','OpenRouterAI'],
  ['OpenCode','https://opencode.ai/','opencode'],
  ['Kilo','https://kilo.ai/','kilo_code'],
  ['GitHub Copilot','https://github.com/features/copilot','github'],
  ['Qoder','https://qoder.com/','Qoder_AI'],
  ['TRAE','https://www.trae.ai/','Trae_ai'],
  ['Cline','https://cline.bot/','cline'],
  ['SiliconFlow','https://www.siliconflow.com/','SiliconFlowAI'],
  ['Zed','https://zed.dev/','zeddotdev'],
  ['Devin','https://devin.ai/','cognition'],
  ['Antigravity','https://antigravity.google/','antigravity'],
  ['Windsurf','https://windsurf.com/','windsurf'],
  ['Cursor','https://cursor.com/','cursor_ai'],
  ['CodeBuddy','https://www.codebuddy.ai/','CodeBuddyAI'],
  ['Blackbox','https://www.blackbox.ai/','blackboxai'],
  ['Vercel','https://vercel.com/','vercel'],
  ['Alibaba Cloud','https://www.alibabacloud.com/','alibaba_cloud'],
  ['Hugging Face','https://huggingface.co/','huggingface'],
  ['NVIDIA','https://build.nvidia.com/','NVIDIAAI'],
  ['DeepSeek','https://chat.deepseek.com/','deepseek_ai'],
  ['ChatGPT','https://chatgpt.com/','OpenAI'],
  ['Claude','https://claude.ai/','AnthropicAI'],
];
const modelPattern=/\b(DeepSeek|GPT|Claude|Gemini|GLM|Qwen|MiniMax|Kimi|Muse|MiMo|Grok|Step|Devstral|Mistral|Codestral|ERNIE|Hy|Gemma)(?:[- ]?(?:V|M|K|H)?\d{1,4}(?:\.\d{1,3}){0,2}|[- ](?:sonnet|opus|haiku|coder|flash|pro|max|plus|turbo|ember|thinking|instruct|preview|code|next|hydrogen|luna)\b){1,6}(?![a-z0-9])/ig;
const validDate=date=>/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().startsWith(date);
const localDay=(ms,hours)=>new Date(ms+hours*3600000).toISOString().slice(0,10);
function deadline(text,from){
  const parts=text.match(/(?:至|到|截至|截止|延长至)\s*(?:(20\d\d)\s*[年./-]\s*)?(\d{1,2})\s*[月./-]\s*(\d{1,2}|底)/);
  if(!parts)return;
  const [,y,m,d]=parts;
  const year=Number(y||from.slice(0,4))+(!y&&from.slice(5,7)==='12'&&Number(m)===1?1:0);
  return year+'-'+m.padStart(2,'0')+'-'+(d==='底'?new Date(Date.UTC(year,Number(m),0)).getUTCDate():d.padStart(2,'0'));
}

function campaign({text,source,evidence,from,until,publisher},checked){
  if(!validDate(from)||!validDate(until)||until<from||Date.parse(until)-Date.parse(from)>370*86400000)return;
  if(!/(?:\bfree\b|\$0(?![.,\d])|免费|限免)/i.test(text)||
     /(?:折扣|五折|付费|充值|抽奖|购买|订阅|不再免费|取消免费|免费结束|结束免费|会员专享|仅限|优惠码|提前结束|[$€£]\s*(?:[1-9]|0\.)|\b(?:paid|discount|expired|ended|ends early|no longer|subscribers?|students?|not free|free trial|invite.only|winners?|giveaway|bonus|referral)\b|\d+\s*%\s*off)/i.test(text))return;
  const known=services.find(([name])=>new RegExp('\\b'+name+'\\b','i').test(text));
  // A new vendor needs no adapter when a curated listing identifies the
  // publisher. Keep the link on that listing, never copy a signup URL.
  const named=publisher?.match(/^[a-z][a-z0-9-]{2,22}(?: [a-z][a-z0-9-]{1,14})?$/i)?.[0];
  const identified=named&&text.toLowerCase().startsWith(named.toLowerCase()+' ');
  const indirect=identified&&(!known||!text.toLowerCase().startsWith(known[0].toLowerCase()))&&
    !/^(?:Claude|DeepSeek|GPT|Gemini|Qwen|Gemma|Kimi|GLM|Grok|Free|New|AI|OpenAI)\b/i.test(named);
  if(!known&&!indirect)return;
  const [service,url,handle]=indirect?[named,evidence,null]:known;
  const models=[...text.matchAll(modelPattern)].map(m=>m[0].replace(/-/g,' ')).filter(name=>/\d/.test(name));
  const title=models.sort((a,b)=>b.length-a.length)[0];
  if(!title||title.length>72||models.some(m=>!title.toLowerCase().startsWith(m.toLowerCase())))return;
  // Avoid attributing an unfamiliar host's promotion to the model vendor.
  if(new RegExp('^'+service+'\\b','i').test(title)&&!source?.toLowerCase().startsWith('https://x.com/'+handle.toLowerCase()+'/status/'))return;
  const original=handle&&source&&new RegExp('^https://x\\.com/'+handle+'/status/[0-9]{8,24}$','i').test(source)?source:null;
  const id='promo/'+service.toLowerCase().replaceAll(' ','-')+'/'+title.toLowerCase().replace(/[^a-z0-9.]/g,'');
  const place=service==='WorkBuddy'&&/国际版|international/i.test(text)?'WorkBuddy International':service;
  const daily=text.match(/\b(\d{1,7})\s+(?:free\s+)?(requests|tokens|credits)\s+(?:per day|daily|a day)\b/i);
  const quota=daily&&!/paid plan|after (?:paying|purchase)|only for pro/i.test(text)?
    daily[1]+' '+({requests:'запр.',tokens:'токенов',credits:'кредитов'})[daily[2].toLowerCase()]+'/день':null;
  return {id,title,service,kind:'promo',from,until,checked,url,source:original||evidence,
    ...(quota?{quota}:{}),
    ...(original?{evidence}:{}),...(indirect?{indirect:true}:{}),access:indirect?'Проверь условия':'Нужен вход',
    summary:'Бесплатный доступ к '+title+' в '+place+' на время акции.',
    instructions:indirect?'Открой публикацию и проверь первоисточник, доступность в своём регионе и бесплатный лимит.':
      'Открой '+place+' и найди '+title+' в списке моделей. Перед запуском проверь бесплатную квоту, регион и срок в условиях акции.'};
}

export function froq(html,checked){
  const items=[];
  if(!html.includes('f-entry-title')||!html.includes('AI Deals'))throw Error('Missing deals');
  for(const [card] of html.matchAll(/<article\b[^>]*\bdata-entry-id="[\w-]+"[^>]*>[\s\S]*?<\/article>/g)){
    const path=card.match(/href="(\/items\/[\w-]{1,160})"/)?.[1];
    const from=card.match(/<time datetime="(\d{4}-\d{2}-\d{2})T/)?.[1];
    if(!path||!from)continue;
    const text=plain(card.match(/<h3\b[\s\S]*?<\/p>/)?.[0]||'');
    const source=card.match(/href="(https:\/\/x\.com\/[\w]+\/status\/\d+)"/)?.[1];
    const publisher=card.match(/class="f-entry-source">([^<]{1,40})</)?.[1];
    const deal=campaign({text,from,until:deadline(text,from),source,publisher,evidence:'https://feeds.froq.me'+path},checked);
    if(deal)items.push(deal);
  }
  return items;
}
export function tldr(xml,checked){
  if(!xml.includes('<rss ')||!xml.includes('<item>'))throw Error('Missing RSS');
  const items=[];
  for(const [item] of xml.matchAll(/<item>[\s\S]*?<\/item>/g)){
    const evidence=item.match(/<link>(https:\/\/news\.ppvnx\.com\/tech\/items\/[a-z0-9]+)<\/link>/)?.[1];
    const time=Date.parse(item.match(/<pubDate>(.{1,60})<\/pubDate>/)?.[1]);
    if(!evidence||!Number.isFinite(time))continue;
    const from=localDay(time,8);
    const text=plain([...item.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)].map(m=>m[1]).join(' '));
    const source=item.match(/href="(https:\/\/x\.com\/[\w]+\/status\/\d+)"/)?.[1];
    const publisher=item.match(/<author>[^<()]{1,100}\(([^()·]{2,40})\)<\/author>/)?.[1];
    const deal=campaign({text,source,evidence,from,publisher,until:deadline(text,from)},checked);
    if(deal)items.push(deal);
  }
  return items;
}
export function agentsBench(html,checked){
  if(!html.includes('data-filter-status='))throw Error('Missing index');
  const items=[];
  for(const [card] of html.matchAll(/<article\b[^>]*data-filter-status="Current"[^>]*>[\s\S]*?<\/article>/g)){
    const path=card.match(/href="(\/deals\/[\w-]{1,160})"/)?.[1];
    const until=card.match(/data-deal-expires="([\d-]+)"/)?.[1];
    const from=card.match(/Checked\s*<time datetime="([\d-]+)"/)?.[1];
    const amount=plain(card.match(/<p\b[^>]*data-deal-price[^>]*>([\s\S]*?)<\/p>/)?.[1]||'');
    if(!path||!until||!from||!/\bfree\b|\$0(?![.,\d])/i.test(amount))continue;
    const text=plain(card.match(/<h2\b[\s\S]*?<\/header>/)?.[0]||card);
    const publisher=text.match(/^([A-Za-z][\w-]{2,22}) (?:extends|offers|gives|adds|provides|launches)\b/i)?.[1];
    const deal=campaign({text,from,until,publisher,evidence:'https://agentsbench.dev'+path},checked);
    if(deal)items.push(deal);
  }
  return items;
}

function plan(name,service,source,url,logo,parse){
  return {name,url:source,parse(html,checked){
    const fields=parse(plain(html));
    if(!fields)throw Error('Free plan not confirmed');
    const [title,summary,instructions]=fields;
    return [{id:name+'-free',service,source,url,logo,title,summary,instructions,checked,kind:'plan',trial:name==='zed',access:'Нужен вход'}];
  }};
}
const count=n=>Number(n.replaceAll(',','')).toLocaleString('ru-RU');
export const discoverySources=[
  {name:'froQ',url:'https://feeds.froq.me/c/ai-deals',parse:froq,rolling:true},
  {name:'TLDRadar',url:'https://news.ppvnx.com/tech/feed.xml',accept:'application/rss+xml, application/xml',parse:tldr,rolling:true},
  {name:'AgentsBench',url:'https://agentsbench.dev/deals',parse:agentsBench},
  plan('kiro','Kiro','https://kiro.dev/pricing/','https://kiro.dev/','kiro',text=>{
    const data=text.match(/kiro free \$0 per month ([\d,]{1,7}) credits\b(.{0,120}?)Download now/i);
    if(!data)return;
    const model=data[2].match(/Claude (?:Sonnet|Opus|Haiku) \d+(?:\.\d+)?/i)?.[0];
    return [model||'Kiro Free',count(data[1])+' кредитов в месяц на тарифе Kiro Free.',
      'Войди в Kiro и выбери Free. Проверь доступные модели и остаток кредитов в настройках.'];
  }),
  plan('antigravity','Google','https://antigravity.google/pricing/','https://antigravity.google/','antigravity',text=>{
    if(/For individuals \$0\/month.{0,750}Baseline agent quota refreshed weekly/i.test(text))
      return ['Antigravity Individual','Базовая квота для агента обновляется каждую неделю.',
        'Открой Antigravity и войди с личным аккаунтом Google. Проверь доступные модели на тарифе Individual.'];
  }),
  plan('github-copilot','GitHub','https://github.com/features/copilot/plans','https://github.com/features/copilot','githubcopilot',text=>{
    const n=text.match(/Inline suggestions Free plan ([\d,]{1,8}) per month/i)?.[1];
    if(n&&/Pricing plans Free \$0 Get started/i.test(text))
      return ['Copilot Free','Подсказки в редакторе — до '+count(n)+' в месяц.',
        'Войди в GitHub и выбери Copilot Free. Подключи Copilot в редакторе и проверь остаток квоты в настройках.'];
  }),
  plan('zed','Zed','https://zed.dev/pricing','https://zed.dev/download','openai',text=>{
    const m=text.match(/(\d{1,3})-day free trial of Pro with \$(\d{1,4}) of (GPT-[\d.]+(?: [A-Z][a-z]+)?) usage.{0,110}No credit card is required/i);
    if(m)return [m[3]+' · Zed Pro','Пробный баланс $'+m[2]+' на '+m[1]+' дн. Банковская карта не нужна.',
      'Войди в Zed и активируй пробный Pro. Доступ заканчивается, когда исчерпан баланс или истёк срок.'];
  }),
  plan('grok','Grok','https://grok.com/pricing','https://grok.com/','grok',text=>{
    if(/Free \$\s*0 \/month.{0,130}Limited Grok Build agent requests/i.test(text))
      return ['Grok Build','Бесплатная квота запросов к агенту для кода.',
        'Войди в Grok и проверь доступ к Build на плане Free. Количество запросов ограничено.'];
  }),
  plan('devin','Devin','https://devin.ai/pricing','https://devin.ai/','devin',text=>{
    if(/Free \$0 Light quota to code with agents.{0,130}Unlimited Tab completions/i.test(text))
      return ['Devin Free','Ограниченная квота на работу с агентом и автодополнение без лимита.',
        'Скачай редактор со страницы Free и войди в аккаунт. На бесплатном плане доступна часть моделей.'];
  })
];
