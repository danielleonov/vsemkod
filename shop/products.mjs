// Public product descriptions only. Checkout fixtures and supplier secrets stay off Pages.
export const products=[
  ['chatgpt-plus','ChatGPT Plus','sub','openai','OpenAI','Подписка на ChatGPT для личного аккаунта. Доступ к API оплачивается отдельно.','https://chatgpt.com/pricing/'],
  ['claude-pro','Claude Pro','sub','claude','Anthropic','Расширенные лимиты Claude и работа с Claude Code. Тариф не пополняет баланс API.','https://claude.com/pricing'],
  ['google-ai-pro','Google AI Pro','sub','gemini','Google One','Подписка на Gemini и дополнительные возможности Google One. Действует на выбранном аккаунте Google.','https://one.google.com/about/google-ai-plans/'],
  ['google-ai-pro-cdk','Google AI Pro · CDK','cdk','gemini','Google One','Активация по ссылке с уникальным кодом от партнёра Google. Подойдёт только для аккаунта, региона и тарифа из условий предложения.','https://support.google.com/googleone/answer/15801606?hl=ru'],
  ['deepseek-api','DeepSeek API','api','deepseek','DeepSeek','Баланс для работы с моделями DeepSeek в редакторе или боте. Ввод и ответы тарифицируются отдельно.','https://platform.deepseek.com/'],
  ['gpt-api','GPT API','api','openai','OpenAI','Оплата запросов к моделям OpenAI. Подписка ChatGPT Plus для этого не нужна.','https://platform.openai.com/settings/organization/billing/overview'],
  ['gemini-api','Gemini API','api','gemini','Google AI Studio','Доступ к Gemini для редактора или приложения. Расход учитывается в проекте Google AI Studio отдельно от Google AI Pro.','https://ai.google.dev/gemini-api/docs/billing?hl=ru'],
].map(([slug,title,group,logo,provider,guide,url])=>({
  slug,sku:slug+'-demo-1',title:title.replace(' · CDK',' CDK'),group:group==='cdk'?'sub':group,logo,provider,guide,url,
  activation:group==='cdk',plan:group==='api'?'по расходу':'1 месяц',
  description:({sub:'Подписка',cdk:'Активация Gemini',api:'Ключ API'})[group]+' · '+provider
}));
