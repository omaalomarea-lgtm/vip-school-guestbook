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
 *  - doPost {action:'auth', pin}         : التحقق من رمز الإدارة
 *  - doPost {action:'saveSettings', pin, settings, newPin?} : حفظ الإعدادات المشتركة / تغيير الرمز
 *  - doGet  ?action=settings            : الإعدادات المشتركة (بيانات عرض فقط)
 *
 *  النشر: Deploy > New deployment > Web app
 *         Execute as: Me   |   Who has access: Anyone
 * ============================================================
 */

const SPREADSHEET_ID = '11V54AiiSfn_AAzp-ddHfjoeDTtMCYum6NoQIhp1ogCo';
const SHEET_NAME     = 'الورقة1';
const FOLDER_NAME    = 'تواقيع_سجل_الزوار_VIP';

// رمز الإدارة (PIN) يُحفظ على الخادم فقط بصيغة مُجزّأة (SHA-256 + ملح) في Script Properties:
//   ADMIN_PIN_HASH / ADMIN_PIN_SALT — يُضبطان من شاشة الإعدادات في التطبيق.
// قبل أول تغيير: يُقبل ADMIN_PIN (إن أُضيف يدوياً في Script Properties) وإلا الرمز الافتراضي 1234.
// لا يُعاد الرمز أبداً في أي استجابة.
const DEFAULT_PIN    = '1234';
const SETTINGS_FILE  = 'vip_app_settings.json';
// الإعدادات المشتركة بين جميع الأجهزة (بيانات عرض فقط — لا أسرار)
const SHARED_KEYS = ['schoolName', 'welcome', 'logo', 'ministryLogo', 'mode', 'principalTitle', 'principalName',
                     'viceTitle', 'viceName', 'certShowPrincipal', 'certShowVice'];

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
    if (action === 'settings') {
      return json_({ ok: true, settings: readSettings_(), pinIsDefault: pinIsDefault_() });
    }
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
    if (body.action === 'auth') {
      requirePin_(body.pin);
      return json_({ ok: true, pinIsDefault: pinIsDefault_() });
    }
    if (body.action === 'saveSettings') {
      requirePin_(body.pin);
      const updatedAt = writeSettings_(body.settings || {});
      if (body.newPin) setPin_(String(body.newPin));
      return json_({ ok: true, updatedAt: updatedAt, pinIsDefault: pinIsDefault_() });
    }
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
/* ------------------------------------------------------------------ */
/*  رمز الإدارة                                                        */
/* ------------------------------------------------------------------ */

function props_() { return PropertiesService.getScriptProperties(); }
function hashPin_(pin, salt) {
  const d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pin, Utilities.Charset.UTF_8);
  return Utilities.base64Encode(d);
}
function pinIsDefault_() {
  const p = props_();
  return !p.getProperty('ADMIN_PIN_HASH') && !p.getProperty('ADMIN_PIN');
}
function checkPin_(pin) {
  const p = props_();
  const h = p.getProperty('ADMIN_PIN_HASH');
  if (h) return hashPin_(String(pin || ''), p.getProperty('ADMIN_PIN_SALT') || '') === h;
  return String(pin || '') === String(p.getProperty('ADMIN_PIN') || DEFAULT_PIN);
}
// حماية من التخمين: 10 محاولات خاطئة تُوقف التحقق 15 دقيقة
function requirePin_(pin) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('pin_fail') || 0);
  if (fails >= 10) throw new Error('LOCKED');
  if (!checkPin_(pin)) { cache.put('pin_fail', String(fails + 1), 900); throw new Error('UNAUTHORIZED'); }
  if (fails) cache.remove('pin_fail');
}
function setPin_(pin) {
  if (!/^\d{4,8}$/.test(pin)) throw new Error('رمز PIN يجب أن يكون من 4 إلى 8 أرقام');
  const salt = Utilities.getUuid();
  props_().setProperties({ ADMIN_PIN_HASH: hashPin_(pin, salt), ADMIN_PIN_SALT: salt });
  props_().deleteProperty('ADMIN_PIN');
}

/* ------------------------------------------------------------------ */
/*  الإعدادات المشتركة (ملف JSON في مجلد التواقيع على Drive)            */
/* ------------------------------------------------------------------ */

function settingsFile_() {
  const p = props_();
  const id = p.getProperty('SETTINGS_FILE_ID');
  if (id) { try { const f = DriveApp.getFileById(id); if (!f.isTrashed()) return f; } catch (_) {} }
  const it = getFolder_().getFilesByName(SETTINGS_FILE);
  if (it.hasNext()) { const f = it.next(); p.setProperty('SETTINGS_FILE_ID', f.getId()); return f; }
  return null;
}
function readSettings_() {
  const cache = CacheService.getScriptCache();
  const c = cache.get('app_settings');
  if (c) { try { return JSON.parse(c); } catch (_) {} }
  const f = settingsFile_();
  if (!f) return null;
  try {
    const txt = f.getBlob().getDataAsString('UTF-8');
    if (txt.length < 95000) { try { cache.put('app_settings', txt, 600); } catch (_) {} }
    return JSON.parse(txt);
  } catch (_) { return null; }
}
function cleanImage_(v) {
  v = String(v || '');
  if (!v) return '';
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+\/=]+$/.test(v)) throw new Error('صيغة الشعار غير صالحة');
  if (v.length > 600000) throw new Error('حجم الشعار كبير جداً');
  return v;
}
function writeSettings_(src) {
  const s = {
    schoolName:        clean_(src.schoolName, 80),
    welcome:           clean_(src.welcome, 240),
    logo:              cleanImage_(src.logo),
    ministryLogo:      cleanImage_(src.ministryLogo),
    mode:              src.mode === 'f' ? 'f' : 'm',
    principalTitle:    clean_(src.principalTitle, 60),
    principalName:     clean_(src.principalName, 80),
    viceTitle:         clean_(src.viceTitle, 60),
    viceName:          clean_(src.viceName, 80),
    certShowPrincipal: src.certShowPrincipal !== false,
    certShowVice:      src.certShowVice !== false,
    updatedAt:         new Date().toISOString()
  };
  const json = JSON.stringify(s);
  const f = settingsFile_();
  if (f) f.setContent(json);
  else {
    const nf = getFolder_().createFile(SETTINGS_FILE, json, 'application/json');
    props_().setProperty('SETTINGS_FILE_ID', nf.getId());
  }
  try { CacheService.getScriptCache().remove('app_settings'); } catch (_) {}
  return s.updatedAt;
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
