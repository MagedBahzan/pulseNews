# دليل التشغيل والنشر — NewsPulse

يتكوّن المشروع من ثلاثة أجزاء:

| الجزء | المجلد | الوظيفة |
| --- | --- | --- |
| الخادم (API + الموقع) | `server/` | Express + MongoDB، ومنفذ افتراضي `5000`. يملك كل عمليات القراءة والكتابة والمراجعة وإدارة المستخدمين وقاعدة البيانات |
| الموقع (React + Vite) | `client/` | يُبنى إلى `client/dist` ويقدّمه الخادم مباشرة (أو Nginx) |
| تطبيق سطح المكتب | `admin/` | Electron — **عميل HTTP فقط** للـ API، ويحتفظ بخزانة المالك المحلية المشفّرة. لا يتصل بـ MongoDB مباشرة ولا يحفظ أي بيانات اعتماد لقاعدة البيانات |

إعدادات الخادم كلها في `server/.env` (قالب جاهز في `server/.env.example`). تطبيق سطح المكتب لا يقرأ `server/.env`
ولا يحتاج أي ملفات منه؛ يحفظ فقط عنوان الخادم وعنوان الموقع في `settings.json` داخل مجلد بيانات التطبيق
(يمكن تجاوزهما بمتغيري البيئة `NEWSPULSE_SERVER_URL` و`NEWSPULSE_SITE_URL`).

---

## 1) الميزة الأساسية: المالك المسؤول الوحيد (Owner)

- **مالك واحد فقط** لكل خادم. لا يمكن منح دور `owner` لأي حساب من داخل قاعدة البيانات، ولا تعرضه واجهة
  **Users** ولا تقبله مسارات الـ API.
- **بيانات المالك لا تُسجَّل في قاعدة بيانات الموقع إطلاقاً** (لا في مجموعة `users` ولا في أي مجموعة أخرى).
  الخادم يحفظ في `server/.env` المفتاح العام فقط: `OWNER_PUBLIC_KEY` و`OWNER_NAME`.
- **الخزانة المحلية المشفّرة:** عند إنشاء حساب المالك يولّد تطبيق سطح المكتب زوج مفاتيح Ed25519 على جهاز
  المالك، ويحفظ المفتاح الخاص مشفّراً في `owner-vault.json` داخل مجلد بيانات التطبيق (على Windows:
  `%APPDATA%\newswepsite-admin\owner-vault.json`، بصلاحيات `0600`):
  - اشتقاق مفتاح التشفير من كلمة مرور المالك عبر `scrypt` (N=32768, r=8, p=1، مع `salt` عشوائي).
  - تشفير المفتاح الخاص بـ AES-256-GCM، ثم تغليف الحمولة بـ `safeStorage` (مخزن مفاتيح نظام التشغيل) متى توفّر.
  - كلمة مرور المالك لا تُرسَل إلى الخادم ولا تُخزَّن في أي مكان.
- **تسجيل الدخول كمالك:** الخادم يعطي تحدّياً عشوائياً لمرة واحدة (`GET /api/owner/challenge`، صلاحية دقيقتان)،
  فيوقّعه تطبيق سطح المكتب بالمفتاح الخاص (`newspulse-owner-login:<challenge>`) ويرسله إلى
  `POST /api/owner/session`. الخادم يتحقق من التوقيع مقابل `OWNER_PUBLIC_KEY` ويصدر رمز جلسة للمالك صالحاً
  30 دقيقة (قابل للتجديد بالتسجيل مرة أخرى). لا توجد كلمة مرور مالك على الخادم إطلاقاً.
- **التسجيل لمرة واحدة (Enrollment):**
  1. شغّل الخادم و`OWNER_PUBLIC_KEY` فارغ. يكتب الخادم رمز تسجيل لمرة واحدة في `server/.owner-enrollment`
     بصلاحيات `0600` (أو استخدم `OWNER_ENROLLMENT_TOKEN` في `.env` لتعيينه بنفسك، 16 حرفاً على الأقل).
  2. في تطبيق سطح المكتب اختر تبويب **Owner** وأكمل نموذج **Create owner account**: اسم المستخدم، كلمة مرور
     قوية (10 أحرف على الأقل مع حرف ورقم)، ورمز التسجيل.
  3. الخادم يحفظ `OWNER_PUBLIC_KEY` و`OWNER_NAME` في `server/.env`، يحذف `.owner-enrollment`، ويرفض أي
     محاولة تسجيل لاحقة (`409`). المالك بعدها يسجّل الدخول من الجهاز الذي يحمل الخزانة فقط.
