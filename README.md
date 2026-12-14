# Cloudflare Multi-Account Manager

Membuat atau memakai ulang D1, menjalankan migration SQL, memasang binding `DB`,
dan deploy Worker ke beberapa akun Cloudflare secara berurutan.

## Penting tentang login

Jangan gunakan atau masukkan password akun Cloudflare ke project ini.
Untuk otomasi, gunakan API Token terpisah pada setiap akun. Token hanya disimpan
di file `.env` lokal yang tidak masuk Git.

Buat token untuk setiap akun dengan izin minimum yang diperlukan:
- Account / Workers Scripts: Write (atau izin Workers yang setara untuk membuat Worker)
- Account / D1: Write

Batasi Account Resources ke akun Cloudflare yang bersangkutan. Jika dashboard
menampilkan role Workers Admin untuk pembuatan Worker baru, berikan role tersebut
sesuai kebutuhan akun. Jangan gunakan Global API Key jika API Token tersedia.

Dokumentasi:
- https://developers.cloudflare.com/d1/d1-api/
- https://developers.cloudflare.com/workers/wrangler/system-environment-variables/
- https://developers.cloudflare.com/workers/authorization/workers/

## 1. Persiapan

Install Node.js 20 atau lebih baru.

```bash
npm install
cp accounts.example.json accounts.json
cp .env.example .env
```

Di Windows, salin file secara manual:
- `accounts.example.json` menjadi `accounts.json`
- `.env.example` menjadi `.env`

## 2. Isi accounts.json

Tambahkan satu objek untuk setiap akun. Contoh:

```json
[
  {
    "name": "akun-1",
    "accountIdEnv": "CF_ACCOUNT_1_ID",
    "apiTokenEnv": "CF_ACCOUNT_1_TOKEN",
    "workerName": "my-worker",
    "databaseName": "my-database"
  },
  {
    "name": "akun-2",
    "accountIdEnv": "CF_ACCOUNT_2_ID",
    "apiTokenEnv": "CF_ACCOUNT_2_TOKEN",
    "workerName": "my-worker",
    "databaseName": "my-database"
  }
]
```

`name` harus unik. `workerName` dan `databaseName` boleh sama di akun berbeda.

## 3. Isi .env

```dotenv
CF_ACCOUNT_1_ID=ACCOUNT_ID_AKUN_1
CF_ACCOUNT_1_TOKEN=API_TOKEN_AKUN_1
CF_ACCOUNT_2_ID=ACCOUNT_ID_AKUN_2
CF_ACCOUNT_2_TOKEN=API_TOKEN_AKUN_2
```

Untuk akun 3 sampai 10, tambahkan variabel dengan pola yang sama.
Account ID bisa ditemukan di dashboard Cloudflare pada halaman akun.
Jangan pernah mengirim file `.env` ke orang lain atau commit ke GitHub.

## 4. Jalankan

```bash
npm run check
npm run deploy

# Update seluruh Worker dengan kode terbaru
npm run update
```

Perintah `npm run deploy` dan `npm run update` memproses semua akun yang terdaftar.
`update` memakai konfigurasi dan database yang sama untuk memperbarui Worker yang sudah ada.

Proses untuk setiap akun:
1. Memeriksa daftar D1.
2. Memakai D1 dengan nama yang sama jika sudah ada, atau membuat D1 baru.
3. Membuat konfigurasi Wrangler khusus akun tersebut.
4. Menjalankan migration SQL ke D1 remote.
5. Deploy Worker dengan binding `DB`.

Script memproses akun satu per satu. Jika satu akun gagal, akun berikutnya tetap dicoba.
Di akhir proses akan ditampilkan ringkasan berhasil/gagal.

## 5. Tes Worker

Buka URL Worker yang dicetak Wrangler, lalu tambahkan:
- `/` untuk status Worker
- `/health` untuk mengetes koneksi D1 dan jumlah baris users

## Catatan

- Script tidak menghapus Worker, database, atau data yang sudah ada.
- Database yang sudah ada akan digunakan kembali; migration memakai mekanisme
  migration Wrangler agar tidak membuat tabel berulang.
- Nama Worker harus memenuhi aturan penamaan Cloudflare.
- Pastikan token tiap akun memiliki izin dan scope yang tepat.
- Jangan menaruh token dalam `accounts.json`, kode sumber, atau workflow log.
- File konfigurasi hasil generate berada di `.generated/` dan tidak perlu di-commit.


## 6. GitHub Actions (otomatis setiap push)

Workflow tersedia di `.github/workflows/deploy-all.yml`.
Workflow berjalan saat ada push ke branch `main` dan juga bisa dijalankan manual
melalui tab **Actions**.

### Siapkan repository

1. Upload seluruh isi project ke repository GitHub.
2. Pastikan file `accounts.json` ada di root repository. Buat dari
   `accounts.example.json`, lalu hapus objek akun yang tidak dipakai dan tambahkan
   objek sampai maksimal 10 akun.
3. Commit `accounts.json` ke GitHub. File ini hanya berisi nama variabel secret,
   bukan token atau password.
4. Buka **Settings → Secrets and variables → Actions → New repository secret**.
5. Tambahkan secret berikut untuk setiap akun yang dipakai:
   - `CF_ACCOUNT_1_ID` dan `CF_ACCOUNT_1_TOKEN`
   - `CF_ACCOUNT_2_ID` dan `CF_ACCOUNT_2_TOKEN`
   - lanjutkan pola yang sama sampai akun ke-10.
6. Push perubahan ke `main`, atau buka **Actions → Cloudflare - Deploy All Workers
   → Run workflow** untuk menjalankan manual.

Token harus dibuat terpisah untuk masing-masing akun Cloudflare dan dibatasi pada
akun tersebut. Jangan simpan token, Global API Key, atau password di file project.

### Cara update kode

Ubah `src/index.js` atau tambahkan migration SQL baru di `migrations/`, lalu commit
atau push ke `main`. Workflow akan menjalankan `npm run update` dan memproses semua
akun yang tercantum di `accounts.json` secara berurutan. Database yang sudah ada
dipakai kembali; migration yang belum diterapkan akan dijalankan sebelum Worker
terbaru di-deploy.

### Catatan keamanan dan operasional

- Workflow hanya dapat mengakses secret yang sudah dibuat di repository.
- Jangan jalankan workflow dari pull request/fork yang tidak dipercaya.
- Workflow tidak menghapus database atau Worker.
- Deployment satu akun yang gagal tidak menghentikan percobaan akun berikutnya;
  job berakhir gagal jika ada akun yang gagal agar mudah diketahui.
- Untuk workflow berjalan otomatis, gunakan branch `main` sesuai konfigurasi di atas.
