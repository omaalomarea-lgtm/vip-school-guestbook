/**
 * ============================================================
 *  سجل كبار الزوار والانطباعات الرقمي (VIP) — Google Apps Script
 * ============================================================
 *  - doPost : حفظ انطباع جديد + رفع صورة التوقيع إلى Google Drive
 *  - doGet  : ?action=ping          فحص الاتصال
 *             ?action=list&pin=…   جلب جميع الزيارات (للوحة الإدارة)
 *             ?action=sig&id=…&pin=… جلب صورة توقيع (Base64) لتوليد PDF
 *             ?verify=<معرّف>      صفحة تحقق عامة (يفتحها رمز QR)
 *  - doPost {action:'delete', id, pin} : حذف زيارة (الصف + نقل صورة التوقيع إلى سلة المحذوفات)
 *
 *  النشر: Deploy > New deployment > Web app
 *         Execute as: Me   |   Who has access: Anyone
 * ============================================================
 */

const SPREADSHEET_ID = '11V54AiiSfn_AAzp-ddHfjoeDTtMCYum6NoQIhp1ogCo';
const SHEET_NAME     = 'الورقة1';
const FOLDER_NAME    = 'تواقيع_سجل_الزوار_VIP';

// ⚠️ يجب أن يطابق رمز PIN المحفوظ في إعدادات التطبيق (الافتراضي 1234).
// لتغييره دون كتابته في الكود (المستودع عام): محرر Apps Script ← إعدادات المشروع ←
// خصائص النص البرمجي (Script Properties) ← أضف الخاصية ADMIN_PIN بالقيمة الجديدة.
const ADMIN_PIN      = PropertiesService.getScriptProperties().getProperty('ADMIN_PIN') || '1234';

// الأعمدة الثمانية المطلوبة + عمودان إضافيان في النهاية (للتحقق عبر QR ومنع التكرار، ولصيغة الزائر/الزائرة)
const HEADERS = [
  'الرقم التسلسلي', 'التاريخ والوقت', 'الاسم الكريم', 'الصفة / الجهة',
  'مجال الزيارة', 'التقييم', 'نص الانطباع', 'رابط صورة التوقيع',
  'معرّف التحقق', 'الفئة'
];
const COL = { SERIAL: 1, DATE: 2, NAME: 3, ROLE: 4, TYPE: 5, RATING: 6, TEXT: 7, SIG: 8, UID: 9, GENDER: 10 };

/* ------------------------------------------------------------------ */
/*  نقاط الدخول                                                        */
/* ------------------------------------------------------------------ */

function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    if (p.verify) return verifyPage_(String(p.verify));

    const action = p.action || 'ping';
    if (action === 'ping') {
      const sh = getSheet_();
      return json_({ ok: true, sheet: SHEET_NAME, rows: Math.max(sh.getLastRow() - 1, 0) });
    }
    if (action === 'list') {
      requirePin_(p.pin);
      return json_({ ok: true, records: listRecords_() });
    }
    if (action === 'sig') {
      requirePin_(p.pin);
      return json_({ ok: true, data: signatureBase64_(String(p.id || '')) });
    }
    return json_({ ok: false, error: 'إجراء غير معروف' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.action === 'delete') {
      requirePin_(body.pin);
      return json_(Object.assign({ ok: true }, deleteRecord_(String(body.id || ''))));
    }
    if (body.action !== 'save' || !body.record) throw new Error('طلب غير صالح');
    const result = saveRecord_(body.record);
    return json_(Object.assign({ ok: true }, result));
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

/* ------------------------------------------------------------------ */
/*  الورقة والتهيئة التلقائية                                          */
/* ------------------------------------------------------------------ */

function getSheet_() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SHEET_NAME);

  if (sh.getLastRow() === 0) {
    // ورقة فارغة: إنشاء صف الترويسة وتنسيقه
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    formatHeader_(sh);
  } else {
    // ورقة قديمة بثمانية أعمدة: إضافة العمودين الإضافيين إن لم يوجدا
    const lastCol = sh.getLastColumn();
    if (lastCol < HEADERS.length) {
      sh.getRange(1, lastCol + 1, 1, HEADERS.length - lastCol).setValues([HEADERS.slice(lastCol)]);
      formatHeader_(sh);
    }
  }
  return sh;
}

