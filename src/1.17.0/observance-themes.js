(() => {
  'use strict';
  const base=B30Themes,definitions=[...B30Calendar.observanceDefinitions,...['eve','dragon-head'].map(id=>({id,label:B30Calendar.labels[id]}))],ids=new Set(definitions.map(e=>e.id));
  // Passenger/cultural line icons only. No official-warning identity is added.
  const icons=Object.freeze({
    'festival-children-day':'<path d="m12 2 7 5-6 9-7-8zM6 8l13-1m-7-5 1 14q4 4 0 6m-1-3-2 1"/>',
    'festival-teachers-day':'<path d="M2 5q5-2 10 2 5-4 10-2v13q-5-2-10 1-5-3-10-1zm10 2v12M5 9l4 1m6 0 4-1"/>',
    'festival-eve':'<path d="M3 12h18q-1 7-9 7t-9-7zM7 21h10M7 9q-2-2 0-4m5 4q-2-3 0-6m5 6q-2-2 0-4"/>',
    'festival-dragon-head':'<path d="m4 15 3-7 5 1 5-6v6l4 3-2 3h-4l-3 5H6m3-11-3-5m11 9h.1M3 20q5 3 10 0"/>',
    'festival-arbor-day':'<path d="M12 22v-9M4 20q8-4 16 0M12 16C6 16 3 12 3 8q9-1 9 8zm0-4c0-6 4-10 10-10q0 10-10 10z"/>',
    'festival-cpc-day':'<path d="M2 15h20l-4 4H6zm4 0v-4h10l2 4M7 11l4-4 5 4M2 21q4-2 7 0t7 0 6 0"/>',
    'festival-army-day':'<path d="m12 2 2.5 5.3 5.8.8-4.2 4.1 1 5.8-5.1-2.7-5.1 2.7 1-5.8-4.2-4.1 5.8-.8zM4 20l8 2 8-2"/>',
    'festival-year-end':'<circle cx="12" cy="13" r="8"/><path d="M12 8v5l3 2M5 3l-2 2m16-2 2 2"/>',
    'festival-valentine':'<path d="M12 20 4 12C-1 6 7 1 12 7c5-6 13-1 8 5z"/>',
    'festival-christmas-eve':'<path d="M5 16q3-2 3-6a4 4 0 0 1 8 0q0 4 3 6zm5 3q2 3 4 0M12 3v2m6-1h3m-1.5-1.5v3"/>',
    'festival-christmas':'<path d="M3 10h18v4H3zm2 4v7h14v-7M12 10v11M12 10C1 10 5 0 10 6zm0 0c11 0 7-10 2-4z"/>',
    'festival-mother':'<path d="M12 10C5 4 3 12 12 17c9-5 7-13 0-7zM12 17v5M12 20q-6 0-7-4m7 4q6 0 7-4"/>',
    'festival-father':'<path d="M12 22V9M12 16q-8 0-9-8 8 0 9 8zm0-5q8 0 9-8-8 0-9 8zM7 22h10"/>',
    'festival-women':'<circle cx="12" cy="9" r="3"/><path d="M12 3q6-5 6 2 7 0 2 6 5 6-2 6 0 7-6 2-6 5-6-2-7 0-2-6-5-6 2-6 0-7 6-2zM12 19v4"/>',
    'festival-youth':'<path d="M12 22V11M12 14Q3 15 3 5q9-1 9 9zm0-3q0-9 9-9 0 9-9 9zM6 22h12"/>',
    'festival-taiwan-retrocession':'<path d="M5 22Q7 10 19 3M9 15q-7 0-6-6 6 0 6 6zm5-6q0-7 6-7 1 6-6 7zm-2 3q7-2 9 4-6 2-9-4z"/>',
  });
  const themes=Object.freeze({...base.themes,...Object.fromEntries(definitions.map(e=>[e.id,[e.label,'#b7751a','#fff9ed','']]))});
  function careIcon(key) {
    if(!Object.hasOwn(icons,key))return base.careIcon(key);
    return '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+icons[key]+'</svg>';
  }
  globalThis.B30Themes=Object.freeze({...base,themes,careIcons:Object.freeze({...base.careIcons,...icons}),careIcon,
    careIconKey:w=>{const id=String(w?.id||'');return id.startsWith('culture-')&&ids.has(id.slice(8))?'festival-'+id.slice(8):base.careIconKey(w);},
    festivalIcon:event=>ids.has(event)?careIcon('festival-'+event):base.festivalIcon(event),
    decoration:theme=>ids.has(theme)?'':base.decoration(theme)});
})();