- **تغيير كلمة مرور المالك** يتم محلياً في الخزانة (لا يمرّ عبر الشبكة). **تسجيل الخروج/القفل** يُبطل الرمز على
  الخادم (`POST /api/owner/logout`).
- **تدوير مفتاح المالك** متاح عبر `POST /api/owner/rotate` (يتطلب جلسة مالك، ويكتب المفتاح العام الجديد في
  `server/.env` ويُبطل كل جلسات المالك السابقة).
- **النسخ الاحتياطي للخزانة:** احتفظ بنسخة من `owner-vault.json` وكلمة مرور المالك في مكان آمن. فقدان الخزانة
  أو كلمة مرورها يعني عدم القدرة على الدخول كمالك. لإعادة تعيين المالك على الخادم: أوقف الخادم، احذف
  `OWNER_PUBLIC_KEY` و`OWNER_NAME` من `server/.env`، ثم أعد تشغيله وسيصدر رمز تسجيل جديد.

### الأدوار والصلاحيات

| الدور | مكان الحساب | الصلاحيات |
| --- | --- | --- |
| `owner` (المالك) | خزانة محلية مشفّرة على جهاز المالك فقط — **ليس في قاعدة البيانات** | كل شيء: إدارة المستخدمين، إعدادات قاعدة البيانات، حذف المقالات، الاعتماد/الرفض، الكتابة والنشر |
| `moderator` (مشرف محتوى) | مجموعة `users` في قاعدة البيانات | مراجعة المقالات واعتمادها/رفضها، الكتابة والتحرير والنشر، عرض كل المقالات — **بدون** إدارة مستخدمين أو قاعدة بيانات أو حذف مقالات |
| `writer` (كاتب) | مجموعة `users` في قاعدة البيانات | كتابة مقالاته وتعديلها وإرسالها للمراجعة، ورؤية مقالاته فقط |

- كلمات مرور أعضاء الفريق مشفّرة بـ `scrypt` مع `salt` عشوائي لكل مستخدم.
- كل الطلبات تمرّ عبر API وتُتحقق من الدور في الخادم (`requireOwner` / `requireReviewer`) وليس في الواجهة فقط.
- تعطيل الحساب أو تغيير الدور أو إعادة تعيين كلمة المرور يزيد `sessionVersion` فيُبطل جلسات العضو فوراً.
- تغيير كلمة مرور العضو يُبطل جلساته الأخرى ويعيد رمزاً جديداً للجلسة الحالية.
- حدّ محاولات الدخول: 10 محاولات كل 10 دقائق لكل IP+اسم مستخدم (في الذاكرة، بلا أقفال محفوظة في قاعدة
  البيانات). وحدود إضافية لمسارات المالك (التحدي/الجلسة/التسجيل).
- عند الترقية من نسخة قديمة تُرحَّل الأدوار تلقائياً: `admin` ← `moderator`، `user` ← `writer`، وأي دور غير
  معروف (بما فيه `owner` إن وُجد قديماً في القاعدة) ← `writer` مع تعطيل الحساب.

---

## 2) التشغيل المحلي

```ini
# server/.env (الافتراضيات)
PORT=5000
HOST=127.0.0.1
NODE_ENV=development
MONGODB_URI=mongodb://127.0.0.1:27017/newswepsite
CLIENT_ORIGIN=http://localhost:5173,http://127.0.0.1:5173
SITE_URL=http://localhost:5173
SERVER_URL=http://127.0.0.1:5000
SERVE_CLIENT=true
SEED_ON_EMPTY=true
```

خطوات التشغيل:

