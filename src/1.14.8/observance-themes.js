(() => {
  'use strict';
  const base=B30Themes,ids=new Set(B30Calendar.observanceDefinitions.map(e=>e.id));
  // Passenger/cultural line icons only. No official-warning identity is added.
  const icons=Object.freeze({
    'festival-mother':'<path d="M12 10C5 4 3 12 12 17c9-5 7-13 0-7zM12 17v5M12 20q-6 0-7-4m7 4q6 0 7-4"/>',
    'festival-father':'<path d="M12 22V9M12 16q-8 0-9-8 8 0 9 8zm0-5q8 0 9-8-8 0-9 8zM7 22h10"/>',
    'festival-women':'<circle cx="12" cy="9" r="3"/><path d="M12 3q6-5 6 2 7 0 2 6 5 6-2 6 0 7-6 2-6 5-6-2-7 0-2-6-5-6 2-6 0-7 6-2zM12 19v4"/>',
    'festival-youth':'<path d="M12 22V11M12 14Q3 15 3 5q9-1 9 9zm0-3q0-9 9-9 0 9-9 9zM6 22h12"/>',
    'festival-taiwan-retrocession':'<path d="M5 22Q7 10 19 3M9 15q-7 0-6-6 6 0 6 6zm5-6q0-7 6-7 1 6-6 7zm-2 3q7-2 9 4-6 2-9-4z"/>',
  });
  const themes=Object.freeze({...base.themes,...Object.fromEntries(B30Calendar.observanceDefinitions.map(e=>[e.id,[e.label,'#b7751a','#fff9ed','']]))});
  function careIcon(key) {
    if(!Object.hasOwn(icons,key))return base.careIcon(key);
    return '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+icons[key]+'</svg>';
  }
  globalThis.B30Themes=Object.freeze({...base,themes,careIcons:Object.freeze({...base.careIcons,...icons}),careIcon,
    festivalIcon:event=>ids.has(event)?careIcon('festival-'+event):base.festivalIcon(event),
    decoration:theme=>ids.has(theme)?'':base.decoration(theme)});
})();