function formatHeader_(sh) {
  const head = sh.getRange(1, 1, 1, HEADERS.length);
  head.setBackground('#0F3D3E').setFontColor('#FFFFFF').setFontWeight('bold')
      .setFontSize(11).setHorizontalAlignment('center').setVerticalAlignment('middle')
      .setBorder(true, true, true, true, true, true, '#C5A059', SpreadsheetApp.BorderStyle.SOLID_MEDIUM);
  sh.setFrozenRows(1);
  sh.setRowHeight(1, 38);
  try { sh.setRightToLeft(true); } catch (_) {}
  const widths = [110, 150, 180, 170, 150, 80, 420, 260, 230, 80];
  widths.forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
  sh.getRange(2, COL.TEXT, sh.getMaxRows() - 1, 1).setWrap(true);
  sh.getRange(2, COL.DATE, sh.getMaxRows() - 1, 1).setNumberFormat('yyyy-mm-dd hh:mm');
}

/* ------------------------------------------------------------------ */
/*  الحفظ                                                              */
/* ------------------------------------------------------------------ */

function saveRecord_(r) {
  const sh = getSheet_();
  const uid = clean_(r.id, 64);
  if (!uid) throw new Error('معرّف السجل مفقود');

  // منع التكرار: إن أُرسل السجل سابقاً (إعادة مزامنة) نعيد بياناته دون إضافة صف جديد
  const existing = findRowByUid_(sh, uid);
  if (existing) {
    const row = sh.getRange(existing, 1, 1, HEADERS.length).getValues()[0];
    return { serial: row[COL.SERIAL - 1], sigUrl: row[COL.SIG - 1], duplicate: true };
  }

  const name = clean_(r.name, 120);
  if (!name) throw new Error('الاسم مطلوب');

  // الرقم التسلسلي = أكبر رقم موجود + 1
  let serial = 1;
  const last = sh.getLastRow();
  if (last > 1) {
    const nums = sh.getRange(2, COL.SERIAL, last - 1, 1).getValues()
      .map(function (x) { return Number(x[0]) || 0; });
    serial = Math.max.apply(null, nums.concat([0])) + 1;
  }

  const date = r.ts ? new Date(r.ts) : new Date();
  const sigUrl = r.signature ? saveSignature_(r.signature, serial, name, uid) : '';
  const rating = Math.max(1, Math.min(5, Number(r.rating) || 5));

  sh.appendRow([
    serial,
    isNaN(date.getTime()) ? new Date() : date,
    safe_(name),
    safe_(clean_(r.role, 120)),
    safe_(clean_(r.visitType, 120)),
    rating,
    safe_(clean_(r.impression, 5000)),
    sigUrl,
    uid,
    r.gender === 'f' ? 'زائرة' : 'زائر'
  ]);

  const rowIdx = sh.getLastRow();
  sh.getRange(rowIdx, 1, 1, HEADERS.length).setVerticalAlignment('middle');
  sh.getRange(rowIdx, COL.TEXT).setWrap(true);
  sh.getRange(rowIdx, COL.SERIAL).setHorizontalAlignment('center');
  sh.getRange(rowIdx, COL.RATING).setHorizontalAlignment('center');

  return { serial: serial, sigUrl: sigUrl };
}