```bash
# 1. قاعدة البيانات: خدمة MongoDB المحلية على 127.0.0.1:27017 (يمكن إدارتها عبر MongoDB Compass).
#    إن كانت خدمتك تستخدم منفذاً آخر فاضبط MONGODB_URI في server/.env (وفي Compass استخدم نفس المنفذ).

# 2. الخادم — يقدّم الـ API والموقع المبنى (client/dist) على http://127.0.0.1:5000
cd server && npm start

# (اختياري) واجهة Vite للتطوير على http://localhost:5173 مع بروكسي /api إلى منفذ الخادم
cd client && npm run dev

# 3. تطبيق سطح المكتب
cd admin && npm start
```

- عند أول تشغيل للخادم يُنشئ `server/.owner-enrollment` (رمز تسجيل المالك لمرة واحدة) إن لم يكن هناك مالك.
- عند أول تشغيل لتطبيق سطح المكتب تظهر شاشة **Create owner account** (تبويب Owner) بعد لصق رمز التسجيل من
  `server/.owner-enrollment`. بعدها يمكن للمالك إنشاء حسابات `moderator` و`writer` من تبويب **Users**.
- أعضاء الفريق يسجّلون من تبويب **Team member** بنفس التطبيق (أو أي عميل HTTP يحمل الرمز) دون أي وصول
  مباشر إلى MongoDB.
- جلسات تطبيق سطح المكتب محفوظة في ذاكرة العملية الرئيسية فقط، وتُقفل تلقائياً بعد 15–16 دقيقة خمول أو عند
  انتهاء صلاحية الرمز، مع زر **Lock** فوري.

---

## 3) تغيير قاعدة البيانات (للمالك فقط)

**من تطبيق سطح المكتب:** تبويب **Database** يظهر للمالك فقط. غيّر Connection URI و/أو اسم قاعدة البيانات ثم
اضغط **Test connection** ثم **Save & connect**.

- الخادم هو من يتصل بـ MongoDB (تطبيق سطح المكتب لا يحفظ ولا يرى أي بيانات اعتماد لقاعدة البيانات).
- خطوات الخادم: اختبار الاتصال (`POST /api/studio/database/test`) ← تبديل الاتصال الحيّ فوراً ← كتابة
  `MONGODB_URI` فقط في `server/.env` (بقية الأسطر مثل `PORT` لا تُمس) ← ترحيل الأدوار/الحالات القديمة والتأكد
  من الفهارس. لا حاجة لإعادة تشغيل الخادم.
- جلسة المالك تبقى صالحة بعد التبديل لأن المالك غير مخزّن في قاعدة البيانات أصلاً. جلسات الأعضاء (المخزّنين في
  القاعدة) تصبح غير صالحة تلقائياً إذا كانت القاعدة الجديدة لا تحتوي حساباتهم.
- **Restore defaults** (`POST /api/studio/database/reset`) يعيد الخادم إلى `mongodb://127.0.0.1:27017/newswepsite`.
- تبويب Database يعرض أيضاً استهلاك التخزين، توزيع المقالات على التصنيفات، وقائمة قواعد البيانات على الخادم
  (`GET /api/studio/database/overview`) — للمالك فقط.

**تحقق من حماية المسارات:**
- كل مسارات `/api/studio/*` تتطلب رمز جلسة صالحاً (Bearer)؛ الإدارة وقاعدة البيانات للمالك فقط.
- `/api/owner/*` للمالك فقط (التحدي/الجلسة/التسجيل/التدوير)، و`/api/auth/*` لعضو الفريق (دخول، خروج، تغيير كلمة مرور).
- الردود تحمل `Cache-Control: no-store` و`Content-Security-Policy: default-src 'none'`، والطلبات محدودة الحجم
  (256KB) والمعدل (لكل IP).
- لا يوجد أي fallback لقاعدة بيانات في الذاكرة؛ إذا تعذّر الاتصال يعمل الخادم بحالة "غير متصل" برسالة واضحة
  ولا يفقد شيئاً — أصلح الاتصال من تبويب Database بعد تسجيل دخول المالك (أو يدوياً من `server/.env` وأعد تشغيل الخادم).

---

## 4) الرفع على السيرفر — خطوة بخطوة

