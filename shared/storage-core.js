/* ============================================================
   STORAGE CORE — the one place that talks to the browser's storage
   Loaded by the hub (index.html) AND by every companion, before
   anything else that saves or loads. Defines one global, MCStore,
   plus `storageWorks` (kept as its own global because engine.js
   and the hub read it to decide whether to show the "this browser
   is blocking saved progress" notice).

   Before this file existed, the hub and the companions each had
   their own copy of: the availability check, reading and writing,
   the backup file format, the backup validation rules, and the
   "your progress could not be saved" warning. A fix to one copy
   had to be remembered in the other. Now there is one copy.

   What lives here (see companion-architecture.md for the rest):
     - reading and writing a stored value, where a write says
       whether it worked
     - a memory copy of anything that could not be saved, so the
       student can still download it
     - the backup file format and the rules a backup must pass
     - writing several values all-or-nothing (used by restore)
     - the persistent warning bar for a failed save

     - the shape a hub record must have to be restored, and the
       start-up repair that sets aside damaged parts of it

   What does NOT live here: each companion's own state shape and
   cleaning rules (shared/storage.js), and how the hub uses its own
   record (index.html). This file never decides what progress means.
   ============================================================ */
var MCStore=(function(){
  var memory={};   /* newest value written this visit, whether or not it was saved */
  var unsaved={};  /* keys whose newest value the browser refused to store */

  var works=(function(){
    try{localStorage.setItem('__t','1');localStorage.removeItem('__t');return true;}
    catch(e){return false;}
  })();

  /* Returns the stored string, or null. A value the browser refused to
     save wins over the older stored one, so what the student sees and
     downloads is always their latest work. */
  function get(k){
    if(unsaved[k])return memory[k];
    try{
      /* A full store can reject the start-up write while existing progress
         remains readable. Only fall back to memory when reading fails. */
      var v=localStorage.getItem(k);
      return v===null?null:v;
    }catch(e){return memory[k]===undefined?null:memory[k];}
  }

  /* Returns true if the value was stored, false if the browser refused it
     (storage full, or blocked after the start-up check). The value is kept
     in memory either way. When storage was blocked from the start there is
     nothing to fail, so that case returns true: the page already tells the
     student progress will not be remembered. */
  function set(k,v){
    memory[k]=v;
    if(!works){unsaved[k]=true;return true;}
    try{localStorage.setItem(k,v);delete unsaved[k];return true;}
    catch(e){unsaved[k]=true;return false;}
  }

  function remove(k){
    delete memory[k];delete unsaved[k];
    try{localStorage.removeItem(k);return true;}
    catch(e){return !works;}
  }

  function isPlainObject(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}

  /* ---------------- backup file format ---------------- */
  /* `hub` is the hub's own record, or null when the file has none (a
     companion's emergency backup cannot see the hub's record, so it sends
     null). A restore leaves the hub's record alone when the file has none,
     instead of replacing exam history and card marks with blanks. */
  function buildBackup(label,hub,companions){
    return {kind:'micro-hub-backup',version:1,exportedAt:new Date().toISOString(),
            label:(label||'').trim(),hub:isPlainObject(hub)?hub:null,companions:companions||{}};
  }

  /* The newest backup format this code understands. A file with a higher
     version was made by a newer hub and is refused with an explanation,
     because this code cannot know what its new fields mean. A file with no
     version is treated as version 1 (every hub so far has written 1). */
  var BACKUP_VERSION=1;
  function isNum(v){return typeof v==='number'&&isFinite(v);}
  function isInt(v){return isNum(v)&&v%1===0;}
  function objValues(o,test){
    for(var k in o){if(Object.prototype.hasOwnProperty.call(o,k)&&!test(o[k]))return false;}
    return true;
  }

  /* The one gate a companion's raw stored string must pass before it is
     previewed or written. It must be a string that parses to a plain
     object, and any known field that is present must be the right kind
     of value. Missing fields are fine (older saves lack newer ones).
     Returns {ok:true, state} or {ok:false, problem} where problem is a
     short plain-language reason. */
  function validateCompanionRaw(raw){
    function no(problem){return {ok:false,problem:problem};}
    if(typeof raw!=='string')return no('it is not saved progress');
    var parsed;
    try{parsed=JSON.parse(raw);}catch(e){return no('it is damaged');}
    if(!isPlainObject(parsed))return no('it is not saved progress');
    var objs=['checks','activities','best','flags','pending','attempts','recorded','lastScore','seenQ','spaced','mastered','areaStats'];
    for(var i=0;i<objs.length;i++){
      if(parsed[objs[i]]!==undefined&&!isPlainObject(parsed[objs[i]]))return no('its "'+objs[i]+'" record is damaged');
    }
    /* Answered checkpoints are choice numbers, and quiz scores are numbers. */
    if(parsed.checks&&!objValues(parsed.checks,isInt))return no('its checkpoint answers are damaged');
    if(parsed.best&&!objValues(parsed.best,isNum))return no('its quiz scores are damaged');
    /* A student's own flashcards: a list. Single bad cards are dropped when
       the companion loads (cleanMyCards), but a myCards that is not a list
       at all means the file is damaged, and writing it would replace the
       cards on this device with none. */
    if(parsed.myCards!==undefined&&!Array.isArray(parsed.myCards))return no('its personal flashcards are damaged');
    if(parsed.lastSection!==undefined&&parsed.lastSection!==null&&typeof parsed.lastSection!=='string')return no('it is damaged');
    return {ok:true,state:parsed};
  }

  /* ---------------- the hub's own record ----------------
     The hub (index.html) owns this record, but its shape is checked here so
     the backup preview, the restore and the hub's start-up all use the same
     rules. Every field may be missing (older records lack newer ones). A
     field that is present must have this shape:
       history  a list of finished exams, each with ts and pct numbers, and
                optionally correct and total (numbers), mode (text), topics
                (list of text), byArea ({key: {got, total}}) and items (list
                of {id, topic, pick})
       seen     {questionId: {n, ok}}  how often each question was graded
       cards    {known: {...}, again: {...}}  flashcard marks
       flags    {questionId: {topic, ts}}  "come back to this" flags
       attempt  null, or the unfinished exam (checked in detail when it is
                resumed: a bad one is dropped there, never used)
     Each test below takes one entry, so the start-up repair can keep the
     good entries and set aside only the bad ones. */
  var HUB_ENTRY={
    history:function(a){
      if(!isPlainObject(a)||!isNum(a.ts)||!isNum(a.pct))return false;
      if((a.correct!==undefined&&!isNum(a.correct))||(a.total!==undefined&&!isNum(a.total)))return false;
      if(a.mode!==undefined&&typeof a.mode!=='string')return false;
      if(a.topics!==undefined&&!(Array.isArray(a.topics)&&a.topics.every(function(t){return typeof t==='string';})))return false;
      if(a.byArea!==undefined&&!(isPlainObject(a.byArea)&&objValues(a.byArea,function(b){return isPlainObject(b)&&isNum(b.got)&&isNum(b.total);})))return false;
      if(a.items!==undefined&&!(Array.isArray(a.items)&&a.items.every(function(it){
        return isPlainObject(it)&&typeof it.id==='string'&&typeof it.topic==='string'&&(it.pick===null||it.pick===undefined||isInt(it.pick));
      })))return false;
      return true;
    },
    seen:function(v){return isPlainObject(v)&&isNum(v.n)&&isNum(v.ok);},
    flags:function(v){return isPlainObject(v)&&typeof v.topic==='string';}
  };
  var HUB_FIELD_NAMES={history:'exam history',seen:'question history',cards:'flashcard marks',flags:'flagged questions',attempt:'unfinished exam'};

  /* Checks a whole hub record, all or nothing, for a restore: a backup
     whose hub record has any damaged part is refused, so it can never
     replace good history on this device. Returns {ok:true} or
     {ok:false, problem}. */
  function validateHubRecord(h){
    function no(field){return {ok:false,problem:'its '+HUB_FIELD_NAMES[field]+' is damaged'};}
    if(!isPlainObject(h))return {ok:false,problem:'its hub record is damaged'};
    if(h.history!==undefined&&!(Array.isArray(h.history)&&h.history.every(HUB_ENTRY.history)))return no('history');
    if(h.seen!==undefined&&!(isPlainObject(h.seen)&&objValues(h.seen,HUB_ENTRY.seen)))return no('seen');
    if(h.cards!==undefined){
      if(!isPlainObject(h.cards))return no('cards');
      if(h.cards.known!==undefined&&!isPlainObject(h.cards.known))return no('cards');
      if(h.cards.again!==undefined&&!isPlainObject(h.cards.again))return no('cards');
    }
    if(h.flags!==undefined&&!(isPlainObject(h.flags)&&objValues(h.flags,HUB_ENTRY.flags)))return no('flags');
    if(h.attempt!==undefined&&h.attempt!==null&&!isPlainObject(h.attempt))return no('attempt');
    return {ok:true};
  }

  /* The start-up version: the hub has to open with SOMETHING, so instead of
     refusing, it keeps every good entry and drops only what is damaged.
     Returns {record, dropped} where dropped lists what was set aside (empty
     when the record was already sound). `blank` is the hub's empty record. */
  function repairHubRecord(h,blank){
    var out=blank,dropped=[];
    if(!isPlainObject(h))return {record:out,dropped:h===null||h===undefined?[]:['the whole record']};
    for(var k in h){if(Object.prototype.hasOwnProperty.call(h,k))out[k]=h[k];}
    if(!Array.isArray(out.history)){if(h.history!==undefined)dropped.push(HUB_FIELD_NAMES.history);out.history=[];}
    else{
      var good=out.history.filter(HUB_ENTRY.history);
      if(good.length!==out.history.length)dropped.push((out.history.length-good.length)+' damaged exam'+(out.history.length-good.length===1?'':'s'));
      out.history=good;
    }
    function keepObj(field,test){
      if(!isPlainObject(out[field])){if(h[field]!==undefined)dropped.push(HUB_FIELD_NAMES[field]);out[field]={};return;}
      var clean={},bad=0;
      for(var k in out[field]){if(Object.prototype.hasOwnProperty.call(out[field],k)){if(test(out[field][k]))clean[k]=out[field][k];else bad++;}}
      if(bad)dropped.push(bad+' damaged '+HUB_FIELD_NAMES[field]+' entr'+(bad===1?'y':'ies'));
      out[field]=clean;
    }
    keepObj('seen',HUB_ENTRY.seen);
    keepObj('flags',HUB_ENTRY.flags);
    if(!isPlainObject(out.cards)){if(h.cards!==undefined)dropped.push(HUB_FIELD_NAMES.cards);out.cards={known:{},again:{}};}
    else{
      if(!isPlainObject(out.cards.known)){if(out.cards.known!==undefined)dropped.push('cards marked known');out.cards.known={};}
      if(!isPlainObject(out.cards.again)){if(out.cards.again!==undefined)dropped.push('cards marked again');out.cards.again={};}
    }
    if(out.attempt!==null&&out.attempt!==undefined&&!isPlainObject(out.attempt)){dropped.push(HUB_FIELD_NAMES.attempt);out.attempt=null;}
    return {record:out,dropped:dropped};
  }

  /* Reads a backup file's text. Used for the preview AND the restore, so
     what the preview shows is exactly what would be written. Returns
     {ok:true, payload, hasHub} or {ok:false, error} with a message for the
     student. Companions that fail validateCompanionRaw do not fail the file:
     they are shown as damaged and left untouched on this device. A damaged
     hub record does fail the file, because it is one record and there is no
     partial way to restore it. */
  function parseBackup(text){
    function no(error){return {ok:false,error:error};}
    var payload;
    try{payload=JSON.parse(text);}
    catch(e){return no("That file isn't valid JSON. It may be damaged, or not a backup file at all.");}
    if(!isPlainObject(payload)||payload.kind!=='micro-hub-backup'||!isPlainObject(payload.companions)){
      return no("That file doesn't look like a backup made by this hub.");
    }
    var v=payload.version===undefined?1:payload.version;
    if(!isInt(v)||v<1)return no("That file doesn't look like a backup made by this hub.");
    if(v>BACKUP_VERSION){
      return no('That backup was made by a newer version of the hub (format '+v+'), so this page cannot read it safely. '+
        'Nothing was changed. Open the newest version of the hub and load the file there.');
    }
    /* A companion's emergency backup has no hub record: newer files say
       hub:null, older ones hub:{} (an empty object). Neither means "replace
       my hub record with blanks". */
    var hasHub=isPlainObject(payload.hub)&&Object.keys(payload.hub).length>0;
    if(payload.hub!==undefined&&payload.hub!==null&&!isPlainObject(payload.hub)){
      return no("That backup's hub record is damaged, so it was not loaded. Nothing was changed.");
    }
    if(hasHub){
      var hv=validateHubRecord(payload.hub);
      if(!hv.ok)return no("That backup can't be loaded because "+hv.problem+'. Nothing was changed. If you have an older backup file, try that one.');
    }
    return {ok:true,payload:payload,hasHub:hasHub};
  }

  /* Writes several values all-or-nothing. `entries` is a list of
     {key, value}. Every previous value is remembered first; if any write
     fails, the ones already made are put back. Returns
       {ok:true}                                  everything written
       {ok:false, failed:key, rollbackFailed:[]}  nothing changed, unless
                                                  rollbackFailed lists keys
                                                  that could not be put back */
  function writeAll(entries){
    var undo=[];
    for(var i=0;i<entries.length;i++){
      var e=entries[i];
      undo.push({key:e.key,prev:get(e.key)});
      if(!set(e.key,e.value)){
        var bad=[];
        undo.forEach(function(u){
          var ok=(u.prev===null)?remove(u.key):set(u.key,u.prev);
          if(!ok)bad.push(u.key);
        });
        return {ok:false,failed:e.key,rollbackFailed:bad};
      }
    }
    return {ok:true};
  }

  /* ---------------- downloads and the warning bar ---------------- */
  function download(filename,obj){
    var blob=new Blob([JSON.stringify(obj,null,2)],{type:'application/json'});
    var url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url;a.download=filename;
    document.body.appendChild(a);a.click();document.body.removeChild(a);
    setTimeout(function(){URL.revokeObjectURL(url);},4000);
  }

  /* Shows (or removes) the warning bar. It stays up until a save works
     again. `onDownload` builds and downloads a backup of the current
     session; it is only used when the bar is first shown. Not shown when
     storage was blocked from the start (see set()). */
  function warn(show,onDownload){
    function apply(){
      var bar=document.getElementById('saveWarning');
      if(!show){if(bar)bar.parentNode.removeChild(bar);return;}
      if(bar)return;
      bar=document.createElement('div');
      bar.id='saveWarning';bar.setAttribute('role','alert');
      bar.style.cssText='position:sticky;top:0;z-index:9999;background:#fff3cd;color:#5c4400;border-bottom:2px solid #e0a73c;padding:10px 14px;font:600 14px/1.4 system-ui,sans-serif;';
      bar.appendChild(document.createTextNode('Your latest progress could not be saved. Your browser storage may be full or blocked. Keep this tab open and download a backup so you do not lose your work. '));
      var b=document.createElement('button');
      b.type='button';b.textContent='Download backup';
      b.style.cssText='margin-left:8px;padding:4px 10px;font:inherit;cursor:pointer;';
      b.onclick=onDownload;bar.appendChild(b);
      document.body.insertBefore(bar,document.body.firstChild);
    }
    if(document.body)apply();else document.addEventListener('DOMContentLoaded',apply);
  }

  return {works:works,get:get,set:set,remove:remove,isPlainObject:isPlainObject,
          buildBackup:buildBackup,validateCompanionRaw:validateCompanionRaw,
          validateHubRecord:validateHubRecord,repairHubRecord:repairHubRecord,parseBackup:parseBackup,
          writeAll:writeAll,download:download,warn:warn};
})();
var storageWorks=MCStore.works;
