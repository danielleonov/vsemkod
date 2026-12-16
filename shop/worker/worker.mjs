import {DurableObject} from 'cloudflare:workers';
import {timingSafeEqual} from 'node:crypto';
import {notifications} from '../notifications.mjs';
import {publicReply,present} from '../bot-menu.mjs';
import {promotionFeed} from '../deals.mjs';
import {decorate,invitation,publishPacks,packLinks} from './packs.mjs';

const feedUrl='https://vsemkod.ru/public-state.json';
const response=status=>new Response(null,{status});
const stub=env=>env.BOT.get(env.BOT.idFromName('vsemkod_bot'));
function authorized(request,env){
  const value=request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  const secret=env.WEBHOOK_SECRET;
  return !!secret&&secret.length>=32&&!!value&&value.length===secret.length&&
    /^[A-Za-z0-9_-]+$/.test(value)&&timingSafeEqual(Buffer.from(value),Buffer.from(secret));
}

export default {
  async fetch(request,env){
    const path=new URL(request.url).pathname;
    if(request.method==='GET'&&path==='/deals.json'){
      const publicFeed=await stub(env).publicFeed();
      if(!publicFeed)return response(503);
      return Response.json(publicFeed,{headers:{
        'Access-Control-Allow-Origin':'https://vsemkod.ru','Cache-Control':'public, max-age=60',
        'X-Content-Type-Options':'nosniff'
      }});
    }
    if(!authorized(request,env)||!env.TELEGRAM_BOT_TOKEN)return response(404);
    if(request.method==='GET'&&path==='/ready'){
      return await stub(env).ready()?response(204):response(503);
    }
    if(request.method!=='POST'||path!=='/telegram')return response(404);
    if(Number(request.headers.get('Content-Length')||0)>64000)return response(413);
    const data=await request.json().catch(()=>null);
    if(!Number.isSafeInteger(data?.update_id))return response(400);
    return response(await stub(env).receive(data));
  },
  async scheduled(event,env,ctx){
    if(env.TELEGRAM_BOT_TOKEN&&env.WEBHOOK_SECRET)ctx.waitUntil(stub(env).tick());
  }
};

function storageAdapter(sql){
  return {
    exec:q=>sql.exec(q),
    prepare:q=>({
      run:(...args)=>sql.exec(q,...args),
      all:(...args)=>sql.exec(q,...args).toArray(),
      get:(...args)=>sql.exec(q,...args).toArray()[0],
    })
  };
}

