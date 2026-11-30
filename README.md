# CinemaBox Library — إضافة Nuvio

إضافة (Addon) بروتوكول Stremio/Nuvio تعرض كتالوجات وبيانات أفلام ومسلسلات **CinemaBox** داخل تطبيق **Nuvio / Nuvio Enhanced**.

**رابط التثبيت:**

```
https://cinemabox-library.pages.dev/manifest.json
```

في Nuvio: الإعدادات ← الإضافات ← إضافة رابط ← ألصق الرابط.

## ما الذي توفره

| المورد | التفاصيل |
|---|---|
| الرئيسية | 10 رفوف مطابقة لأقسام CinemaBox (مميز، أفلام، مسلسلات، أنمي، كارتون، برامج...). الرفوف القابلة للتصفح تدعم `skip`. |
| الاستكشاف | كتالوج للأفلام وآخر للمسلسلات مع فلتر `genre` إجباري: الأحدث، الأكثر مشاهدة، الأقسام الفرعية، التصنيفات، والمجموعات (Marvel، DC، HBO، Netflix...). |
| البحث | بحث منفصل للأفلام وللمسلسلات. |
| التفاصيل (meta) | العنوان، البوستر، الخلفية، الشعار، الوصف، التصنيفات، تاريخ الإصدار، المدة، تقييم IMDb، التصنيف العمري، الممثلون مع صورهم، الإعلانات (YouTube)، وكل الحلقات للمسلسلات. |

المعرّفات: `cbx_{id}` للعمل و`cbx_{id}:{season}:{episode}` للحلقة (متوافقة مع إضافة CinemaBox للتشغيل).

هذه إضافة **بيانات فقط** (بدون `stream`). روابط الفيديو في CinemaBox لا تعمل إلا من داخل شبكات العراق، لذلك يتم التشغيل عبر إضافة/Plugin CinemaBox.

## البنية

```
functions/[[path]].js   نقطة دخول Cloudflare Pages Functions
src/config.js           الأقسام والفلاتر (كل المعرّفات تم التحقق منها من API الحقيقي)
src/cinemabox.js        عميل API (طلب واحد لكل عملية، مهلة 12 ثانية، بديل احتياطي)
src/mappers.js          تحويل بيانات CinemaBox إلى صيغة Nuvio
src/catalogs.js         الكتالوجات والتصفح بالإزاحة الدقيقة
src/meta.js             التفاصيل والحلقات
src/addon.js            طبقة HTTP: manifest، catalog، meta، CORS، Cache-Control
scripts/nuvio-schema.mjs  مدقق صارم يحاكي محللات Nuvio Enhanced
scripts/live-audit.mjs    فحص حي لكل كتالوج وكل فلتر وعينات التفاصيل
test/                     اختبارات على ردود حقيقية ملتقطة من CinemaBox
```

## التطوير

```bash
npm run check        # فحص الصياغة
npm test             # الاختبارات
npm run audit:live   # فحص حي ضد CinemaBox
ADDON_URL=https://cinemabox-library.pages.dev npm run audit:live   # فحص النسخة المنشورة
```

النشر تلقائي عند الدفع إلى `main` عبر GitHub Actions (Cloudflare Pages).

## ملاحظات

- الـ API العام لـ CinemaBox يعرض الموسم الحالي فقط لكل مسلسل؛ إذا ظهرت بطاقات مواسم إضافية تُقرأ تلقائياً.
- الحلقات المكررة في CinemaBox (نفس الرقم) تُعرض مرة واحدة، والحلقة رقم 0 تُنقل إلى موسم الحلقات الخاصة (0).
- لا يوجد أي ربط تخميني مع IMDb/TMDB.
