import {dealKey,deadline,keyboard,preferences,matches,escapeHtml,offerLink} from './notifications.mjs';
import {products} from './products.mjs';

export const supportEmail='leonovlabs.support@gmail.com';
export const isDeals=input=>input==='deals'||input==='/deals'||/^deals:(all|app|out|quick):\d{1,5}(?::(?:[a-f0-9]{16}|refresh))?$/.test(input);
const site='https://vsemkod.ru/';
const home=['‹ В меню','home'];
const bell=(active,screen)=>[active?'🔕 Выключить уведомления':'🔔 Включить уведомления','bell:'+(active?'off':'on')+':'+screen,active?undefined:'primary'];
const screen=(text,rows,kb=keyboard)=>({text,parse_mode:'HTML',reply_markup:kb(rows)});
const shopGroups={sub:'Подписки',cdk:'Коды активации',api:'API-ключи'};

function storeMenu(group){
  const tabs=Object.entries(shopGroups).map(([id,name])=>[(id===group?'✓ ':'')+(id==='cdk'?'CDK':name),'store:'+id]);
  const items=products.filter(p=>p.group===group).map(p=>[[p.title+' ↗',site+'#product/'+p.slug]]);
  return screen('🛍 <b>Магазин</b>   ·   '+shopGroups[group]+'\n\n'+(group==='cdk'?
    'Код активируется на твоём аккаунте по ссылке партнёра. Продажа кодов пока закрыта.':
    'Выбери продукт, чтобы посмотреть условия и перейти к провайдеру. Оплата в vsemkod пока закрыта.'),
    [tabs,...items,[['Как купить', 'buy'],home]]);
}

export function dealsMenu(input,catalog,kb=keyboard,active=false){
  const [,raw='out',number='0',key]=input.split(':');
  const filter=raw==='all'?'out':raw;
  const list=catalog.deals?.items??[];
  // Old digest and menu buttons can still refer to one deal by its stable ID.
  if(key&&key!=='refresh'){
    const d=list.find(item=>dealKey(item)===key);
    if(!d)return screen('Эта раздача больше не доступна.',[[['Другие раздачи','deals'],home]],kb);
    const back=d.kind==='app'?'app':'out';
    return screen('<b>'+escapeHtml(d.title)+'</b> · '+escapeHtml(d.service)+'\n'+escapeHtml([deadline(d),d.access].filter(Boolean).join(' · ')),
      [[['Открыть раздачу ↗',d.url]],[['‹ К раздачам','deals:'+back+':0'],home]],kb);
  }
  const app=filter==='app'||filter==='quick';
  const unique=new Map();
  for(const d of list){
    if(!matches(d,filter)||(app&&d.kind!=='app'))continue;
    const id=app?d.modelId||d.title:JSON.stringify([d.title,d.service,d.url]);
    if(!unique.has(id)||unique.get(id).stale&&!d.stale)unique.set(id,d);
  }
  const rows=[];
  // Stay within Telegram's 1024-character photo captions after HTML parsing.
  const chunks=[[]];
  let size=0;
  for(const d of unique.values()){
    const line=offerLink(d,app);
    if(!line)continue;
    if(size+line.length>925||chunks.at(-1).length>=20){chunks.push([]);size=0}
    chunks.at(-1).push(line.html);size+=line.length;
  }
  const page=Math.min(chunks.length-1,Number(number)||0);
  const address='deals:'+filter+':';
  const nav=[];
  if(page)nav.push(['‹ Назад',address+(page-1)]);
  if(page<chunks.length-1)nav.push(['Ещё →',address+(page+1)]);
  if(nav.length)rows.push(nav);
  rows.push([[app?'🌐 Другие сервисы':'💻 Модели в vsemkod',app?'deals':'deals:app:0']]);
  if(app)rows.push([['Скачать vsemkod ↗',site+'#app']]);
  rows.push([bell(active,address+page)],[home]);
  const title=app?'💻 <b>Модели в vsemkod</b>':'🎁 <b>Раздачи в других сервисах</b>';
  return screen(title+'\n\n'+(chunks[page].join('\n')||'Сейчас нет доступных раздач.'),rows,kb);
}

