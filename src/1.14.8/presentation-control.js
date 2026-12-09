(() => {
  'use strict';
  const KEY='b30PresentationSettingsV191';
  const form=document.createElement('form');form.className='settings-card';
  form.innerHTML='<h2>主题与日夜</h2><label>显示模式<select id="presentation-mode"><option value="auto">自动：节日 / 日常日夜</option><option value="day">手动：日常日间</option><option value="night">手动：日常夜间</option><option value="original">原版皮肤回退</option><option value="theme">手动节日主题</option></select></label><label>节日主题<select id="presentation-theme"></select></label><label>节日主题日夜<select id="presentation-tone"><option value="auto">北京时间自动（06–18日间）</option><option value="day">日间</option><option value="night">夜间</option></select></label><label>小年习俗<select id="presentation-small"><option value="off">自动小年暂不启用（待确认）</option><option value="north">腊月廿三</option><option value="south">腊月廿四</option></select></label><label><input type="checkbox" id="presentation-pinned">长期固定手动节日主题</label><p class="field-note">默认手动节日到本次有效窗口结束后恢复自动；非节日预览到当天午夜。2027仅按节日本日，不推测调休假期。日常日夜和原版回退持续保存。</p><button type="submit" class="primary">保存主题设置</button><p id="presentation-status" class="field-note" aria-live="polite"></p>';
  document.getElementById('screen-panel').appendChild(form);
  const get=id=>form.querySelector('#presentation-'+id);
  Object.keys(B30Themes.themes).filter(k=>k!=='daily').forEach(k=>{const o=document.createElement('option');o.value=k;o.textContent=B30Calendar.labels[k];get('theme').appendChild(o);});
  let current={};
  chrome.storage.local.get([KEY]).then(s=>{
    current=B30Calendar.normalize(s[KEY]); get('mode').value=current.mode;get('theme').value=current.theme;get('tone').value=current.tone;get('small').value=current.smallYear;get('pinned').checked=current.pinned;
  });
  form.addEventListener('submit',async e=>{
    e.preventDefault();
    const now=Date.now();
    current=B30Calendar.manualSettings({mode:get('mode').value,theme:get('theme').value,tone:get('tone').value,smallYear:get('small').value,pinned:get('pinned').checked},now);
    try {await chrome.storage.local.set({[KEY]:current});get('status').textContent='主题设置已保存，场站页立即生效。';}catch{get('status').textContent='保存失败，请重试。';}
  });
})();
