// Build the read-only project site. Never publish a runtime database, user
// settings, order history, pairing links, payment code or credentials.
import {readFile,writeFile,mkdir,copyFile,readdir,access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {products} from './products.mjs';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {selectCatalog} from './catalog.mjs';
import {promotionFeed} from './deals.mjs';

const here=fileURLToPath(new URL('.',import.meta.url));
const root=resolve(here,'..');
const filename=(name)=>join(root,'site',name);
const published=join(here,'public');

export function publicHTML(html){
  return html.replace('<html lang="ru"','<html data-pages lang="ru"')
    .replace(/<a class="pill glass basket"[^]*?<\/a>/,
      '<a class="pill glass basket" href="https://t.me/vsemkod_bot?start=alerts" target="_blank" rel="noopener noreferrer" aria-label="Уведомления о раздачах"><svg aria-hidden="true" class="ic"><use href="/assets/ui.svg#gift"/></svg><span>Уведомления</span></a>')
    .replace(/<section id="orders"[^]*?<\/section>/,'<section id="orders" hidden></section>')
    .replace(/<span id="demo-note">[^<]*<\/span>/,'<span id="demo-note" hidden></span>')
    .replace(/Пока магазин работает[^<]+/,'Да — магазин работает в @vsemkod_bot с оплатой через ЮKassa (СБП и карты РФ) и мгновенной автовыдачей: подписки с 2FA, API-пакеты (DeepSeek, Claude Sonnet 5.5, Qwen 4) и SMS-активации. А 1 000 000 токенов DeepSeek в неделю можно забрать бесплатно за подписку на @leonovlabs.')
    .replace('href="https://vsemkod.ru/" target="_blank" rel="noopener">О проекте','href="/classic.html">О проекте')
    .replace('Каждые 15 минут проверяем','Примерно раз в 15 минут проверяем')
    .replace('<title>', '<meta name="description" content="vsemkod — открытое приложение для работы с кодом и каталог бесплатных ИИ-моделей. Смотри активные раздачи и получай уведомления в Telegram.">\n  <title>');
}

export function publicState(catalog){
  return {catalog,showcase:products,bot:{handle:'vsemkod_bot'}};
}

export async function build(directory){
  if(resolve(directory)===root||resolve(directory)===resolve(root,'site'))throw Error('Use a separate build directory');
  const runtime=join(here,'.runtime');
  await mkdir(runtime,{recursive:true});
  const db=new DatabaseSync(join(runtime,'public.sqlite'));
  let result;
  try{
    const feed=promotionFeed(false,db);
    await feed.refresh();
    const now=Date.now();
    const catalog=selectCatalog(JSON.parse(await readFile(join(root,'catalog-bot/data/catalog-v2.json'),'utf8')),now);
    result=publicState({...catalog,checkedAt:new Date(now).toISOString(),deals:feed.list(catalog,now)});
  }finally{db.close()}
  if(!result.catalog.deals.items.length||!result.catalog.offers.length)throw Error('Empty snapshot');
  const failures=result.catalog.deals.sources.filter(s=>s.failed).map(s=>s.name);
  console.log('Offers:',result.catalog.deals.items.length,'Unavailable sources:',failures.join(', ')||'none');
  if(failures.length===result.catalog.deals.sources.length)throw Error('All sources unavailable');
  await mkdir(join(directory,'assets'),{recursive:true});
  await mkdir(join(directory,'assets','hippo'),{recursive:true});
  for(const file of await readdir(join(published,'assets','hippo'))){
    if(/^(emoji|sticker)-[a-z]+\.png$/.test(file))
      await copyFile(join(published,'assets','hippo',file),join(directory,'assets','hippo',file));
  }
  await mkdir(join(directory,'assets','brands'),{recursive:true});
  for(const file of await readdir(join(published,'assets','brands')).catch(()=>[])){
    if(/^brand-[a-z]+\.png$/.test(file))
      await copyFile(join(published,'assets','brands',file),join(directory,'assets','brands',file));
  }
  await copyFile(filename('index.html'),join(directory,'classic.html'));
  for(const name of ['style.css','main.js','wave.js','cage.sh'])await copyFile(join(published,name),join(directory,name));
  for(const name of await readdir(join(published,'assets'))){
    if(name!=='telegram-menu.jpg'&&!/^[\w.-]+\.(svg|woff2|txt|md)$/i.test(name))continue;
    await copyFile(join(published,'assets',name),join(directory,'assets',name));
  }
  await copyFile(filename('assets/logo.svg'),join(directory,'logo.svg'));
  await copyFile(filename('motion.js'),join(directory,'rain.js'));
  for(const name of ['chat','panel-changes','settings-models'])
    await copyFile(filename('assets/d-dark-'+name+'.webp'),join(directory,'app-'+name+'.webp'));
  const html=publicHTML(await readFile(join(published,'index.html'),'utf8'));
  if(!html.includes('data-pages')||html.includes('href="#orders"')||html.includes('тестовый код'))throw Error('Unexpected preview markup');
  await writeFile(join(directory,'index.html'),html);
  await writeFile(join(directory,'public-state.json'),JSON.stringify(result));
  for(const m of html.matchAll(/(?:src|href)="\/(?!\/)([^"#?]+)/g))await access(join(directory,m[1]));
  for(const d of result.catalog.deals.items){
    if(d.logo!=='model')await access(join(directory,'assets',d.logo+'.svg'));
    if([d.url,d.source,d.evidence].filter(Boolean).some(u=>new URL(u).protocol!=='https:'))throw Error('Invalid deal link');
  }
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
  await build(resolve(process.argv[2]||join(root,'_site')));
