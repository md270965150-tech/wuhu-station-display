(() => {
  'use strict';
  const mode=document.getElementById('presentation-mode'), theme=document.getElementById('presentation-theme'), tone=document.getElementById('presentation-tone');
  if(!mode||!theme)return;
  mode.querySelector('option[value=auto]').textContent='自动：节日 / 节气 / 日常日夜';
  mode.querySelector('option[value=theme]').textContent='手动：节日 / 节气主题';
  const label=(element,text)=>{const node=element?.closest('label')?.firstChild;if(node?.nodeType===3)node.textContent=text;};
  label(theme,'节日 / 节气主题');label(tone,'主题日夜');
  const notes=mode.closest('form').querySelectorAll('.field-note');
  if(notes[0])notes[0].textContent='自动按北京时间06–18为日间，其余为夜间。节日优先于同日节气，日期标签同时保留。手动主题默认到有效窗口或当天午夜恢复自动；长期固定需勾选。新增5主题仅显示当日名称与关怀提醒，不提供放假安排。2027不推测调休假期。背景是文化装饰，天气以实际数据为准。';
})();
