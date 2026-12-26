# دليل التشغيل والنشر — NewsPulse

التطبيق يتكوّن من ثلاثة أجزاء:

| الجزء | المجلد | الوظيفة |
| --- | --- | --- |
| الخادم (API + الموقع) | `server/` | Express + Mongoose، ومنفذ افتراضي 5001 |
| الموقع (React + Vite) | `client/` | يُبنى إلى `client/dist` ويقدّمه الخادم مباشرة |
| تطبيق سطح المكتب للإدارة | `admin/` | Electron يتصل بقاعدة البيانات مباشرة |

كل الإعدادات تُقرأ من ملف واحد: `server/.env` (وقالب جاهز في `server/.env.example`).
تطبيق الإدارة يقرأ نفس الملف أيضاً، لذا لا حاجة لضبط الإعدادات مرتين.

---

## 1) التشغيل المحلي (كما هو الآن)

لا يحتاج أي تعديل — الإعدادات الحالية في `server/.env` جاهزة:

```ini
PORT=5001
HOST=127.0.0.1
NODE_ENV=development
MONGODB_URI=mongodb://127.0.0.1:27018/newswepsite
CLIENT_ORIGIN=http://localhost:5173
SITE_URL=http://localhost:5173
SERVE_CLIENT=true
SEED_ON_EMPTY=true
```

خطوات التشغيل:

```bash
# 1. قاعدة البيانات المحلية تعمل كخدمة Windows مستقلة باسم "MongoDB"
#    (تعمل تلقائياً مع بدء الجهاز، ويمكن إدارتها عبر MongoDB Compass)
#    تحقق منها: sc query MongoDB  أو افتح Compass على mongodb://127.0.0.1:27018

# 2. الخادم — يقدّم الـ API والموقع المبنى معاً على http://127.0.0.1:5001
cd server && npm start

# (اختياري) واجهة تطوير Vite مع إعادة التحميل الفوري على http://localhost:5173
cd client && npm run dev

# تطبيق الإدارة
cd admin && npm start
```

### قاعدة البيانات المحلية (MongoDB + Compass)

المشروع لا يحتوي على قاعدة بيانات مدمجة ولا يشغّل `mongod` بنفسه. قاعدة البيانات هي
تثبيت MongoDB محلي مستقل على الجهاز:

- **الخدمة:** Windows Service باسم `MongoDB` — نوع البدء تلقائي (`Automatic`).
- **المسار:** `C:\Program Files\MongoDB\Server\7.0\`
  - البرنامج: `bin\mongod.exe`
  - الإعداد: `bin\mongod.cfg`
  - البيانات: `data\`
  - السجلات: `log\mongod.log`
- **المنفذ:** `27018` على `127.0.0.1` (المنفذ الافتراضي 27017 مشغول بخدمة أخرى على هذا الجهاز).
- **MongoDB Compass:** اتصل بالعنوان `mongodb://127.0.0.1:27018` لتصفح قاعدة `newswepsite`
  وإدارة البيانات مباشرة.
- **أوامر الخدمة (PowerShell كمسؤول):**
  ```powershell
  Get-Service MongoDB      # الحالة
  Start-Service MongoDB    # تشغيل
  Stop-Service MongoDB     # إيقاف
  Restart-Service MongoDB  # إعادة تشغيل
  ```
- الخادم وتطبيق الإدارة يتصلان بهذه الخدمة عبر `MONGODB_URI` في `server/.env`، وإذا كانت
  الخدمة متوقفة يظهر خطأ واضح يطلب تشغيل MongoDB (لا يوجد تشغيل تلقائي ولا قاعدة في الذاكرة).

> `SERVE_CLIENT=true` يجعل الخادم يقدّم `client/dist` على نفس المنفذ، فيكفي فتح
> `http://127.0.0.1:5001` لتشغيل الموقع كاملاً بدون Vite.

---

## 2) تغيير قاعدة البيانات

**من تطبيق سطح المكتب:** تبويب **Database** متاح للمستخدم المسؤول (`admin`) فقط.
غيّر Connection URI و/أو اسم قاعدة البيانات ثم اضغط **Test connection** و**Save & connect**.
بعد نجاح الاتصال يُطلب تسجيل الدخول من جديد لأن حسابات المستخدمين محفوظة داخل قاعدة البيانات نفسها.
المستخدم العادي لا يرى التبويب ولا يستطيع تنفيذ أي عملية تغيير للاتصال (الصلاحية مفروضة في العملية الرئيسية).

