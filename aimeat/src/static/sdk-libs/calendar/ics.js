/**
 * @file calendar/ics.js
 * @description RFC 5545 VEVENT interchange: escaped/folded text, civil times, RRULE, RDATE, EXDATE and overrides.
 *   IANA zones use the runtime timezone database. Custom VTIMEZONE identifiers are refused.
 * @version-history v1.0.0 - 2026-09-18 - Initial calendar interchange.
 *   2026-09-18 - Escape lone CR characters in text fields as ICS newlines.
 *   2026-10-27 - toICS checks a changed occurrence for its own fields and does not normalise the
 *     master's additions, exclusions and other changed occurrences again for each one, so one stored
 *     event no longer makes the public ICS feed quadratic (secaudit2026oct26).
 *   2026-12-26 - A zone's table is kept between calls, and folding a line counts UTF-8 bytes without an
 *     encoder: a caller that writes its events one by one paid for the table each time. The text written
 *     is the same (security review portion 64).
 *   v1.1.0 - 2026-12-26 - fromICS({ partial: true }) gives the events that can be read and a list of the others, each
 *     with its reason. The zone names of Outlook and other programs are read (zones.js).
 */
import { Temporal, local, zoned, fromInstant, wallMs, wallString } from './time.js';
import { normalize, ruleOptions } from './events.js';
import { zoneName } from './zones.js';

/** The reasons an event of a file cannot be read, as one plain sentence each. */
const WHY = {
  zone: v => 'The time zone "' + v + '" is not known.',
  time: v => 'The time "' + v + '" cannot be read, or the clock change skips it on that day.',
  end: () => 'The event ends before it starts.',
  rule: () => 'The rule of the repeat cannot be read.',
  uid: () => 'The event has no id of its own in the file.',
  override: () => 'It changes one time of a repeating event that is not in the file or could not be read.',
  unsupported: v => 'The file uses ' + v + ', which is not supported.',
  line: () => 'A line of the event cannot be read.',
};
/** An error that knows which kind of reason it is, for the list of a partial read. */
const refusal = (code, message, value = '') => Object.assign(new RangeError(message), {code,value});
/** Run one step of the read; a failure without a kind of its own is of this kind. */
function step(code, value, work) {
  try { return work(); }
  catch (error) { throw error.code && WHY[error.code] ? error : Object.assign(error,{code,value}); }
}