export class DealsBot extends DurableObject{
  constructor(ctx,env){
    super(ctx,env);
    this.sql=ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS received (id INTEGER PRIMARY KEY,at_ms INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY,data TEXT NOT NULL,checked INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS hippo (id INTEGER PRIMARY KEY,owner INTEGER NOT NULL,icons TEXT)');
    const saved=this.sql.exec('SELECT owner,icons FROM hippo WHERE id=1').toArray()[0];
    this.packOwner=saved?.owner;
    this.icons=saved?.icons?JSON.parse(saved.icons):null;
    this.alerts=notifications(storageAdapter(this.sql),'vsemkod_bot',()=>this.catalog(),
      body=>this.api('sendMessage',body),Date.now,20);
    this.incoming=new Set();
    this.menus=new Map();
  }

  async api(method,body){
    // Never propagate request URLs or Telegram response bodies to the caller.
    try{
      const upload=body instanceof FormData;
      const r=await fetch('https://api.telegram.org/bot'+this.env.TELEGRAM_BOT_TOKEN+'/'+method,{
        method:'POST',redirect:'manual',headers:upload?{}:{'content-type':'application/json'},
        body:upload?body:JSON.stringify(body),signal:AbortSignal.timeout(upload?18000:7000)
      });
      const result=await r.json();
      if(r.status===400&&method.startsWith('editMessage')&&/message is not modified/i.test(result.description))return true;
      if(r.status===400&&body.reply_markup?.inline_keyboard?.flat().some(b=>b.icon_custom_emoji_id)){
        const rows=body.reply_markup.inline_keyboard.map(row=>row.map(({icon_custom_emoji_id,...b})=>b));
        return this.api(method,{...body,reply_markup:{inline_keyboard:rows}});
      }
      if(!r.ok||!result.ok)throw Object.assign(Error('Telegram unavailable'),{
        status:r.status,retryAfter:result.parameters?.retry_after});
      return result.result;
    }catch(e){
      throw Object.assign(Error('Telegram unavailable'),{status:e.status,retryAfter:e.retryAfter});
    }
  }

  restore(){
    if(!this.data){
      const prev=this.sql.exec('SELECT data,checked FROM snapshot WHERE id=1').toArray()[0];
      if(prev){this.data=JSON.parse(prev.data);this.checked=prev.checked}
    }
  }

  publicFeed(){
    this.restore();
    if(!this.data)return null;
    return {checkedAt:this.data.checkedAt,deals:this.catalog().deals};
  }

  save(data){
    this.sql.exec('INSERT OR REPLACE INTO snapshot VALUES(1,?,?)',JSON.stringify(data),Date.now());
    this.data=data;
    this.checked=Date.now();
  }

  async refresh(){
    this.restore();
    if(this.data&&Date.now()-this.checked<60000)return;
    if(!this.pending)this.pending=this.download().finally(()=>{this.pending=null});
    await this.pending;
  }

  async download(){
    try{
      const r=await fetch(feedUrl,{redirect:'manual',signal:AbortSignal.timeout(6000)});
      if(!r.ok)throw Error('Feed unavailable');
      const {catalog}=await r.json();
      if(!Number.isFinite(Date.parse(catalog?.checkedAt))||!Array.isArray(catalog?.deals?.items)||
         !catalog.deals.items.length||catalog.deals.items.length>1000||
         Date.parse(catalog.checkedAt)<Date.parse(this.data?.checkedAt))throw Error('Invalid snapshot');
      const data={checkedAt:catalog.checkedAt,deals:catalog.deals,offers:catalog.offers,generatedAt:catalog.generatedAt,stale:catalog.stale};
      if(this.data?.checkedAt!==data.checkedAt||!this.data?.offers)this.save(data);
      this.checked=Date.now();
    }catch{
      if(!this.data)throw Error('Feed unavailable');
    }
  }

  // Pages builds may sit in the Actions queue. Only the cron and protected
  // readiness probe can start a scan, never an anonymous visitor.
  async sweep(){
    await this.refresh();
    if(!Array.isArray(this.data?.offers)||Date.now()-Date.parse(this.data.checkedAt)<14*60000)return;
    if(!this.scanning)this.scanning=this.scanSources().finally(()=>{this.scanning=null});
    await this.scanning;
  }

  async scanSources(){
    const base=this.data;
    const feed=promotionFeed(false,storageAdapter(this.sql));
    await feed.refresh();
    if(base!==this.data)return;
    const now=Date.now();
    const stale=!!base.stale||now-Date.parse(base.generatedAt)>86400000;
    const deals=feed.list({...base,stale},now);
    if(deals.sources.every(s=>s.failed))return;
    const ids=new Set(deals.items.map(d=>d.id));
    const failed=new Set(deals.sources.filter(s=>s.failed).map(s=>s.name));
    for(const d of this.catalog().deals.items){
      if(ids.has(d.id)||d.kind==='app')continue;
      const missing=failed.has(d.service)||failed.has(d.id.replace(/-free$/,''))||
        (d.kind==='promo'&&['froQ','TLDRadar','AgentsBench'].some(s=>failed.has(s)));
      if(missing)deals.items.push({...d,stale:true});
    }
    this.save({...base,stale,deals,checkedAt:new Date(now).toISOString()});
  }

  catalog(){
    const now=Date.now();
    const day=new Date(now+10800000).toISOString().slice(0,10);
    const stale=now-Date.parse(this.data.checkedAt)>3600000;
    const items=this.data.deals.items.filter(d=>(!d.until||d.until>=day)&&(!d.from||d.from<=day)&&
      (!d.expiresAt||Date.parse(d.expiresAt)>now)).map(d=>stale?{...d,stale:true}:d);
    return {deals:{...this.data.deals,items}};
  }

  async ready(){
    await this.sweep();
    const me=await this.api('getMe',{});
    return me.is_bot&&me.username==='vsemkod_bot'&&!!this.catalog().deals.items.length;
  }

  async publishFor(uid,cb){
    if(this.icons)return packLinks();
    if(this.publishing)return null;
    this.sql.exec('INSERT OR IGNORE INTO hippo(id,owner) VALUES(1,?)',uid);
    this.packOwner=this.sql.exec('SELECT owner FROM hippo WHERE id=1').toArray()[0].owner;
    if(this.packOwner!==uid)return null;
    this.publishing=true;
    try{
      const icons=await publishPacks(this.api.bind(this),uid);
      this.sql.exec('UPDATE hippo SET icons=? WHERE id=1 AND owner=?',JSON.stringify(icons),uid);
      this.icons=icons;
      return packLinks();
    }catch{
      return {text:'Не удалось завершить публикацию. Уже созданные наборы сохранятся при повторе.',
        reply_markup:{inline_keyboard:[[{text:'Повторить',callback_data:cb.data}],[{text:'В меню',callback_data:'home'}]]}};
    }finally{this.publishing=false}
  }

  async receive(update){
    const cb=update.callback_query;
    const message=cb?.message||update.message;
    const who=cb?.from||message?.from;
    const text=cb?cb.data:message?.text?.trim();
    const id=update.update_id;
    if(!who||who.is_bot||message?.chat?.type!=='private'||who.id!==message.chat.id||
      typeof text!=='string'||this.incoming.has(id)||this.sql.exec('SELECT 1 FROM received WHERE id=?',id).toArray().length)return 204;
    this.incoming.add(id);
    try{
      if(cb)this.ctx.waitUntil(this.api('answerCallbackQuery',{callback_query_id:cb.id}).catch(()=>{}));
      const key=who.id;
      const job=(this.menus.get(key)||Promise.resolve()).catch(()=>{}).then(async()=>{
        this.restore();
        if(!this.data&&!['/start','/help','/unsubscribe','/stop','/support','/shop','/paysupport','home','alerts:off'].includes(text))await this.refresh();
        const invite=invitation(text,cb,this.env.WEBHOOK_SECRET,who.id,this.packOwner);
        const result=invite?.claim?await this.publishFor(who.id,cb):invite?.reply||
          await publicReply(text,cb,who,this.alerts,()=>this.catalog());
        if(result)await present(this.api.bind(this),who.id,cb,decorate(result,this.icons),true);
      });
      this.menus.set(key,job);
      try{await job}finally{if(this.menus.get(key)===job)this.menus.delete(key)}
      this.sql.exec('INSERT INTO received VALUES(?,?)',id,Date.now());
      return 204;
    }catch(e){
      if(e.status===403)this.alerts.select(who.id,'off');
      return [400,403].includes(e.status)?204:503;
    }finally{this.incoming.delete(id)}
  }

  async tick(){
    this.sql.exec('DELETE FROM received WHERE at_ms < ?',Date.now()-2*86400000);
    await this.sweep();
    if(!this.sql.exec('SELECT 1 FROM alert_users LIMIT 1').toArray().length)return;
    if(Date.now()-Date.parse(this.data.checkedAt)>3600000)return;
    if(await this.alerts.flush())await this.ctx.storage.setAlarm(Date.now()+15000);
  }
  async alarm(){await this.tick()}
}
