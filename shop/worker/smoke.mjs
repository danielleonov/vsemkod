// Local integration test. All outbound requests are intercepted by Miniflare.
import {Miniflare,Response,convertV4MiniflareOptions} from '../../demo-worker/node_modules/miniflare/dist/src/index.js';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {signInvite} from './packs.mjs';

const code=readFileSync(new URL('../.runtime/worker/worker.js',import.meta.url),'utf8');
const token='0:test_worker_bot_access_not_a_real_token';
const secret='only_for_local_smoke_tests_0123456789';
const sent=[];
const uploads=new Map();
let testBackup=true,scans=0;
const data={catalog:{checkedAt:new Date(Date.now()-3600000).toISOString(),offers:[],generatedAt:new Date().toISOString(),deals:{items:[
  {id:'demo',title:'Example',service:'Example',url:'https://example.com/',source:'https://example.com/',summary:'Example',checked:'2026-12-15',kind:'promo',until:'2099-01-01'}
]}}};
const mf=new Miniflare(convertV4MiniflareOptions({
  modules:true,script:code.replace("this.checked < 6e4","this.checked < 0"),compatibilityDate:'2026-06-01',compatibilityFlags:['nodejs_compat'],
  bindings:{TELEGRAM_BOT_TOKEN:token,WEBHOOK_SECRET:secret},
  durableObjects:{BOT:{className:'DealsBot',useSQLite:true}},
  outboundService:async r=>{
    if(r.url==='https://vsemkod.ru/public-state.json')return Response.json(data);
    if(r.url.startsWith('https://vsemkod.ru/assets/hippo/')){
      const filename=r.url.split('/').at(-1);
      return new Response(readFileSync(new URL('../public/assets/hippo/'+filename,import.meta.url)),{headers:{'content-type':'image/png'}});
    }
    if(testBackup&&!r.url.startsWith('https://api.telegram.org/')){
      scans++;
      if(r.url==='https://kiro.dev/pricing/')return new Response('KIRO FREE $0 per month 50 credits Claude Sonnet 4.5 Download now');
      return new Response('unavailable',{status:503});
    }
    assert.ok(r.url.startsWith('https://api.telegram.org/bot'+token+'/'));
    if(r.url.endsWith('/getMe'))return Response.json({ok:true,result:{username:'vsemkod_bot',is_bot:true}});
    const method=r.url.split('/').at(-1);
    if(method==='getStickerSet'){
      const {name}=await r.json();
      return uploads.has(name)?Response.json({ok:true,result:uploads.get(name)}):Response.json({ok:false},{status:400});
    }
    if(method==='createNewStickerSet'){
      const form=await r.formData();
      assert.equal(form.get('user_id'),'157');
      const sticker_type=form.get('sticker_type');
      const size=sticker_type==='custom_emoji'?100:512;
      const entries=JSON.parse(form.get('stickers'));
      assert.equal(entries.length,8);
      for(const input of entries){
        const blob=form.get(input.sticker.slice(9));
        const buffer=Buffer.from(await blob.arrayBuffer());
        assert.equal(buffer.readUInt32BE(16),size);
        assert.equal(buffer.readUInt32BE(20),size);
        assert.equal(buffer[25],6);
      }
      uploads.set(form.get('name'),{sticker_type,stickers:entries.map((item,i)=>({custom_emoji_id:String(1000+i)}))});
    }
    if(['sendPhoto','editMessageCaption','editMessageText','sendMessage'].includes(method)){
      const body=await r.json();
      sent.push({...body,method,text:body.caption??body.text});
    }
    return Response.json({ok:true,result:true});
  }
}));
try{
  const headers={'X-Telegram-Bot-Api-Secret-Token':secret};
  const post=async(update_id,text,press=false)=>{
    const from={id:157},message={from,chat:{type:'private',id:157},text,message_id:52,photo:press==='old'?undefined:[{file_id:'photo'}]};
    const body=JSON.stringify({update_id,...press?{callback_query:{id:'cb',from,message,data:text}}:{message}});
    const r=await mf.dispatchFetch('https://local.test/telegram',{method:'POST',headers,body});
    assert.equal(r.status,204);
  };
  assert.equal((await mf.dispatchFetch('https://local.test/ready')).status,404);
  const check=await mf.dispatchFetch('https://local.test/ready',{headers});assert.equal(check.status,204,(await check.text()).slice(0,450));
  const backup=await (await mf.dispatchFetch('https://local.test/deals.json')).json();
  assert.ok(scans>=12);
  assert.ok(backup.deals.items.some(d=>d.service==='Kiro'&&!d.stale));
  assert.deepEqual(Object.keys(backup).sort(),['checkedAt','deals']);
  testBackup=false;
  data.catalog.checkedAt=new Date(Date.now()+500).toISOString();
  const worker=await mf.getWorker();
  await worker.scheduled({cron:'*/5 * * * *'});
  await post(1,'/start alerts');await post(2,'alerts:promo',true);
  await post(2,'alerts:promo',true);
  assert.equal(sent.length,2);
  assert.match(sent[1].text,/включены/);
  await post(3,'/deals');
  assert.match(sent[2].text,/Example/);
  await worker.scheduled({cron:'*/5 * * * *'});
  assert.equal(sent.length,3);
  data.catalog.checkedAt=new Date(Date.now()+1000).toISOString();
  data.catalog.deals.items.push({...data.catalog.deals.items[0],id:'new',title:'New model'});
  await worker.scheduled({cron:'*/5 * * * *'});
  await worker.scheduled({cron:'*/5 * * * *'});
  assert.equal(sent.length,4);
  assert.match(sent[3].text,/New model/);
  await post(4,'/unsubscribe');
  assert.match(sent[4].text,/отключены/);
  await post(5,'/help');
  assert.ok(sent[5].text.includes('leonovlabs.support@gmail.com'));
  await post(6,'/start');
  assert.ok(!sent[6].text.includes('gmail.com')&&sent[6].text.includes('t.me/leonovlabs'));
  assert.equal(sent[6].method,'sendPhoto');
  assert.match(sent[6].photo,/telegram-menu.jpg$/);
  const toggle=()=>sent.at(-1).reply_markup.inline_keyboard.flat().find(b=>b.callback_data?.startsWith('bell:')).callback_data;
  assert.equal(toggle(),'bell:on:home');
  await post(7,toggle(),true);
  assert.equal(toggle(),'bell:off:home');
  await post(8,toggle(),true);
  assert.equal(toggle(),'bell:on:home');
  await post(9,'deals',true);
  assert.match(sent.at(-1).text,/href="https:\/\/example.com\//);
  await post(10,'store:cdk',true);
  assert.ok(sent.at(-1).reply_markup.inline_keyboard.flat().some(b=>b.callback_data==='item:google-ai-pro-cdk'));
  await post(12,'item:google-ai-pro-cdk',true);
  assert.match(sent.at(-1).text,/Google AI Pro CDK \(1 месяц\)/);
  assert.ok(sent.at(-1).reply_markup.inline_keyboard.flat().every(b=>!b.url));
  assert.ok(sent.slice(7).every(s=>s.message_id===52&&s.method==='editMessageCaption'));
  await post(11,'home','old');
  assert.equal(sent.at(-1).method,'editMessageText');
  assert.equal(sent.at(-1).message_id,52);
  const until=Math.floor(Date.now()/1000)+3600;
  await post(13,'/start hippo_'+until+'_'+signInvite(secret,until));
  const confirm=sent.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  assert.ok(confirm.startsWith('publish:')&&confirm.length<=64);
  assert.equal(uploads.size,0);
  await post(14,confirm,true);
  assert.equal(uploads.size,2);
  assert.match(sent.at(-1).text,/готовы/);
  await post(15,'home',true);
  assert.equal(sent.at(-1).reply_markup.inline_keyboard[0][0].icon_custom_emoji_id,'1002');
  console.log('Worker ready, authorization, SQLite subscription, repeated update, cron delivery, deals and opt-out OK');
}finally{await mf.dispose()}
