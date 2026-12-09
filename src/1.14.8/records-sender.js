/* Nonblocking capture before screen/voice filtering; acknowledged only after disk commit. */
(() => {
  'use strict';
  const PREFIX='b30RecordOutbox_', ERROR='b30RecordCaptureError';
  function send(message){return new Promise(resolve=>{try{chrome.runtime.sendMessage(message,r=>{void chrome.runtime.lastError;resolve(r);});}catch{resolve(null);}});}
  function report(error,at=Date.now()){
    const message=String(error?.message||error);
    try { void Promise.resolve(chrome.storage.local.set({[ERROR]:{at,message}})).catch(()=>{}); } catch {}
    void send({type:'B30_RECORDS_CAPTURE_ERROR',error:message,at});
  }
  function randomId(){
    // The manufacturer screen is HTTP. randomUUID is secure-context only;
    // getRandomValues is also available on HTTP and keeps 128 bits of entropy.
    const bytes=new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');
  }
  try {
    const session=randomId();
    function capture(eventType,data){
      const receivedAt=Date.now();
      try {
        const item={eventType:String(eventType||'message'),data:String(data),receivedAt,session};
        const key=PREFIX+randomId();
        // Awaiting this is intentionally NEVER part of public rendering or speech.
        void Promise.resolve(chrome.storage.local.set({[key]:item}))
          .then(()=>send({type:'B30_RECORDS_FRAME',key})).catch(error=>report(error,receivedAt));
      } catch(error) { report(error,receivedAt); }
    }
    function status(details){void send({type:'B30_RECORDS_STATUS',session,details});}
    globalThis.B30RecordCapture={capture,status};
    addEventListener('pagehide',()=>status({transportConnected:false,state:'closed',error:'场站页面已关闭'}));
  } catch(error) { report(error); }
})();
