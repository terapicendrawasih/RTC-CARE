/* RTC CARE V98: ekspor PDF/Excel di perangkat + histori penjadwalan. Hanya membaca data. */
(function () {
'use strict';
var NAVY=[15,23,42],SLATE=[100,116,139],LINE=[226,232,240],M=12,libs={},fonts=null,logo=null;
function js(f){return libs[f]||(libs[f]=new Promise(function(ok,no){var s=document.createElement('script');s.src='js/vendor/'+f+'?v=V98.5';s.onload=ok;s.onerror=function(){delete libs[f];s.remove();no(new Error('Pustaka ekspor gagal dimuat. Periksa koneksi.'));};document.head.appendChild(s);}));}
function b64(f){return fetch('fonts/'+f+'.ttf').then(function(r){if(!r.ok)throw new Error('Huruf gagal dimuat.');return r.arrayBuffer();}).then(function(b){var a=new Uint8Array(b),s='',i=0;for(;i<a.length;i+=32768)s+=String.fromCharCode.apply(null,a.subarray(i,i+32768));return btoa(s);});}
var FN=['DMSans-Regular','DMSans-Bold','Jakarta-Regular','Jakarta-Bold'];
function ready(){return js('jspdf.umd.min.js').then(function(){return js('jspdf.plugin.autotable.min.js');}).then(function(){return fonts||Promise.all(FN.map(b64)).then(function(x){fonts=x;return fetch('icons/logo-mark-160.png').then(function(r){return r.blob();}).then(function(bl){return new Promise(function(ok){var f=new FileReader();f.onload=function(){logo=f.result;ok(x);};f.readAsDataURL(bl);});}).catch(function(){return x;});});});}
function newDoc(land){var d=new jspdf.jsPDF({unit:'mm',format:'a4',orientation:land?'l':'p',compress:true});FN.forEach(function(n,i){var p=n.split('-');d.addFileToVFS(n+'.ttf',fonts[i]);d.addFont(n+'.ttf',p[0],p[1]==='Bold'?'bold':'normal');});d.setFont('DMSans','normal');return d;}
function clean(s){return String(s||'').replace(/[^\x09\x0A\x20-\u024F\u2010-\u2027\u20AC\u2212]/g,'').replace(/\u2212/g,'-');}
function T(d,s,x,y,size,color,head,o){d.setFont(head?'Jakarta':'DMSans',head?'bold':'normal').setFontSize(size).setTextColor.apply(d,color||NAVY);d.text(s,x,y,o);}
function title_(s){return String(s||'').replace(/[\\/:*?"<>|]/g,' ').replace(/\s+/g,' ').trim().replace(/(^|\s)(\p{Ll})/gu,function(m,a,b){return a+b.toUpperCase();});}
function fname(parts){return parts.map(title_).join('_');}
function finish(d,head,name){var n=d.internal.getNumberOfPages(),W=d.internal.pageSize.getWidth(),H=d.internal.pageSize.getHeight();for(var p=1;p<=n;p++){d.setPage(p);if(p>1)T(d,d.splitTextToSize(head,W-2*M)[0],M,9,8,SLATE);T(d,'Halaman '+p+' dari '+n,W-M,H-6,7.5,SLATE,false,{align:'right'});T(d,'RTC CARE',M,H-6,7.5,SLATE);}return {blob:d.output('blob'),name:name+'.pdf'};}
/* HP: lembar Bagikan/Simpan (nama berkas tetap); desktop: unduh langsung */
function deliver(blob,name){var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.textContent='Simpan '+name;
 var f;try{f=new File([blob],name,{type:blob.type});}catch(e){}
 var touch=matchMedia('(pointer:coarse)').matches;
 var box=document.createElement('div');box.className='v98-dl';box.setAttribute('role','dialog');
 function close(){box.remove();}
 if(!touch){document.body.appendChild(a);a.click();a.remove();showToast('Berkas diunduh: '+name,'success');return;}
 var card=document.createElement('div');var p=document.createElement('p');p.textContent=name;card.appendChild(p);
 if(f&&navigator.canShare&&navigator.canShare({files:[f]})){var s=document.createElement('button');s.textContent='Bagikan / Simpan';s.onclick=function(){navigator.share({files:[f]}).then(close,function(){});};card.appendChild(s);}
 a.textContent='Unduh';a.onclick=function(){setTimeout(close,300);};card.appendChild(a);
 var x=document.createElement('button');x.textContent='Tutup';x.className='v98-x';x.onclick=close;card.appendChild(x);box.appendChild(card);document.body.appendChild(box);}
/* ---------- HTML pratinjau -> PDF ---------- */
var BLOCK='DIV,P,H1,H2,H3,H4,TABLE,UL,OL,LI';
function hasBlock(el){return Array.prototype.some.call(el.children,function(c){return BLOCK.indexOf(c.tagName)>=0;});}
function cellText(c){var h=c.cloneNode(true);h.querySelectorAll('br').forEach(function(b){b.replaceWith('\n');});h.querySelectorAll('div').forEach(function(v){v.prepend('\n');});return clean(h.textContent.replace(/[ \t]+/g,' ').replace(/\n\s*\n/g,'\n').trim());}
function rowsOf(t,sel){return Array.prototype.map.call(t.querySelectorAll(sel),function(tr){return Array.prototype.map.call(tr.children,function(c){var s=c.getAttribute('style')||'';return {content:cellText(c),colSpan:c.colSpan||1,styles:{halign:/text-align:\s*right/.test(s)?'right':/text-align:\s*center/.test(s)?'center':'left'}};});});}
/* urai menjadi daftar: {t:teks} | {tb:tabel}; kartu berbingkai = satu kelompok */
function parse(el,out){Array.prototype.forEach.call(el.childNodes,function(c){
 if(c.nodeType===3){var s=c.textContent.trim();if(s)out.push({t:s});return;}
 if(c.nodeType!==1||/^(STYLE|SCRIPT|BUTTON)$/.test(c.tagName)||c.classList.contains('no-print')||c.classList.contains('v98-kop'))return;
 if(c.tagName==='TABLE'){out.push({tb:c});return;}
 var st=c.getAttribute('style')||'';
 if(/(^|;)\s*border:\s*1px/.test(st)&&hasBlock(c)){var g=[];parse(c,g);out.push({g:g});return;}
 if(c.children.length===2&&/^TOTAL/.test(c.children[0].textContent.trim())&&/display:\s*flex/.test(st)){out.push({total:[cellText(c.children[0]),cellText(c.children[1])]});return;}
 if(c.classList.contains('rtc-preserve-text')){out.push({body:(c.tagName==='LI'?'- ':'')+cellText(c)});return;}
 if(!hasBlock(c)){var x=cellText(c);if(x)out.push({t:x,h:/^H\d$/.test(c.tagName),b:/^STRONG|^B$/.test(c.tagName)||/font-weight:\s*(700|800|bold)/.test(st)});return;}
 if(/display:\s*flex/.test(st)){var kids=Array.prototype.filter.call(c.children,function(k){return k.tagName!=='BUTTON'&&!k.classList.contains('no-print');}),lines=function(k){return cellText(k).split('\n').map(function(x){return x.trim();}).filter(Boolean);};
  if(kids.length>1&&kids.every(function(k){return /(^|;)\s*border:\s*1px/.test(k.getAttribute('style')||'');}))out.push({cards:kids.map(lines)});else out.push({lr:[lines(kids[0]||c),kids.length>1?lines(kids[kids.length-1]):[]]});return;}
 parse(c,out);});return out;}
var probe;
/* isi teks: nomor/butir dengan indentasi gantung */
function body_(d,text,y,space){var W=d.internal.pageSize.getWidth();
 clean(text).split('\n').forEach(function(line){line=line.trim();if(!line)return;var m=/^(\d{1,2}[.)]|[-•])\s*(\S.*)$/.exec(line),num=m&&/^\d/.test(m[1]),x=M+3,mark='';
  if(m){mark=num?m[1]:'•';line=m[2];x=num?M+10:M+14;}
  d.setFont('DMSans','normal').setFontSize(9.2);var ls=d.splitTextToSize(line,W-M-3-x);
  ls.forEach(function(l,i){y=space(4.7,y);if(!i&&mark){d.setFont('DMSans',num?'bold':'normal').setFontSize(9.2).setTextColor.apply(d,num?NAVY:SLATE);d.text(mark,x-(num?6.5:3.5),y+3.6);}
   T(d,l,x,y+3.6,9.2,[51,65,85]);y+=4.7;});y+=0.6;});
 return y+1.4;}
var cont=null;
function render(d,items,y,measuring){var W=d.internal.pageSize.getWidth(),H=d.internal.pageSize.getHeight(),CW=W-2*M;
 function space(n){if(y+n>H-14){d.addPage();y=14;if(cont&&!measuring){T(d,cont+'  (lanjutan)',M,y+3,8.5,SLATE,true);y+=7;}}}
 var sp=function(n,at){y=at;space(n);return y;};
 items.forEach(function(it,ix){var nx=items[ix+1];
  if(it.skip)return;
  if(it.t&&/^(Sesi|Asesmen|Evaluasi|Rencana)\s*#\d/.test(it.t)){var st=nx&&nx.t&&/Status Publikasi/.test(nx.t)?nx:null;if(st)st.skip=true;var ls=it.t.split('\n').map(function(x){return x.trim();}).filter(Boolean);it={lr:[ls.slice(0,1),st?[st.t.trim()]:ls.slice(1)]};}
  if(it.h&&nx&&nx.tb){var nr=nx.tb.querySelectorAll('tr').length;if(nr<=8)space(14+nr*9);}
  if(it.g){cont=measuring?cont:null;if(!measuring){probe.addPage('a4',W>H?'l':'p');var p0=probe.internal.getNumberOfPages(),h=render(probe,it.g,14,true)-14;if(probe.internal.getNumberOfPages()===p0&&h<H*0.6)space(h+3);}y=render(d,it.g,y+1,measuring)+3;if(!measuring)cont=null;return;}
  if(it.total){space(13);d.setFillColor.apply(d,NAVY).roundedRect(M,y,CW,10,1.5,1.5,'F');T(d,it.total[0],M+3,y+6.5,10,[255,255,255],true);T(d,it.total[1],W-M-3,y+6.5,11,[255,255,255],true,{align:'right'});y+=14;return;}
  if(it.body!==undefined){y=body_(d,it.body,y,sp);return;}
  if(it.h&&/^\d+\.\s/.test(it.t)){space(30);y+=2;d.setFillColor(241,245,249).rect(M,y,CW,8.5,'F');d.setFillColor.apply(d,NAVY).rect(M,y,1.4,8.5,'F');T(d,clean(it.t),M+4,y+5.8,10.5,NAVY,true);y+=12;return;}
  if(it.lr&&/^(Sesi|Asesmen|Evaluasi|Rencana)\s*#/.test(it.lr[0][0]||'')){space(32);var right=clean(it.lr[1].join(' ')).replace(/\bpublished\b/i,'Dipublikasikan');
   d.setFillColor(236,253,245).rect(M,y,CW,9,'F');d.setFillColor(4,120,87).rect(M,y,1.4,9,'F');T(d,clean(it.lr[0].join(' ')),M+4,y+6,9.6,NAVY,true);T(d,right,W-M-3,y+6,7.8,[4,120,87],false,{align:'right'});y+=12;if(!measuring)cont=it.lr[0][0].split(':')[0]+' '+(it.lr[0][0].split(':')[1]||'').split('•')[0].trim();return;}
  if(it.b&&nx&&nx.body!==undefined){space(16);var lab=clean(it.t).replace(/:\s*$/,'').toUpperCase();T(d,lab,M+3,y+4,8.4,[4,120,87],true);var tw=d.getTextWidth(lab);d.setDrawColor.apply(d,LINE).setLineWidth(0.3).line(M+6+tw,y+3,W-M-3,y+3);y+=6.5;return;}
  if(it.cards){var cw=(CW-3*(it.cards.length-1))/it.cards.length;space(18);it.cards.forEach(function(c,i){var x=M+i*(cw+3);d.setDrawColor.apply(d,LINE).roundedRect(x,y,cw,15,2,2);T(d,clean(c[0]),x+3,y+5,7.5,SLATE);T(d,clean(c.slice(1).join(' ')),x+3,y+11.5,11,NAVY,true);});y+=19;return;}
  if(it.lr){d.setFont('Jakarta','bold').setFontSize(10);var L=[],R=it.lr[1];it.lr[0].forEach(function(t){L=L.concat(d.splitTextToSize(clean(t),R.length?CW*0.68:CW));});var rows=Math.max(L.length,R.length);space(rows*4.6+18);
   for(var i=0;i<rows;i++){if(L[i])T(d,L[i],M,y+4,i?8.5:10,i?SLATE:NAVY,!i);if(R[i])T(d,clean(R[i]),W-M,y+4,i?8.5:10,i?SLATE:[4,120,87],!i,{align:'right'});y+=4.6;}y+=2;return;}
  if(it.tb){var head=rowsOf(it.tb,'thead tr'),body=rowsOf(it.tb,'tbody tr'),foot=rowsOf(it.tb,'tfoot tr');if(!body.length)body=rowsOf(it.tb,'tr');
   var n=(head[0]||body[0]||[]).length;space(16);
   var ref=body.filter(function(r){return r.length===n;})[0];
   if(ref)head.concat(foot).forEach(function(r){var col=0;r.forEach(function(c){if(c.colSpan===1&&ref[col])c.styles.halign=ref[col].styles.halign;col+=c.colSpan;});});
   var small=n>7?7.2:8.6;d.setFont('DMSans','bold').setFontSize(small);
   body.concat(foot).forEach(function(r){var tot=/^TOTAL/.test(r[0]&&r[0].content||'');r.forEach(function(c){if(/^-?Rp/.test(c.content))c.styles.minCellWidth=d.getTextWidth(c.content)+4.5;if(tot){c.styles.fontStyle='bold';c.styles.fillColor=[241,245,249];}});});
   d.autoTable({startY:y,head:head,body:body,foot:foot,margin:{left:M,right:M,top:14,bottom:12},theme:'plain',showHead:'everyPage',showFoot:'lastPage',rowPageBreak:'avoid',
    styles:{font:'DMSans',fontSize:n>7?7.2:8.6,cellPadding:n>7?1.2:1.8,textColor:NAVY,lineColor:LINE,lineWidth:{bottom:0.2},overflow:'linebreak'},headStyles:{fillColor:[241,245,249],fontStyle:'bold'},footStyles:{fillColor:[248,250,252],fontStyle:'bold'}});
   y=d.lastAutoTable.finalY+4;return;}
  var size=it.h?(y<30?15:11):9,lh=size*0.5;d.setFont(it.h||it.b?'Jakarta':'DMSans',it.h||it.b?'bold':'normal').setFontSize(size);
  var lines=d.splitTextToSize(clean(it.t),CW);if(it.h)space(lines.length*lh+18);
  lines.forEach(function(l){space(lh);T(d,l,M,y+lh*0.8,size,NAVY,it.h||it.b);y+=lh;});y+=1.6;});
 return y;}
var KOP=['PRAKTIK MANDIRI TERAPI WICARA','Linda Puspitasari, A.Md.TW','Puri Jaya, Sukamantri','Pasar kemis, Kabupaten Tangerang, Banten','No. HP. 085712599162'];
function isKlinis(html){return html.indexOf('Laporan Rekam Klinis')>=0;}
var kopFont=null;
function kopFonts(){return kopFont||(kopFont=Promise.all(['Carlito-Regular','Carlito-Bold'].map(b64)).catch(function(e){kopFont=null;throw e;}));}
var KOP2=['HOME THERAPY CENDRAWASIH','Rumah Terapi Cendrawasih','Puri Jaya, Sukamantri','Pasar kemis, Kabupaten Tangerang, Banten'];
function kopTw(name){return !/\b(SI|OT)\s*$/.test(String(name||''));}
function drawKop(d,f,tw){['normal','bold'].forEach(function(st,i){var n='Carlito-'+st+'.ttf';d.addFileToVFS(n,f[i]);d.addFont(n,'Carlito',st);});var W=d.internal.pageSize.getWidth();
 d.setTextColor(0,0,0);if(!tw&&logo)d.addImage(logo,'PNG',17,13,25,25);(tw?KOP:KOP2).forEach(function(t,i){d.setFont('Carlito',i<(tw?2:1)?'bold':'normal').setFontSize(!tw&&!i?17:14).text(t,W/2,17+i*(tw?5.8:6.2),{align:'center'});});
 d.setDrawColor(0,0,0).setLineWidth(0.8).line(15,43.5,W-15,43.5);}
function kopHtml(tw){return '<div class="v98-kop" style="text-align:center;font-family:Carlito,Calibri,sans-serif;color:#000;font-size:14pt;line-height:1.2;border-bottom:3px solid #000;padding-bottom:6px;margin-bottom:14px">'+(tw?'':'<img src="icons/logo-mark-160.png" alt="" style="height:56px">')+(tw?KOP:KOP2).map(function(t,i){return '<div style="font-weight:'+(i<(tw?2:1)?700:400)+'">'+t+'</div>';}).join('')+'</div>';}
function htmlPdf(html,name){var klinis=isKlinis(html);return Promise.all([ready(),klinis?kopFonts():null]).then(function(res){var doc=new DOMParser().parseFromString(html,'text/html');var land=/ledger|Rincian Layanan Terlaksana/.test(html),d=newDoc(land);probe=newDoc(land);var items=parse(doc.body,[]),old=M;try{if(klinis){M=15;drawKop(d,res[1],kopTw(name));if(items[0]&&items[0].t){T(d,clean(items[0].t),d.internal.pageSize.getWidth()/2,52,13,NAVY,true,{align:'center'});items.shift();}render(d,items,56);}else{if(logo)d.addImage(logo,'PNG',M,8,15,15);render(d,items,logo?26:14);}}finally{M=old;probe=null;}return finish(d,name.replace(/_/g,'  |  '),name);});}
function busy(btn,job){var l=btn&&btn.textContent;if(btn){btn.disabled=true;btn.textContent='Menyiapkan...';}
 return job().catch(function(e){showToast(e.message||'Ekspor gagal.','error');}).then(function(){if(btn){btn.disabled=false;btn.textContent=l;}});}
var openSheet=window.openPrintSheet;
window.openPrintSheet=function(title,html,base){html=fmtHtml(html,base);openSheet(title,html,base);var s=document.getElementById('print-sheet');if(!s)return;
 var pdf=s.querySelector('#ps-pdf');pdf.onclick=function(){busy(pdf,function(){return htmlPdf(html,base).then(function(r){deliver(r.blob,r.name);});});};
 var pr=s.querySelector('#ps-print'),old=pr.onclick;pr.onclick=function(){var t=document.title;document.title=base;old.call(this);setTimeout(function(){document.title=t;},1500);};
 ready().catch(function(){});};
/* ---------- Pembukuan: per tahun atau per bulan ---------- */
function sortBook(o){return Object.assign({},o,{ledger_rows:(o.ledger_rows||[]).slice().sort(byWhen).map(function(r){return r.time?Object.assign({},r,{time:hm(r.time)}):r;})});}
function bookData(){var b=STATE.book,x=b.data,ym=b.ym;if(!ym||!x.months.some(function(m){return m.ym===ym;}))return sortBook(x);
 var o=Object.assign({},x,{ym:ym,months:x.months.filter(function(m){return m.ym===ym;})});
 ['ledger_rows','cash_rows','expense_rows'].forEach(function(k){o[k]=(x[k]||[]).filter(function(r){return String(r.date).slice(0,7)===ym;});});
 o.admin_rows=(x.admin_rows||[]).filter(function(r){return r.ym===ym;});return sortBook(o);}
var rangeLabel=window.bookRangeLabel_;
window.bookRangeLabel_=function(x){return x.ym?x.months[0].label:rangeLabel(x);};
window.v98BookMonth=function(v){STATE.book.ym=v;};
var bookHtml=window.bookkeepingBodyHtml_;
window.bookkeepingBodyHtml_=function(){var x=STATE.book.data;return bookHtml().replace('<button type="button" id="btn-book-xlsx"','<select aria-label="Bulan ekspor" class="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white" onchange="v98BookMonth(this.value)"><option value="">Ekspor: setahun</option>'+x.months.map(function(m){return '<option value="'+m.ym+'"'+(STATE.book.ym===m.ym?' selected':'')+'>Ekspor: '+escapeHtml(m.label)+'</option>';}).join('')+'</select><button type="button" id="btn-book-xlsx"');};
var bookPdf=window.exportBookkeepingPdf;
window.exportBookkeepingPdf=function(){var all=STATE.book.data;STATE.book.data=bookData();try{bookPdf();}finally{STATE.book.data=all;}};
/* ---------- Excel bergaya (ExcelJS) ---------- */
function xbook(){return js('exceljs.min.js').then(function(){return new ExcelJS.Workbook();});}
function sheet(wb,name,rows){var ws=wb.addWorksheet(name,{views:[{showGridLines:false}],pageSetup:{paperSize:9,orientation:'landscape',fitToPage:true,fitToWidth:1,fitToHeight:0,margins:{left:.3,right:.3,top:.5,bottom:.5,header:.2,footer:.2}},headerFooter:{oddFooter:'&RHalaman &P dari &N'}});
 var w=[],headRow=0;
 rows.forEach(function(r,i){var row=ws.addRow(r),isHead=r.length>2&&r.every(function(v){return typeof v==='string';}),total=r[0]==='TOTAL';
  if(isHead&&!headRow){headRow=i+1;}
  row.eachCell(function(c,j){var v=c.value;if(typeof v==='string'){v=fmt(v);c.value=v;}c.font={name:i===0?'Plus Jakarta Sans':'DM Sans',size:i===0?15:10,bold:i===0||isHead||total,color:{argb:isHead?'FFFFFFFF':'FF0F172A'}};
   c.alignment={vertical:'top',wrapText:r.length>2};if(isHead)c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF0F172A'}};
   else if(total)c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF1F5F9'}};
   if(r.length>2)c.border={bottom:{style:'thin',color:{argb:'FFE2E8F0'}}};
   var num=typeof v==='number'?v:(v&&v.formula?v.result:null);if(num!==null&&(Math.abs(num)>=1000||(name==='Arus Kas Bulanan'&&j>1&&j<7)))c.numFmt='"Rp" #,##0';
   if(r.length>2)w[j-1]=Math.min(46,Math.max(w[j-1]||10,String(v==null?'':(v.formula?v.result:v)).length+(typeof v==='number'?6:2)));});});
 w.forEach(function(x,i){ws.getColumn(i+1).width=x||12;});if(headRow)ws.pageSetup.printTitlesRow=headRow+':'+headRow;return ws;}
function saveXlsx(wb,name){return wb.xlsx.writeBuffer().then(function(b){deliver(new Blob([b],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),name+'.xlsx');});}
window.downloadBookkeepingExcel=function(){var x=bookData(),s=bookAoa_(x),name=fname(['Pembukuan RTC',bookRangeLabel_(x)]);
 return busy(document.getElementById('btn-book-xlsx'),function(){return xbook().then(function(wb){Object.keys(s).forEach(function(k){sheet(wb,k,s[k]);});return saveXlsx(wb,name);});});};
/* ---------- Dashboard Cash Flow ---------- */
var C={g:'#059669',t:'#0D9488',p:'#8B5CF6',v:'#7C3AED',b:'#0EA5E9',a:'#D97706',r:'#E11D48',o:'#F97316'};
var MON=['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
function canvas(title,draw){var c=document.createElement('canvas');c.width=1120;c.height=640;var g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,1120,640);g.scale(2,2);g.fillStyle='#0F172A';g.font='bold 14px sans-serif';g.fillText(title,12,22);draw(g);return c.toDataURL('image/png');}
function legend(g,list){var x=12;g.font='11px sans-serif';list.forEach(function(l){g.fillStyle=l[1];g.fillRect(x,300,9,9);g.fillStyle='#0F172A';g.fillText(l[0],x+13,309);x+=g.measureText(l[0]).width+34;});}
function axis(g,months,max,fmt){g.font='10px sans-serif';for(var i=0;i<=4;i++){var y=260-i*52;g.strokeStyle='#E2E8F0';g.beginPath();g.moveTo(52,y);g.lineTo(548,y);g.stroke();g.fillStyle='#64748B';g.fillText(fmt(max*i/4),8,y+3);}months.forEach(function(m,i){g.fillStyle='#64748B';g.fillText(MON[+m.ym.slice(5)-1],52+i*496/months.length+4,276);});}
function charts(c,cur){var ms=c.months,st=496/Math.max(1,ms.length),cost=function(m){return m.therapist_fee+m.admin_fee+m.expenses;};
 var mx=Math.max.apply(null,[1].concat(ms.map(function(m){return Math.max(m.gross,cost(m));}))),mn=Math.max.apply(null,[4].concat(ms.map(function(m){return m.sessions;})));
 var bar=function(g,x,w,v,max,col,base){var h=208*v/max;g.fillStyle=col;g.fillRect(x,260-h-(base||0),w,h);return h;};
 return [canvas('Tren Pendapatan, Biaya & Net',function(g){axis(g,ms,mx,function(v){return fmtCompact_(v);});ms.forEach(function(m,i){bar(g,52+i*st+st*.1,st*.38,m.gross,mx,C.t);bar(g,52+i*st+st*.52,st*.38,cost(m),mx,C.p);});g.strokeStyle=C.o;g.lineWidth=2;g.beginPath();ms.forEach(function(m,i){var x=52+st*(i+.5),y=260-208*Math.max(0,m.net)/mx;i?g.lineTo(x,y):g.moveTo(x,y);});g.stroke();legend(g,[['Bruto',C.t],['Total biaya',C.p],['Net',C.o]]);}),
  canvas('Jumlah Layanan per Bulan',function(g){axis(g,ms,mn,function(v){return String(Math.round(v));});ms.forEach(function(m,i){var b=0;[['TW',C.b],['SI',C.p],['OT',C.a]].forEach(function(k){b+=bar(g,52+i*st+st*.18,st*.64,m.sessions_by_code[k[0]]||0,mn,k[1],b);});});legend(g,[['TW',C.b],['SI',C.p],['OT',C.a]]);}),
  canvas('Komposisi Periode',function(g){var v=[[Math.max(0,cur.net),C.g,'Net'],[cur.therapist_fee,C.v,'Fee Terapis'],[cur.admin_fee,C.a,'Fee Admin'],[cur.expenses,C.r,'Pengeluaran']],sum=v.reduce(function(a,x){return a+x[0];},0)||1,a=-Math.PI/2;v.forEach(function(x,i){var e=a+2*Math.PI*x[0]/sum;g.strokeStyle=x[1];g.lineWidth=34;g.beginPath();g.arc(140,160,90,a,e);g.stroke();a=e;g.fillStyle=x[1];g.fillRect(280,95+i*34,11,11);g.fillStyle='#0F172A';g.font='13px sans-serif';g.fillText(x[2]+'  '+formatRupiah(x[0]),298,105+i*34);});g.font='bold 22px sans-serif';g.textAlign='center';g.fillText((cur.gross?Math.round(cur.net/cur.gross*100):0)+'%',140,166);g.textAlign='left';})];}
function dash(){var k=cashCurrent_(),cur=k.cur,th=(cur.therapist_items||[]).slice().sort(function(a,b){return b.fee-a.fee;}),sc=cur.sessions_by_code||{};
 var label=k.sel==='ALL'?'Tahun '+k.c.range:cur.label;
 return {c:k.c,cur:cur,th:th,label:label,name:fname(['Dashboard RTC',label]),kpi:[
  ['Pendapatan Net RTC',cur.net,'Margin '+(cur.gross?Math.round(cur.net/cur.gross*100):0)+'%',C.g],['Pendapatan Bruto',cur.gross,'Kas masuk '+formatRupiah(cur.cash_in||0),C.b],['Fee Terapis',cur.therapist_fee,'',C.v],
  ['Fee Admin',cur.admin_fee,'Pokok '+fmtCompact_(cur.admin_base)+' • Hadir '+fmtCompact_(cur.admin_attendance)+' • OT '+fmtCompact_(cur.admin_ot),C.a],['Pengeluaran RTC',cur.expenses,'',C.r],['Layanan',String(cur.sessions),'TW '+(sc.TW||0)+' • SI '+(sc.SI||0)+' • OT '+(sc.OT||0),C.t],['Pasien',String(cur.patients),'Menjalani layanan',C.b]],
  rows:k.c.months.map(function(m){return [m.label,m.gross,m.therapist_fee,m.admin_fee,m.expenses,m.net,m.sessions];})};}
var HEAD=['Bulan','Pendapatan Bruto','Fee Terapis','Fee Admin','Pengeluaran','Net RTC','Layanan'];
function val(v){return typeof v==='number'?formatRupiah(v):v;}
function dashPdf(){var x=dash();return ready().then(function(){var d=newDoc(true),img=charts(x.c,x.cur);
 T(d,'Dashboard Cash Flow',M,15,16,NAVY,true);T(d,'RTC CARE  |  Periode: '+x.label,M,21,9,SLATE);
 x.kpi.forEach(function(k,i){var top=i<3,w=top?[134,67,66][i]:65.8,px=top?[M,M+137,M+207][i]:M+(i-3)*69.1,y=top?26:54;d.setDrawColor.apply(d,LINE).roundedRect(px,y,w,25,2,2);d.setFillColor(k[3]).rect(px+.2,y+2,1.2,21,'F');T(d,val(k[1]),px+5,y+10,14,NAVY,true);T(d,k[0],px+5,y+16,8,SLATE);T(d,d.splitTextToSize(clean(k[2]),w-8)[0]||'',px+5,y+21,7,SLATE);});
 d.addImage(img[0],'PNG',M,86,134,76.6);d.addImage(img[1],'PNG',M+139,86,134,76.6);d.addPage();d.addImage(img[2],'PNG',M,14,134,76.6);
 d.autoTable({startY:18,margin:{left:M+139},theme:'plain',styles:{font:'DMSans',fontSize:8.5,cellPadding:1.6},head:[['Fee Terapis Terbesar','Sesi','Fee']],body:x.th.slice(0,8).map(function(t){return [t.name,t.sessions,formatRupiah(t.fee)];})});
 d.autoTable({startY:Math.max(d.lastAutoTable.finalY+6,96),margin:{left:M,right:M,top:14},theme:'plain',rowPageBreak:'avoid',styles:{font:'DMSans',fontSize:8,cellPadding:1.3,lineColor:LINE,lineWidth:{bottom:.2}},headStyles:{fillColor:[241,245,249],fontStyle:'bold'},head:[HEAD],body:x.rows.map(function(r){return r.map(function(v,i){return i>0&&i<6?formatRupiah(v):v;});})});
 var ex=x.cur.expense_items||[];if(ex.length)d.autoTable({startY:d.lastAutoTable.finalY+5,margin:{left:M,right:M,top:14},theme:'plain',rowPageBreak:'avoid',styles:{font:'DMSans',fontSize:8},head:[['Pengeluaran Terbesar','Nominal']],body:ex.map(function(e){return [clean(e.desc),formatRupiah(e.amount)];})});
 var r=finish(d,'Dashboard Cash Flow  |  '+x.label,x.name);deliver(r.blob,r.name);});}
function dashXlsx(){var x=dash();return xbook().then(function(wb){var ws=sheet(wb,'Dashboard',[['Dashboard Cash Flow'],['RTC CARE | Periode: '+x.label],[],['Indikator','Nilai','Keterangan']].concat(x.kpi.map(function(k){return [k[0],/^\d+$/.test(k[1])?+k[1]:k[1],k[2]||'-'];})));
 [26,22,46].forEach(function(w,i){ws.getColumn(i+1).width=w;});
 charts(x.c,x.cur).forEach(function(u,i){ws.addImage(wb.addImage({base64:u,extension:'png'}),{tl:{col:0,row:13+i*18},ext:{width:560,height:320}});});ws.getRow(68).getCell(1).value=' ';
 ws.pageSetup.printTitlesRow=undefined;ws.getRow(31).addPageBreak();
 var tot=function(rows,cols){return ['TOTAL'].concat(cols.map(function(c){var L='ABCDEFG'.charAt(c);return {formula:'SUM('+L+'5:'+L+(4+rows.length)+')',result:rows.reduce(function(a,r){return a+r[c];},0)};}));};
 sheet(wb,'Arus Kas Bulanan',[['Arus Kas per Bulan'],[x.label],[],HEAD].concat(x.rows,[tot(x.rows,[1,2,3,4,5,6])]));
 sheet(wb,'Fee Terapis',[['Fee Terapis'],[x.label],[],['Terapis','Sesi','Fee']].concat(x.th.map(function(t){return [t.name,t.sessions,t.fee];}),x.th.length?[tot(x.th.map(function(t){return [t.name,t.sessions,t.fee];}),[1,2])]:[]));
 return saveXlsx(wb,x.name);});}
window.v98Dash=function(btn,type){busy(btn,type==='pdf'?dashPdf:dashXlsx);};
var cashHtml=window.cashClusterHtml_;
window.cashClusterHtml_=function(){var h=cashHtml();if(!(STATE.ownerDash||{}).cash)return h;return '<div class="v98-bar"><button type="button" onclick="v98Dash(this,\'pdf\')">Ekspor PDF</button><button type="button" onclick="v98Dash(this,\'xlsx\')">Ekspor Excel</button></div>'+h;};
/* ---------- Owner: pengajuan supervisi tertinggal ---------- */
var stale=[];
function txt(v){return '<p class="rtc-preserve-text">'+escapeHtml(v||'-')+'</p>';}
function ver(t,o){return '<div class="v98-ver"><b>'+t+'</b><small>Aktivitas</small>'+txt(o.activity)+'<small>Respons</small>'+txt(o.response)+'<small>Home Program</small>'+txt(o.home)+'</div>';}
function when(s){var m=/^(\d{4}-\d{2}-\d{2})/.exec(String(s||''));return m?tgl(m[1]):'-';}
window.v98StaleOpen=async function(btn){btn.disabled=true;btn.textContent='Memeriksa...';
 var res=await callServer('getStaleSupervision',{token:STATE.token}).catch(function(){return null;});btn.disabled=false;btn.textContent='Periksa pengajuan tertinggal';
 if(!res||!res.success){showToast((res&&res.message)||'Gagal memeriksa. Pastikan Kode.gs terbaru sudah di-deploy.','error');return;}
 stale=(res.data&&res.data.rows)||[];
 if(!stale.length){showToast('Tidak ada pengajuan tertinggal.','success');return;}
 openModal('Pengajuan Tertinggal ('+stale.length+')','<p class="v98-note">Sesi berikut sudah punya versi lebih baru yang disetujui. Menutup pengajuan lama tidak menghapus rekam klinis dan tidak mengirim notifikasi.</p>'+stale.map(function(r,i){return '<div class="v98-stale-row"><label><input type="checkbox" data-v98s="'+i+'" onchange="v98StaleCount()"><span><b>'+escapeHtml(r.patient_name)+' · '+escapeHtml(r.service)+'</b><small>Sesi '+when(r.session_date)+(r.start_time?' '+escapeHtml(r.start_time):'')+'</small><small>Tertinggal: diajukan '+when(r.submitted_at)+' · Disetujui: '+when(r.published_at)+'</small></span></label><details><summary>Bandingkan isi</summary><div class="v98-cmp">'+ver('Tertinggal (akan ditutup)',r.old)+ver('Tayang di wali (tetap)',r.cur)+'</div></details></div>';}).join('')+'<div class="v98-bar"><button type="button" id="v98-close" class="v98-main" disabled onclick="v98StaleClose(this)">Tutup pengajuan terpilih</button></div>',{size:'xl'});};
window.v98StaleCount=function(){var n=document.querySelectorAll('[data-v98s]:checked').length,b=document.getElementById('v98-close');if(!b)return;b.disabled=!n;delete b.dataset.sure;b.textContent='Tutup pengajuan terpilih'+(n?' ('+n+')':'');};
window.v98StaleClose=async function(btn){if(!btn.dataset.sure){btn.dataset.sure='1';btn.textContent='Ya, tutup sekarang (tekan sekali lagi)';return;}
 var ids=Array.prototype.map.call(document.querySelectorAll('[data-v98s]:checked'),function(c){return stale[+c.dataset.v98s].id;});btn.disabled=true;btn.textContent='Menutup...';
 var res=await callServer('closeStaleSupervision',{token:STATE.token,ids:ids}).catch(function(){return null;});
 if(!res||!res.success){showToast((res&&res.message)||'Gagal menutup. Coba lagi.','error');btn.disabled=false;delete btn.dataset.sure;btn.textContent='Tutup pengajuan terpilih';return;}
 showToast(res.message,'success');closeModal();if(STATE.cache&&STATE.cache.clear)STATE.cache.clear();if(supBox)renderSupervisionView(supBox);};
var supBox,supView=window.renderSupervisionView;
function supButton(){var c=supBox;if(!c||STATE.activeTab!=='supervision'||!STATE.user||STATE.user.activeRole!=='owner'||c.querySelector('.v98-stale'))return;
 c.insertAdjacentHTML('afterbegin','<div class="v98-bar v98-stale"><button type="button" onclick="v98StaleOpen(this)">Periksa pengajuan tertinggal</button></div>');}
window.renderSupervisionView=function(c){if(supBox!==c){supBox=c;new MutationObserver(supButton).observe(c,{childList:true});}var r=supView(c);supButton();return r;};
/* ---------- Histori penjadwalan (Owner & Admin) ---------- */
var H={view:null,day:null,from:null,to:null,rows:[],seq:0,on:false};
function hm(t){var m=String(t||'').match(/(\d{1,2})[:.](\d{2})/);if(!m)return '';var h=+m[1];if(h>=1&&h<7)h+=12;return ('0'+h).slice(-2)+':'+m[2];}
function byWhen(a,b){return (a.date+' '+hm(a.time||a.start_time)).localeCompare(b.date+' '+hm(b.time||b.start_time));}
var BLN=['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'],BULAN=['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
function tgl(iso){var m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso||''));return m?DAYS[new Date(ms(iso)).getUTCDay()]+', '+(+m[3])+' '+BLN[+m[2]-1]+' '+m[1]:String(iso||'');}
/* hanya pola tanggal/jam utuh yang diubah; kalimat catatan klinis tidak disentuh */
function fmt(s){return String(s).split('\n').map(function(l){var t=l.trim(),m;
 if((m=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t)))return tgl(m[3]+'-'+m[2]+'-'+m[1]);
 if(/^\d{4}-\d{2}-\d{2}$/.test(t))return tgl(t);
 if(/^\d{1,2}[:.]\d{2}(\s*[–-]\s*\d{1,2}[:.]\d{2})?$/.test(t))return t.split(/\s*[–-]\s*/).map(hm).join('–');
 return l.replace(/(sejak )(\d{4}-\d{2}-\d{2})/,function(a,b,c){return b+tgl(c);}).replace(/(Dicetak: )(\d{4}-\d{2}-\d{2})/,function(a,b,c){return b+tgl(c);}).replace(/( \d{4}) \(\d{4}-\d{2}\)/,'$1').replace(/^(\d{4})-(\d{2})( •)/,function(a,y,b,c){return BULAN[+b-1]+' '+y+c;});}).join('\n');}
function fmtHtml(html,base){var doc=new DOMParser().parseFromString(html,'text/html'),w=doc.createTreeWalker(doc.body,4),n;while((n=w.nextNode())){var v=fmt(n.nodeValue);if(v!==n.nodeValue)n.nodeValue=v;}if(isKlinis(html)){Array.prototype.forEach.call(doc.body.querySelectorAll('div,p'),function(e){if(/^RTC CARE\s*[—-]\s*Home Therapy Cendrawasih$/.test(e.textContent.trim()))e.remove();});doc.body.insertAdjacentHTML('afterbegin',kopHtml(kopTw(base)));}
 return '<!doctype html>'+doc.documentElement.outerHTML;}
function ymd(t){return new Date(t).toISOString().slice(0,10);}
function ms(s){return Date.parse(s+'T00:00:00Z');}
function id(s){return s.slice(8)+'/'+s.slice(5,7)+'/'+s.slice(0,4);}
var DAYS=['Min','Sen','Sel','Rab','Kam','Jum','Sab'];
function initRange(){var t=ms(wibTodayYmd_()),mon=t-((new Date(t).getUTCDay()+6)%7)*864e5;H.from=ymd(mon-7*864e5);H.to=ymd(mon-864e5);}
function tabs(){return '<div class="v98-bar"><button type="button" aria-pressed="'+!H.on+'" onclick="v98Tab(false)">Penjadwalan</button><button type="button" aria-pressed="'+H.on+'" onclick="v98Tab(true)">Histori</button></div>';}
var grouped=window.renderSchedulesGrouped_;
window.renderSchedulesGrouped_=async function(box){if(!H.on){await grouped(box);if(STATE.activeTab==='schedules'&&!H.on&&!box.querySelector('.v98-bar'))box.insertAdjacentHTML('afterbegin',tabs());return;}
 if(!H.from)initRange();if(!H.view)H.view=innerWidth<768?'Hari':'Minggu';bumpSeq('appts');paint(box,true);load(box);};
window.v98Tab=function(on){H.on=on;renderSchedulesGrouped_(document.querySelector('[data-v98]')||v98Box);};
var v98Box;
var view=window.renderSchedulesView;
window.renderSchedulesView=function(c){v98Box=c;return view(c);};
async function load(box){var seq=++H.seq,res=await callServer('getAppointments',{token:STATE.token,date_from:H.from,date_to:H.to,status_group:'done'}).catch(function(){return null;});
 if(seq!==H.seq||!H.on||STATE.activeTab!=='schedules')return;
 if(!res||!res.success){showToast((res&&res.message)||'Gagal memuat histori.','error');H.rows=[];}
 else H.rows=(res.data.rows||[]).filter(function(a){return a.appointment_date>=H.from&&a.appointment_date<=H.to&&/completed|no_show/.test(a.status);}).map(function(a){return Object.assign({},a,{start_time:hm(a.start_time),date:a.appointment_date});}).sort(byWhen);
 paint(box);}
function status(a){return a.status==='no_show'?'No-Show':'Selesai';}
function slot(a){var t=a.start_time.slice(3)==='00'?'':a.start_time+' · ';return '<div class="v98-s v98-'+escapeHtml(a.service_code)+'" title="'+escapeHtml(a.patient_name)+'"><b><span>'+escapeHtml(a.patient_name)+'</span><i>'+escapeHtml(a.service_code)+'</i></b><span>'+escapeHtml((H.view==='Minggu'?t:a.start_time+' · ')+(a.scheduled_therapist_name||'-'))+(a.status==='no_show'?' · No-Show':'')+'</span></div>';}
function paint(box,loading){box.setAttribute('data-v98','');var r=H.rows,n=r.length,cnt=function(c){return r.filter(function(a){return a.service_code===c;}).length;};
 var stats=[['Total Sesi',n],['Terapi Wicara',cnt('TW')],['Sensori Integrasi',cnt('SI')],['Okupasi Terapi',cnt('OT')],['Jumlah Pasien',new Set(r.map(function(a){return a.patient_id;})).size]];
 var body='';var days=[],start=ms(H.day&&H.day>=H.from&&H.day<=H.to?H.day:H.from);
 if(loading)body='<p>Memuat histori...</p>';
 else if(!n)body='<p>Tidak ada sesi Selesai / No-Show pada periode ini.</p>';
 else if(H.view==='Terapis'){var g={};r.forEach(function(a){(g[a.scheduled_therapist_name||'-']=g[a.scheduled_therapist_name||'-']||[]).push(a);});body=Object.keys(g).sort().map(function(k){return '<h3>'+escapeHtml(k)+' ('+g[k].length+')</h3><div class="v98-list">'+g[k].map(function(a){return '<div><small>'+tgl(a.appointment_date)+'</small>'+slot(a)+'</div>';}).join('')+'</div>';}).join('');}
 else{var mon=start-((new Date(start).getUTCDay()+6)%7)*864e5;for(var i=0;i<7;i++)days.push(ymd(mon+i*864e5));
  var lab=function(d){return DAYS[new Date(ms(d)).getUTCDay()]+' '+(+d.slice(8));},of=function(d){return r.filter(function(a){return a.appointment_date===d;});};
  var nav='<div class="v98-bar"><button type="button" aria-label="Minggu sebelumnya" onclick="v98Week(-7)">‹</button><b>'+tgl(days[0])+' – '+tgl(days[6])+'</b><button type="button" aria-label="Minggu berikutnya" onclick="v98Week(7)">›</button></div>';
  if(H.view==='Hari'){var sel=days.indexOf(H.day)>=0?H.day:(days.filter(function(d){return of(d).length;})[0]||days[0]);
   body=nav+'<div class="v98-days">'+days.map(function(d){return '<button type="button" aria-pressed="'+(d===sel)+'" onclick="v98Day(\''+d+'\')">'+lab(d)+'<small>'+of(d).length+'</small></button>';}).join('')+'</div><div class="v98-list">'+(of(sel).map(slot).join('')||'<p>Tidak ada sesi.</p>')+'</div>';}
  else{var hours=Array.from(new Set(r.map(function(a){return String(a.start_time).slice(0,2);}))).sort();
   body=nav+'<div class="v98-scroll"><div class="v98-grid"><span></span>'+days.map(function(d){return '<b>'+lab(d)+'</b>';}).join('')+hours.map(function(h){return '<span class="v98-h">'+h+':00</span>'+days.map(function(d){return '<div>'+of(d).filter(function(a){return String(a.start_time).slice(0,2)===h;}).map(slot).join('')+'</div>';}).join('');}).join('')+'</div></div>';}}
 box.innerHTML=tabs()+'<div class="v98-bar"><label>Dari<input type="date" value="'+H.from+'" onchange="v98Range(\'from\',this.value)"></label><label>Sampai<input type="date" value="'+H.to+'" onchange="v98Range(\'to\',this.value)"></label><button type="button" class="v98-main" onclick="v98Export(this)">Ekspor PDF</button></div><div class="v98-stats">'+stats.map(function(s){return '<div><small>'+s[0]+'</small><strong>'+s[1]+'</strong></div>';}).join('')+'</div><div class="v98-card"><div class="v98-bar">'+['Minggu','Hari','Terapis'].map(function(v){return '<button type="button" aria-pressed="'+(H.view===v)+'" onclick="v98View(\''+v+'\')">'+v+'</button>';}).join('')+'</div>'+body+'</div>';}
function box(){return document.querySelector('[data-v98]');}
window.v98View=function(v){H.view=v;paint(box());};
window.v98Day=function(d){H.day=d;paint(box());};
window.v98Week=function(n){var t=ms(H.day&&H.day>=H.from&&H.day<=H.to?H.day:H.from)+n*864e5,d=ymd(t);H.day=d;if(d<H.from||d>H.to){var mon=t-((new Date(t).getUTCDay()+6)%7)*864e5;H.from=ymd(mon);H.to=ymd(mon+6*864e5);paint(box(),true);load(box());}else paint(box());};
window.v98Range=function(k,v){if(!v)return;H[k]=v;if(H.from>H.to)H[k==='from'?'to':'from']=v;H.day=null;paint(box(),true);load(box());};
window.v98Export=function(btn){busy(btn,function(){return ready().then(function(){var label=id(H.from).replace(/\//g,'-')+' Sampai '+id(H.to).replace(/\//g,'-'),d=newDoc(true);
 T(d,'Histori Penjadwalan RTC',M,15,16,NAVY,true);T(d,'Periode '+tgl(H.from)+' – '+tgl(H.to)+'  |  '+H.rows.length+' sesi',M,21,9,SLATE);
 d.autoTable({startY:26,margin:{left:M,right:M,top:14},theme:'plain',rowPageBreak:'avoid',styles:{font:'DMSans',fontSize:8.6,cellPadding:1.8,lineColor:LINE,lineWidth:{bottom:.2}},headStyles:{fillColor:[241,245,249],fontStyle:'bold'},head:[['No','Tanggal','Jam','Pasien','No. RM','Layanan','Terapis','Status']],body:H.rows.map(function(a,i){return [i+1,tgl(a.appointment_date),String(a.start_time).slice(0,5),clean(a.patient_name),clean(a.rm_number),a.service_code,clean(a.scheduled_therapist_name),status(a)];})});
 var r=finish(d,'Histori Penjadwalan RTC  |  '+label,fname(['Histori Penjadwalan RTC',label]));deliver(r.blob,r.name);});});};
})();