const textEscape = value => String(value ?? '').replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/;/g,'\\;').replace(/,/g,'\\,');
const textRead = value => value.replace(/\\([nN,;\\])/g,(_,s)=>s.toLowerCase()==='n'?'\n':s);
const compact = value => value.replace(/[-:]/g,'');
function expanded(value) {
  const m=/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value);
  if(!m) throw refusal('time','Unsupported ICS date: '+value,value);
  return m[1]+'-'+m[2]+'-'+m[3]+(m[4]?'T'+m[4]+':'+m[5]+':'+m[6]:'');
}
function fold(line) {
  if(line.length<=25) return line; // a UTF-16 unit is at most three bytes, so this is at most 75
  const lines=[]; let chunk='', bytes=0;
  for(const c of line) {
    const p=c.codePointAt(0), n=p<0x80?1:p<0x800?2:p<0x10000?3:4; // its length in UTF-8
    if(bytes+n>75) {lines.push(chunk);chunk=' ';bytes=1;}
    chunk+=c;bytes+=n;
  }
  lines.push(chunk); return lines.join('\r\n');
}
function property(line) {
  // Separators inside quoted parameters are data, not delimiters.
  let quote=false, colon=-1;
  for(let i=0;i<line.length;i++) {if(line[i]==='"') quote=!quote; if(line[i]===':'&&!quote){colon=i;break;}}
  if(colon<0) throw new RangeError('Malformed ICS property');
  const head=line.slice(0,colon).match(/(?:[^;"]|"[^"]*")+/g) || [];
  const name=(head.shift() || '').toUpperCase(), params={};
  for(const item of head) {const i=item.indexOf('='); if(i<1) throw new RangeError('Malformed ICS parameter'); params[item.slice(0,i).toUpperCase()]=item.slice(i+1).replace(/^"|"$/g,'');}
  return {name,params,value:line.slice(colon+1)};
}

/**
 * Parse VEVENTs. Floating times require a caller-selected defaultTimeZone (UTC by default). The whole file is refused
 * when one event cannot be read; with `partial` the others come in and the answer lists the ones left out.
 * @param {string} input @param {{ defaultTimeZone?: string, partial?: boolean }} [options]
 * @returns {any} the events, or with partial { events, failed: [{ uid, title, code, why, value }] }; code is one of
 *   zone, time, end, rule, uid, override, unsupported and line
 */
export function fromICS(input, options = {}) {
  if(typeof input!=='string' || input.length>5000000) throw new RangeError('ICS must be text below 5 MB');
  const lines=input.replace(/^\uFEFF/,'').replace(/\r?\n[ \t]/g,'').split(/\r?\n/).filter(Boolean);
  if(lines[0]!=='BEGIN:VCALENDAR' || lines.at(-1)!=='END:VCALENDAR') throw new RangeError('Expected a complete VCALENDAR');
  /** @type {any[]} */ const raw=[];
  /** @type {any} */ let event=null;
  /** @type {any} */ let zone=null;
  const stack=[], failed=[], locations=new Map();
  /** Leave an event out of a partial read and say why; a whole read is refused. */
  const leaveOut = (properties, error) => {
    if(!options.partial) throw error;
    const read=name=>textRead(properties.find(p=>p.name===name)?.value || ''), code=WHY[error.code]?error.code:'line';
    failed.push({uid:read('UID'),title:read('SUMMARY'),code,why:WHY[code](error.value || ''),value:String(error.value || '')});
  };
  for(const line of lines) {
    let p;
    try { p=property(line); }
    catch(error) {
      if(!options.partial) throw error;
      if(event) event.broken=event.broken || refusal('line',error.message,line.slice(0,80));
      continue;
    }
    if(p.name==='BEGIN') {
      stack.push(p.value);
      if(p.value==='VTIMEZONE') zone={};
      if(p.value==='VEVENT') {if(event) throw new RangeError('Nested VEVENT');event=[];}
    } else if(p.name==='END') {
      if(stack.pop()!==p.value) throw new RangeError('Unbalanced ICS components');
      if(p.value==='VEVENT') {raw.push(event);event=null;}
      if(p.value==='VTIMEZONE') {if(zone?.id && zone.at) locations.set(zone.id,zone.at);zone=null;}
    } else if(event && stack.at(-1)==='VEVENT') event.push(p);
    else if(zone && p.name==='TZID') zone.id=p.value;
    else if(zone && p.name==='X-LIC-LOCATION') zone.at=p.value;
  }
  if(stack.length) throw new RangeError('Unclosed ICS component');
  if(raw.length>10000) throw new RangeError('ICS event limit exceeded');
  const named=tzid=>{
    const name=zoneName(tzid,locations);
    if(!name) throw refusal('zone','Unknown time zone: '+tzid,tzid);
    return name;
  };
  const records=[], exceptions=[];
  function readEvent(properties) {
    if(properties.broken) throw properties.broken;
    const get=name=>properties.find(p=>p.name===name);
    const uid=get('UID')?.value;
    if(!uid) throw refusal('uid','VEVENT needs UID');
    const rid=get('RECURRENCE-ID');
    if(rid?.params.RANGE) throw refusal('unsupported','RECURRENCE-ID RANGE is unsupported; use individual overrides','RECURRENCE-ID;RANGE');
    if(get('EXRULE')) throw refusal('unsupported','EXRULE is unsupported; use EXDATE','EXRULE');
    if(properties.filter(p=>p.name==='RRULE').length>1) throw refusal('unsupported','One RRULE per event is supported','more than one RRULE in an event');
    const ds=get('DTSTART') || (get('STATUS')?.value==='CANCELLED' ? rid : null);
    if(!ds) throw refusal('time','VEVENT needs DTSTART');
    const timeZone=ds.value.endsWith('Z')?'UTC':named(ds.params.TZID || options.defaultTimeZone || 'UTC');
    const start=expanded(ds.value), allDay=start.length===10;
    if(!allDay) step('time',ds.value,()=>zoned(start,timeZone));
    const readDate=p=>{
      if(p.params.VALUE==='PERIOD') throw refusal('unsupported','RDATE PERIOD is unsupported; use an override','RDATE;VALUE=PERIOD');
      const s=expanded(p.value);
      return step('time',p.value,()=>{
        if(s.length===10) return local(s,true);
        const tz=p.value.endsWith('Z')?'UTC':p.params.TZID ? named(p.params.TZID) : timeZone;
        return tz===timeZone ? local(s) : fromInstant(zoned(s,tz).toInstant().toString(),timeZone);
      });
    };
    let end=get('DTEND')?readDate(get('DTEND')):null;
    if(!end && get('DURATION')) {
      const duration=step('end',get('DURATION').value,()=>Temporal.Duration.from(get('DURATION').value));
      end=allDay?Temporal.PlainDate.from(start).add(duration).toString():Temporal.PlainDateTime.from(start).add(duration).toString({smallestUnit:'second'});
    }
    if(!end) end=allDay?Temporal.PlainDate.from(start).add({days:1}).toString():start;
    const e={id:textRead(uid),title:textRead(get('SUMMARY')?.value || ''),description:textRead(get('DESCRIPTION')?.value || ''),location:textRead(get('LOCATION')?.value || ''),start,end,timeZone,allDay,transparent:get('TRANSP')?.value==='TRANSPARENT',cancelled:get('STATUS')?.value==='CANCELLED'};
    if(rid) {exceptions.push({id:e.id,original:rid,event:e,properties});return;}
    const record={...e,rrule:get('RRULE')?.value,rdates:[],exdates:[],overrides:{}};
    if(record.rrule) step('rule',record.rrule,()=>ruleOptions(record.rrule));
    for(const p of properties) if(p.name==='RDATE'||p.name==='EXDATE') {
      for(const value of p.value.split(',')) record[p.name==='RDATE'?'rdates':'exdates'].push(readDate({...p,value}));
    }
    if(options.partial && records.some(r=>r.id===record.id)) throw refusal('uid','Duplicate master UID',record.id);
    records.push(step(wallMs(end)<=wallMs(start)?'end':'time',end,()=>normalize(record)));
  }
  for(const properties of raw) try { readEvent(properties); } catch(error) { leaveOut(properties,error); }
  const byId=new Map(records.map(e=>[e.id,e]));
  if(byId.size!==records.length) throw new RangeError('Duplicate master UID');
  function readException(x) {
    const master=byId.get(x.id);
    if(!master) throw refusal('override','Override has no master event: '+x.id);
    let key=expanded(x.original.value);
    const tz=x.original.value.endsWith('Z')?'UTC':x.original.params.TZID ? named(x.original.params.TZID) : master.timeZone;
    if(!master.allDay && tz!==master.timeZone) key=step('time',x.original.value,()=>fromInstant(zoned(key,tz).toInstant().toString(),master.timeZone));
    if(master.overrides[key]) throw refusal('override','Duplicate RECURRENCE-ID');
    master.overrides[key]=x.event.cancelled?{cancelled:true}:x.event;
  }
  for(const x of exceptions) try { readException(x); } catch(error) { leaveOut(x.properties,error); }
  return options.partial ? {events:records,failed} : records;
}

function dateProperty(name,value,event) {
  return name+(event.allDay?';VALUE=DATE':event.timeZone==='UTC'?'':';TZID='+event.timeZone)+':'+compact(value)+(event.allDay||event.timeZone!=='UTC'?'':'Z');
}
// A zone's table is the same for every calendar over the same years, and working it out takes about 10 ms
// (each transition is searched for), so a table is kept. The names of one zone in different case share it.
const zoneTables=new Map();
const ZONE_TABLES_KEPT=1000;
function zoneLines(zone, firstYear, lastYear) {
  const key=zone.toLowerCase()+' '+firstYear+' '+lastYear;
  let table=zoneTables.get(key);
  if(!table) {
    table=zoneTable(zone,firstYear,lastYear);
    if(zoneTables.size>=ZONE_TABLES_KEPT) zoneTables.clear();
    zoneTables.set(key,table);
  }
  return ['BEGIN:VTIMEZONE','TZID:'+zone,...table,'END:VTIMEZONE'];
}
function zoneTable(zone, firstYear, lastYear) {
  const result=[];
  let at=Temporal.ZonedDateTime.from({timeZone:zone,year:firstYear,month:1,day:1});
  const end=Temporal.ZonedDateTime.from({timeZone:zone,year:lastYear+1,month:1,day:1});
  const offset=z=>z.offset.replace(/:/g,'');
  result.push('BEGIN:STANDARD','DTSTART:'+compact(at.toPlainDateTime().toString({smallestUnit:'second'})),'TZOFFSETFROM:'+offset(at),'TZOFFSETTO:'+offset(at),'END:STANDARD');
  for(let i=0;i<100;i++) {
    const next=at.getTimeZoneTransition('next');
    if(!next || next.epochMilliseconds>=end.epochMilliseconds) break;
    const before=next.subtract({seconds:1});
    const kind=next.offsetNanoseconds>before.offsetNanoseconds?'DAYLIGHT':'STANDARD';
    const wallBefore=before.toPlainDateTime().add({seconds:1}).toString({smallestUnit:'second'});
    result.push('BEGIN:'+kind,'DTSTART:'+compact(wallBefore),'TZOFFSETFROM:'+offset(before),'TZOFFSETTO:'+offset(next),'END:'+kind);
    at=next;
  }
  return result;
}

/** Export complete events, not only the visible range. Explicit timezone coverage defaults to ten years. */
export function toICS(events, options = {}) {
  if(!Array.isArray(events)||events.length>10000) throw new RangeError('At most 10000 events');
  const normalized=events.map(normalize);
  const years=normalized.flatMap(e=>[e.start,e.end,...(e.rdates || []),...Object.keys(e.overrides || {}),...Object.values(e.overrides || {}).flatMap(p=>[p.start,p.end]).filter(Boolean)].map(k=>Number(k.slice(0,4))));
  const firstYear=options.fromYear ?? (years.length?Math.min(...years)-1:new Date().getUTCFullYear()-1);
  const lastYear=options.toYear ?? (years.length?Math.max(...years)+10:firstYear+10);
  if(!Number.isInteger(firstYear)||!Number.isInteger(lastYear)||lastYear<firstYear||lastYear-firstYear>50) throw new RangeError('Timezone coverage must be 0 to 50 years');
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//AIMEAT//Calendar 1.0//EN','CALSCALE:GREGORIAN'];
  if(options.name) lines.push('X-WR-CALNAME:'+textEscape(options.name));
  const zones=new Set(normalized.flatMap(e=>[e.timeZone,...Object.values(e.overrides || {}).map(p=>p.timeZone).filter(Boolean)]));
  for(const zone of zones) if(zone!=='UTC') lines.push(...zoneLines(zone,firstYear,lastYear));
  const stamp=compact(new Date().toISOString().slice(0,19))+'Z';
  function write(e, master=null, original=null) {
    lines.push('BEGIN:VEVENT','UID:'+textEscape(e.id),'DTSTAMP:'+stamp,dateProperty('DTSTART',e.start,e),dateProperty('DTEND',e.end,e),'SUMMARY:'+textEscape(e.title));
    if(original) lines.push(dateProperty('RECURRENCE-ID',original,master));
    if(e.description) lines.push('DESCRIPTION:'+textEscape(e.description));
    if(e.location) lines.push('LOCATION:'+textEscape(e.location));
    if(e.transparent) lines.push('TRANSP:TRANSPARENT');
    if(e.cancelled) lines.push('STATUS:CANCELLED');
    if(!original) {
      if(e.rrule) {ruleOptions(e.rrule);lines.push('RRULE:'+e.rrule.replace(/^RRULE:/i,''));}
      for(const v of e.rdates || []) lines.push(dateProperty('RDATE',local(v,e.allDay),e));
      for(const v of e.exdates || []) lines.push(dateProperty('EXDATE',local(v,e.allDay),e));
    }
    lines.push('END:VEVENT');
  }
  for(const e of normalized) {
    write(e);
    const duration=wallMs(e.end)-wallMs(e.start);
    for(const [original,p] of Object.entries(e.overrides || {})) {
      const start=p.start || original, end=p.end || wallString(wallMs(start)+duration,e.allDay);
      // The master was normalised once above; the changed occurrence is checked for its own fields only,
      // so one event costs time in proportion to its size (secaudit2026oct26).
      write(normalize({...e,...p,rdates:undefined,exdates:undefined,overrides:undefined,start,end}),e,local(original,e.allDay));
    }
  }
  return [...lines,'END:VCALENDAR'].map(fold).join('\r\n')+'\r\n';
}
