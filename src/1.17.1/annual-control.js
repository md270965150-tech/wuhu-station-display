(() => {
  'use strict';
  const mode=document.getElementById('presentation-mode'), theme=document.getElementById('presentation-theme'), tone=document.getElementById('presentation-tone');
  if(!mode||!theme)return;
  mode.querySelector('option[value=auto]').textContent='自动：节日 / 节气 / 日常日夜';
  mode.querySelector('option[value=theme]').textContent='手动：节日 / 节气主题';
  const label=(element,text)=>{const node=element?.closest('label')?.firstChild;if(node?.nodeType===3)node.textContent=text;};
  label(theme,'节日 / 节气主题');label(tone,'主题日夜');
  const notes=mode.closest('form').querySelectorAll('.field-note');
  if(notes[0])notes[0].textContent='北京时间 06:00–18:00 为日间，其余为夜间。手动主题到期或午夜恢复自动，长期固定需勾选。平安夜、跨年夜从 18:00 开始。节日优先于节气，日期标签可并列。节气和农历节日已核对至 2030 年，主题不代表放假安排或现场天气。';
})();
