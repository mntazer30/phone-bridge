# 📖 دليل التركيب — Phone-Bridge على DigitalOcean (بدون Domain / بدون SSL)

## المتطلبات
- Droplet على DigitalOcean (Ubuntu 22.04 LTS) — 1 vCPU / 1 GB RAM يكفي
- الهاتف مثبت عليه الـ APK ومتصل بالإنترنت

---

## الخطوة 1 — اتصل بالـ Droplet

```bash
ssh root@YOUR_DROPLET_IP
```

---

## الخطوة 2 — تحديث النظام

```bash
apt update && apt upgrade -y
```

---

## الخطوة 3 — ضبط الـ Firewall

```bash
ufw allow OpenSSH
ufw allow 3000/tcp      # منفذ السيرفر مباشرة
ufw enable
ufw status
```

> بدون nginx — السيرفر يستمع مباشرة على المنفذ 3000.

---

## الخطوة 4 — تثبيت Node.js 20

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt install -y nodejs
node -v    # يجب أن يظهر v20.x.x
```

---

## الخطوة 5 — تثبيت PM2

```bash
npm install -g pm2
pm2 startup systemd -u root --hp /root
# شغّل الأمر الذي يطبعه PM2 كما هو
```

---

## الخطوة 6 — رفع ملفات المشروع

### عبر scp من جهازك

```bash
# من جهازك المحلي:
scp -r ./phone-bridge root@YOUR_DROPLET_IP:/opt/phone-bridge
```

### أو عبر git

```bash
mkdir -p /opt/phone-bridge
cd /opt/phone-bridge
git clone https://github.com/YOUR_USER/phone-bridge.git .
```

---

## الخطوة 7 — إعداد متغيرات البيئة

```bash
cd /opt/phone-bridge
cp .env.example .env
nano .env
```

عدّل هذه القيم:

```env
PORT=3000
API_SECRET=ضع_هنا_مفتاحاً_عشوائياً_طويلاً
STORAGE_PATH=/opt/phone-bridge/storage
```

لتوليد مفتاح قوي:

```bash
openssl rand -hex 32
```

---

## الخطوة 8 — تثبيت الحزم وتشغيل السيرفر

```bash
cd /opt/phone-bridge
npm install --omit=dev

mkdir -p storage
mkdir -p /var/log/phone-bridge

# تشغيل
pm2 start ecosystem.config.js
pm2 save

# تأكد أنه يعمل
pm2 status
pm2 logs phone-bridge --lines 30
```

---

## الخطوة 9 — اختبار السيرفر

```bash
curl http://YOUR_DROPLET_IP:3000/health
# النتيجة المتوقعة: {"status":"ok","uptime":5}
```

---

## الخطوة 10 — إعداد الـ APK

في إعدادات تطبيق الهاتف غيّر:

```
SERVER_URL = http://YOUR_DROPLET_IP:3000
API_SECRET = نفس القيمة في .env
```

الـ APK سيرسل كل 30 ثانية:

```
POST http://YOUR_DROPLET_IP:3000/phone/register
Headers: X-Api-Secret: YOUR_SECRET
Body: { "deviceId": "uid", "port": 8765, "deviceName": "My Phone" }
```

---

## الخطوة 11 — افتح لوحة التحكم

```
http://YOUR_DROPLET_IP:3000
```

---

## 🔧 أوامر الصيانة

```bash
pm2 status                        # حالة السيرفر
pm2 logs phone-bridge             # سجلات مباشرة
pm2 restart phone-bridge          # إعادة تشغيل
du -sh /opt/phone-bridge/storage  # حجم الملفات المخزنة
df -h                             # مساحة الديسك
```

---

## 📡 API المرجعية

```
# تسجيل الهاتف (APK)
POST /phone/register
Headers: X-Api-Secret: YOUR_SECRET
Body:    { deviceId, port, deviceName }

# قائمة الأجهزة المتصلة
GET /api/devices?secret=YOUR_SECRET

# ملفات الهاتف
GET  /api/phone/:id/files?path=/sdcard/DCIM
GET  /api/phone/:id/download?path=/sdcard/x.jpg
POST /api/phone/:id/upload        { serverPath, phonePath }
DEL  /api/phone/:id/delete?path=/sdcard/x.jpg
POST /api/phone/:id/mkdir         { path }

# ملفات السيرفر
GET  /api/server/files?dir=photos
POST /api/server/upload           (multipart/form-data)
GET  /api/server/download?path=x.jpg
DEL  /api/server/delete?path=x.jpg
POST /api/server/mkdir            { dir }

# فحص الحالة
GET  /health
```

---

## هيكل المشروع

```
phone-bridge/
├── server/
│   └── index.js          ← السيرفر (Express - HTTP فقط)
├── public/               ← واجهة لوحة التحكم
├── storage/              ← الملفات المحفوظة على الـ Droplet
├── ecosystem.config.js   ← إعداد PM2
├── package.json
├── .env.example
└── SETUP.md
```