function saveSignature_(dataUrl, serial, name, uid) {
  const m = String(dataUrl).match(/^data:image\/png;base64,(.+)$/);
  if (!m) return '';
  const blob = Utilities.newBlob(Utilities.base64Decode(m[1]), 'image/png',
    'توقيع_' + serial + '_' + name.replace(/[\\\/:*?"<>|]/g, '').slice(0, 40) + '.png');
  const file = getFolder_().createFile(blob);
  file.setDescription('VIP:' + uid);
  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (_) { /* بعض حسابات المؤسسات تمنع المشاركة العامة */ }
  // رابط مباشر لعرض الصورة
  return 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w1000';
}

function getFolder_() {
  const it = DriveApp.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
}

/* ------------------------------------------------------------------ */
/*  القراءة                                                            */
/* ------------------------------------------------------------------ */

function listRecords_() {
  const sh = getSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const tz = Session.getScriptTimeZone();
  return sh.getRange(2, 1, last - 1, HEADERS.length).getValues()
    .filter(function (r) { return r[COL.NAME - 1] !== ''; })
    .map(function (r) {
      const d = r[COL.DATE - 1];
      const isDate = Object.prototype.toString.call(d) === '[object Date]';
      return {
        serial: r[COL.SERIAL - 1],
        ts: isDate ? Utilities.formatDate(d, tz, "yyyy-MM-dd'T'HH:mm:ssXXX") : String(d),
        name: unsafe_(r[COL.NAME - 1]),
        role: unsafe_(r[COL.ROLE - 1]),
        visitType: unsafe_(r[COL.TYPE - 1]),
        rating: Number(r[COL.RATING - 1]) || 0,
        impression: unsafe_(r[COL.TEXT - 1]),
        sigUrl: String(r[COL.SIG - 1] || ''),
        id: String(r[COL.UID - 1] || ('row-' + r[COL.SERIAL - 1])),
        gender: r[COL.GENDER - 1] === 'زائرة' ? 'f' : 'm'
      };
    });
}

function signatureBase64_(uid) {
  const sh = getSheet_();
  const row = findRowByUid_(sh, uid);
  if (!row) throw new Error('السجل غير موجود');
  const url = String(sh.getRange(row, COL.SIG).getValue() || '');
  const m = url.match(/[?&]id=([\w-]+)/) || url.match(/\/d\/([\w-]+)/);
  if (!m) return '';
  const blob = DriveApp.getFileById(m[1]).getBlob();
  return 'data:image/png;base64,' + Utilities.base64Encode(blob.getBytes());
}

/* ------------------------------------------------------------------ */
/*  الحذف                                                              */
/* ------------------------------------------------------------------ */

function deleteRecord_(id) {
  const sh = getSheet_();
  let row = 0;
  const m = id.match(/^row-(.+)$/);           // سجل قديم بلا معرّف تحقق: البحث بالرقم التسلسلي
  if (m) {
    const last = sh.getLastRow();
    if (last > 1) {
      const f = sh.getRange(2, COL.SERIAL, last - 1, 1).createTextFinder(m[1]).matchEntireCell(true).findNext();
      row = f ? f.getRow() : 0;
    }
  } else {
    row = findRowByUid_(sh, id);
  }
  if (!row) return { deleted: false, notFound: true };   // محذوف مسبقاً (مثلاً من الجدول مباشرة)
  const url = String(sh.getRange(row, COL.SIG).getValue() || '');
  sh.deleteRow(row);
  // صورة التوقيع تُنقل إلى سلة محذوفات Drive (قابلة للاسترجاع 30 يوماً)
  const fm = url.match(/[?&]id=([\w-]+)/) || url.match(/\/d\/([\w-]+)/);
  if (fm) { try { DriveApp.getFileById(fm[1]).setTrashed(true); } catch (_) {} }
  return { deleted: true };
}

function findRowByUid_(sh, uid) {
  const last = sh.getLastRow();
  if (last < 2 || !uid) return 0;
  const found = sh.getRange(2, COL.UID, last - 1, 1).createTextFinder(uid).matchEntireCell(true).findNext();
  return found ? found.getRow() : 0;
}

/* ------------------------------------------------------------------ */
/*  صفحة التحقق (QR)                                                   */
/* ------------------------------------------------------------------ */

function verifyPage_(uid) {
  const sh = getSheet_();
  const row = findRowByUid_(sh, uid);
  let body;
  if (row) {
    const r = sh.getRange(row, 1, 1, HEADERS.length).getValues()[0];
    const d = r[COL.DATE - 1];
    const dateTxt = (d instanceof Date) ? Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy/MM/dd — HH:mm') : String(d);
    const stars = '★★★★★'.slice(0, Number(r[COL.RATING - 1]) || 0) + '☆☆☆☆☆'.slice(0, 5 - (Number(r[COL.RATING - 1]) || 0));
    body =
      '<div class="ok">✓ زيارة موثّقة</div>' +
      '<h1>' + esc_(unsafe_(r[COL.NAME - 1])) + '</h1>' +
      '<p class="role">' + esc_(unsafe_(r[COL.ROLE - 1])) + '</p>' +
      '<table>' +
      '<tr><th>الرقم التسلسلي</th><td>' + esc_(r[COL.SERIAL - 1]) + '</td></tr>' +
      '<tr><th>التاريخ</th><td>' + esc_(dateTxt) + '</td></tr>' +
      '<tr><th>مجال الزيارة</th><td>' + esc_(unsafe_(r[COL.TYPE - 1])) + '</td></tr>' +
      '<tr><th>التقييم</th><td class="stars">' + stars + '</td></tr>' +
      '</table>';
  } else {
    body = '<div class="bad">✕ لم يُعثر على هذه الزيارة في السجل</div>' +
           '<p>قد تكون البطاقة أُنشئت دون اتصال ولم تُزامن بعد.</p>';
  }
  const html =
    '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&display=swap" rel="stylesheet">' +
    '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#FAF8F5;font-family:"IBM Plex Sans Arabic",sans-serif;color:#0F3D3E}' +
    '.card{background:#fff;border:2px solid #C5A059;border-radius:22px;padding:34px 30px;max-width:440px;width:88%;text-align:center;box-shadow:0 20px 60px rgba(15,61,62,.12)}' +
    '.ok{display:inline-block;background:#0F3D3E;color:#fff;padding:6px 18px;border-radius:99px;font-weight:700}' +
    '.bad{display:inline-block;background:#8a2b2b;color:#fff;padding:6px 18px;border-radius:99px;font-weight:700}' +
    'h1{margin:18px 0 4px;font-size:26px}.role{color:#A8853F;margin:0 0 18px}' +
    'table{width:100%;border-collapse:collapse}th,td{padding:10px;border-bottom:1px solid #eee;text-align:right}th{color:#6b7b7b;font-weight:600;width:42%}' +
    '.stars{color:#C5A059;font-size:20px;letter-spacing:2px}</style></head><body><div class="card">' +
    '<div style="font-size:13px;color:#A8853F;margin-bottom:14px">سجل كبار الزوار والانطباعات الرقمي</div>' +
    body + '</div></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle('التحقق من زيارة')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/* ------------------------------------------------------------------ */
/*  أدوات مساعدة                                                       */
/* ------------------------------------------------------------------ */

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function requirePin_(pin) {
  if (String(pin || '') !== String(ADMIN_PIN)) throw new Error('UNAUTHORIZED');
}
function clean_(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 500); }
// منع حقن الصيغ في الجدول (=, +, -, @)
function safe_(v) { return /^[=+\-@]/.test(v) ? "'" + v : v; }
function unsafe_(v) { return String(v == null ? '' : v); }
function esc_(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/** شغّل هذه الدالة مرة واحدة من المحرر لمنح الصلاحيات وتهيئة الورقة والمجلد. */
function setup() {
  getSheet_();
  getFolder_();
  Logger.log('تمت التهيئة بنجاح ✓');
}