### أ. المتطلبات على السيرفر
- Node.js 20 أو أحدث
- MongoDB (Atlas أو خادم MongoDB مؤمَّن) — أو تثبيت MongoDB محلي على السيرفر
- Nginx + شهادة TLS (Let's Encrypt مثلاً)
- PM2 (اختياري لكن مُستحسن): `npm i -g pm2`

### ب. رفع الملفات
ارفع المشروع **بدون** `node_modules` و`client/dist` (استخدم git مع `.gitignore` الجاهز)، ثم:

```bash
cd server && npm ci --omit=dev
cd ../client && npm ci && npm run build
```

> **لا ترفع الملفات السرية إطلاقاً:** `server/.env` و`server/.admin-secret` و`server/.owner-enrollment` وخزانة المالك
> `owner-vault.json` مستثناة في `.gitignore`. عند الرفع اليدوي (rsync/سطر أوامر) لا ترفع هذه الملفات ولا مجلد
> `node_modules`؛ ارفع الكود فقط ثم أنشئ `server/.env` على السيرفر. لا تجعل جذر Nginx أو أي خادم ملفات يشير إلى
> جذر المشروع؛ اقتصر على `client/dist` فقط.

### ج. إعداد `server/.env` على السيرفر
انسخ `server/.env.example` إلى `server/.env` ثم عدّل القيم التالية، واضبط صلاحيات الملف ليكون للمالك فقط:

```bash
chmod 600 server/.env
```

```ini
PORT=5000
HOST=127.0.0.1
NODE_ENV=production
TRUST_PROXY=1

# ← رابط قاعدة البيانات الحقيقية (Atlas أو خادم مؤمَّن)
MONGODB_URI=mongodb+srv://USER:PASSWORD@cluster0.example.mongodb.net/newswepsite

# ← الدومين
CLIENT_ORIGIN=https://your-domain.com
SITE_URL=https://your-domain.com
# ← رابط الـ API العام (HTTPS) الذي يتصل به تطبيق سطح المكتب
SERVER_URL=https://your-domain.com

SERVE_CLIENT=true
SEED_ON_EMPTY=false
RATE_LIMIT_MAX=120

# المالك: اتركه فارغاً في أول تشغيل ثم أكمل التسجيل من التطبيق (سيُكتب المفتاح العام تلقائياً)
# OWNER_PUBLIC_KEY=
# OWNER_NAME=
# اختياري: رمز تسجيل لمرة واحدة تحدده بنفسك (16 حرفاً على الأقل) بدلاً من server/.owner-enrollment
# OWNER_ENROLLMENT_TOKEN=
# اختياري: سر ثابت لتوقيع رموز الجلسات (32 حرفاً على الأقل) بدلاً من server/.admin-secret
# ADMIN_SESSION_SECRET=
```

| المتغير | قيمته على السيرفر | السبب |
| --- | --- | --- |
| `NODE_ENV` | `production` | إخفاء تفاصيل الأخطاء الداخلية وتفعيل HSTS خلف HTTPS |
| `MONGODB_URI` | رابط قاعدة البيانات الحقيقية | مصدر البيانات |
| `CLIENT_ORIGIN` | `https://your-domain.com` | السماح فقط لدومينك باستدعاء الـ API من المتصفح |
| `SITE_URL` | `https://your-domain.com` | الرابط الذي يفتحه تطبيق سطح المكتب |
| `SERVER_URL` | `https://your-domain.com` | رابط الـ API الذي يتصل به تطبيق سطح المكتب (يجب HTTPS في الإنتاج) |
| `TRUST_PROXY` | `1` | قراءة IP العميل الحقيقي خلف Nginx (عدد صحيح 1–5 فقط) |
| `SEED_ON_EMPTY` | `false` | عدم إدخال مقالات تجريبية |
| `OWNER_PUBLIC_KEY` | يُملأ تلقائياً عند التسجيل | المفتاح العام للمالك الوحيد (لا يوجد مفتاح خاص هنا) |

### د. تشغيل الخادم
```bash
cd server
pm2 start ecosystem.config.cjs
pm2 save && pm2 startup
```
أو بدون PM2: `NODE_ENV=production node src/index.js`.

### هـ. Nginx + HTTPS
انسخ `deploy/nginx.conf.example` إلى `/etc/nginx/sites-available/newswepsite`، استبدل `your-domain.com`
ومسارات الشهادة، ثم:
```bash
ln -s /etc/nginx/sites-available/newswepsite /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
```
الوضع الافتراضي (Option A) يوجّه الطلبات إلى Node على `127.0.0.1:5000` (يقدّم الـ API والموقع معاً).
أما Option B فتترك Nginx يقدّم `client/dist` (يتطلب `SERVE_CLIENT=false`).
يتضمن القالب حجب الملفات المخفية (`/.env` وما شابه) والمجلدات الداخلية (`server/` و`admin/` و`docs/` و`deploy/`)،
كما يحجب الخادم نفسه هذه المسارات في وضع تقديم الموقع المدمج.

### و. الجدار الناري
افتح فقط المنفذين 80 و443. منفذ الخادم `5000` (أو ما تحدده في `PORT`) يبقى على `127.0.0.1` ولا يُفتح للخارج.

### ز. تطبيق سطح المكتب
- مجلد `admin/` مستقل: انسخه (مع `package.json` و`package-lock.json`) وشغّل `npm ci` ثم `npm start`، أو ابنِه
  كتطبيق Electron موزَّع. لا يحتاج نسخ `server/.env` ولا `server/src` ولا أي سائق MongoDB.
- على جهاز المالك (أو جهاز عضو الفريق) وجّه التطبيق إلى الخادم إما بـ `NEWSPULSE_SERVER_URL` / `NEWSPULSE_SITE_URL`
  أو عبر `settings.json` في مجلد بيانات التطبيق:
  ```json
  { "serverUrl": "https://your-domain.com", "siteUrl": "https://your-domain.com" }
  ```
  يُسمح بـ `http://` فقط لعناوين loopback (`localhost` / `127.0.0.1` / `[::1]`)، وغير ذلك يجب `https://`،
  ويرفض التطبيق أي رابط يحوي اسم مستخدم/كلمة مرور أو query/fragment، ولا يتبع إعادة التوجيه (`redirect: error`).
- **التسجيل الأول للمالك على السيرفر:** بعد تشغيل الخادم اقرأ رمز التسجيل من `server/.owner-enrollment` على
  السيرفر (أو استخدم `OWNER_ENROLLMENT_TOKEN`) وأدخله في شاشة **Create owner account** على جهاز المالك.
  بعد نجاح التسجيل يُحذف `.owner-enrollment` ويُكتب `OWNER_PUBLIC_KEY` و`OWNER_NAME` في `server/.env`.
- بعد التسجيل أنشئ حسابات المشرفين والكتّاب من تبويب **Users**. لا يحتاج أي عضو فريق إلى بيانات MongoDB.

**نقاط نهاية الـ API (مرجع سريع):**
- `GET /api/health` — الحالة والاتصال بقاعدة البيانات (عام).
- `GET /api/articles`، `GET /api/articles/:slug`، `GET /api/categories` … — الموقع العام (قراءة فقط، منشور فقط).
- `/api/owner/*` — `status`, `challenge`, `enroll`, `session`, `logout`, `rotate` (المالك).
- `/api/auth/*` — `login`, `logout`, `change-password` (أعضاء الفريق).
- `/api/studio/*` — `bootstrap`، `articles` (قائمة/قراءة/حفظ/اعتماد/رفض/حذف)، `users` (المالك)،
  `database` (اختبار/تبديل/إعادة افتراضي/نظرة عامة — المالك).

---

## 5) التحقق بعد النشر

```bash
curl -s https://your-domain.com/api/health
# {"status":"ok","db":"connected"}

curl -s https://your-domain.com/api/owner/status
# {"enrolled":true,"enrollmentOpen":false,"ownerName":"...","tokenTtlMinutes":30}

curl -sI https://your-domain.com/ | grep -i content-security-policy   # meta في HTML
curl -s https://your-domain.com/api/articles                          # JSON
curl -s -o /dev/null -w "%{http_code}" https://your-domain.com/api/nope  # 404 JSON
curl -s -o /dev/null -w "%{http_code}" https://your-domain.com/api/studio/users  # 401 بدون جلسة
```

---

## 6) النسخ الاحتياطي والتحديث
- **قاعدة البيانات:** `mongodump --uri="MONGODB_URI" --out=backup/$(date +%F)` (أو النسخ التلقائي في Atlas).
- **خزانة المالك:** انسخ `owner-vault.json` من جهاز المالك مع الاحتفاظ بكلمة مرور المالك في مكان آمن.
  لا تضع الخزانة في git ولا ترسلها عبر الشبكة.
- **التحديث:** ارفع الملفات الجديدة ← `npm ci --omit=dev` في `server` ← `npm ci && npm run build` في `client`
  ← `pm2 restart newswepsite` ← في `admin` نفّذ `npm ci` إن تغيّرت التبعيات.
- **الملفات السرية (غير مرفوعة في git):** `server/.env` و`server/.admin-secret` و`server/.owner-enrollment`
  وخزانة المالك `owner-vault.json` و`settings.json`. لا تشارك `.env` أو `.admin-secret` أو الخزانة مع أحد.
  على لينكس/السيرفر يضبط الخادم صلاحيات هذه الملفات إلى `0600` تلقائياً عند القراءة/الكتابة، لكن إنشاؤها يدوياً
  على السيرفر يتطلب `chmod 600 server/.env` (و`.admin-secret` إن أنشأته يدوياً) مرة واحدة.
  عند النشر على أكثر من نسخة من الخادم استخدم `ADMIN_SESSION_SECRET` ثابتاً حتى تتشارك النسخ نفس مفتاح
  توقيع الجلسات (تبقى رموز الأعضاء والمالك صالحة بين النسخ).

---

## 7) بنية الكود
- `server/src/config.js` — المصدر الوحيد لقراءة المتغيرات (يحمّل `server/.env` من أي مجلد تشغيل).
- `server/src/index.js` — الخادم: الترويسات الأمنية، CORS، تحديد المعدل، تقديم الموقع المبنى.
- `server/src/db.js` — الاتصال بقاعدة البيانات، تبديل الاتصال الحيّ، وكتابة `MONGODB_URI` في `server/.env` مع
  إخفاء بيانات الاعتماد من السجلات.
- `server/src/auth.js` — رموز الجلسات (HMAC-SHA256 مع `jti` للإبطال)، مفاتيح المالك العامة، تحدّيات تسجيل
  الدخول والتوقيع، التسجيل لمرة واحدة والتدوير.
- `server/src/users.js` — حسابات الفريق (`moderator`/`writer`) في MongoDB مع `sessionVersion` والترحيل القديم.
- `server/src/middleware.js` / `server/src/rateLimit.js` — المصادقة، فحص الأدوار، ومحددات المعدل.
- `server/src/articleService.js` — منطق المقالات والمراجعة، التحقق من الروابط العامة للصور، وإحصاءات القاعدة.
- `server/src/routes/owner.js` — `/api/owner/*` (المالك).
- `server/src/routes/auth.js` — `/api/auth/*` (أعضاء الفريق).
- `server/src/routes/studio.js` — `/api/studio/*` (المحتوى، المستخدمون، قاعدة البيانات).
- `server/src/routes/articles.js` — واجهة القراءة العامة.
- `server/src/data/articles.js` و`server/src/seed.js` — بيانات المقالات التجريبية والتصنيفات الافتراضية للخادم فقط
  (تُستخدم لبذر قاعدة البيانات عند `SEED_ON_EMPTY=true`). لا يحتاجها تطبيق سطح المكتب ولا يُنقل إليها؛ التطبيق
  يجلب المقالات والتصنيفات عبر الـ API.
- `admin/main.js` — العملية الرئيسية: عميل HTTP فقط، إدارة الجلسة في الذاكرة، وفرض الصلاحيات على كل IPC.
- `admin/ownerVault.js` — خزانة المالك المحلية (Ed25519 + scrypt + AES-256-GCM + `safeStorage`).
- `admin/auth.js` — قواعد أسماء المستخدمين وكلمات المرور (`scrypt`) المشتركة مع الخادم.
- `admin/preload.cjs` — جسر IPC الآمن (`contextIsolation` + `sandbox`) لواجهة التطبيق.
- `admin/renderer/app.js` — واجهة Studio (تسجيل دخول المالك/العضو، المقالات، المستخدمون، قاعدة البيانات).
- `client/src/safeUrl.js` — فلترة عناوين الصور في الموقع العام (منع العناوين المحلية/الخاصة).
- `client/vite.config.js` — بروكسي التطوير و`CSP` في بناء الإنتاج (يقرأ المنفذ من `server/.env`).
