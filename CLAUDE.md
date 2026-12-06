# سجل كبار الزوار والانطباعات الرقمي (VIP) — VIP School Guestbook

## المعمارية

```
[iPad / جوال]  index.html  (صفحة واحدة ثابتة، تعمل دون اتصال)
      │  fetch POST {action:'save', record}      ── حفظ انطباع + توقيع (Base64)
      │  fetch GET  ?action=ping|list|sig&pin=   ── فحص / لوحة الإدارة / PDF
      ▼
[Google Apps Script Web App]  gas-backend/Code.gs   (Execute as: Me, Access: Anyone)
      │
      ├── Google Sheet  (SPREADSHEET_ID, ورقة «الورقة1»)  ← صف لكل زيارة
      └── Google Drive  مجلد «تواقيع_سجل_الزوار_VIP»     ← صور التواقيع PNG
```

- **الواجهة:** `index.html` ملف واحد مستقل (HTML/CSS/JS مدمج). الإعدادات والسجلات غير المُزامَنة تُحفظ في `localStorage` (`vip_settings_v1`, `vip_records_v1`) وتُزامَن عند عودة الاتصال. لوحة الإدارة تُحدَّث من الجدول كل دقيقة، وما يُحذف من الجدول مباشرة يُزال من النسخ المحلية المُزامَنة.
- **الخلفية:** `gas-backend/Code.gs` — `doPost` للحفظ (`action:'save'`) والحذف (`action:'delete'` بالمعرّف + PIN، يحذف الصف وينقل صورة التوقيع لسلة Drive)، `doGet` للفحص والقائمة والتوقيع، و`?verify=<id>` صفحة تحقق عامة يفتحها رمز QR في البطاقة.
- **النشر:** الواجهة على GitHub Pages، والخلفية تُدار وتُنشر بأداة `clasp` من داخل `gas-backend/`.
- رابط Web App الافتراضي مدمج في `DEFAULTS.webAppUrl` داخل `index.html`؛ يمكن تجاوزه من شاشة الإعدادات.

## ملف Google Sheet المستهدف

- المعرّف: `11V54AiiSfn_AAzp-ddHfjoeDTtMCYum6NoQIhp1ogCo`
- الرابط: https://docs.google.com/spreadsheets/d/11V54AiiSfn_AAzp-ddHfjoeDTtMCYum6NoQIhp1ogCo/edit
- الأعمدة: الرقم التسلسلي، التاريخ والوقت، الاسم الكريم، الصفة / الجهة، مجال الزيارة، التقييم، نص الانطباع، رابط صورة التوقيع، معرّف التحقق، الفئة.

## رمز الإدارة (PIN)

- الرمز الافتراضي: **`1234`**
- ⚠️ **تنبيه أمني:** غيّر هذا الرمز فوراً قبل الاستخدام الفعلي. الرمز يحمي لوحة الإدارة وجلب جميع الزيارات والتواقيع.
- الرمز موجود في مكانين **ويجب أن يتطابقا**:
  1. إعدادات التطبيق (`S.pin`، الافتراضي في `DEFAULTS.pin` داخل `index.html`) — يُغيَّر من شاشة الإعدادات على كل جهاز.
  2. الخادم: `ADMIN_PIN` في `gas-backend/Code.gs` يُقرأ من Script Properties (الخاصية `ADMIN_PIN`) ويعود إلى `1234` إن لم تُضبط. غيّره من محرر Apps Script ← إعدادات المشروع ← خصائص النص البرمجي، دون تعديل الكود أو إعادة النشر.
- لأن المستودع عام، تجنّب رفع الرمز الحقيقي إلى GitHub: غيّره في محرر Apps Script أو في نسخة محلية غير مرفوعة، أو انقله إلى Script Properties.

## أوامر مفيدة

```powershell
cd gas-backend
clasp push                     # رفع الكود
clasp deployments              # عرض عمليات النشر
clasp deploy -i <ID> -d "وصف"  # تحديث النشر الحالي دون تغيير الرابط
clasp open                     # فتح محرر Apps Script
```

## معرّفات النشر الحالية

- Apps Script (scriptId): `1jt-YWlQp3ytAJJIc-thBDlJjBHjtph6IVjJi7wAHLVa9SEWnbldKtw8t`
- محرر السكربت: https://script.google.com/d/1jt-YWlQp3ytAJJIc-thBDlJjBHjtph6IVjJi7wAHLVa9SEWnbldKtw8t/edit
- Deployment ID: `AKfycbzXO4YXVAyKtMAi0lVOzg0EXv__gI_K2JbRZSW0x6Cg4FUMFWLACVzyjqS0k5zobtij`
- Web App URL: https://script.google.com/macros/s/AKfycbzXO4YXVAyKtMAi0lVOzg0EXv__gI_K2JbRZSW0x6Cg4FUMFWLACVzyjqS0k5zobtij/exec
- ملاحظة: `clasp create` أنشأ جدولاً حاوياً جديداً فارغاً (`1PqCq2BJ78Gf3SvXGhjy58XS7SvLfgH7c6ANO-tAOP98`) والسكربت مرتبط به، لكن الكود يكتب في الجدول المستهدف عبر `SPREADSHEET_ID`.
- تحديث دون تغيير الرابط: `cd gas-backend; clasp push; clasp deploy -i AKfycbzXO4YXVAyKtMAi0lVOzg0EXv__gI_K2JbRZSW0x6Cg4FUMFWLACVzyjqS0k5zobtij -d "وصف"`
- الواجهة المنشورة: https://omaalomarea-lgtm.github.io/vip-school-guestbook/
