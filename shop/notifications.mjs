import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

export const dealKey=d=>createHash('sha256').update(d.id).digest('hex').slice(0,16);
export const filters={
  all:'Все раздачи',promo:'Только временные акции',app:'В vsemkod',out:'В других сервисах',quick:'Без входа'
};
export const matches=(d,filter)=>filter==='all'||filter==='app'&&d.kind==='app'||filter==='out'&&d.kind!=='app'||
  filter==='quick'&&d.access==='Без входа'||filter==='promo'&&!!(d.until||d.expiresAt);
export function keyboard(rows){
  return {inline_keyboard:rows.map(row=>row.map(([text,value,style])=>({
    text,...(style?{style}:{}),...(value.startsWith('https:')?{url:value}:{callback_data:value})
  })))};
}
export const escapeHtml=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
// Only promote a measured allowance or a verified deadline. A free price
// alone never implies unlimited use. Keep snapshot-derived amounts dynamic.
export function allowance(d){
  const summary=d.summary||'';
  const end=deadline(d);
  if(d.kind==='promo'){
    if(d.source==='https://x.com/WorkBuddy_AI/status/2132550219271479469'&&d.until==='2026-12-31')
      return 'Без списания кредитов по 31.12.2026';
    return [d.quota||'Бесплатно',end].filter(Boolean).join(' ');
  }
  let label;
  if(d.service==='OpenRouter')label='50 запр./день бесплатно';
  if(d.service==='OpenCode')label='квота внутри OpenCode';
  if(d.service==='Google AI Studio')label='квота проекта';
  if(d.kind==='plan'){
    if(d.quota)label=d.quota;
    if(!label&&d.service==='Google'&&/недел/.test(summary))label='квота на неделю';
    if(d.service==='GitHub')label=summary.match(/до [\d\s]+ в месяц/)?.[0]?.replace(' в месяц',' подсказок/мес.')||'лимит подсказок и агента';
    if(d.service==='Kiro')label=summary.match(/[\d\s]+ кредитов в месяц/)?.[0]?.replace(' в месяц','/мес.')||'50 кредитов/мес.';
    if(d.service==='Zed')label=summary.match(/\$\d+ на \d+ дн\./)?.[0]||'пробный баланс без карты';
    if(d.service==='Devin'&&/автодополнение без лимита/.test(summary))label='автодополнение + квота агента';
    if(d.service==='Grok')label='бесплатная квота агента';
  }
  if(d.kind==='app'){
    const rate=summary.match(/^(\d+) (?:успешный )?запрос[а-я]* в (час|минуту)/);
    if(rate)label=rate[1]+' запр./'+(rate[2]==='час'?'ч':'мин')+(/на IP/.test(summary)?' на IP':'');
    if(!label&&/обычно 5 запросов в минуту/.test(summary))label='~5 запр./мин';
    if(!label&&/Бесплатная бета/.test(summary))label='бесплатная бета';
    if(!label&&/Бесплатный пул/.test(summary))label='пул без входа';
    if(!label&&/Общая квота/.test(summary))label='общая бесплатная квота';
    if(!label&&/Отдельная квота/.test(summary))label='отдельная квота модели';
    if(!label&&/Бесплатный тариф/.test(summary))label='бесплатный тариф';
    if(!label&&/Бесплатные маршруты/.test(summary))label='бесплатный маршрут';
    if(!label&&/в кабинете/.test(summary))label='лимит в кабинете';
  }
  return [label||(!end?(d.access==='Без входа'?'без ключа и входа':'лимит у провайдера'):''),end].filter(Boolean).join(' · ');
}
export function offerLink(d){
  const compact=value=>Array.from(String(value||'').replace(/\s+/g,' ').trim()).slice(0,72).join('');
  const label=compact(d.title);
  const service=compact(d.service);
  const route=d.url;
  let href;
  try{href=new URL(route)}catch{return null}
  if(href.protocol!=='https:'||href.username||href.password||!label)return null;
  const tail=service&&!label.toLowerCase().startsWith(service.toLowerCase())?' · '+service:'';
  const detail=allowance(d)+(d.stale?' · уточнить':'');
  return {html:'<a href="'+escapeHtml(href.href)+'">'+escapeHtml(label)+' ↗</a>'+escapeHtml(tail)+'\n<i>'+escapeHtml(detail)+'</i>',
    length:label.length+tail.length+detail.length+5};
}
export const deadline=d=>d.until?'по '+d.until.split('-').reverse().join('.'):d.expiresAt?
  'до '+new Date(d.expiresAt).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+' МСК':'';

export function preferences(filter,changed=false){
  const status=filter?'Уведомления включены · '+filters[filter]:'Уведомления отключены';
  const rows=Object.entries(filters).map(([value,label])=>[[(value===filter?'✓ ':'')+label,'alerts:'+value]]);
  if(filter)rows.push([['Отключить уведомления','alerts:off']]);
  rows.push([['Смотреть раздачи','deals'],['В меню','home']]);
  return {text:status,reply_markup:keyboard(rows)};
}
function digest(items){
  const title=items.length===1?'Новая бесплатная раздача':'Новые бесплатные раздачи';
  const lines=items.map(d=>offerLink(d)?.html||escapeHtml(d.title));
  const rows=items.map(d=>[[('Подробнее · '+d.title+' · '+d.service).slice(0,64),'deals:all:0:'+dealKey(d)]]);
  rows.push([['Раздачи','deals'],['Отключить','alerts:off']]);
  return {text:'<b>'+title+'</b>\n\n'+lines.join('\n\n'),parse_mode:'HTML',reply_markup:keyboard(rows)};
}

