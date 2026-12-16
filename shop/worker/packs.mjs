import {createHmac,timingSafeEqual} from 'node:crypto';
import {keyboard} from '../notifications.mjs';

const art=[['store','🛍'],['bell','🔔'],['gift','🎁'],['code','💻'],['sleep','🔕'],['download','⬇️'],['key','🔑'],['ok','✅']];
const base='https://vsemkod.ru/assets/hippo/';
const packs=[
  {name:'vsemkod_hippo_emoji_by_vsemkod_bot',type:'custom_emoji',title:'vsemkod · Эмодзи',prefix:'emoji'},
  {name:'vsemkod_hippo_by_vsemkod_bot',type:'regular',title:'vsemkod · Бегемотик',prefix:'sticker'}
];
const iconKey=data=>{
  if(data==='store')return 'store';
  if(data==='download')return 'download';
  if(data==='deals')return 'gift';
  if(data==='deals:app:0')return 'code';
  if(data==='store:api')return 'key';
  if(data?.startsWith('bell:on:'))return 'bell';
  if(data?.startsWith('bell:off:')||data==='alerts:off')return 'sleep';
};
export function decorate(out,icons){
  if(!icons||!out.reply_markup)return out;
  const rows=out.reply_markup.inline_keyboard.map(row=>row.map(button=>{
    const icon=icons[iconKey(button.callback_data)];
    return icon?{...button,icon_custom_emoji_id:icon}:button;
  }));
  return {...out,reply_markup:{inline_keyboard:rows}};
}

// This capability only allows creating the two fixed packs. No other admin
// actions or access to conversations are available through the link.
export function signInvite(secret,until){
  return createHmac('sha256',secret).update('vsemkod/sticker-owner/v1/'+until).digest('hex').slice(0,32);
}
const menu=(text,rows=[])=>({text,reply_markup:keyboard([...rows,[['В меню','home']]])});
export function invitation(text,callback,secret,uid,owner,now=Date.now()){
  const match=/^(\/start hippo_|publish:)(\d{10})_([a-f0-9]{32})$/.exec(text);
  if(!match||!!callback!==(match[1]==='publish:'))return null;
  const end=Number(match[2])*1000;
  if(end<now||end-now>8*86400000||
    !timingSafeEqual(Buffer.from(match[3]),Buffer.from(signInvite(secret,match[2])))||
    owner&&uid!==owner)return {reply:menu('Ссылка недействительна или уже использована.')};
  if(!callback)return {reply:menu('Наборы vsemkod\n\nБудут опубликованы 8 стикеров и 8 эмодзи. Владельцем станет этот Telegram-аккаунт. Создавай наборы только с аккаунта владельца бота.',
    [[['Создать наборы','publish:'+match[2]+'_'+match[3],'success']]])};
  return {claim:true};
}

async function ensurePack(api,uid,pack){
  const current=()=>api('getStickerSet',{name:pack.name});
  try{return await current()}catch(e){if(e.status!==400)throw e}
  const form=new FormData();
  for(const [k,v] of Object.entries({user_id:uid,name:pack.name,title:pack.title,sticker_type:pack.type}))form.set(k,String(v));
  const entries=await Promise.all(art.map(async([key,emoji])=>{
    const filename=pack.prefix+'-'+key+'.png';
    const res=await fetch(base+filename,{redirect:'manual',signal:AbortSignal.timeout(6500)});
    if(!res.ok||!res.headers.get('content-type')?.startsWith('image/png'))throw Error('Missing artwork');
    const png=await res.blob();
    if(!png.size||png.size>524288)throw Error('Invalid sticker');
    form.set(key,png,filename);
    return {sticker:'attach://'+key,format:'static',emoji_list:[emoji]};
  }));
  form.set('stickers',JSON.stringify(entries));
  await api('createNewStickerSet',form);
  return current();
}

export async function publishPacks(api,uid){
  const icons={};
  for(const pack of packs){
    const set=await ensurePack(api,uid,pack);
    if(set.sticker_type!==pack.type||set.stickers?.length!==art.length)throw Error('Unexpected sticker set');
    if(pack.type==='custom_emoji')art.forEach(([key],index)=>{
      const id=set.stickers[index].custom_emoji_id;
      if(!/^\d{1,24}$/.test(id||''))throw Error('Missing emoji');
      icons[key]=id;
    });
  }
  return icons;
}

export function packLinks(){
  return menu('Наборы vsemkod готовы. Открой главное меню, чтобы увидеть новые кнопки.',[
    [['Добавить эмодзи','https://t.me/addemoji/'+packs[0].name]],
    [['Добавить стикеры','https://t.me/addstickers/'+packs[1].name]]]);
}