export async function publicReply(text,callback,user,alerts,catalog,privatePreview=false){
  const target=callback&&/^bell:(on|off):(home|deals:(?:app|out|quick):\d{1,5}|settings)$/.exec(text);
  if(target){
    // Explicit target state makes retries safe and never flips a second time.
    alerts.select(user.id,target[1]==='off'?'off':'all');
    text=target[2];
  }
  const active=alerts?.status(user.id);
  if(['/help','/support','/paysupport'].includes(text)&&!callback||callback&&text==='help'){
    return screen('<b>Поддержка vsemkod</b>\n'+supportEmail+'\n\nНе отправляй пароли, ключи API и данные карты.',[[home]]);
  }
  if(!callback&&['/subscribe','/unsubscribe','/stop'].includes(text)){
    const on=text==='/subscribe';
    alerts.select(user.id,on?active||'all':'off');
    return screen(on?'🔔 <b>Уведомления включены</b>':'🔕 <b>Уведомления отключены</b>',[[bell(on,'settings')],[home]]);
  }
  if(text==='/notifications'||callback&&text==='filters')return preferences(active);
  const filter=callback&&/^alerts:(all|app|out|quick|promo|off)$/.test(text)?text.slice(7):null;
  if(filter){
    alerts.select(user.id,filter);
    return preferences(alerts.status(user.id),true);
  }
  if(callback&&['alerts','settings'].includes(text)||!callback&&text==='/start alerts'){
    return screen('<b>Новые раздачи</b>\n\n'+(active?'🔔 Уведомления включены':'🔕 Уведомления выключены'),
      [[bell(active,'settings')],[['Выбрать раздачи','filters'],home]]);
  }
  if(callback?isDeals(text):['/deals','/models','/start deals'].includes(text)){
    if(text==='/models')text='deals:app:0';
    if(text==='/start deals')text='/deals';
    if(text.endsWith(':refresh'))await catalog.refresh?.();
    return dealsMenu(text,catalog(),keyboard,active);
  }
  if(!callback&&['/shop','/start shop'].includes(text)||callback&&['store','store:sub','store:cdk','store:api'].includes(text)){
    return storeMenu(text.split(':')[1]||'sub');
  }
  if(callback&&text==='buy'){
    return screen('<b>Как купить</b>\n\n1. Открой товар в магазине.\n2. Проверь регион и условия.\n3. Перейди на сайт сервиса для оплаты.\n\nКоды CDK пока недоступны.',
      [[['Открыть магазин ↗',site+'#catalog']],[['‹ К товарам','store'],home]]);
  }
  if(!privatePreview&&(text==='/start'||text==='/start home'||callback&&text==='home')){
    return screen('<b>Пиши код бесплатно или почти бесплатно</b>\n\nПоддержка · '+supportEmail,
      [[['🎁 Бесплатные раздачи','deals','success']],[['💻 Модели в vsemkod','deals:app:0']],[['🛍 Магазин','store']],
       [bell(active,'home')],[['Канал ↗','https://t.me/leonovlabs'],['Сайт ↗',site]]]);
  }
  return null;
}

export async function present(api,chat,callback,output,withBanner=false){
  const {text,...markup}=output;
  const id=callback?.message?.message_id;
  const common={chat_id:chat,...markup};
  const plain={...common,text,link_preview_options:{is_disabled:true}};
  if(callback&&id){
    if(callback.message.photo?.length)return api('editMessageCaption',{...common,message_id:id,caption:text});
    return api('editMessageText',{...plain,message_id:id});
  }
  if(withBanner&&!callback){
    try{
      return await api('sendPhoto',{...common,photo:site+'assets/telegram-menu.jpg',caption:text});
    }catch(error){
      if(error.status!==400)throw error;
    }
  }
  return api('sendMessage',plain);
}