// A durable sequence per bot. Poll times, ranking and the source that reported
// a deal are not its identity. Recovered snapshots do not create new events.
function identity(d){
  if(d.service==='OpenRouter'&&d.model)return 'router/'+d.model;
  return d.kind==='plan'?d.id+'/'+d.title:d.id;
}
function active(d,now){
  const today=new Date(now+3*3600000).toISOString().slice(0,10);
  return (!d.from||d.from<=today)&&(!d.until||today<=d.until)&&(!d.expiresAt||Date.parse(d.expiresAt)>now);
}

export function notifications(db,bot,catalog,send,clock=Date.now,batchLimit=100){
  db.exec('CREATE TABLE IF NOT EXISTS alert_events ('+
    'seq INTEGER PRIMARY KEY,bot TEXT NOT NULL,identity TEXT NOT NULL,deadline TEXT,UNIQUE(bot,identity));'+
    'CREATE TABLE IF NOT EXISTS alert_users ('+
    'bot TEXT NOT NULL,chat INTEGER NOT NULL,filter TEXT NOT NULL,cursor INTEGER NOT NULL,'+
    'due INTEGER NOT NULL DEFAULT 0,attempt INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(bot,chat))');
  const user=db.prepare('SELECT * FROM alert_users WHERE bot=? AND chat=?');
  const remove=db.prepare('DELETE FROM alert_users WHERE bot=? AND chat=?');
  const remember=db.prepare('INSERT OR IGNORE INTO alert_events(bot,identity,deadline) VALUES(?,?,?)');
  const event=db.prepare('SELECT seq,deadline FROM alert_events WHERE bot=? AND identity=?');
  const last=db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM alert_events WHERE bot=?');
  const renew=db.prepare('UPDATE alert_events SET deadline=? WHERE bot=? AND identity=?');
  const archive=db.prepare("UPDATE alert_events SET identity=identity||'#'||seq WHERE bot=? AND identity=?");
  const next=db.prepare('SELECT chat FROM alert_users WHERE bot=? AND cursor<? AND due<=? ORDER BY due,chat LIMIT 100');
  const advance=db.prepare('UPDATE alert_users SET cursor=?,attempt=0,due=0 WHERE bot=? AND chat=? AND cursor=? AND filter=?');
  const retry=db.prepare('UPDATE alert_users SET due=?,attempt=attempt+1 WHERE bot=? AND chat=? AND cursor=? AND filter=?');
  const register=db.prepare('INSERT OR REPLACE INTO alert_users(bot,chat,filter,cursor) VALUES(?,?,?,?)');
  const subscribed=db.prepare('SELECT 1 FROM alert_users WHERE bot=? LIMIT 1');
  const status=chat=>user.get(bot,chat)?.filter||null;
  let pending,blockedUntil=0;
  function scan(){
    const found=new Map();
    const now=clock();
    for(const d of catalog().deals?.items??[]){
      if(!active(d,now))continue;
      const id=identity(d);
      const prior=event.get(bot,id);
      // A later, non-overlapping campaign for the same product is new.
      if(prior?.deadline&&d.from&&d.from>prior.deadline)archive.run(bot,id);
      else if(d.until&&prior?.deadline&&prior.deadline<d.until)renew.run(d.until,bot,id);
      remember.run(bot,id,d.until||null);
      if(!d.stale)found.set(event.get(bot,id).seq,d);
    }
    return {cursor:last.get(bot).seq,items:[...found].sort(([a],[b])=>a-b)};
  }
  function select(chat,filter){
    if(filter==='off'){remove.run(bot,chat);return}
    if(!Object.hasOwn(filters,filter))throw Error('Invalid filter');
    if(status(chat)!==filter)register.run(bot,chat,filter,scan().cursor);
  }
  async function processQueue(){
    if(clock()<blockedUntil||!subscribed.get(bot))return;
    const {items,cursor}=scan();
    const queue=next.all(bot,cursor,clock());
    for(const {chat} of queue.slice(0,batchLimit)){
      const row=user.get(bot,chat);
      if(!row||row.cursor>=cursor)continue;
      const tail=[bot,chat,row.cursor,row.filter];
      const batch=items.filter(([seq,d])=>seq>row.cursor&&matches(d,row.filter)&&active(d,clock()));
      const fresh=batch.slice(0,5);
      const end=batch.length>5?fresh.at(-1)[0]:cursor;
      if(!fresh.length){advance.run(end,...tail);continue}
      try{
        await send({chat_id:chat,...digest(fresh.map(([,d])=>d)),link_preview_options:{is_disabled:true}});
        advance.run(end,...tail);
      }catch(error){
        if(error.status===403){remove.run(bot,chat)}
        else{
          const seconds=error.retryAfter||Math.min(3600,30*2**Math.min(row.attempt,7));
          const due=clock()+seconds*1000;
          retry.run(due,...tail);
          if(error.status===429){blockedUntil=due;break}
        }
      }
      await delay(75);
    }
    return queue.length>=batchLimit;
  }
  function flush(){
    if(!pending)pending=processQueue().finally(()=>{pending=null});
    return pending;
  }
  return {flush,select,status};
}
