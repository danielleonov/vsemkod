import {dealKey,deadline,keyboard,preferences,matches} from './notifications.mjs';
export const supportEmail='leonovlabs.support@gmail.com';
export const isDeals=input=>input==='deals'||input==='/deals'||/^deals:(all|app|out|quick):\d{1,5}(?::(?:[a-f0-9]{16}|refresh))?$/.test(input);
const pageSize=5;
export function dealsMenu(input,catalog,kb=keyboard) {
  const [,filter='all',number='0',key]=input.split(':');
  const list=catalog.deals?.items??[];
  const selected=list.filter(d=>matches(d,filter));
  const pages=Math.max(1,Math.ceil(selected.length/pageSize));
  const index=Math.min(pages-1,Math.max(0,Number.parseInt(number,10)||0));
  const address='deals:'+filter+':'+index;
  const stamp=d=>[d.access,deadline(d),d.stale?'Уточни доступность':''].filter(Boolean).join(' · ');
  if(key&&key!=='refresh'){
    const d=selected.find(item=>dealKey(item)===key);
    if(!d)return {text:'Эта раздача больше не доступна.',reply_markup:kb([[['Все раздачи','deals']]])};
    const buttons=[[[d.indirect?'Открыть анонс':'Открыть '+d.service,d.url]]];
    if(d.source!==d.url)buttons.push([['Условия акции',d.source]]);
    if(d.kind==='app')buttons.push([['Скачать ВсемКод','https://vsemkod.ru/']]);
    buttons.push([['К раздачам',address],['В меню','home']]);
    return {text:[d.title+' · '+d.service,stamp(d),d.summary,d.instructions,d.model?'Модель · '+d.model:'',
      'Данные от '+new Date(d.checked).toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'})].filter(Boolean).join('\n\n'),reply_markup:kb(buttons)};
  }
  const items=selected.slice(index*pageSize,(index+1)*pageSize);
  const keys=items.map(d=>[[d.title+' · '+d.service,address+':'+dealKey(d)]]);
  const previous=index?[['← Назад','deals:'+filter+':'+(index-1)]]:[];
  const next=index+1<pages?[['Дальше →','deals:'+filter+':'+(index+1)]]:[];
  if(pages>1)keys.push([...previous,...next]);
  const row=(name,id)=>[(filter===id?'✓ ':'')+name,'deals:'+id+':0'];
  const info=items.map(d=>d.title+' · '+d.service+'\n'+stamp(d)).join('\n\n');
  return {text:'Бесплатные раздачи · '+selected.length+'\nСтраница '+(index+1)+' из '+pages+'\n\n'+
    (info||'Сейчас подходящих предложений нет.')+(catalog.deals?.zenUnavailable?'\n\nДанные OpenCode могут быть неполными.':'')+
    (catalog.deals?.googleUnavailable?'\n\nТарифы Google AI Studio временно недоступны.':''),
    reply_markup:kb([[row('Все','all'),row('ВсемКод','app')],[row('Другие сервисы','out'),row('Без входа','quick')],
      ...keys,[['Уведомления о раздачах','alerts']],[['Обновить',address+':refresh'],['В меню','home']]])};
}


export async function publicReply(text,callback,user,alerts,catalog,privatePreview=false){
  if(['/help','/support','/paysupport'].includes(text) && !callback) {
    return {text:'Поддержка ВсемКода\n'+supportEmail+'\n\nНе отправляй пароли, ключи API и данные карты.',
      reply_markup:keyboard([[['В меню','home']]])};
  }
  const freeHome={text:'ВсемКод · бесплатные раздачи\n\nСмотри, где можно писать код бесплатно, и выбери, о каких раздачах сообщать.\n\nПоддержка · '+supportEmail,
      reply_markup:keyboard([[['Все раздачи','deals']],[['Уведомления о раздачах','alerts']],
        [['Канал для вайбкодеров','https://t.me/leonovlabs']]])};
  const pref=['/subscribe','/notifications','/start deals','/start alerts'].includes(text)||callback&&text==='alerts';
  const filter=callback&&/^alerts:(all|app|out|quick|promo|off)$/.test(text)?text.slice(7):
      ['/unsubscribe','/stop'].includes(text)?'off':null;
  const browsing=callback?isDeals(text):text==='/deals';
  if(pref||filter){
    if(filter)alerts.select(user.id,filter);
    return preferences(alerts.status(user.id),!!filter);
  }
  if(browsing){
    if(text.endsWith(':refresh'))await catalog.refresh?.();
    return dealsMenu(text,catalog());
  }
  if(!privatePreview&&(text==='/start'||callback&&text==='home'))return freeHome;
  return null;
}
