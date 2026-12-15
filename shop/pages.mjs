// Build the read-only project site. Never publish a runtime database, user
// settings, order history, pairing links, payment code or credentials.
import {readFile,writeFile,mkdir,copyFile,readdir,access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {selectCatalog,showcase} from './catalog.mjs';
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
    .replace(/Пока магазин работает[^<]+/,'На сайте можно сравнить варианты доступа. Продажи пока закрыты. Бесплатные модели доступны уже сейчас.')
    .replace('Выбрать подписку','О подписках').replace('Сравнить пакеты API','Об API')
    .replace('href="https://vsemkod.ru/" target="_blank" rel="noopener">О проекте','href="/classic.html">О проекте')
    .replace('Каждые 15 минут проверяем','Примерно раз в 15 минут проверяем')
    .replace('<title>', '<meta name="description" content="ВсемКод — открытое приложение для работы с кодом и каталог бесплатных ИИ-моделей. Смотри активные раздачи и получай уведомления в Telegram.">\n  <title>');
}

export function publicState(catalog){
  const guides=showcase.map(({sku,title,group,logo,description})=>({
    sku,title,group,logo,description,plan:group==='sub'?'для чата':'для кода',
    guide:group==='sub'?'Подписка расширяет лимиты чата в приложении провайдера. Доступ по API оплачивается отдельно. Условия зависят от региона.':
      'Ключ для API подключается в настройках редактора. Провайдер учитывает объём запросов и ответов. Перед запуском проверь цену модели и задай лимит расходов.'
  }));
  return {catalog,showcase:guides,bot:{handle:'vsemkod_bot'}};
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
  await copyFile(filename('index.html'),join(directory,'classic.html'));
  for(const name of ['style.css','main.js','wave.js'])await copyFile(join(published,name),join(directory,name));
  for(const name of await readdir(join(published,'assets'))){
    if(!/^[\w.-]+\.(svg|woff2|txt|md)$/i.test(name))continue;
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