**أو يدوياً من `server/.env`:**

```ini
MONGODB_URI=mongodb+srv://USER:PASSWORD@cluster0.example.mongodb.net/newswepsite
```

- لا يوجد أي fallback لقاعدة بيانات في الذاكرة؛ إذا تعذّر الاتصال يتوقف الخادم فوراً برسالة واضحة.
- تطبيق الإدارة يقرأ نفس `MONGODB_URI` تلقائياً من `server/.env`، فقط أعد تشغيله بعد التعديل.
- أسماء المستخدمين وكلمات المرور في الرابط تُخفى تلقائياً من سجلات الخادم.

---

## 3) الرفع على السيرفر — خطوة بخطوة

### أ. المتطلبات على السيرفر
- Node.js 20 أو أحدث
- MongoDB (Atlas أو خادم MongoDB مؤمَّن) — أو تثبيت MongoDB محلي على السيرفر
- Nginx + شهادة TLS (Let's Encrypt مثلاً)
- PM2 (اختياري لكن مُستحسن): `npm i -g pm2`

### ب. رفع الملفات
ارفع المشروع كاملاً **بدون** `node_modules` و`client/dist`
(يمكن استخدام git باستمكان `.gitignore` الجاهز)، أو ارفعها ثم نفّذ:

```bash
cd server && npm ci --omit=dev
cd ../client && npm ci && npm run build
```

### ج. إعداد `server/.env` على السيرفر
انسخ `server/.env.example` إلى `server/.env` ثم عدّل القيم التالية فقط:

```ini
PORT=5001
HOST=127.0.0.1
NODE_ENV=production
TRUST_PROXY=1

# ← استبدل مسار قاعدة البيانات
MONGODB_URI=mongodb+srv://USER:PASSWORD@cluster0.example.mongodb.net/newswepsite

# ← استبدل الدومين
CLIENT_ORIGIN=https://your-domain.com
SITE_URL=https://your-domain.com

SERVE_CLIENT=true
SEED_ON_EMPTY=false
RATE_LIMIT_MAX=120
```

القيم التي تتغير عند النشر:
| المتغير | قيمته على السيرفر | السبب |
| --- | --- | --- |
| `NODE_ENV` | `production` | تعطيل تفاصيل الأخطاء الداخلية |
| `MONGODB_URI` | رابط قاعدة البيانات الحقيقية | مصدر البيانات |
| `CLIENT_ORIGIN` | `https://your-domain.com` | يسمح فقط لدومينك باستدعاء الـ API |
| `SITE_URL` | `https://your-domain.com` | الرابط الذي يفتحه تطبيق الإدارة |
| `TRUST_PROXY` | `1` | قراءة IP العميل الحقيقي خلف Nginx |
| `SEED_ON_EMPTY` | `false` | عدم إدخال مقالات تجريبية |
| `SERVE_CLIENT` | `true` | تقديم الموقع المبنى من نفس الخادم |

> إذا كان النطاق يشمل `www` أيضاً أضفه للقائمة: `CLIENT_ORIGIN=https://your-domain.com,https://www.your-domain.com`

### د. تشغيل الخادم
```bash
cd server
pm2 start ecosystem.config.cjs
pm2 save && pm2 startup
```
أو بدون PM2 (systemd / مدير العمليات الخاص بالسيرفر): `NODE_ENV=production node src/index.js`.

### هـ. Nginx + HTTPS
انسخ `deploy/nginx.conf.example` إلى `/etc/nginx/sites-available/newswepsite`،
استبدل `your-domain.com` ومسارات الشهادة، ثم:
```bash
ln -s /etc/nginx/sites-available/newswepsite /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
```
الوضع الافتراضي (Option A) يوجّه كل الطلبات إلى Node على `127.0.0.1:5001`
والذي يقدّم الـ API والموقع معاً. أما Option B فتترك Nginx يقدّم `client/dist`
(يتطلب `SERVE_CLIENT=false`).

### و. الجدار الناري
افتح فقط المنفذين 80 و443. المنفذ 5001 يبقى على `127.0.0.1` ولا يُفتح للخارج.

### ز. تطبيق الإدارة
- يشير تلقائياً إلى `MONGODB_URI` و`SITE_URL` من `server/.env`.
- على جهاز المدير انسخ المشروع (أو مجلد `admin/` مع `server/.env` و`server/src/config.js`)
  ثم شغّل `cd admin && npm start`.
- لا يحتاج فتح أي منفذ في السيرفر؛ يتصل مباشرة بقاعدة البيانات.

**الحسابات والصلاحيات:**
- المستخدمون محفوظون في مجموعة `users` داخل قاعدة البيانات، وكلمات المرور مشفّرة بـ `scrypt` مع `salt` عشوائي لكل مستخدم (لا تُحفظ أي كلمة مرور كنص صريح).
- عند أول تشغيل (لا يوجد أي مستخدم في القاعدة) تظهر شاشة إنشاء حساب المدير الأول.
- المدير المسؤول من تبويب **Users** يمكنه: إنشاء مستخدمين جدد (الصلاحية الافتراضية `user`)، تغيير صلاحية أي مستخدم بين `user` و`admin`، تعطيل/تفعيل الحساب، إعادة تعيين كلمة المرور، وحذف المستخدم. لا يمكن للمدير تعطيل أو حذف حسابه أو إزالة صلاحيته، ويجب أن يبقى مدير واحد نشط على الأقل.
- المستخدم العادي (`user`) يستطيع كتابة مقالات جديدة وتعديل مقالاته فقط؛ المقالات الجديدة تبقى بحالة `pending` ولا تظهر في الموقع العام حتى يعتمدها المدير. تعديل مقال منشور يُحفظ كمراجعة معلّقة (`pendingRevision`) دون المساس بالنسخة المنشورة حتى يقرر المدير الاعتماد أو الرفض مع سبب يظهر للكاتب.
- الحذف، وإعدادات قاعدة البيانات، والمقالات المميزة، وتاريخ النشر، وإدارة المستخدمين كلها صلاحيات المدير فقط، ويتم التحقق منها في العملية الرئيسية (main process) وليس في الواجهة فقط.
- قفل مؤقت بعد 5 محاولات دخول خاطئة خلال دقيقة، ويُحفظ في قاعدة البيانات.
- تغيير قاعدة البيانات من تبويب Database يتطلب تسجيل الدخول من جديد لأن الحسابات مرتبطة بالقاعدة.

---

## 4) التحقق بعد النشر

```bash
curl -s https://your-domain.com/api/health
# {"status":"ok","db":"connected",...}

curl -sI https://your-domain.com/ | grep -i content-security-policy   # meta في HTML
curl -s https://your-domain.com/api/articles                          # JSON
curl -s -o /dev/null -w "%{http_code}" https://your-domain.com/api/nope  # 404 JSON
```

---

## 5) النسخ الاحتياطي والتحديث
- **قاعدة البيانات:** `mongodump --uri="MONGODB_URI" --out=backup/$(date +%F)` (أو النسخ التلقائي في Atlas).
- **التحديث:** ارفع الملفات الجديدة ← `npm ci --omit=dev` في `server` ← `npm ci && npm run build` في `client` ← `pm2 restart newswepsite`.
- **الملفات السرية:** `server/.env` و`admin` data غير مرفوعة في git (`.gitignore` جاهز). لا تشارك `.env` مع أحد.

---

## 6) بنية الإعدادات في الكود
- `server/src/config.js` — المصدر الوحيد لقراءة المتغيرات (يحمّل `server/.env` من أي مجلد تشغيل).
- `server/src/index.js` — الخادم: الأمان، CORS، تحديد المعدل، تقديم الموقع المبنى.
- `server/src/db.js` — الاتصال بقاعدة البيانات مع إخفاء بيانات الاعتماد من السجلات.
- `client/vite.config.js` — بروكسي التطوير و`CSP` في بناء الإنتاج (يقرأ المنفذ من `server/.env`).
- `admin/main.js` — يقرأ إعدادات قاعدة البيانات والموقع من `server/.env`، ويفرض الصلاحيات على كل عمليات IPC.
- `admin/auth.js` — تشفير كلمات المرور (`scrypt`) والتحقق من أسماء المستخدمين وكلمات المرور.
- `admin/users.js` — إدارة المستخدمين (إنشاء، دخول، تغيير صلاحيات، تعطيل، إعادة تعيين كلمة مرور، حذف).
